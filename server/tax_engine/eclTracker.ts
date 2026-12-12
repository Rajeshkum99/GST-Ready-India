/**
 * Pure TypeScript Interactive Electronic Credit Ledger (ECL) & Rule 88A Simulator.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * All money arithmetic executes in integer paise.
 *
 * Implements Section 49(5), Section 49A, Section 49B, and Rule 88A of CGST Rules, 2017
 * read with Circular No. 98/17/2019-GST (flexible order of IGST credit utilization
 * between CGST and SGST after exhausting IGST liability).
 */

import type { Gstr3bSummaryResult } from './gstr3bSummary.ts';

export type EclIgstOrderStrategy = 'CGST_FIRST' | 'SGST_FIRST' | 'BALANCED_SPLIT';

export interface EclHeadBalancesPaise {
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
}

export interface EclSimulationInput {
  openingBalance: EclHeadBalancesPaise;
  currentAdditions: EclHeadBalancesPaise; // Table 4(C) Net Eligible ITC
  reversals: EclHeadBalancesPaise; // Rule 42/43 or manual reversals
  outwardLiability: EclHeadBalancesPaise;
  rcmLiability: EclHeadBalancesPaise; // Strictly payable in cash
  igstOrderStrategy: EclIgstOrderStrategy;
}

export interface EclHeadLedgerRow {
  head: 'IGST' | 'CGST' | 'SGST' | 'CESS';
  openingPaise: number;
  additionsPaise: number;
  reversalsPaise: number;
  totalAvailablePaise: number;
  utilizedForIgstPaise: number;
  utilizedForCgstPaise: number;
  utilizedForSgstPaise: number;
  utilizedForCessPaise: number;
  totalUtilizedPaise: number;
  closingBalancePaise: number;
  utilizationPercent: number;
}

export interface EclLiabilitySettlementRow {
  head: 'IGST' | 'CGST' | 'SGST' | 'CESS';
  outwardTaxPaise: number;
  rcmTaxPaise: number;
  totalLiabilityPaise: number;
  paidViaIgstItcPaise: number;
  paidViaCgstItcPaise: number;
  paidViaSgstItcPaise: number;
  paidViaCessItcPaise: number;
  totalItcOffsetPaise: number;
  netCashPayablePaise: number;
}

export interface EclStrategyComparison {
  strategy: EclIgstOrderStrategy;
  totalItcUtilizedPaise: number;
  totalCashPayablePaise: number;
  closingCgstPaise: number;
  closingSgstPaise: number;
  cgstSgstImbalancePaise: number;
}

export interface EclSimulationResult {
  strategy: EclIgstOrderStrategy;
  ledgerRows: EclHeadLedgerRow[];
  settlementRows: EclLiabilitySettlementRow[];
  totals: {
    openingPaise: number;
    additionsPaise: number;
    reversalsPaise: number;
    totalAvailablePaise: number;
    totalOutwardLiabilityPaise: number;
    totalRcmLiabilityPaise: number;
    totalItcUtilizedPaise: number;
    totalCashPayablePaise: number;
    totalClosingBalancePaise: number;
    cashSavingsPercent: number;
  };
  strategyComparison: EclStrategyComparison[];
  recommendedStrategy: EclIgstOrderStrategy;
  recommendationNote: string;
}

function clampNonNeg(val: number): number {
  return Number.isFinite(val) ? Math.max(0, Math.round(val)) : 0;
}

function sumHeads(h: EclHeadBalancesPaise): number {
  return clampNonNeg(h.igstPaise) + clampNonNeg(h.cgstPaise) + clampNonNeg(h.sgstPaise) + clampNonNeg(h.cessPaise);
}

