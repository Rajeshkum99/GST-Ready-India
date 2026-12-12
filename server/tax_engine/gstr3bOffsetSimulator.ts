/**
 * Pure TypeScript Interactive GSTR-3B Table 6.1 Tax Liability Offset Simulator.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * All money arithmetic executes strictly in integer paise.
 *
 * Implements:
 * - Section 49(4): RCM & Interest/Late Fee strictly payable via Electronic Cash Ledger.
 * - Section 49(5), 49A & Rule 88A: IGST ITC must be fully exhausted before CGST/SGST ITC;
 *   CGST ITC cannot offset SGST and SGST ITC cannot offset CGST.
 * - Rule 86B: Taxpayers with monthly taxable supply value > ₹50,00,000 (non-exempt)
 *   may utilize ITC up to max 99% of outward output tax liability (min 1% cash discharge).
 */

import { fromPaise, toPaise } from './paise.ts';
import type { Gstr3bSummaryResult } from './gstr3bSummary.ts';

export type OffsetPresetStrategy =
  | 'RULE_88A_CGST_FIRST'
  | 'RULE_88A_SGST_FIRST'
  | 'RULE_88A_BALANCED'
  | 'RULE_86B_99_PCT_CAP'
  | 'CASH_ONLY_TEST'
  | 'CUSTOM';

export interface TaxHeadSetPaise {
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
}

export interface CustomItcAllocationMatrix {
  igstPaidViaIgstPaise: number;
  igstPaidViaCgstPaise: number;
  igstPaidViaSgstPaise: number;
  cgstPaidViaIgstPaise: number;
  cgstPaidViaCgstPaise: number;
  cgstPaidViaSgstPaise?: number; // Forbidden by Sec 49(5)(d); kept optional to detect & block invalid input
  sgstPaidViaIgstPaise: number;
  sgstPaidViaCgstPaise?: number; // Forbidden by Sec 49(5)(c); kept optional to detect & block invalid input
  sgstPaidViaSgstPaise: number;
  cessPaidViaCessPaise: number;
}

export interface OffsetSimulatorInput {
  gstin: string;
  fp: string;
  monthlyTaxableTurnoverPaise: number;
  rule86bExempted: boolean;
  availableItc: TaxHeadSetPaise;
  openingCashLedger: TaxHeadSetPaise;
  outwardLiability: TaxHeadSetPaise;
  rcmLiability: TaxHeadSetPaise;
  interestAndLateFee: TaxHeadSetPaise;
  allocation: CustomItcAllocationMatrix;
}

export type OffsetIssueCode =
  | 'SEC49A_IGST_NOT_EXHAUSTED'
  | 'RULE88A_CGST_SGST_CROSS_BLOCKED'
  | 'INSUFFICIENT_ITC_BALANCE'
  | 'OVER_ALLOCATED_LIABILITY'
  | 'RULE86B_1PCT_CASH_REQUIRED';

export interface OffsetValidationIssue {
  code: OffsetIssueCode;
  severity: 'ERROR' | 'WARNING';
  head: 'IGST' | 'CGST' | 'SGST' | 'CESS' | 'ALL';
  message: string;
}

export interface OffsetSimulatedHeadRow {
  head: 'IGST' | 'CGST' | 'SGST' | 'CESS' | 'TOTAL';
  outwardTaxPaise: number;
  rcmTaxPaise: number;
  interestLateFeePaise: number;
  totalLiabilityPaise: number;
  paidViaIgstItcPaise: number;
  paidViaCgstItcPaise: number;
  paidViaSgstItcPaise: number;
  paidViaCessItcPaise: number;
  totalItcOffsetPaise: number;
  outwardCashDischargePaise: number;
  paidInCashTotalPaise: number;
  existingCashLedgerUsedPaise: number;
  additionalChallanPmt06Paise: number;
  availableItcFromHeadPaise: number;
  utilizedItcFromHeadPaise: number;
  closingItcBalancePaise: number;
}

export interface Rule86bEvaluation {
  applicable: boolean;
  exempted: boolean;
  thresholdPaise: number;
  totalOutwardTaxPaise: number;
  maxAllowedItcPaise: number;
  actualOutwardItcUsedPaise: number;
  minMandatoryCashPaise: number;
  outwardCashPaidPaise: number;
  compliant: boolean;
}

