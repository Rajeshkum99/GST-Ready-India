import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateElectronicCreditLedger } from './eclTracker.ts';

test('ECL enforces Rule 88A: IGST exhausted first, CGST never pays SGST, SGST never pays CGST', () => {
  // Opening + Additions: IGST ₹10,000, CGST ₹2,000, SGST ₹8,000
  // Outward Liability: IGST ₹6,000, CGST ₹5,000, SGST ₹5,000
  // Under CGST_FIRST:
  //   IGST (10,000) -> 6,000 IGST, remaining 4,000 -> 4,000 CGST (0 left for SGST)
  //   CGST (2,000) -> remaining 1,000 CGST -> closing CGST 1,000, net cash CGST = 0
  //   SGST (8,000) -> 5,000 SGST -> closing SGST 3,000, net cash SGST = 0
  const resCgstFirst = simulateElectronicCreditLedger({
    openingBalance: { igstPaise: 500_000, cgstPaise: 0, sgstPaise: 300_000, cessPaise: 0 },
    currentAdditions: { igstPaise: 500_000, cgstPaise: 200_000, sgstPaise: 500_000, cessPaise: 0 },
    reversals: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    outwardLiability: { igstPaise: 600_000, cgstPaise: 500_000, sgstPaise: 500_000, cessPaise: 0 },
    rcmLiability: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    igstOrderStrategy: 'CGST_FIRST',
  });

  const igstRow = resCgstFirst.ledgerRows.find((r) => r.head === 'IGST')!;
  const cgstRow = resCgstFirst.ledgerRows.find((r) => r.head === 'CGST')!;
  const sgstRow = resCgstFirst.ledgerRows.find((r) => r.head === 'SGST')!;

  assert.equal(igstRow.totalAvailablePaise, 1_000_000);
  assert.equal(igstRow.utilizedForIgstPaise, 600_000);
  assert.equal(igstRow.utilizedForCgstPaise, 400_000);
  assert.equal(igstRow.utilizedForSgstPaise, 0);
  assert.equal(igstRow.closingBalancePaise, 0);

  assert.equal(cgstRow.utilizedForCgstPaise, 100_000);
  assert.equal(cgstRow.utilizedForSgstPaise, 0); // NEVER pays SGST
  assert.equal(cgstRow.closingBalancePaise, 100_000);

  assert.equal(sgstRow.utilizedForSgstPaise, 500_000);
  assert.equal(sgstRow.utilizedForCgstPaise, 0); // NEVER pays CGST
  assert.equal(sgstRow.closingBalancePaise, 300_000);

  assert.equal(resCgstFirst.totals.totalCashPayablePaise, 0);
});

test('ECL detects optimal IGST strategy when SGST_FIRST saves cash over CGST_FIRST', () => {
  // Scenario where IGST ITC = ₹4,000 (after ₹0 IGST liab -> ₹4,000 leftover),
  // CGST ITC = ₹4,000, SGST ITC = ₹0
  // Outward CGST = ₹4,000, Outward SGST = ₹4,000
  // If CGST_FIRST: IGST pays ₹4,000 CGST -> CGST ITC unused (₹4,000 closing), SGST paid in CASH ₹4,000!
  // If SGST_FIRST: IGST pays ₹4,000 SGST -> CGST ITC pays ₹4,000 CGST -> ZERO cash payable!
  const res = simulateElectronicCreditLedger({
    openingBalance: { igstPaise: 400_000, cgstPaise: 400_000, sgstPaise: 0, cessPaise: 0 },
    currentAdditions: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    reversals: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    outwardLiability: { igstPaise: 0, cgstPaise: 400_000, sgstPaise: 400_000, cessPaise: 0 },
    rcmLiability: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    igstOrderStrategy: 'CGST_FIRST',
  });

  const cgstFirstComp = res.strategyComparison.find((s) => s.strategy === 'CGST_FIRST')!;
  const sgstFirstComp = res.strategyComparison.find((s) => s.strategy === 'SGST_FIRST')!;

  assert.equal(cgstFirstComp.totalCashPayablePaise, 400_000);
  assert.equal(sgstFirstComp.totalCashPayablePaise, 0);
  assert.equal(res.recommendedStrategy, 'SGST_FIRST');
});

test('ECL enforces RCM strictly in cash and accounts for reversals', () => {
  const res = simulateElectronicCreditLedger({
    openingBalance: { igstPaise: 200_000, cgstPaise: 100_000, sgstPaise: 100_000, cessPaise: 0 },
    currentAdditions: { igstPaise: 100_000, cgstPaise: 50_000, sgstPaise: 50_000, cessPaise: 0 },
    reversals: { igstPaise: 50_000, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    outwardLiability: { igstPaise: 250_000, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    rcmLiability: { igstPaise: 0, cgstPaise: 90_000, sgstPaise: 90_000, cessPaise: 0 },
    igstOrderStrategy: 'BALANCED_SPLIT',
  });

  const igstRow = res.ledgerRows.find((r) => r.head === 'IGST')!;
  assert.equal(igstRow.totalAvailablePaise, 250_000);
  assert.equal(igstRow.closingBalancePaise, 0);

  // RCM CGST + SGST must be paid strictly in cash even though CGST & SGST ITC balances exist
  assert.equal(res.totals.totalCashPayablePaise, 180_000);
});