function computeSingleStrategy(
  input: Omit<EclSimulationInput, 'igstOrderStrategy'>,
  strategy: EclIgstOrderStrategy,
): {
  ledgerRows: EclHeadLedgerRow[];
  settlementRows: EclLiabilitySettlementRow[];
  totals: EclSimulationResult['totals'];
} {
  const openIgst = clampNonNeg(input.openingBalance.igstPaise);
  const openCgst = clampNonNeg(input.openingBalance.cgstPaise);
  const openSgst = clampNonNeg(input.openingBalance.sgstPaise);
  const openCess = clampNonNeg(input.openingBalance.cessPaise);

  const addIgst = clampNonNeg(input.currentAdditions.igstPaise);
  const addCgst = clampNonNeg(input.currentAdditions.cgstPaise);
  const addSgst = clampNonNeg(input.currentAdditions.sgstPaise);
  const addCess = clampNonNeg(input.currentAdditions.cessPaise);

  const revIgst = Math.min(openIgst + addIgst, clampNonNeg(input.reversals.igstPaise));
  const revCgst = Math.min(openCgst + addCgst, clampNonNeg(input.reversals.cgstPaise));
  const revSgst = Math.min(openSgst + addSgst, clampNonNeg(input.reversals.sgstPaise));
  const revCess = Math.min(openCess + addCess, clampNonNeg(input.reversals.cessPaise));

  let availIgst = openIgst + addIgst - revIgst;
  let availCgst = openCgst + addCgst - revCgst;
  let availSgst = openSgst + addSgst - revSgst;
  let availCess = openCess + addCess - revCess;

  const initAvailIgst = availIgst;
  const initAvailCgst = availCgst;
  const initAvailSgst = availSgst;
  const initAvailCess = availCess;

  const outIgst = clampNonNeg(input.outwardLiability.igstPaise);
  const outCgst = clampNonNeg(input.outwardLiability.cgstPaise);
  const outSgst = clampNonNeg(input.outwardLiability.sgstPaise);
  const outCess = clampNonNeg(input.outwardLiability.cessPaise);

  const rcmIgst = clampNonNeg(input.rcmLiability.igstPaise);
  const rcmCgst = clampNonNeg(input.rcmLiability.cgstPaise);
  const rcmSgst = clampNonNeg(input.rcmLiability.sgstPaise);
  const rcmCess = clampNonNeg(input.rcmLiability.cessPaise);

  let remOutIgst = outIgst;
  let remOutCgst = outCgst;
  let remOutSgst = outSgst;
  let remOutCess = outCess;

  // Step 1: IGST ITC MUST pay IGST liability first (Rule 88A / Sec 49(5)(a))
  const igstViaIgst = Math.min(availIgst, remOutIgst);
  availIgst -= igstViaIgst;
  remOutIgst -= igstViaIgst;

  // Step 2: Remaining IGST ITC pays CGST and SGST in chosen statutory order (Circular 98/17/2019-GST)
  let cgstViaIgst = 0;
  let sgstViaIgst = 0;

  if (strategy === 'CGST_FIRST') {
    cgstViaIgst = Math.min(availIgst, remOutCgst);
    availIgst -= cgstViaIgst;
    remOutCgst -= cgstViaIgst;

    sgstViaIgst = Math.min(availIgst, remOutSgst);
    availIgst -= sgstViaIgst;
    remOutSgst -= sgstViaIgst;
  } else if (strategy === 'SGST_FIRST') {
    sgstViaIgst = Math.min(availIgst, remOutSgst);
    availIgst -= sgstViaIgst;
    remOutSgst -= sgstViaIgst;

    cgstViaIgst = Math.min(availIgst, remOutCgst);
    availIgst -= cgstViaIgst;
    remOutCgst -= cgstViaIgst;
  } else {
    // BALANCED_SPLIT: allocate half to CGST, half to SGST, and spill unused remainder
    const halfAvail = Math.floor(availIgst / 2);
    const firstCgst = Math.min(halfAvail, remOutCgst);
    const firstSgst = Math.min(availIgst - halfAvail, remOutSgst);
    availIgst -= firstCgst + firstSgst;
    remOutCgst -= firstCgst;
    remOutSgst -= firstSgst;

    // Spill any remaining IGST credit if one head hit 0 liability
    const spillCgst = Math.min(availIgst, remOutCgst);
    availIgst -= spillCgst;
    remOutCgst -= spillCgst;

    const spillSgst = Math.min(availIgst, remOutSgst);
    availIgst -= spillSgst;
    remOutSgst -= spillSgst;

    cgstViaIgst = firstCgst + spillCgst;
    sgstViaIgst = firstSgst + spillSgst;
  }

  // Step 3: CGST ITC pays CGST first, then remaining IGST (NEVER SGST)
  const cgstViaCgst = Math.min(availCgst, remOutCgst);
  availCgst -= cgstViaCgst;
  remOutCgst -= cgstViaCgst;

  const igstViaCgst = Math.min(availCgst, remOutIgst);
  availCgst -= igstViaCgst;
  remOutIgst -= igstViaCgst;

  // Step 4: SGST ITC pays SGST first, then remaining IGST (NEVER CGST)
  const sgstViaSgst = Math.min(availSgst, remOutSgst);
  availSgst -= sgstViaSgst;
  remOutSgst -= sgstViaSgst;

  const igstViaSgst = Math.min(availSgst, remOutIgst);
  availSgst -= igstViaSgst;
  remOutIgst -= igstViaSgst;

  // Step 5: Cess ITC pays Cess only
  const cessViaCess = Math.min(availCess, remOutCess);
  availCess -= cessViaCess;
  remOutCess -= cessViaCess;

  const makeUtilPct = (used: number, avail: number) =>
    avail > 0 ? Math.round((used / avail) * 1000) / 10 : 0;

  const igstUsed = igstViaIgst + cgstViaIgst + sgstViaIgst;
  const cgstUsed = cgstViaCgst + igstViaCgst;
  const sgstUsed = sgstViaSgst + igstViaSgst;
  const cessUsed = cessViaCess;

  const ledgerRows: EclHeadLedgerRow[] = [
    {
      head: 'IGST',
      openingPaise: openIgst,
      additionsPaise: addIgst,
      reversalsPaise: revIgst,
      totalAvailablePaise: initAvailIgst,
      utilizedForIgstPaise: igstViaIgst,
      utilizedForCgstPaise: cgstViaIgst,
      utilizedForSgstPaise: sgstViaIgst,
      utilizedForCessPaise: 0,
      totalUtilizedPaise: igstUsed,
      closingBalancePaise: availIgst,
      utilizationPercent: makeUtilPct(igstUsed, initAvailIgst),
    },
    {
      head: 'CGST',
      openingPaise: openCgst,
      additionsPaise: addCgst,
      reversalsPaise: revCgst,
      totalAvailablePaise: initAvailCgst,
      utilizedForIgstPaise: igstViaCgst,
      utilizedForCgstPaise: cgstViaCgst,
      utilizedForSgstPaise: 0,
      utilizedForCessPaise: 0,
      totalUtilizedPaise: cgstUsed,
      closingBalancePaise: availCgst,
      utilizationPercent: makeUtilPct(cgstUsed, initAvailCgst),
    },
    {
      head: 'SGST',
      openingPaise: openSgst,
      additionsPaise: addSgst,
      reversalsPaise: revSgst,
      totalAvailablePaise: initAvailSgst,
      utilizedForIgstPaise: igstViaSgst,
      utilizedForCgstPaise: 0,
      utilizedForSgstPaise: sgstViaSgst,
      utilizedForCessPaise: 0,
      totalUtilizedPaise: sgstUsed,
      closingBalancePaise: availSgst,
      utilizationPercent: makeUtilPct(sgstUsed, initAvailSgst),
    },
    {
      head: 'CESS',
      openingPaise: openCess,
      additionsPaise: addCess,
      reversalsPaise: revCess,
      totalAvailablePaise: initAvailCess,
      utilizedForIgstPaise: 0,
      utilizedForCgstPaise: 0,
      utilizedForSgstPaise: 0,
      utilizedForCessPaise: cessViaCess,
      totalUtilizedPaise: cessUsed,
      closingBalancePaise: availCess,
      utilizationPercent: makeUtilPct(cessUsed, initAvailCess),
    },
  ];

  const settlementRows: EclLiabilitySettlementRow[] = [
    {
      head: 'IGST',
      outwardTaxPaise: outIgst,
      rcmTaxPaise: rcmIgst,
      totalLiabilityPaise: outIgst + rcmIgst,
      paidViaIgstItcPaise: igstViaIgst,
      paidViaCgstItcPaise: igstViaCgst,
      paidViaSgstItcPaise: igstViaSgst,
      paidViaCessItcPaise: 0,
      totalItcOffsetPaise: igstViaIgst + igstViaCgst + igstViaSgst,
      netCashPayablePaise: remOutIgst + rcmIgst,
    },
    {
      head: 'CGST',
      outwardTaxPaise: outCgst,
      rcmTaxPaise: rcmCgst,
      totalLiabilityPaise: outCgst + rcmCgst,
      paidViaIgstItcPaise: cgstViaIgst,
      paidViaCgstItcPaise: cgstViaCgst,
      paidViaSgstItcPaise: 0,
      paidViaCessItcPaise: 0,
      totalItcOffsetPaise: cgstViaIgst + cgstViaCgst,
      netCashPayablePaise: remOutCgst + rcmCgst,
    },
    {
      head: 'SGST',
      outwardTaxPaise: outSgst,
      rcmTaxPaise: rcmSgst,
      totalLiabilityPaise: outSgst + rcmSgst,
      paidViaIgstItcPaise: sgstViaIgst,
      paidViaCgstItcPaise: 0,
      paidViaSgstItcPaise: sgstViaSgst,
      paidViaCessItcPaise: 0,
      totalItcOffsetPaise: sgstViaIgst + sgstViaSgst,
      netCashPayablePaise: remOutSgst + rcmSgst,
    },
    {
      head: 'CESS',
      outwardTaxPaise: outCess,
      rcmTaxPaise: rcmCess,
      totalLiabilityPaise: outCess + rcmCess,
      paidViaIgstItcPaise: 0,
      paidViaCgstItcPaise: 0,
      paidViaSgstItcPaise: 0,
      paidViaCessItcPaise: cessViaCess,
      totalItcOffsetPaise: cessViaCess,
      netCashPayablePaise: remOutCess + rcmCess,
    },
  ];

  const totalOutwardLiabilityPaise = outIgst + outCgst + outSgst + outCess;
  const totalRcmLiabilityPaise = rcmIgst + rcmCgst + rcmSgst + rcmCess;
  const totalGrossLiability = totalOutwardLiabilityPaise + totalRcmLiabilityPaise;
  const totalItcUtilizedPaise = igstUsed + cgstUsed + sgstUsed + cessUsed;
  const totalCashPayablePaise =
    remOutIgst + rcmIgst + (remOutCgst + rcmCgst) + (remOutSgst + rcmSgst) + (remOutCess + rcmCess);
  const totalClosingBalancePaise = availIgst + availCgst + availSgst + availCess;

  return {
    ledgerRows,
    settlementRows,
    totals: {
      openingPaise: openIgst + openCgst + openSgst + openCess,
      additionsPaise: addIgst + addCgst + addSgst + addCess,
      reversalsPaise: revIgst + revCgst + revSgst + revCess,
      totalAvailablePaise: initAvailIgst + initAvailCgst + initAvailSgst + initAvailCess,
      totalOutwardLiabilityPaise,
      totalRcmLiabilityPaise,
      totalItcUtilizedPaise,
      totalCashPayablePaise,
      totalClosingBalancePaise,
      cashSavingsPercent:
        totalGrossLiability > 0
          ? Math.round((totalItcUtilizedPaise / totalGrossLiability) * 1000) / 10
          : 0,
    },
  };
}