export interface OffsetSimulatorResult {
  validForFiling: boolean;
  issues: OffsetValidationIssue[];
  rows: OffsetSimulatedHeadRow[];
  rule86bStatus: Rule86bEvaluation;
  totals: {
    totalLiabilityPaise: number;
    totalItcAvailablePaise: number;
    totalItcUsedPaise: number;
    totalCashPayablePaise: number;
    totalExistingCashUsedPaise: number;
    totalChallanPmt06Paise: number;
    totalClosingItcPaise: number;
    effectiveItcCoveragePct: number;
  };
}

export const RULE_86B_MONTHLY_TURNOVER_LIMIT_PAISE = 5_000_000 * 100; // ₹50,00,000

function clampNonNeg(val: number | undefined): number {
  return typeof val === 'number' && Number.isFinite(val) ? Math.max(0, Math.round(val)) : 0;
}

function emptyHeads(): TaxHeadSetPaise {
  return { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 };
}

export function generatePresetAllocation(params: {
  availableItc: TaxHeadSetPaise;
  outwardLiability: TaxHeadSetPaise;
  monthlyTaxableTurnoverPaise: number;
  rule86bExempted: boolean;
  strategy: Exclude<OffsetPresetStrategy, 'CUSTOM'>;
}): CustomItcAllocationMatrix {
  if (params.strategy === 'CASH_ONLY_TEST') {
    return {
      igstPaidViaIgstPaise: 0,
      igstPaidViaCgstPaise: 0,
      igstPaidViaSgstPaise: 0,
      cgstPaidViaIgstPaise: 0,
      cgstPaidViaCgstPaise: 0,
      sgstPaidViaIgstPaise: 0,
      sgstPaidViaSgstPaise: 0,
      cessPaidViaCessPaise: 0,
    };
  }

  let availIgst = clampNonNeg(params.availableItc.igstPaise);
  let availCgst = clampNonNeg(params.availableItc.cgstPaise);
  let availSgst = clampNonNeg(params.availableItc.sgstPaise);
  let availCess = clampNonNeg(params.availableItc.cessPaise);

  let remIgst = clampNonNeg(params.outwardLiability.igstPaise);
  let remCgst = clampNonNeg(params.outwardLiability.cgstPaise);
  let remSgst = clampNonNeg(params.outwardLiability.sgstPaise);
  let remCess = clampNonNeg(params.outwardLiability.cessPaise);

  // If Rule 86B applies, scale outward liabilities down to 99% cap (keeping 1% cash floor)
  // while strictly exhausting IGST ITC first if overall ITC exceeds 99% cap.
  const totalOutTax = remIgst + remCgst + remSgst + remCess;
  const rule86bApplies =
    params.strategy === 'RULE_86B_99_PCT_CAP' ||
    (clampNonNeg(params.monthlyTaxableTurnoverPaise) > RULE_86B_MONTHLY_TURNOVER_LIMIT_PAISE &&
      !params.rule86bExempted);

  let globalItcBudget = Number.MAX_SAFE_INTEGER;
  if (rule86bApplies && totalOutTax > 0) {
    // Max 99% of outward output tax via ITC
    globalItcBudget = Math.floor((totalOutTax * 99) / 100);
  }

  const takeBudget = (requested: number): number => {
    const allowed = Math.min(requested, globalItcBudget);
    globalItcBudget -= allowed;
    return allowed;
  };

  // Step 1: IGST ITC -> IGST liability first
  const igstPaidViaIgstPaise = takeBudget(Math.min(availIgst, remIgst));
  availIgst -= igstPaidViaIgstPaise;
  remIgst -= igstPaidViaIgstPaise;

  // Step 2: Remaining IGST ITC -> CGST / SGST in selected Rule 88A order
  let cgstPaidViaIgstPaise = 0;
  let sgstPaidViaIgstPaise = 0;

  if (params.strategy === 'RULE_88A_SGST_FIRST') {
    sgstPaidViaIgstPaise = takeBudget(Math.min(availIgst, remSgst));
    availIgst -= sgstPaidViaIgstPaise;
    remSgst -= sgstPaidViaIgstPaise;

    cgstPaidViaIgstPaise = takeBudget(Math.min(availIgst, remCgst));
    availIgst -= cgstPaidViaIgstPaise;
    remCgst -= cgstPaidViaIgstPaise;
  } else if (params.strategy === 'RULE_88A_BALANCED') {
    const half = Math.floor(availIgst / 2);
    const c1 = takeBudget(Math.min(half, remCgst));
    availIgst -= c1;
    remCgst -= c1;

    const s1 = takeBudget(Math.min(Math.min(availIgst, availIgst - c1 >= 0 ? availIgst : 0), remSgst));
    availIgst -= s1;
    remSgst -= s1;

    const cSpill = takeBudget(Math.min(availIgst, remCgst));
    availIgst -= cSpill;
    remCgst -= cSpill;

    const sSpill = takeBudget(Math.min(availIgst, remSgst));
    availIgst -= sSpill;
    remSgst -= sSpill;

    cgstPaidViaIgstPaise = c1 + cSpill;
    sgstPaidViaIgstPaise = s1 + sSpill;
  } else {
    // RULE_88A_CGST_FIRST or RULE_86B_99_PCT_CAP default
    cgstPaidViaIgstPaise = takeBudget(Math.min(availIgst, remCgst));
    availIgst -= cgstPaidViaIgstPaise;
    remCgst -= cgstPaidViaIgstPaise;

    sgstPaidViaIgstPaise = takeBudget(Math.min(availIgst, remSgst));
    availIgst -= sgstPaidViaIgstPaise;
    remSgst -= sgstPaidViaIgstPaise;
  }

  // Step 3: CGST ITC -> CGST then IGST
  const cgstPaidViaCgstPaise = takeBudget(Math.min(availCgst, remCgst));
  availCgst -= cgstPaidViaCgstPaise;
  remCgst -= cgstPaidViaCgstPaise;

  const igstPaidViaCgstPaise = takeBudget(Math.min(availCgst, remIgst));
  availCgst -= igstPaidViaCgstPaise;
  remIgst -= igstPaidViaCgstPaise;

  // Step 4: SGST ITC -> SGST then IGST
  const sgstPaidViaSgstPaise = takeBudget(Math.min(availSgst, remSgst));
  availSgst -= sgstPaidViaSgstPaise;
  remSgst -= sgstPaidViaSgstPaise;

  const igstPaidViaSgstPaise = takeBudget(Math.min(availSgst, remIgst));
  availSgst -= igstPaidViaSgstPaise;
  remIgst -= igstPaidViaSgstPaise;

  // Step 5: Cess ITC -> Cess only
  const cessPaidViaCessPaise = takeBudget(Math.min(availCess, remCess));

  return {
    igstPaidViaIgstPaise,
    igstPaidViaCgstPaise,
    igstPaidViaSgstPaise,
    cgstPaidViaIgstPaise,
    cgstPaidViaCgstPaise,
    sgstPaidViaIgstPaise,
    sgstPaidViaSgstPaise,
    cessPaidViaCessPaise,
  };
}

