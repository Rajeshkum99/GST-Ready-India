import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDelayDays,
  computeGstr3bStatutoryDueDate,
  computeSection50InterestAndLateFee,
} from './section50Interest.ts';

test('computeGstr3bStatutoryDueDate resolves Monthly (20th) and QRMP Category X (22nd) / Y (24th)', () => {
  const monthlyApr = computeGstr3bStatutoryDueDate({
    fp: '042026',
    filingScheme: 'MONTHLY',
    stateCode: '07',
  });
  assert.equal(monthlyApr.dueDate, '2026-05-20');

  const monthlyDec = computeGstr3bStatutoryDueDate({
    fp: '122026',
    filingScheme: 'MONTHLY',
    stateCode: '27',
  });
  assert.equal(monthlyDec.dueDate, '2027-01-20');

  // Maharashtra (27) is Category X -> 22nd
  const qrmpCatX = computeGstr3bStatutoryDueDate({
    fp: '042026',
    filingScheme: 'QRMP',
    stateCode: '27',
  });
  assert.equal(qrmpCatX.dueDate, '2026-07-22');

  // Delhi (07) is Category Y -> 24th
  const qrmpCatY = computeGstr3bStatutoryDueDate({
    fp: '102026',
    filingScheme: 'QRMP',
    stateCode: '07',
  });
  assert.equal(qrmpCatY.dueDate, '2027-01-24');
});

test('computeSection50InterestAndLateFee returns zero interest and late fee when filed on or before due date', () => {
  const res = computeSection50InterestAndLateFee({
    fp: '042026',
    filingScheme: 'MONTHLY',
    stateCode: '27',
    filingDate: '2026-05-20',
    interestBasis: 'NET_CASH_SEC50_PROVISO',
    netCashHeadsPaise: {
      igstPaise: 100_000_00, // ₹1,00,000
      cgstPaise: 50_000_00,
      sgstPaise: 50_000_00,
      cessPaise: 0,
    },
    grossLiabilityHeadsPaise: {
      igstPaise: 200_000_00,
      cgstPaise: 100_000_00,
      sgstPaise: 100_000_00,
      cessPaise: 0,
    },
    isNilReturn: false,
    turnoverSlab: 'ABOVE_5_CR',
  });

  assert.equal(res.delayDays, 0);
  assert.equal(res.isDelayed, false);
  assert.equal(res.totalInterestPaise, 0);
  assert.equal(res.lateFee.totalLateFeePaise, 0);
  assert.equal(res.grandTotalChallanPaise, 200_000_00);
});

test('computeSection50InterestAndLateFee computes exact 18% p.a. net cash interest and Section 47 capped late fee', () => {
  // Monthly Apr 2026 due 2026-05-20, filed 2026-06-19 -> 30 days delay
  // Principal: ₹1,00,000 IGST cash = 10_000_000 paise
  // Interest = 10_000_000 * 18 * 30 / (100 * 365) = 147,945.205 -> 147,945 paise = ₹1,479.45
  // Non-Nil Late fee: 30 * ₹50 = ₹1,500 (₹750 CGST + ₹750 SGST), under ₹2,000 cap
  const res = computeSection50InterestAndLateFee({
    fp: '042026',
    filingScheme: 'MONTHLY',
    stateCode: '27',
    filingDate: '2026-06-19',
    interestBasis: 'NET_CASH_SEC50_PROVISO',
    netCashHeadsPaise: {
      igstPaise: 10_000_000,
      cgstPaise: 0,
      sgstPaise: 0,
      cessPaise: 0,
    },
    grossLiabilityHeadsPaise: {
      igstPaise: 25_000_000,
      cgstPaise: 0,
      sgstPaise: 0,
      cessPaise: 0,
    },
    isNilReturn: false,
    turnoverSlab: 'UPTO_1_5_CR',
  });

  assert.equal(res.delayDays, 30);
  assert.equal(res.totalPrincipalForInterestPaise, 10_000_000);
  assert.equal(res.totalInterestPaise, 147_945);
  assert.equal(res.lateFee.totalLateFeePaise, 150_000); // ₹1,500
  assert.equal(res.lateFee.cgstLateFeePaise, 75_000);
  assert.equal(res.lateFee.sgstLateFeePaise, 75_000);
  assert.equal(res.lateFee.isCapApplied, false);

  // Test cap enforcement for long delay (100 days -> ₹5,000 raw, capped at ₹2,000 for UPTO_1_5_CR)
  const capped = computeSection50InterestAndLateFee({
    fp: '042026',
    filingScheme: 'MONTHLY',
    stateCode: '27',
    filingDate: '2026-08-28',
    interestBasis: 'GROSS_LIABILITY_SEC73_74',
    netCashHeadsPaise: { igstPaise: 10_000_000, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    grossLiabilityHeadsPaise: { igstPaise: 25_000_000, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    isNilReturn: false,
    turnoverSlab: 'UPTO_1_5_CR',
  });
  assert.equal(computeDelayDays('2026-05-20', '2026-08-28'), 100);
  assert.equal(capped.totalPrincipalForInterestPaise, 25_000_000);
  assert.equal(capped.lateFee.rawUncappedPaise, 500_000);
  assert.equal(capped.lateFee.totalLateFeePaise, 200_000);
  assert.equal(capped.lateFee.isCapApplied, true);

  // Test Nil return cap (₹20/day capped at ₹500)
  const nilRes = computeSection50InterestAndLateFee({
    fp: '042026',
    filingScheme: 'MONTHLY',
    stateCode: '27',
    filingDate: '2026-07-09', // 50 days -> ₹1,000 raw, capped at ₹500
    interestBasis: 'NET_CASH_SEC50_PROVISO',
    netCashHeadsPaise: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    grossLiabilityHeadsPaise: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    isNilReturn: true,
    turnoverSlab: 'ABOVE_5_CR',
  });
  assert.equal(nilRes.delayDays, 50);
  assert.equal(nilRes.totalInterestPaise, 0);
  assert.equal(nilRes.lateFee.dailyRateTotalPaise, 2000);
  assert.equal(nilRes.lateFee.totalLateFeePaise, 50_000);
  assert.equal(nilRes.lateFee.cgstLateFeePaise, 25_000);
  assert.equal(nilRes.lateFee.sgstLateFeePaise, 25_000);
  assert.equal(nilRes.lateFee.isCapApplied, true);
});
