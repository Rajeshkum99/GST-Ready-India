import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGstr10OfflineJson,
  computeFullMonthsElapsed,
  computeGstr10DueDateIso,
  evaluateGstr10FinalReturn,
  type Gstr10CancellationDetails,
  type Gstr10StockItem,
} from './gstr10FinalReturn.ts';

function sampleDetails(overrides: Partial<Gstr10CancellationDetails> = {}): Gstr10CancellationDetails {
  return {
    gstin: '27AAPFU0939F1Z5',
    legalName: 'Apex Precision Components Pvt Ltd',
    effectiveCancellationDateIso: '2026-06-30',
    cancellationOrderDateIso: '2026-07-15',
    cancellationOrderNo: 'ZA270726009812A',
    reason: 'VOLUNTARY_SURRENDER',
    proposedFilingDateIso: '2026-10-10',
    addressForCorrespondence: 'Plot 14, MIDC Chakan, Pune 410501',
    ...overrides,
  };
}

test('computes GSTR-10 3-month due date from later of effective/order date and Section 47 capped late fee', () => {
  // Later of 2026-06-30 and 2026-07-15 is 2026-07-15 -> +3 months = 2026-10-15
  const due = computeGstr10DueDateIso('2026-06-30', '2026-07-15');
  assert.equal(due, '2026-10-15');

  const onTime = evaluateGstr10FinalReturn({
    details: sampleDetails({ proposedFilingDateIso: '2026-10-10' }),
    stockItems: [],
    closingEclBalance: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
  });
  assert.equal(onTime.statutoryDueDateIso, '2026-10-15');
  assert.equal(onTime.stockSnapshotDateIso, '2026-06-29');
  assert.equal(onTime.delayDays, 0);
  assert.equal(onTime.lateFee.totalPaise, 0);

  // Delayed by 70 days (past ₹10,000 cap of 50 days)
  const late = evaluateGstr10FinalReturn({
    details: sampleDetails({ proposedFilingDateIso: '2026-12-24' }),
    stockItems: [],
    closingEclBalance: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
  });
  assert.equal(late.delayDays, 70);
  assert.equal(late.lateFee.capped, true);
  assert.equal(late.lateFee.cgstPaise, 5_000 * 100);
  assert.equal(late.lateFee.sgstPaise, 5_000 * 100);
  assert.equal(late.lateFee.totalPaise, 10_000 * 100);
});

