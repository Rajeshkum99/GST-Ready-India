/**
 * Pure TypeScript GSTR-10 Final Return & Closing Stock Statement Engine.
 * Compliant with Section 45, Section 29(5), Section 47, and Rule 44 of CGST Rules, 2017.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * All monetary arithmetic executes strictly in integer paise.
 */

import { fromPaise, toPaise } from './paise.ts';

export type Gstr10CancellationReason =
  | 'DISCONTINUANCE_BUSINESS'
  | 'TRANSFER_MERGER_DEMERGER'
  | 'TURNOVER_BELOW_THRESHOLD'
  | 'CONSTITUTION_CHANGE'
  | 'SUO_MOTO_DEPARTMENT_ORDER'
  | 'VOLUNTARY_SURRENDER';

export type Gstr10StockCategory =
  | 'INPUTS_RAW_MATERIAL'
  | 'SEMI_FINISHED_WIP'
  | 'FINISHED_GOODS'
  | 'CAPITAL_GOODS';

export type Gstr10TableSection = '8A_INPUTS_WITH_INV' | '8B_CAPITAL_GOODS' | '8C_WITHOUT_INV';

export interface Gstr10CancellationDetails {
  gstin: string;
  legalName: string;
  effectiveCancellationDateIso: string; // YYYY-MM-DD
  cancellationOrderDateIso: string; // YYYY-MM-DD
  cancellationOrderNo: string;
  reason: Gstr10CancellationReason;
  proposedFilingDateIso: string; // YYYY-MM-DD
  addressForCorrespondence: string;
  caName?: string;
  caMembershipNo?: string;
  caCertificateDateIso?: string;
  caUdin?: string;
}

export interface Gstr10StockItem {
  id: string;
  section: Gstr10TableSection;
  category: Gstr10StockCategory;
  description: string;
  hsn: string;
  uqc: string;
  qty: number;
  supplierGstin?: string | null;
  invoiceNo?: string;
  invoiceDateIso?: string;
  taxRatePct: number;
  isInterState: boolean;
  // Original purchase / credit details (for 8A & 8B)
  originalTaxablePaise: number;
  originalIgstPaise: number;
  originalCgstPaise: number;
  originalSgstPaise: number;
  originalCessPaise: number;
  // Fair market / transaction value on day prior to cancellation
  marketValuePaise: number;
}

export interface Gstr10CreditBalancePaise {
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
}

export interface Gstr10EvaluatedStockRow {
  item: Gstr10StockItem;
  elapsedMonths: number;
  remainingUsefulMonths: number; // Out of 60 months for 8B capital goods
  itcReversalBasisPaise: {
    igstPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    cessPaise: number;
    totalPaise: number;
  };
  marketTaxBasisPaise: {
    igstPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    cessPaise: number;
    totalPaise: number;
  };
  payablePaise: {
    igstPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    cessPaise: number;
    totalPaise: number;
  };
  governingRule: 'ITC_HIGHER' | 'MARKET_VAL_HIGHER' | 'NO_INV_MARKET_PRICE';
}

export interface Gstr10SummaryResult {
  gstin: string;
  statutoryDueDateIso: string;
  stockSnapshotDateIso: string; // Day immediately preceding effective cancellation date
  delayDays: number;
  isOverdue: boolean;
  lateFee: {
    cgstPaise: number;
    sgstPaise: number;
    totalPaise: number;
    capped: boolean;
  };
  table8Totals: {
    sec8aCount: number;
    sec8aPayablePaise: number;
    sec8bCount: number;
    sec8bPayablePaise: number;
    sec8cCount: number;
    sec8cPayablePaise: number;
    totalTaxPayablePaise: Gstr10CreditBalancePaise & { totalPaise: number };
  };
  offset: {
    paidViaIgstItcPaise: number;
    paidViaCgstItcPaise: number;
    paidViaSgstItcPaise: number;
    paidViaCessItcPaise: number;
    totalItcUtilizedPaise: number;
    netTaxCashPayablePaise: number;
    totalCashIncludingLateFeePaise: number;
    lapsedClosingItcPaise: Gstr10CreditBalancePaise & { totalPaise: number };
  };
  requiresCaCertificate: boolean;
  caCertificateComplete: boolean;
  validationIssues: string[];
  rows: Gstr10EvaluatedStockRow[];
}