export function evaluateGstr3bOffsetSimulation(
  input: OffsetSimulatorInput,
): OffsetSimulatorResult {
  const issues: OffsetValidationIssue[] = [];

  const avail = {
    igstPaise: clampNonNeg(input.availableItc.igstPaise),
    cgstPaise: clampNonNeg(input.availableItc.cgstPaise),
    sgstPaise: clampNonNeg(input.availableItc.sgstPaise),
    cessPaise: clampNonNeg(input.availableItc.cessPaise),
  };

  const cashLedger = {
    igstPaise: clampNonNeg(input.openingCashLedger.igstPaise),
    cgstPaise: clampNonNeg(input.openingCashLedger.cgstPaise),
    sgstPaise: clampNonNeg(input.openingCashLedger.sgstPaise),
    cessPaise: clampNonNeg(input.openingCashLedger.cessPaise),
  };

  const out = {
    igstPaise: clampNonNeg(input.outwardLiability.igstPaise),
    cgstPaise: clampNonNeg(input.outwardLiability.cgstPaise),
    sgstPaise: clampNonNeg(input.outwardLiability.sgstPaise),
    cessPaise: clampNonNeg(input.outwardLiability.cessPaise),
  };

  const rcm = {
    igstPaise: clampNonNeg(input.rcmLiability.igstPaise),
    cgstPaise: clampNonNeg(input.rcmLiability.cgstPaise),
    sgstPaise: clampNonNeg(input.rcmLiability.sgstPaise),
    cessPaise: clampNonNeg(input.rcmLiability.cessPaise),
  };

  const intr = {
    igstPaise: clampNonNeg(input.interestAndLateFee.igstPaise),
    cgstPaise: clampNonNeg(input.interestAndLateFee.cgstPaise),
    sgstPaise: clampNonNeg(input.interestAndLateFee.sgstPaise),
    cessPaise: clampNonNeg(input.interestAndLateFee.cessPaise),
  };

  const alloc = input.allocation;
  const igstViaIgst = clampNonNeg(alloc.igstPaidViaIgstPaise);
  const igstViaCgst = clampNonNeg(alloc.igstPaidViaCgstPaise);
  const igstViaSgst = clampNonNeg(alloc.igstPaidViaSgstPaise);

  const cgstViaIgst = clampNonNeg(alloc.cgstPaidViaIgstPaise);
  const cgstViaCgst = clampNonNeg(alloc.cgstPaidViaCgstPaise);
  const cgstViaSgst = clampNonNeg(alloc.cgstPaidViaSgstPaise);

  const sgstViaIgst = clampNonNeg(alloc.sgstPaidViaIgstPaise);
  const sgstViaCgst = clampNonNeg(alloc.sgstPaidViaCgstPaise);
  const sgstViaSgst = clampNonNeg(alloc.sgstPaidViaSgstPaise);

  const cessViaCess = clampNonNeg(alloc.cessPaidViaCessPaise);

  // 1. Validate illegal CGST <-> SGST cross utilization
  if (cgstViaSgst > 0) {
    issues.push({
      code: 'RULE88A_CGST_SGST_CROSS_BLOCKED',
      severity: 'ERROR',
      head: 'CGST',
      message: `SGST ITC (₹${fromPaise(cgstViaSgst)}) cannot be utilized to pay CGST liability under Section 49(5)(d).`,
    });
  }
  if (sgstViaCgst > 0) {
    issues.push({
      code: 'RULE88A_CGST_SGST_CROSS_BLOCKED',
      severity: 'ERROR',
      head: 'SGST',
      message: `CGST ITC (₹${fromPaise(sgstViaCgst)}) cannot be utilized to pay SGST liability under Section 49(5)(c).`,
    });
  }

  // 2. Validate ITC pool consumption vs Available Credit Ledger
  const usedFromIgst = igstViaIgst + cgstViaIgst + sgstViaIgst;
  const usedFromCgst = igstViaCgst + cgstViaCgst + sgstViaCgst;
  const usedFromSgst = igstViaSgst + cgstViaSgst + sgstViaSgst;
  const usedFromCess = cessViaCess;

  if (usedFromIgst > avail.igstPaise) {
    issues.push({
      code: 'INSUFFICIENT_ITC_BALANCE',
      severity: 'ERROR',
      head: 'IGST',
      message: `IGST ITC utilized (₹${fromPaise(usedFromIgst)}) exceeds available IGST credit (₹${fromPaise(avail.igstPaise)}).`,
    });
  }
  if (usedFromCgst > avail.cgstPaise) {
    issues.push({
      code: 'INSUFFICIENT_ITC_BALANCE',
      severity: 'ERROR',
      head: 'CGST',
      message: `CGST ITC utilized (₹${fromPaise(usedFromCgst)}) exceeds available CGST credit (₹${fromPaise(avail.cgstPaise)}).`,
    });
  }
  if (usedFromSgst > avail.sgstPaise) {
    issues.push({
      code: 'INSUFFICIENT_ITC_BALANCE',
      severity: 'ERROR',
      head: 'SGST',
      message: `SGST ITC utilized (₹${fromPaise(usedFromSgst)}) exceeds available SGST credit (₹${fromPaise(avail.sgstPaise)}).`,
    });
  }
  if (usedFromCess > avail.cessPaise) {
    issues.push({
      code: 'INSUFFICIENT_ITC_BALANCE',
      severity: 'ERROR',
      head: 'CESS',
      message: `Cess ITC utilized (₹${fromPaise(usedFromCess)}) exceeds available Cess credit (₹${fromPaise(avail.cessPaise)}).`,
    });
  }

  // 3. Validate Over-Allocated Liability per head (cannot use ITC beyond outward liability)
  const igstItcOnOut = igstViaIgst + igstViaCgst + igstViaSgst;
  const cgstItcOnOut = cgstViaIgst + cgstViaCgst + cgstViaSgst;
  const sgstItcOnOut = sgstViaIgst + sgstViaCgst + sgstViaSgst;
  const cessItcOnOut = cessViaCess;

  if (igstItcOnOut > out.igstPaise) {
    issues.push({
      code: 'OVER_ALLOCATED_LIABILITY',
      severity: 'ERROR',
      head: 'IGST',
      message: `ITC allocated to IGST (₹${fromPaise(igstItcOnOut)}) exceeds IGST outward tax liability (₹${fromPaise(out.igstPaise)}). Note: RCM cannot be paid via ITC.`,
    });
  }
  if (cgstItcOnOut > out.cgstPaise) {
    issues.push({
      code: 'OVER_ALLOCATED_LIABILITY',
      severity: 'ERROR',
      head: 'CGST',
      message: `ITC allocated to CGST (₹${fromPaise(cgstItcOnOut)}) exceeds CGST outward tax liability (₹${fromPaise(out.cgstPaise)}). Note: RCM cannot be paid via ITC.`,
    });
  }
  if (sgstItcOnOut > out.sgstPaise) {
    issues.push({
      code: 'OVER_ALLOCATED_LIABILITY',
      severity: 'ERROR',
      head: 'SGST',
      message: `ITC allocated to SGST (₹${fromPaise(sgstItcOnOut)}) exceeds SGST outward tax liability (₹${fromPaise(out.sgstPaise)}). Note: RCM cannot be paid via ITC.`,
    });
  }
  if (cessItcOnOut > out.cessPaise) {
    issues.push({
      code: 'OVER_ALLOCATED_LIABILITY',
      severity: 'ERROR',
      head: 'CESS',
      message: `ITC allocated to Cess (₹${fromPaise(cessItcOnOut)}) exceeds Cess outward tax liability (₹${fromPaise(out.cessPaise)}).`,
    });
  }

  // 4. Section 49A & Rule 88A: IGST ITC MUST be fully exhausted before utilizing CGST or SGST ITC
  const closingIgst = Math.max(0, avail.igstPaise - usedFromIgst);
  const totalNonIgstItcUsed = usedFromCgst + usedFromSgst;
  const remainingTaxOffsettableByIgst =
    Math.max(0, out.igstPaise - igstItcOnOut) +
    Math.max(0, out.cgstPaise - cgstItcOnOut) +
    Math.max(0, out.sgstPaise - sgstItcOnOut);

  if (
    closingIgst > 0 &&
    totalNonIgstItcUsed > 0 &&
    (igstViaCgst > 0 || igstViaSgst > 0 || cgstViaCgst > 0 || sgstViaSgst > 0)
  ) {
    issues.push({
      code: 'SEC49A_IGST_NOT_EXHAUSTED',
      severity: 'ERROR',
      head: 'IGST',
      message: `Section 49A / Rule 88A violation: ₹${fromPaise(closingIgst)} IGST credit remains unutilized while ₹${fromPaise(totalNonIgstItcUsed)} of CGST/SGST credit is claimed. Exhaust IGST credit completely first.`,
    });
  } else if (closingIgst > 0 && remainingTaxOffsettableByIgst > 0 && totalNonIgstItcUsed > 0) {
    issues.push({
      code: 'SEC49A_IGST_NOT_EXHAUSTED',
      severity: 'ERROR',
      head: 'IGST',
      message: `Section 49A / Rule 88A violation: IGST ITC must be exhausted before utilizing CGST or SGST ITC.`,
    });
  }

  // 5. Compute Settlement Rows
  const buildHeadRow = (
    head: 'IGST' | 'CGST' | 'SGST' | 'CESS',
    outVal: number,
    rcmVal: number,
    intrVal: number,
    viaIgst: number,
    viaCgst: number,
    viaSgst: number,
    viaCess: number,
    availFromHead: number,
    usedFromHead: number,
    cashBal: number,
  ): OffsetSimulatedHeadRow => {
    const totalLiabilityPaise = outVal + rcmVal + intrVal;
    const totalItcOffsetPaise = viaIgst + viaCgst + viaSgst + viaCess;
    const outwardCashDischargePaise = Math.max(0, outVal - totalItcOffsetPaise);
    const paidInCashTotalPaise = outwardCashDischargePaise + rcmVal + intrVal;
    const existingCashLedgerUsedPaise = Math.min(paidInCashTotalPaise, cashBal);
    const additionalChallanPmt06Paise = Math.max(0, paidInCashTotalPaise - cashBal);
    const closingItcBalancePaise = Math.max(0, availFromHead - usedFromHead);

    return {
      head,
      outwardTaxPaise: outVal,
      rcmTaxPaise: rcmVal,
      interestLateFeePaise: intrVal,
      totalLiabilityPaise,
      paidViaIgstItcPaise: viaIgst,
      paidViaCgstItcPaise: viaCgst,
      paidViaSgstItcPaise: viaSgst,
      paidViaCessItcPaise: viaCess,
      totalItcOffsetPaise,
      outwardCashDischargePaise,
      paidInCashTotalPaise,
      existingCashLedgerUsedPaise,
      additionalChallanPmt06Paise,
      availableItcFromHeadPaise: availFromHead,
      utilizedItcFromHeadPaise: usedFromHead,
      closingItcBalancePaise,
    };
  };

  const rowIgst = buildHeadRow(
    'IGST',
    out.igstPaise,
    rcm.igstPaise,
    intr.igstPaise,
    igstViaIgst,
    igstViaCgst,
    igstViaSgst,
    0,
    avail.igstPaise,
    usedFromIgst,
    cashLedger.igstPaise,
  );
  const rowCgst = buildHeadRow(
    'CGST',
    out.cgstPaise,
    rcm.cgstPaise,
    intr.cgstPaise,
    cgstViaIgst,
    cgstViaCgst,
    cgstViaSgst,
    0,
    avail.cgstPaise,
    usedFromCgst,
    cashLedger.cgstPaise,
  );
  const rowSgst = buildHeadRow(
    'SGST',
    out.sgstPaise,
    rcm.sgstPaise,
    intr.sgstPaise,
    sgstViaIgst,
    sgstViaCgst,
    sgstViaSgst,
    0,
    avail.sgstPaise,
    usedFromSgst,
    cashLedger.sgstPaise,
  );
  const rowCess = buildHeadRow(
    'CESS',
    out.cessPaise,
    rcm.cessPaise,
    intr.cessPaise,
    0,
    0,
    0,
    cessViaCess,
    avail.cessPaise,
    usedFromCess,
    cashLedger.cessPaise,
  );

  const heads = [rowIgst, rowCgst, rowSgst, rowCess];
  const rowTotal: OffsetSimulatedHeadRow = {
    head: 'TOTAL',
    outwardTaxPaise: heads.reduce((s, r) => s + r.outwardTaxPaise, 0),
    rcmTaxPaise: heads.reduce((s, r) => s + r.rcmTaxPaise, 0),
    interestLateFeePaise: heads.reduce((s, r) => s + r.interestLateFeePaise, 0),
    totalLiabilityPaise: heads.reduce((s, r) => s + r.totalLiabilityPaise, 0),
    paidViaIgstItcPaise: heads.reduce((s, r) => s + r.paidViaIgstItcPaise, 0),
    paidViaCgstItcPaise: heads.reduce((s, r) => s + r.paidViaCgstItcPaise, 0),
    paidViaSgstItcPaise: heads.reduce((s, r) => s + r.paidViaSgstItcPaise, 0),
    paidViaCessItcPaise: heads.reduce((s, r) => s + r.paidViaCessItcPaise, 0),
    totalItcOffsetPaise: heads.reduce((s, r) => s + r.totalItcOffsetPaise, 0),
    outwardCashDischargePaise: heads.reduce((s, r) => s + r.outwardCashDischargePaise, 0),
    paidInCashTotalPaise: heads.reduce((s, r) => s + r.paidInCashTotalPaise, 0),
    existingCashLedgerUsedPaise: heads.reduce((s, r) => s + r.existingCashLedgerUsedPaise, 0),
    additionalChallanPmt06Paise: heads.reduce((s, r) => s + r.additionalChallanPmt06Paise, 0),
    availableItcFromHeadPaise: heads.reduce((s, r) => s + r.availableItcFromHeadPaise, 0),
    utilizedItcFromHeadPaise: heads.reduce((s, r) => s + r.utilizedItcFromHeadPaise, 0),
    closingItcBalancePaise: heads.reduce((s, r) => s + r.closingItcBalancePaise, 0),
  };

  // 6. Rule 86B check (Taxable supplies in month > ₹50,00,000 & not exempted)
  const turnoverPaise = clampNonNeg(input.monthlyTaxableTurnoverPaise);
  const rule86bApplicable =
    turnoverPaise > RULE_86B_MONTHLY_TURNOVER_LIMIT_PAISE &&
    !input.rule86bExempted &&
    rowTotal.outwardTaxPaise > 0;
  const maxAllowedItcPaise = rule86bApplicable
    ? Math.floor((rowTotal.outwardTaxPaise * 99) / 100)
    : rowTotal.outwardTaxPaise;
  const minMandatoryCashPaise = rule86bApplicable
    ? Math.max(0, rowTotal.outwardTaxPaise - maxAllowedItcPaise)
    : 0;
  const rule86bCompliant =
    !rule86bApplicable || rowTotal.totalItcOffsetPaise <= maxAllowedItcPaise;

  if (rule86bApplicable && !rule86bCompliant) {
    const excessItcPaise = rowTotal.totalItcOffsetPaise - maxAllowedItcPaise;
    issues.push({
      code: 'RULE86B_1PCT_CASH_REQUIRED',
      severity: 'ERROR',
      head: 'ALL',
      message: `Rule 86B restriction: Monthly taxable turnover exceeds ₹50,00,000. ITC utilization (₹${fromPaise(rowTotal.totalItcOffsetPaise)}) exceeds the 99% cap (₹${fromPaise(maxAllowedItcPaise)}) by ₹${fromPaise(excessItcPaise)}; discharge at least 1% (₹${fromPaise(minMandatoryCashPaise)}) in cash.`,
    });
  }

  const validForFiling = !issues.some((i) => i.severity === 'ERROR');
  const effectiveItcCoveragePct =
    rowTotal.totalLiabilityPaise > 0
      ? Math.round((rowTotal.totalItcOffsetPaise / rowTotal.totalLiabilityPaise) * 1000) / 10
      : 0;

  return {
    validForFiling,
    issues,
    rows: [...heads, rowTotal],
    rule86bStatus: {
      applicable: rule86bApplicable,
      exempted: input.rule86bExempted,
      thresholdPaise: RULE_86B_MONTHLY_TURNOVER_LIMIT_PAISE,
      totalOutwardTaxPaise: rowTotal.outwardTaxPaise,
      maxAllowedItcPaise,
      actualOutwardItcUsedPaise: rowTotal.totalItcOffsetPaise,
      minMandatoryCashPaise,
      outwardCashPaidPaise: rowTotal.outwardCashDischargePaise,
      compliant: rule86bCompliant,
    },
    totals: {
      totalLiabilityPaise: rowTotal.totalLiabilityPaise,
      totalItcAvailablePaise: rowTotal.availableItcFromHeadPaise,
      totalItcUsedPaise: rowTotal.totalItcOffsetPaise,
      totalCashPayablePaise: rowTotal.paidInCashTotalPaise,
      totalExistingCashUsedPaise: rowTotal.existingCashLedgerUsedPaise,
      totalChallanPmt06Paise: rowTotal.additionalChallanPmt06Paise,
      totalClosingItcPaise: rowTotal.closingItcBalancePaise,
      effectiveItcCoveragePct,
    },
  };
}