test('computes Table 8A higher-of ITC vs market value, Table 8B 60-month Rule 44 pro-rata, and Table 8C CA validation', () => {
  // Capital goods purchased 2024-06-01, snapshot date 2026-06-29 -> 24 full months elapsed, 36 remaining out of 60
  assert.equal(computeFullMonthsElapsed('2024-06-01', '2026-06-29'), 24);

  const items: Gstr10StockItem[] = [
    {
      id: 's1',
      section: '8A_INPUTS_WITH_INV',
      category: 'FINISHED_GOODS',
      description: 'CNC Turned Shafts',
      hsn: '84831099',
      uqc: 'NOS',
      qty: 100,
      invoiceNo: 'PUR/26/104',
      invoiceDateIso: '2026-05-12',
      taxRatePct: 18,
      isInterState: false,
      originalTaxablePaise: 100_000 * 100,
      originalIgstPaise: 0,
      originalCgstPaise: 9_000 * 100,
      originalSgstPaise: 9_000 * 100,
      originalCessPaise: 0,
      // Market value ₹1,20,000 -> 18% = ₹21,600 (higher than ₹18,000 ITC!)
      marketValuePaise: 120_000 * 100,
    },
    {
      id: 's2',
      section: '8B_CAPITAL_GOODS',
      category: 'CAPITAL_GOODS',
      description: 'VMC Milling Center',
      hsn: '84571010',
      uqc: 'NOS',
      qty: 1,
      invoiceNo: 'CAP/24/012',
      invoiceDateIso: '2024-06-01',
      taxRatePct: 18,
      isInterState: true,
      originalTaxablePaise: 500_000 * 100,
      originalIgstPaise: 90_000 * 100, // 36/60 remaining = ₹54,000 pro-rata ITC
      originalCgstPaise: 0,
      originalSgstPaise: 0,
      originalCessPaise: 0,
      marketValuePaise: 250_000 * 100, // 18% = ₹45,000 (lower than ₹54,000 pro-rata ITC)
    },
    {
      id: 's3',
      section: '8C_WITHOUT_INV',
      category: 'INPUTS_RAW_MATERIAL',
      description: 'Uninvoiced Alloy Bar Stock',
      hsn: '72283029',
      uqc: 'KGS',
      qty: 500,
      taxRatePct: 18,
      isInterState: false,
      originalTaxablePaise: 0,
      originalIgstPaise: 0,
      originalCgstPaise: 0,
      originalSgstPaise: 0,
      originalCessPaise: 0,
      marketValuePaise: 50_000 * 100, // 18% = ₹9,000 (₹4,500 CGST + ₹4,500 SGST)
    },
  ];

  // Without CA certificate, Table 8C triggers validation issue
  const missingCa = evaluateGstr10FinalReturn({
    details: sampleDetails(),
    stockItems: items,
    closingEclBalance: {
      igstPaise: 60_000 * 100,
      cgstPaise: 10_000 * 100,
      sgstPaise: 10_000 * 100,
      cessPaise: 0,
    },
  });
  assert.equal(missingCa.requiresCaCertificate, true);
  assert.equal(missingCa.caCertificateComplete, false);
  assert.ok(missingCa.validationIssues.some((v) => v.includes('Table 8C')));

  // Verify numbers
  assert.equal(missingCa.rows[0].governingRule, 'MARKET_VAL_HIGHER');
  assert.equal(missingCa.rows[0].payablePaise.totalPaise, 21_600 * 100);

  assert.equal(missingCa.rows[1].remainingUsefulMonths, 36);
  assert.equal(missingCa.rows[1].governingRule, 'ITC_HIGHER');
  assert.equal(missingCa.rows[1].payablePaise.totalPaise, 54_000 * 100);

  assert.equal(missingCa.rows[2].governingRule, 'NO_INV_MARKET_PRICE');
  assert.equal(missingCa.rows[2].payablePaise.totalPaise, 9_000 * 100);

  // Total payable = 21,600 + 54,000 + 9,000 = ₹84,600
  assert.equal(missingCa.table8Totals.totalTaxPayablePaise.totalPaise, 84_600 * 100);

  // With CA details provided, validationIssues clears and JSON builds cleanly
  const complete = evaluateGstr10FinalReturn({
    details: sampleDetails({
      caName: 'CA Vikram Gokhale',
      caMembershipNo: '148920',
      caCertificateDateIso: '2026-07-20',
      caUdin: '26148920AAAAAB1234',
    }),
    stockItems: items,
    closingEclBalance: {
      igstPaise: 60_000 * 100,
      cgstPaise: 10_000 * 100,
      sgstPaise: 10_000 * 100,
      cessPaise: 0,
    },
  });
  assert.equal(complete.validationIssues.length, 0);
  // Available ITC = 80,000 -> IGST 54,000 + 6,000 to CGST; CGST 9,300 (700 CGST lapses as it cannot pay SGST) + SGST 10,000 -> total ITC utilized = 79,300, net cash tax = ₹5,300
  assert.equal(complete.offset.totalItcUtilizedPaise, 79_300 * 100);
  assert.equal(complete.offset.netTaxCashPayablePaise, 5_300 * 100);
  assert.equal(complete.offset.lapsedClosingItcPaise.cgstPaise, 700 * 100);

  const json = buildGstr10OfflineJson(
    sampleDetails({
      caName: 'CA Vikram Gokhale',
      caMembershipNo: '148920',
      caCertificateDateIso: '2026-07-20',
    }),
    complete,
  );
  assert.equal(json.form, 'GSTR-10');
  assert.equal((json.sec_8a as unknown[]).length, 1);
  assert.equal((json.sec_8b as unknown[]).length, 1);
  assert.equal((json.sec_8c as unknown[]).length, 1);
});
