import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSimulatedTable6ExportJson,
  evaluateGstr3bOffsetSimulation,
  generatePresetAllocation,
  type OffsetSimulatorInput,
} from './gstr3bOffsetSimulator.ts';

function baseInput(): Omit<OffsetSimulatorInput, 'allocation'> {
  return {
    gstin: '27AAPFU0939F1Z5',
    fp: '042026',
    monthlyTaxableTurnoverPaise: 3_000_000 * 100, // ₹30L (below Rule 86B ₹50L cap)
    rule86bExempted: false,
    availableItc: {
      igstPaise: 150_000 * 100, // ₹1,50,000
      cgstPaise: 40_000 * 100,  // ₹40,000
      sgstPaise: 40_000 * 100,  // ₹40,000
      cessPaise: 0,
    },
    openingCashLedger: {
      igstPaise: 5_000 * 100,
      cgstPaise: 10_000 * 100,
      sgstPaise: 10_000 * 100,
      cessPaise: 0,
    },
    outwardLiability: {
      igstPaise: 50_000 * 100,
      cgstPaise: 90_000 * 100,
      sgstPaise: 90_000 * 100,
      cessPaise: 0,
    },
    rcmLiability: {
      igstPaise: 0,
      cgstPaise: 9_000 * 100,
      sgstPaise: 9_000 * 100,
      cessPaise: 0,
    },
    interestAndLateFee: {
      igstPaise: 0,
      cgstPaise: 500 * 100,
      sgstPaise: 500 * 100,
      cessPaise: 0,
    },
  };
}

test('generatePresetAllocation follows Rule 88A order and passes statutory validation with cash challan split', () => {
  const b = baseInput();
  const alloc = generatePresetAllocation({
    availableItc: b.availableItc,
    outwardLiability: b.outwardLiability,
    monthlyTaxableTurnoverPaise: b.monthlyTaxableTurnoverPaise,
    rule86bExempted: b.rule86bExempted,
    strategy: 'RULE_88A_CGST_FIRST',
  });

  const res = evaluateGstr3bOffsetSimulation({ ...b, allocation: alloc });
  assert.equal(res.validForFiling, true);
  assert.equal(res.issues.length, 0);

  // IGST ITC (₹1,50,000): ₹50k -> IGST, ₹90k -> CGST, ₹10k -> SGST (exhausted)
  const sgstRow = res.rows.find((r) => r.head === 'SGST')!;
  assert.equal(sgstRow.paidViaIgstItcPaise, 10_000 * 100);
  assert.equal(sgstRow.paidViaSgstItcPaise, 40_000 * 100);
  // Outward SGST remaining = ₹40k + RCM ₹9k + Interest ₹500 = ₹49,500 cash total
  assert.equal(sgstRow.paidInCashTotalPaise, 49_500 * 100);
  // Opening SGST cash ledger ₹10k -> net PMT-06 challan ₹39,500
  assert.equal(sgstRow.existingCashLedgerUsedPaise, 10_000 * 100);
  assert.equal(sgstRow.additionalChallanPmt06Paise, 39_500 * 100);

  // CGST ITC unused because IGST covered all ₹90k CGST outward liability -> ₹40k closing CGST ITC
  const cgstRow = res.rows.find((r) => r.head === 'CGST')!;
  assert.equal(cgstRow.closingItcBalancePaise, 40_000 * 100);

  const exported = buildSimulatedTable6ExportJson({ ...b, allocation: alloc }, res);
  assert.equal(exported.validForFiling, true);
});

test('flags Section 49A violation if CGST/SGST ITC is used while IGST ITC remains unexhausted', () => {
  const b = baseInput();
  const res = evaluateGstr3bOffsetSimulation({
    ...b,
    allocation: {
      igstPaidViaIgstPaise: 50_000 * 100, // ₹1,00,000 IGST credit still left!
      igstPaidViaCgstPaise: 0,
      igstPaidViaSgstPaise: 0,
      cgstPaidViaIgstPaise: 0,
      cgstPaidViaCgstPaise: 40_000 * 100, // Illegal while IGST credit remains!
      sgstPaidViaIgstPaise: 0,
      sgstPaidViaSgstPaise: 40_000 * 100,
      cessPaidViaCessPaise: 0,
    },
  });

  assert.equal(res.validForFiling, false);
  assert.ok(res.issues.some((i) => i.code === 'SEC49A_IGST_NOT_EXHAUSTED'));
});

test('flags illegal CGST <-> SGST cross-utilization and Rule 86B 1% cash floor breach', () => {
  const b = baseInput();
  b.monthlyTaxableTurnoverPaise = 6_000_000 * 100; // ₹60L > ₹50L triggers Rule 86B
  b.availableItc = {
    igstPaise: 300_000 * 100,
    cgstPaise: 50_000 * 100,
    sgstPaise: 50_000 * 100,
    cessPaise: 0,
  };

  // Manual 100% ITC offset violates Rule 86B + attempt illegal CGST->SGST
  const badRes = evaluateGstr3bOffsetSimulation({
    ...b,
    allocation: {
      igstPaidViaIgstPaise: 50_000 * 100,
      igstPaidViaCgstPaise: 0,
      igstPaidViaSgstPaise: 0,
      cgstPaidViaIgstPaise: 90_000 * 100,
      cgstPaidViaCgstPaise: 0,
      cgstPaidViaSgstPaise: 0,
      sgstPaidViaIgstPaise: 90_000 * 100,
      sgstPaidViaCgstPaise: 5_000 * 100, // Forbidden!
      sgstPaidViaSgstPaise: 0,
      cessPaidViaCessPaise: 0,
    },
  });
  assert.equal(badRes.validForFiling, false);
  assert.ok(badRes.issues.some((i) => i.code === 'RULE88A_CGST_SGST_CROSS_BLOCKED'));
  assert.ok(badRes.issues.some((i) => i.code === 'RULE86B_1PCT_CASH_REQUIRED'));

  // Preset with Rule 86B automatically caps ITC at 99% and passes!
  const goodAlloc = generatePresetAllocation({
    availableItc: b.availableItc,
    outwardLiability: b.outwardLiability,
    monthlyTaxableTurnoverPaise: b.monthlyTaxableTurnoverPaise,
    rule86bExempted: false,
    strategy: 'RULE_88A_BALANCED',
  });
  const goodRes = evaluateGstr3bOffsetSimulation({ ...b, allocation: goodAlloc });
  assert.equal(goodRes.validForFiling, true);
  assert.equal(goodRes.rule86bStatus.compliant, true);
  assert.ok(goodRes.rule86bStatus.outwardCashPaidPaise >= goodRes.rule86bStatus.minMandatoryCashPaise);
});