export const GSTR10_LATE_FEE_PER_DAY_HEAD_PAISE = 100 * 100; // ₹100/day CGST + ₹100/day SGST
export const GSTR10_LATE_FEE_MAX_HEAD_PAISE = 5_000 * 100; // ₹5,000 CGST + ₹5,000 SGST = ₹10,000 cap

function parseIsoUtc(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function addMonthsIso(baseIso: string, months: number): string {
  const d = parseIsoUtc(baseIso);
  if (!d) return baseIso;
  const targetMonth = d.getUTCMonth() + months;
  const year = d.getUTCFullYear() + Math.floor(targetMonth / 12);
  const month = ((targetMonth % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(d.getUTCDate(), lastDayOfTargetMonth);
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

export function subtractOneDayIso(baseIso: string): string {
  const d = parseIsoUtc(baseIso);
  if (!d) return baseIso;
  return new Date(d.getTime() - 86_400_000).toISOString().slice(0, 10);
}

export function diffDaysIso(laterIso: string, earlierIso: string): number {
  const a = parseIsoUtc(laterIso);
  const b = parseIsoUtc(earlierIso);
  if (!a || !b) return 0;
  return Math.round((a.getTime() - b.getTime()) / 86_400_000);
}

export function computeFullMonthsElapsed(fromIso: string, toIso: string): number {
  const start = parseIsoUtc(fromIso);
  const end = parseIsoUtc(toIso);
  if (!start || !end || end < start) return 0;
  let months =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (end.getUTCMonth() - start.getUTCMonth());
  if (end.getUTCDate() < start.getUTCDate()) {
    months -= 1;
  }
  return Math.max(0, months);
}

export function computeGstr10DueDateIso(
  effectiveCancellationDateIso: string,
  cancellationOrderDateIso: string,
): string {
  const laterDate =
    cancellationOrderDateIso > effectiveCancellationDateIso
      ? cancellationOrderDateIso
      : effectiveCancellationDateIso;
  return addMonthsIso(laterDate, 3);
}

function clampNonNeg(n: number | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

export function evaluateGstr10FinalReturn(params: {
  details: Gstr10CancellationDetails;
  stockItems: ReadonlyArray<Gstr10StockItem>;
  closingEclBalance: Gstr10CreditBalancePaise;
}): Gstr10SummaryResult {
  const { details, stockItems, closingEclBalance } = params;
  const validationIssues: string[] = [];

  if (!details.cancellationOrderNo.trim()) {
    validationIssues.push('Cancellation Order Reference Number (FORM GST REG-19) is required.');
  }
  if (!details.addressForCorrespondence.trim()) {
    validationIssues.push('Address for future correspondence is mandatory in FORM GSTR-10.');
  }

  const statutoryDueDateIso = computeGstr10DueDateIso(
    details.effectiveCancellationDateIso,
    details.cancellationOrderDateIso,
  );
  const stockSnapshotDateIso = subtractOneDayIso(details.effectiveCancellationDateIso);
  const delayDays = Math.max(
    0,
    diffDaysIso(details.proposedFilingDateIso, statutoryDueDateIso),
  );
  const isOverdue = delayDays > 0;

  const rawFeeHead = delayDays * GSTR10_LATE_FEE_PER_DAY_HEAD_PAISE;
  const cappedFeeHead = Math.min(rawFeeHead, GSTR10_LATE_FEE_MAX_HEAD_PAISE);
  const lateFee = {
    cgstPaise: cappedFeeHead,
    sgstPaise: cappedFeeHead,
    totalPaise: cappedFeeHead * 2,
    capped: rawFeeHead > GSTR10_LATE_FEE_MAX_HEAD_PAISE,
  };

  let sec8aCount = 0;
  let sec8aPayablePaise = 0;
  let sec8bCount = 0;
  let sec8bPayablePaise = 0;
  let sec8cCount = 0;
  let sec8cPayablePaise = 0;

  let totalTaxIgst = 0;
  let totalTaxCgst = 0;
  let totalTaxSgst = 0;
  let totalTaxCess = 0;

  const rows: Gstr10EvaluatedStockRow[] = stockItems.map((item) => {
    const rate = Number.isFinite(item.taxRatePct) && item.taxRatePct >= 0 ? item.taxRatePct : 18;
    const marketVal = clampNonNeg(item.marketValuePaise);
    const totalMarketTax = Math.round((marketVal * rate) / 100);
    const marketIgst = item.isInterState ? totalMarketTax : 0;
    const marketCgst = item.isInterState ? 0 : Math.floor(totalMarketTax / 2);
    const marketSgst = item.isInterState ? 0 : totalMarketTax - marketCgst;

    const origIgst = clampNonNeg(item.originalIgstPaise);
    const origCgst = clampNonNeg(item.originalCgstPaise);
    const origSgst = clampNonNeg(item.originalSgstPaise);
    const origCess = clampNonNeg(item.originalCessPaise);

    let elapsedMonths = 0;
    let remainingUsefulMonths = 0;
    let itcIgst = origIgst;
    let itcCgst = origCgst;
    let itcSgst = origSgst;
    let itcCess = origCess;

    if (item.section === '8B_CAPITAL_GOODS') {
      elapsedMonths = item.invoiceDateIso
        ? computeFullMonthsElapsed(item.invoiceDateIso, stockSnapshotDateIso)
        : 0;
      remainingUsefulMonths = Math.max(0, 60 - elapsedMonths);
      // Rule 44(1)(b): Pro-rata ITC for remaining useful life out of 5 years (60 months)
      itcIgst = Math.round((origIgst * remainingUsefulMonths) / 60);
      itcCgst = Math.round((origCgst * remainingUsefulMonths) / 60);
      itcSgst = Math.round((origSgst * remainingUsefulMonths) / 60);
      itcCess = Math.round((origCess * remainingUsefulMonths) / 60);
    } else if (item.section === '8C_WITHOUT_INV') {
      itcIgst = 0;
      itcCgst = 0;
      itcSgst = 0;
      itcCess = 0;
    }

    const itcTotal = itcIgst + itcCgst + itcSgst + itcCess;
    const marketTotal = marketIgst + marketCgst + marketSgst;

    let governingRule: Gstr10EvaluatedStockRow['governingRule'];
    let payIgst = 0;
    let payCgst = 0;
    let paySgst = 0;
    let payCess = 0;

    if (item.section === '8C_WITHOUT_INV') {
      governingRule = 'NO_INV_MARKET_PRICE';
      payIgst = marketIgst;
      payCgst = marketCgst;
      paySgst = marketSgst;
      payCess = 0;
    } else if (itcTotal >= marketTotal) {
      governingRule = 'ITC_HIGHER';
      payIgst = itcIgst;
      payCgst = itcCgst;
      paySgst = itcSgst;
      payCess = itcCess;
    } else {
      governingRule = 'MARKET_VAL_HIGHER';
      payIgst = marketIgst;
      payCgst = marketCgst;
      paySgst = marketSgst;
      payCess = itcCess;
    }

    const payTotal = payIgst + payCgst + paySgst + payCess;

    if (item.section === '8A_INPUTS_WITH_INV') {
      sec8aCount += 1;
      sec8aPayablePaise += payTotal;
    } else if (item.section === '8B_CAPITAL_GOODS') {
      sec8bCount += 1;
      sec8bPayablePaise += payTotal;
    } else {
      sec8cCount += 1;
      sec8cPayablePaise += payTotal;
    }

    totalTaxIgst += payIgst;
    totalTaxCgst += payCgst;
    totalTaxSgst += paySgst;
    totalTaxCess += payCess;

    return {
      item,
      elapsedMonths,
      remainingUsefulMonths,
      itcReversalBasisPaise: {
        igstPaise: itcIgst,
        cgstPaise: itcCgst,
        sgstPaise: itcSgst,
        cessPaise: itcCess,
        totalPaise: itcTotal,
      },
      marketTaxBasisPaise: {
        igstPaise: marketIgst,
        cgstPaise: marketCgst,
        sgstPaise: marketSgst,
        cessPaise: 0,
        totalPaise: marketTotal,
      },
      payablePaise: {
        igstPaise: payIgst,
        cgstPaise: payCgst,
        sgstPaise: paySgst,
        cessPaise: payCess,
        totalPaise: payTotal,
      },
      governingRule,
    };
  });

  const requiresCaCertificate = sec8cCount > 0;
  const caCertificateComplete =
    !requiresCaCertificate ||
    Boolean(
      details.caName?.trim() &&
        details.caMembershipNo?.trim() &&
        details.caCertificateDateIso?.trim(),
    );

  if (requiresCaCertificate && !caCertificateComplete) {
    validationIssues.push(
      'Table 8C (Inputs without invoices) requires Practicing CA/CMA Name, Membership Number, and Certificate Date under Rule 44(5).',
    );
  }

  // Rule 88A / Sec 49(5) Offset against Electronic Credit Ledger closing balance
  let availIgst = clampNonNeg(closingEclBalance.igstPaise);
  let availCgst = clampNonNeg(closingEclBalance.cgstPaise);
  let availSgst = clampNonNeg(closingEclBalance.sgstPaise);
  let availCess = clampNonNeg(closingEclBalance.cessPaise);

  let remIgst = totalTaxIgst;
  let remCgst = totalTaxCgst;
  let remSgst = totalTaxSgst;
  let remCess = totalTaxCess;

  // IGST ITC -> IGST, CGST, SGST
  const iViaI = Math.min(availIgst, remIgst);
  availIgst -= iViaI;
  remIgst -= iViaI;

  const cViaI = Math.min(availIgst, remCgst);
  availIgst -= cViaI;
  remCgst -= cViaI;

  const sViaI = Math.min(availIgst, remSgst);
  availIgst -= sViaI;
  remSgst -= sViaI;

  // CGST ITC -> CGST, IGST
  const cViaC = Math.min(availCgst, remCgst);
  availCgst -= cViaC;
  remCgst -= cViaC;

  const iViaC = Math.min(availCgst, remIgst);
  availCgst -= iViaC;
  remIgst -= iViaC;

  // SGST ITC -> SGST, IGST
  const sViaS = Math.min(availSgst, remSgst);
  availSgst -= sViaS;
  remSgst -= sViaS;

  const iViaS = Math.min(availSgst, remIgst);
  availSgst -= iViaS;
  remIgst -= iViaS;

  // Cess ITC -> Cess
  const csViaCs = Math.min(availCess, remCess);
  availCess -= csViaCs;
  remCess -= csViaCs;

  const paidViaIgstItcPaise = iViaI + cViaI + sViaI;
  const paidViaCgstItcPaise = cViaC + iViaC;
  const paidViaSgstItcPaise = sViaS + iViaS;
  const paidViaCessItcPaise = csViaCs;
  const totalItcUtilizedPaise =
    paidViaIgstItcPaise + paidViaCgstItcPaise + paidViaSgstItcPaise + paidViaCessItcPaise;

  const netTaxCashPayablePaise = remIgst + remCgst + remSgst + remCess;
  const totalCashIncludingLateFeePaise = netTaxCashPayablePaise + lateFee.totalPaise;

  return {
    gstin: details.gstin,
    statutoryDueDateIso,
    stockSnapshotDateIso,
    delayDays,
    isOverdue,
    lateFee,
    table8Totals: {
      sec8aCount,
      sec8aPayablePaise,
      sec8bCount,
      sec8bPayablePaise,
      sec8cCount,
      sec8cPayablePaise,
      totalTaxPayablePaise: {
        igstPaise: totalTaxIgst,
        cgstPaise: totalTaxCgst,
        sgstPaise: totalTaxSgst,
        cessPaise: totalTaxCess,
        totalPaise: totalTaxIgst + totalTaxCgst + totalTaxSgst + totalTaxCess,
      },
    },
    offset: {
      paidViaIgstItcPaise,
      paidViaCgstItcPaise,
      paidViaSgstItcPaise,
      paidViaCessItcPaise,
      totalItcUtilizedPaise,
      netTaxCashPayablePaise,
      totalCashIncludingLateFeePaise,
      lapsedClosingItcPaise: {
        igstPaise: availIgst,
        cgstPaise: availCgst,
        sgstPaise: availSgst,
        cessPaise: availCess,
        totalPaise: availIgst + availCgst + availSgst + availCess,
      },
    },
    requiresCaCertificate,
    caCertificateComplete,
    validationIssues,
    rows,
  };
}

function toRupeesNum(paise: number): number {
  return Number(fromPaise(paise));
}

export function buildGstr10OfflineJson(
  details: Gstr10CancellationDetails,
  summary: Gstr10SummaryResult,
): Record<string, unknown> {
  const mapRow = (row: Gstr10EvaluatedStockRow) => ({
    desc: row.item.description,
    hsn: row.item.hsn,
    uqc: row.item.uqc,
    qty: row.item.qty,
    inv_num: row.item.invoiceNo || undefined,
    inv_dt: row.item.invoiceDateIso || undefined,
    sup_gstin: row.item.supplierGstin || undefined,
    val: toRupeesNum(row.item.marketValuePaise),
    rt: row.item.taxRatePct,
    iamt: toRupeesNum(row.payablePaise.igstPaise),
    camt: toRupeesNum(row.payablePaise.cgstPaise),
    samt: toRupeesNum(row.payablePaise.sgstPaise),
    csamt: toRupeesNum(row.payablePaise.cessPaise),
    rule_basis: row.governingRule,
  });

  return {
    form: 'GSTR-10',
    gstin: details.gstin,
    legal_name: details.legalName,
    eff_cx_dt: details.effectiveCancellationDateIso,
    cx_ord_no: details.cancellationOrderNo,
    cx_ord_dt: details.cancellationOrderDateIso,
    cx_reason: details.reason,
    due_dt: summary.statutoryDueDateIso,
    filing_dt: details.proposedFilingDateIso,
    correspondence_addr: details.addressForCorrespondence,
    ca_cert: summary.requiresCaCertificate
      ? {
          name: details.caName || '',
          membership_no: details.caMembershipNo || '',
          cert_dt: details.caCertificateDateIso || '',
          udin: details.caUdin || '',
        }
      : undefined,
    sec_8a: summary.rows.filter((r) => r.item.section === '8A_INPUTS_WITH_INV').map(mapRow),
    sec_8b: summary.rows.filter((r) => r.item.section === '8B_CAPITAL_GOODS').map(mapRow),
    sec_8c: summary.rows.filter((r) => r.item.section === '8C_WITHOUT_INV').map(mapRow),
    tax_pmt: {
      total_tax_payable: {
        igst: toRupeesNum(summary.table8Totals.totalTaxPayablePaise.igstPaise),
        cgst: toRupeesNum(summary.table8Totals.totalTaxPayablePaise.cgstPaise),
        sgst: toRupeesNum(summary.table8Totals.totalTaxPayablePaise.sgstPaise),
        cess: toRupeesNum(summary.table8Totals.totalTaxPayablePaise.cessPaise),
      },
      itc_utilized: {
        igst: toRupeesNum(summary.offset.paidViaIgstItcPaise),
        cgst: toRupeesNum(summary.offset.paidViaCgstItcPaise),
        sgst: toRupeesNum(summary.offset.paidViaSgstItcPaise),
        cess: toRupeesNum(summary.offset.paidViaCessItcPaise),
      },
      net_cash_tax: toRupeesNum(summary.offset.netTaxCashPayablePaise),
      late_fee_sec47: {
        cgst: toRupeesNum(summary.lateFee.cgstPaise),
        sgst: toRupeesNum(summary.lateFee.sgstPaise),
        total: toRupeesNum(summary.lateFee.totalPaise),
      },
      total_cash_challan: toRupeesNum(summary.offset.totalCashIncludingLateFeePaise),
      lapsed_itc: {
        igst: toRupeesNum(summary.offset.lapsedClosingItcPaise.igstPaise),
        cgst: toRupeesNum(summary.offset.lapsedClosingItcPaise.cgstPaise),
        sgst: toRupeesNum(summary.offset.lapsedClosingItcPaise.sgstPaise),
        cess: toRupeesNum(summary.offset.lapsedClosingItcPaise.cessPaise),
      },
    },
  };
}

export function parseGstr10RupeesPaise(raw: string | number): number {
  if (typeof raw === 'number') return Math.max(0, Math.round(raw * 100));
  const cleaned = String(raw).replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return 0;
  try {
    return Math.max(0, toPaise(cleaned));
  } catch {
    return 0;
  }
}