export function extractOffsetSimulatorInputFromGstr3b(
  summary: Gstr3bSummaryResult | null,
): Omit<OffsetSimulatorInput, 'allocation'> {
  if (!summary) {
    return {
      gstin: '',
      fp: '',
      monthlyTaxableTurnoverPaise: 0,
      rule86bExempted: false,
      availableItc: emptyHeads(),
      openingCashLedger: emptyHeads(),
      outwardLiability: emptyHeads(),
      rcmLiability: emptyHeads(),
      interestAndLateFee: emptyHeads(),
    };
  }

  const outTaxable = summary.table31.outwardTaxable;
  const outZero = summary.table31.outwardZeroRated;
  const rcm = summary.table31.inwardRcm;
  const itc = summary.table4.netEligibleItc;

  return {
    gstin: summary.gstin,
    fp: summary.fp,
    monthlyTaxableTurnoverPaise: Math.max(0, outTaxable.txvalPaise + outZero.txvalPaise),
    rule86bExempted: false,
    availableItc: {
      igstPaise: Math.max(0, itc.igstPaise),
      cgstPaise: Math.max(0, itc.cgstPaise),
      sgstPaise: Math.max(0, itc.sgstPaise),
      cessPaise: Math.max(0, itc.cessPaise),
    },
    openingCashLedger: emptyHeads(),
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
    interestAndLateFee: emptyHeads(),
  };
}

