import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGstr4OfflineJson,
  computeGstr4CompositionSummary,
  getApplicableCompositionThreshold,
  THRESHOLD_GENERAL_GOODS_PAISE,
  THRESHOLD_SERVICE_10_2A_PAISE,
  THRESHOLD_SPECIAL_STATES_PAISE,
  type Gstr4InputInvoice,
} from './gstr4Composition.ts';
import { computeGstinCheckDigit } from './validators.ts';

const MH_GSTIN = `27AAPFU0939F1Z${computeGstinCheckDigit('27AAPFU0939F1Z')}`;
const UK_GSTIN = `05AAPFU0939F1Z${computeGstinCheckDigit('05AAPFU0939F1Z')}`;

test('getApplicableCompositionThreshold resolves ₹1.50Cr General, ₹75L Special Category, and ₹50L Sec 10(2A)', () => {
  const mhGoods = getApplicableCompositionThreshold({ stateCode: '27', category: 'TRADER' });
  assert.equal(mhGoods.thresholdPaise, THRESHOLD_GENERAL_GOODS_PAISE);
  assert.equal(mhGoods.isSpecialCategoryState, false);

  const ukGoods = getApplicableCompositionThreshold({ stateCode: '05', category: 'MANUFACTURER' });
  assert.equal(ukGoods.thresholdPaise, THRESHOLD_SPECIAL_STATES_PAISE);
  assert.equal(ukGoods.isSpecialCategoryState, true);

  const mhSvc = getApplicableCompositionThreshold({ stateCode: '27', category: 'SERVICE_10_2A' });
  assert.equal(mhSvc.thresholdPaise, THRESHOLD_SERVICE_10_2A_PAISE);
});

test('Rule 7 excludes exempt turnover for Traders but includes exempt turnover for Manufacturers', () => {
  const invoices: Gstr4InputInvoice[] = [
    {
      id: 'out-taxable',
      direction: 'OUTWARD',
      docType: 'BILL_OF_SUPPLY',
      supplierGstin: MH_GSTIN,
      recipientGstin: null,
      inum: 'BOS-01',
      idt: '2026-04-20',
      pos: '27',
      rchrg: 'N',
      val: '1000000.00',
      lines: [{ rate: '5', txval: '1000000.00', iamt: '0', camt: '0', samt: '0', csamt: '0' }],
    },
    {
      id: 'out-exempt',
      direction: 'OUTWARD',
      docType: 'BILL_OF_SUPPLY',
      supplierGstin: MH_GSTIN,
      recipientGstin: null,
      inum: 'BOS-02',
      idt: '2026-05-10',
      pos: '27',
      rchrg: 'N',
      val: '500000.00',
      lines: [{ rate: '0', txval: '500000.00', iamt: '0', camt: '0', samt: '0', csamt: '0' }],
    },
  ];

  const traderRes = computeGstr4CompositionSummary({
    gstin: MH_GSTIN,
    stateCode: '27',
    fy: '2026-27',
    category: 'TRADER',
    precedingFyAggregateTurnoverPaise: 400_000_000, // ₹40L
    invoices,
  });

  // Trader: 1% on ₹10,00,000 taxable only = ₹10,000 (₹5,000 CGST + ₹5,000 SGST)
  assert.equal(traderRes.table6AnnualTax.compositionBasePaise, 100_000_000);
  assert.equal(traderRes.table6AnnualTax.compositionCgstPaise, 500_000);
  assert.equal(traderRes.table6AnnualTax.compositionSgstPaise, 500_000);
  assert.equal(traderRes.thresholdVerification.currentFyAggregateTurnoverPaise, 150_000_000);
  assert.equal(traderRes.thresholdVerification.eligibleToContinue, true);

  const mfgRes = computeGstr4CompositionSummary({
    gstin: MH_GSTIN,
    stateCode: '27',
    fy: '2026-27',
    category: 'MANUFACTURER',
    precedingFyAggregateTurnoverPaise: 400_000_000,
    invoices,
  });

  // Manufacturer: 1% on ₹15,00,000 total turnover (taxable + exempt) = ₹15,000
  assert.equal(mfgRes.table6AnnualTax.compositionBasePaise, 150_000_000);
  assert.equal(mfgRes.table6AnnualTax.compositionCgstPaise, 750_000);
  assert.equal(mfgRes.table6AnnualTax.compositionSgstPaise, 750_000);
});

test('GSTR-4 tracks RCM cash liability, CMP-08 interest/payments, threshold breaches, and late fees', () => {
  const invoices: Gstr4InputInvoice[] = [
    {
      id: 'in-rcm-1',
      direction: 'INWARD',
      docType: 'TAX_INVOICE',
      supplierGstin: '',
      recipientGstin: UK_GSTIN,
      inum: 'GTA-101',
      idt: '2026-06-15',
      pos: '05',
      rchrg: 'Y',
      val: '105000.00',
      lines: [{ rate: '5', txval: '100000.00', iamt: '0', camt: '2500.00', samt: '2500.00', csamt: '0' }],
    },
    {
      id: 'out-inter-breach',
      direction: 'OUTWARD',
      docType: 'BILL_OF_SUPPLY',
      supplierGstin: UK_GSTIN,
      recipientGstin: null,
      inum: 'BOS-99',
      idt: '2026-08-12',
      pos: '07', // Inter-state outward violates Sec 10(2)(c)
      rchrg: 'N',
      val: '8000000.00', // ₹80L > ₹75L Special Category Uttarakhand limit
      lines: [{ rate: '5', txval: '8000000.00', iamt: '0', camt: '0', samt: '0', csamt: '0' }],
    },
  ];

  const summary = computeGstr4CompositionSummary({
    gstin: UK_GSTIN,
    stateCode: '05',
    fy: '2026-27',
    category: 'RESTAURANT', // 5% = 2.5% + 2.5%
    precedingFyAggregateTurnoverPaise: 500_000_000, // ₹50L
    invoices,
    quarterlyOverrides: [
      {
        quarter: 'Q1',
        cmp08PaidCgstPaise: 250_000,
        cmp08PaidSgstPaise: 250_000,
        paymentDateIso: '2026-07-28', // 10 days after 2026-07-18 due date
      },
    ],
    gstr4FilingDateIso: '2027-07-10', // 10 days after 2027-06-30 due date -> 10 * ₹50 = ₹500
  });

  // Threshold checks should flag both Current FY ₹75L breach and Inter-state outward breach
  assert.equal(summary.thresholdVerification.isSpecialCategoryState, true);
  assert.equal(summary.thresholdVerification.eligibleToContinue, false);
  assert.equal(summary.thresholdVerification.mustSwitchToRegular, true);
  assert.equal(summary.disqualificationFlags.interStateOutwardCount, 1);

  // Q1 had RCM ₹5,000 paid 10 days late -> Section 50 interest = round(500000 * 18 * 10 / 36500) = 2466 paise
  const q1 = summary.quarters.find((q) => q.quarter === 'Q1')!;
  assert.equal(q1.rcmTotalPaise, 500_000);
  assert.equal(q1.daysDelayed, 10);
  assert.equal(q1.interestSec50Paise, 2466);

  // Late fee for 10 days on non-nil GSTR-4 = ₹500 (50_000 paise)
  assert.equal(summary.gstr4LateFeePaise, 50_000);

  const jsonPayload = buildGstr4OfflineJson(summary);
  assert.equal(jsonPayload.schemaVersion, 'GSTR4_ANNUAL_V1');
  assert.equal(jsonPayload.thresholdEligible, false);
});