export function simulateElectronicCreditLedger(input: EclSimulationInput): EclSimulationResult {
  const active = computeSingleStrategy(input, input.igstOrderStrategy);

  const strategies: EclIgstOrderStrategy[] = ['CGST_FIRST', 'SGST_FIRST', 'BALANCED_SPLIT'];
  const strategyComparison: EclStrategyComparison[] = strategies.map((strat) => {
    const res = computeSingleStrategy(input, strat);
    const cgstClosing = res.ledgerRows.find((r) => r.head === 'CGST')?.closingBalancePaise ?? 0;
    const sgstClosing = res.ledgerRows.find((r) => r.head === 'SGST')?.closingBalancePaise ?? 0;
    return {
      strategy: strat,
      totalItcUtilizedPaise: res.totals.totalItcUtilizedPaise,
      totalCashPayablePaise: res.totals.totalCashPayablePaise,
      closingCgstPaise: cgstClosing,
      closingSgstPaise: sgstClosing,
      cgstSgstImbalancePaise: Math.abs(cgstClosing - sgstClosing),
    };
  });

  // Pick lowest cash payable; tie-break on smallest CGST/SGST closing balance imbalance
  const sorted = [...strategyComparison].sort((a, b) => {
    if (a.totalCashPayablePaise !== b.totalCashPayablePaise) {
      return a.totalCashPayablePaise - b.totalCashPayablePaise;
    }
    return a.cgstSgstImbalancePaise - b.cgstSgstImbalancePaise;
  });

  const best = sorted[0];
  const worstCash = Math.max(...strategyComparison.map((s) => s.totalCashPayablePaise));
  const cashSavedPaise = worstCash - best.totalCashPayablePaise;

  const strategyLabel = (s: EclIgstOrderStrategy) =>
    s === 'CGST_FIRST'
      ? 'IGST → CGST First'
      : s === 'SGST_FIRST'
        ? 'IGST → SGST First'
        : 'IGST → 50:50 Balanced Split';

  let recommendationNote = '';
  if (cashSavedPaise > 0) {
    recommendationNote = `${strategyLabel(best.strategy)} minimizes immediate cash outflow by ₹${(cashSavedPaise / 100).toFixed(2)} compared to sub-optimal IGST ordering.`;
  } else if (best.cgstSgstImbalancePaise === 0) {
    recommendationNote = `${strategyLabel(best.strategy)} keeps your closing CGST and SGST credit balances perfectly balanced.`;
  } else {
    recommendationNote = `${strategyLabel(best.strategy)} yields the lowest CGST/SGST credit imbalance for carry-forward.`;
  }

  return {
    strategy: input.igstOrderStrategy,
    ledgerRows: active.ledgerRows,
    settlementRows: active.settlementRows,
    totals: active.totals,
    strategyComparison,
    recommendedStrategy: best.strategy,
    recommendationNote,
  };
}