function toRupeesNum(paise: number): number {
  return Number(fromPaise(paise));
}

export function buildSimulatedTable6ExportJson(
  input: OffsetSimulatorInput,
  result: OffsetSimulatorResult,
): Record<string, unknown> {
  const igstRow = result.rows.find((r) => r.head === 'IGST')!;
  const cgstRow = result.rows.find((r) => r.head === 'CGST')!;
  const sgstRow = result.rows.find((r) => r.head === 'SGST')!;
  const cessRow = result.rows.find((r) => r.head === 'CESS')!;

  return {
    gstin: input.gstin,
    ret_period: input.fp,
    validForFiling: result.validForFiling,
    rule86bCompliant: result.rule86bStatus.compliant,
    tx_pmt_simulation: {
      pdcash: [
        {
          ipd: toRupeesNum(igstRow.paidInCashTotalPaise),
          cpd: toRupeesNum(cgstRow.paidInCashTotalPaise),
          spd: toRupeesNum(sgstRow.paidInCashTotalPaise),
          cspd: toRupeesNum(cessRow.paidInCashTotalPaise),
        },
      ],
      pmt06_challan_required: {
        igst: toRupeesNum(igstRow.additionalChallanPmt06Paise),
        cgst: toRupeesNum(cgstRow.additionalChallanPmt06Paise),
        sgst: toRupeesNum(sgstRow.additionalChallanPmt06Paise),
        cess: toRupeesNum(cessRow.additionalChallanPmt06Paise),
      },
      pditc: {
        i_pdi: toRupeesNum(igstRow.paidViaIgstItcPaise),
        i_pdc: toRupeesNum(igstRow.paidViaCgstItcPaise),
        i_pds: toRupeesNum(igstRow.paidViaSgstItcPaise),
        c_pdi: toRupeesNum(cgstRow.paidViaIgstItcPaise),
        c_pdc: toRupeesNum(cgstRow.paidViaCgstItcPaise),
        s_pdi: toRupeesNum(sgstRow.paidViaIgstItcPaise),
        s_pds: toRupeesNum(sgstRow.paidViaSgstItcPaise),
        cs_pdcs: toRupeesNum(cessRow.paidViaCessItcPaise),
      },
      closing_itc: {
        igst: toRupeesNum(igstRow.closingItcBalancePaise),
        cgst: toRupeesNum(cgstRow.closingItcBalancePaise),
        sgst: toRupeesNum(sgstRow.closingItcBalancePaise),
        cess: toRupeesNum(cessRow.closingItcBalancePaise),
      },
    },
  };
}

export function parseOffsetRupeePaise(raw: string | number): number {
  if (typeof raw === 'number') return Math.max(0, Math.round(raw * 100));
  const cleaned = String(raw).replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return 0;
  try {
    return Math.max(0, toPaise(cleaned));
  } catch {
    return 0;
  }
}