export function extractEclDefaultsFromGstr3bSummary(
  summary: Gstr3bSummaryResult | null,
): Omit<EclSimulationInput, 'openingBalance' | 'reversals' | 'igstOrderStrategy'> {
  if (!summary) {
    return {
      currentAdditions: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
      outwardLiability: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
      rcmLiability: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
    };
  }

  const outTaxable = summary.table31.outwardTaxable;
  const outZero = summary.table31.outwardZeroRated;
  const rcm = summary.table31.inwardRcm;
  const itc = summary.table4.netEligibleItc;

  return {
    currentAdditions: {
      igstPaise: Math.max(0, itc.igstPaise),
      cgstPaise: Math.max(0, itc.cgstPaise),
      sgstPaise: Math.max(0, itc.sgstPaise),
      cessPaise: Math.max(0, itc.cessPaise),
    },
    outwardLiability: {
      igstPaise: Math.max(0, outTaxable.igstPaise + outZero.igstPaise),
      cgstPaise: Math.max(0, outTaxable.cgstPaise + outZero.cgstPaise),
      sgstPaise: Math.max(0, outTaxable.sgstPaise + outZero.sgstPaise),
      cessPaise: Math.max(0, outTaxable.cessPaise + outZero.cessPaise),
    },
    rcmLiability: {
      igstPaise: Math.max(0, rcm.igstPaise),
      cgstPaise: Math.max(0, rcm.cgstPaise),
      sgstPaise: Math.max(0, rcm.sgstPaise),
      cessPaise: Math.max(0, rcm.cessPaise),
    },
  };
}

export function sumEclHeadsPaise(h: EclHeadBalancesPaise): number {
  return sumHeads(h);
}
