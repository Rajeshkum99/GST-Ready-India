/**
 * Pure TypeScript GSTR-4 Annual Return & Quarterly CMP-08 Composition Scheme Engine.
 * Compliant with Section 10 of CGST Act, Rule 7, and Rule 62 of CGST Rules.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * All money arithmetic executes strictly in integer paise.
 */

import { fromPaise, toPaise } from './paise.ts';
import type { IndianQuarter } from './periodCalendar.ts';

export type CompositionCategory =
  | 'TRADER' // Sec 10(1): 1% (0.5% CGST + 0.5% SGST) on Taxable Turnover only
  | 'MANUFACTURER' // Sec 10(1): 1% (0.5% CGST + 0.5% SGST) on Total Turnover (taxable + exempt)
  | 'RESTAURANT' // Sec 10(1): 5% (2.5% CGST + 2.5% SGST) on Total Turnover
  | 'SERVICE_10_2A'; // Sec 10(2A): 6% (3% CGST + 3% SGST) on Total Turnover (₹50L cap)

// Statutory Turnover Thresholds (in paise: 1 Rupee = 100 paise)
export const THRESHOLD_GENERAL_GOODS_PAISE = 1_500_000_000; // ₹1,50,00,000 (₹1.50 Crore)
export const THRESHOLD_SPECIAL_STATES_PAISE = 750_000_000; // ₹75,00,000 (₹75 Lakh)
export const THRESHOLD_SERVICE_10_2A_PAISE = 500_000_000; // ₹50,00,000 (₹50 Lakh)
export const MARGINAL_SERVICE_FLOOR_PAISE = 50_000_000; // ₹5,00,000 (₹5 Lakh)

// Special Category States with ₹75 Lakh threshold under Notification 14/2019-CT
export const SPECIAL_CATEGORY_75L_STATE_CODES = new Set<string>([
  '05', // Uttarakhand
  '11', // Sikkim
  '12', // Arunachal Pradesh
  '13', // Nagaland
  '14', // Manipur
  '15', // Mizoram
  '16', // Tripura
  '17', // Meghalaya
]);

export interface CompositionTaxRateInfo {
  category: CompositionCategory;
  label: string;
  totalRatePct: number;
  cgstRatePct: number;
  sgstRatePct: number;
  taxBaseRule: 'TAXABLE_ONLY' | 'TOTAL_TURNOVER';
}

export function getCompositionRateInfo(category: CompositionCategory): CompositionTaxRateInfo {
  switch (category) {
    case 'TRADER':
      return {
        category,
        label: 'Trader (Goods · Sec 10(1))',
        totalRatePct: 1,
        cgstRatePct: 0.5,
        sgstRatePct: 0.5,
        taxBaseRule: 'TAXABLE_ONLY',
      };
    case 'MANUFACTURER':
      return {
        category,
        label: 'Manufacturer (Goods · Sec 10(1))',
        totalRatePct: 1,
        cgstRatePct: 0.5,
        sgstRatePct: 0.5,
        taxBaseRule: 'TOTAL_TURNOVER',
      };
    case 'RESTAURANT':
      return {
        category,
        label: 'Restaurant Service (Non-Alcohol · Sec 10(1))',
        totalRatePct: 5,
        cgstRatePct: 2.5,
        sgstRatePct: 2.5,
        taxBaseRule: 'TOTAL_TURNOVER',
      };
    case 'SERVICE_10_2A':
      return {
        category,
        label: 'Service / Mixed Supplier (Sec 10(2A))',
        totalRatePct: 6,
        cgstRatePct: 3,
        sgstRatePct: 3,
        taxBaseRule: 'TOTAL_TURNOVER',
      };
  }
}

export interface Gstr4InputInvoice {
  id: string;
  direction: 'OUTWARD' | 'INWARD';
  docType: string;
  supplierGstin: string;
  recipientGstin: string | null;
  inum: string;
  idt: string; // YYYY-MM-DD
  pos: string;
  rchrg: 'Y' | 'N';
  val: number | string;
  lines: Array<{
    rate: number | string;
    txval: number | string;
    iamt: number | string;
    camt: number | string;
    samt: number | string;
    csamt: number | string;
  }>;
}

export interface QuarterlyCmp08InputOverride {
  quarter: IndianQuarter;
  additionalTaxableOutwardPaise?: number;
  additionalExemptOutwardPaise?: number;
  cmp08PaidCgstPaise?: number;
  cmp08PaidSgstPaise?: number;
  cmp08PaidIgstPaise?: number;
  cmp08PaidCessPaise?: number;
  cmp08PaidInterestPaise?: number;
  paymentDateIso?: string;
  arn?: string;
}

export interface Gstr4EngineInput {
  gstin: string;
  stateCode: string;
  fy: string; // e.g. '2026-27'
  category: CompositionCategory;
  precedingFyAggregateTurnoverPaise: number;
  currentFyServiceSupplyPaise?: number;
  invoices: ReadonlyArray<Gstr4InputInvoice>;
  quarterlyOverrides?: ReadonlyArray<QuarterlyCmp08InputOverride>;
  gstr4FilingDateIso?: string;
}

export interface ThresholdCheckItem {
  code: string;
  label: string;
  passed: boolean;
  severity: 'OK' | 'WARN' | 'BREACH';
  detail: string;
}

export interface TurnoverThresholdVerification {
  stateCode: string;
  isSpecialCategoryState: boolean;
  applicableThresholdPaise: number;
  applicableThresholdLabel: string;
  precedingFyTurnoverPaise: number;
  currentFyAggregateTurnoverPaise: number;
  utilizationPct: number;
  remainingHeadroomPaise: number;
  marginalServiceAllowancePaise: number;
  currentFyServiceSupplyPaise: number;
  eligibleToContinue: boolean;
  mustSwitchToRegular: boolean;
  checks: ThresholdCheckItem[];
}

export interface Cmp08QuarterSummary {
  quarter: IndianQuarter;
  label: string;
  dueDateIso: string;
  paymentDateIso: string | null;
  daysDelayed: number;
  arn: string | null;
  status: 'PAID' | 'DUE' | 'OVERDUE' | 'NIL_READY';
  outwardTaxablePaise: number;
  outwardExemptPaise: number;
  outwardCompositionBasePaise: number;
  compositionCgstPaise: number;
  compositionSgstPaise: number;
  compositionTotalPaise: number;
  rcmTaxablePaise: number;
  rcmIgstPaise: number;
  rcmCgstPaise: number;
  rcmSgstPaise: number;
  rcmCessPaise: number;
  rcmTotalPaise: number;
  interestSec50Paise: number;
  totalLiabilityPaise: number;
  cmp08PaidTotalPaise: number;
  balancePayablePaise: number;
}

export interface Gstr4Table4RcmRow {
  category: '4A_REG_INTRA' | '4A_REG_INTER' | '4B_UNREG' | '4C_IMPORT_SVC';
  label: string;
  docCount: number;
  taxablePaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
}

export interface Gstr4SummaryResult {
  gstin: string;
  fy: string;
  category: CompositionCategory;
  rateInfo: CompositionTaxRateInfo;
  gstr4DueDateIso: string;
  gstr4LateFeePaise: number;
  thresholdVerification: TurnoverThresholdVerification;
  quarters: Cmp08QuarterSummary[];
  table4Rcm: Gstr4Table4RcmRow[];
  table5Cmp08Summary: {
    outwardTaxablePaise: number;
    outwardExemptPaise: number;
    inwardRcmTaxablePaise: number;
    totalTaxPaidViaCmp08Paise: number;
    interestPaidPaise: number;
  };
  table6AnnualTax: {
    compositionBasePaise: number;
    compositionCgstPaise: number;
    compositionSgstPaise: number;
    rcmIgstPaise: number;
    rcmCgstPaise: number;
    rcmSgstPaise: number;
    rcmCessPaise: number;
    totalAnnualTaxLiabilityPaise: number;
  };
  annualDifferential: {
    differentialTaxPayablePaise: number; // positive = pay extra in GSTR-4; 0 = fully paid
    excessTaxPaidPaise: number; // positive if CMP-08 paid > annual liability
    interestPayablePaise: number;
    lateFeePayablePaise: number;
    netCashPayableInGstr4Paise: number;
  };
  disqualificationFlags: {
    interStateOutwardCount: number;
    interStateOutwardValPaise: number;
    taxChargedOnOutwardCount: number;
    taxChargedOnOutwardPaise: number;
  };
}

export function getApplicableCompositionThreshold(params: {
  stateCode: string;
  category: CompositionCategory;
}): {
  thresholdPaise: number;
  label: string;
  isSpecialCategoryState: boolean;
} {
  if (params.category === 'SERVICE_10_2A') {
    return {
      thresholdPaise: THRESHOLD_SERVICE_10_2A_PAISE,
      label: '₹50,00,000 (Sec 10(2A) Service / Mixed Limit)',
      isSpecialCategoryState: SPECIAL_CATEGORY_75L_STATE_CODES.has(params.stateCode),
    };
  }
  const isSpecial = SPECIAL_CATEGORY_75L_STATE_CODES.has(params.stateCode);
  if (isSpecial) {
    return {
      thresholdPaise: THRESHOLD_SPECIAL_STATES_PAISE,
      label: '₹75,00,000 (Special Category State Limit)',
      isSpecialCategoryState: true,
    };
  }
  return {
    thresholdPaise: THRESHOLD_GENERAL_GOODS_PAISE,
    label: '₹1,50,00,000 (General State Sec 10(1) Limit)',
    isSpecialCategoryState: false,
  };
}

export function getCmp08DueDateIso(fy: string, quarter: IndianQuarter): string {
  const startYear = Number(fy.slice(0, 4)) || 2026;
  switch (quarter) {
    case 'Q1':
      return `${startYear}-07-18`;
    case 'Q2':
      return `${startYear}-10-18`;
    case 'Q3':
      return `${startYear + 1}-01-18`;
    case 'Q4':
      return `${startYear + 1}-04-18`;
  }
}

export function getGstr4DueDateIso(fy: string): string {
  const startYear = Number(fy.slice(0, 4)) || 2026;
  // Rule 62 / Notification: 30th June following end of FY
  return `${startYear + 1}-06-30`;
}

function getQuarterFromIsoDate(isoDate: string): IndianQuarter {
  const month = Number(isoDate.slice(5, 7));
  if (month >= 4 && month <= 6) return 'Q1';
  if (month >= 7 && month <= 9) return 'Q2';
  if (month >= 10 && month <= 12) return 'Q3';
  return 'Q4';
}

function diffCalendarDays(laterIso: string, earlierIso: string): number {
  const a = Date.parse(`${laterIso}T00:00:00Z`);
  const b = Date.parse(`${earlierIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= b) return 0;
  return Math.floor((a - b) / 86_400_000);
}

function computeHalfPercentTax(basePaise: number, halfPct: number): number {
  // Exact integer paise rounding: (basePaise * halfPct) / 100
  return Math.round((basePaise * halfPct) / 100);
}

export function computeGstr4CompositionSummary(input: Gstr4EngineInput): Gstr4SummaryResult {
  const rateInfo = getCompositionRateInfo(input.category);
  const thresholdMeta = getApplicableCompositionThreshold({
    stateCode: input.stateCode,
    category: input.category,
  });

  const overrideMap = new Map<IndianQuarter, QuarterlyCmp08InputOverride>();
  for (const ov of input.quarterlyOverrides ?? []) {
    overrideMap.set(ov.quarter, ov);
  }

  const quartersOrder: { q: IndianQuarter; label: string }[] = [
    { q: 'Q1', label: 'Q1 (Apr–Jun)' },
    { q: 'Q2', label: 'Q2 (Jul–Sep)' },
    { q: 'Q3', label: 'Q3 (Oct–Dec)' },
    { q: 'Q4', label: 'Q4 (Jan–Mar)' },
  ];

  // Accumulators per quarter
  const qData = new Map<
    IndianQuarter,
    {
      outwardTaxablePaise: number;
      outwardExemptPaise: number;
      rcmTaxablePaise: number;
      rcmIgstPaise: number;
      rcmCgstPaise: number;
      rcmSgstPaise: number;
      rcmCessPaise: number;
    }
  >();
  for (const item of quartersOrder) {
    qData.set(item.q, {
      outwardTaxablePaise: 0,
      outwardExemptPaise: 0,
      rcmTaxablePaise: 0,
      rcmIgstPaise: 0,
      rcmCgstPaise: 0,
      rcmSgstPaise: 0,
      rcmCessPaise: 0,
    });
  }

  // Table 4 RCM buckets
  const table4Buckets: Record<Gstr4Table4RcmRow['category'], Gstr4Table4RcmRow> = {
    '4A_REG_INTRA': {
      category: '4A_REG_INTRA',
      label: '4A. Inward RCM from Registered Suppliers (Intra-State)',
      docCount: 0,
      taxablePaise: 0,
      igstPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      cessPaise: 0,
    },
    '4A_REG_INTER': {
      category: '4A_REG_INTER',
      label: '4A. Inward RCM from Registered Suppliers (Inter-State)',
      docCount: 0,
      taxablePaise: 0,
      igstPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      cessPaise: 0,
    },
    '4B_UNREG': {
      category: '4B_UNREG',
      label: '4B. Inward RCM from Unregistered Suppliers (Sec 9(4))',
      docCount: 0,
      taxablePaise: 0,
      igstPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      cessPaise: 0,
    },
    '4C_IMPORT_SVC': {
      category: '4C_IMPORT_SVC',
      label: '4C. Import of Services (RCM)',
      docCount: 0,
      taxablePaise: 0,
      igstPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      cessPaise: 0,
    },
  };

  let interStateOutwardCount = 0;
  let interStateOutwardValPaise = 0;
  let taxChargedOnOutwardCount = 0;
  let taxChargedOnOutwardPaise = 0;

  for (const inv of input.invoices) {
    const q = getQuarterFromIsoDate(inv.idt);
    const bucket = qData.get(q)!;
    const sign = inv.docType === 'CREDIT_NOTE' ? -1 : 1;

    let invTxval = 0;
    let invIgst = 0;
    let invCgst = 0;
    let invSgst = 0;
    let invCess = 0;
    let isZeroRateOnly = inv.lines.length > 0;

    for (const l of inv.lines) {
      const rateNum = Number(l.rate) || 0;
      if (rateNum > 0) isZeroRateOnly = false;
      invTxval += toPaise(l.txval);
      invIgst += toPaise(l.iamt);
      invCgst += toPaise(l.camt);
      invSgst += toPaise(l.samt);
      invCess += toPaise(l.csamt);
    }

    if (inv.direction === 'OUTWARD') {
      const signedTx = sign * invTxval;
      if (isZeroRateOnly) {
        bucket.outwardExemptPaise += signedTx;
      } else {
        bucket.outwardTaxablePaise += signedTx;
      }

      if (inv.pos && inv.pos !== input.stateCode) {
        interStateOutwardCount += 1;
        interStateOutwardValPaise += Math.abs(invTxval);
      }
      const taxCharged = invIgst + invCgst + invSgst + invCess;
      if (taxCharged > 0) {
        taxChargedOnOutwardCount += 1;
        taxChargedOnOutwardPaise += taxCharged;
      }
    } else if (inv.direction === 'INWARD' && inv.rchrg === 'Y') {
      bucket.rcmTaxablePaise += sign * invTxval;
      bucket.rcmIgstPaise += sign * invIgst;
      bucket.rcmCgstPaise += sign * invCgst;
      bucket.rcmSgstPaise += sign * invSgst;
      bucket.rcmCessPaise += sign * invCess;

      const supState = inv.supplierGstin ? inv.supplierGstin.slice(0, 2) : '';
      const rowKey: Gstr4Table4RcmRow['category'] =
        inv.pos === '96' || inv.pos === '97'
          ? '4C_IMPORT_SVC'
          : !inv.supplierGstin
            ? '4B_UNREG'
            : supState !== input.stateCode || invIgst > 0
              ? '4A_REG_INTER'
              : '4A_REG_INTRA';

      const t4 = table4Buckets[rowKey];
      t4.docCount += 1;
      t4.taxablePaise += sign * invTxval;
      t4.igstPaise += sign * invIgst;
      t4.cgstPaise += sign * invCgst;
      t4.sgstPaise += sign * invSgst;
      t4.cessPaise += sign * invCess;
    }
  }

  let currentFyAggregateTurnoverPaise = 0;
  let totalCmp08OutwardTaxablePaise = 0;
  let totalCmp08OutwardExemptPaise = 0;
  let totalCmp08RcmTaxablePaise = 0;
  let totalCmp08PaidPaise = 0;
  let totalCmp08InterestPaidPaise = 0;

  let annualCompositionBasePaise = 0;
  let annualCompositionCgstPaise = 0;
  let annualCompositionSgstPaise = 0;
  let annualRcmIgstPaise = 0;
  let annualRcmCgstPaise = 0;
  let annualRcmSgstPaise = 0;
  let annualRcmCessPaise = 0;
  let annualTotalInterestPayablePaise = 0;

  const quarters: Cmp08QuarterSummary[] = quartersOrder.map(({ q, label }) => {
    const raw = qData.get(q)!;
    const ov = overrideMap.get(q);

    const outwardTaxablePaise = Math.max(
      0,
      raw.outwardTaxablePaise + (ov?.additionalTaxableOutwardPaise ?? 0),
    );
    const outwardExemptPaise = Math.max(
      0,
      raw.outwardExemptPaise + (ov?.additionalExemptOutwardPaise ?? 0),
    );

    const qTurnover = outwardTaxablePaise + outwardExemptPaise;
    currentFyAggregateTurnoverPaise += qTurnover;

    const outwardCompositionBasePaise =
      rateInfo.taxBaseRule === 'TAXABLE_ONLY' ? outwardTaxablePaise : qTurnover;

    const compositionCgstPaise = computeHalfPercentTax(
      outwardCompositionBasePaise,
      rateInfo.cgstRatePct,
    );
    const compositionSgstPaise = computeHalfPercentTax(
      outwardCompositionBasePaise,
      rateInfo.sgstRatePct,
    );
    const compositionTotalPaise = compositionCgstPaise + compositionSgstPaise;

    const rcmTaxablePaise = Math.max(0, raw.rcmTaxablePaise);
    const rcmIgstPaise = Math.max(0, raw.rcmIgstPaise);
    const rcmCgstPaise = Math.max(0, raw.rcmCgstPaise);
    const rcmSgstPaise = Math.max(0, raw.rcmSgstPaise);
    const rcmCessPaise = Math.max(0, raw.rcmCessPaise);
    const rcmTotalPaise = rcmIgstPaise + rcmCgstPaise + rcmSgstPaise + rcmCessPaise;

    const taxLiabilityPaise = compositionTotalPaise + rcmTotalPaise;
    const dueDateIso = getCmp08DueDateIso(input.fy, q);
    const paymentDateIso = ov?.paymentDateIso || null;
    const daysDelayed = paymentDateIso ? diffCalendarDays(paymentDateIso, dueDateIso) : 0;

    // Section 50(1): 18% p.a. simple interest on delayed CMP-08 cash tax
    const interestSec50Paise =
      daysDelayed > 0 && taxLiabilityPaise > 0
        ? Math.round((taxLiabilityPaise * 18 * daysDelayed) / (100 * 365))
        : 0;

    const totalLiabilityPaise = taxLiabilityPaise + interestSec50Paise;

    const cmp08PaidTotalPaise =
      (ov?.cmp08PaidCgstPaise ?? 0) +
      (ov?.cmp08PaidSgstPaise ?? 0) +
      (ov?.cmp08PaidIgstPaise ?? 0) +
      (ov?.cmp08PaidCessPaise ?? 0);

    const balancePayablePaise = Math.max(0, taxLiabilityPaise - cmp08PaidTotalPaise);

    const status: Cmp08QuarterSummary['status'] =
      taxLiabilityPaise === 0
        ? 'NIL_READY'
        : cmp08PaidTotalPaise >= taxLiabilityPaise
          ? 'PAID'
          : paymentDateIso && daysDelayed > 0
            ? 'OVERDUE'
            : 'DUE';

    totalCmp08OutwardTaxablePaise += outwardTaxablePaise;
    totalCmp08OutwardExemptPaise += outwardExemptPaise;
    totalCmp08RcmTaxablePaise += rcmTaxablePaise;
    totalCmp08PaidPaise += cmp08PaidTotalPaise;
    totalCmp08InterestPaidPaise += ov?.cmp08PaidInterestPaise ?? 0;

    annualCompositionBasePaise += outwardCompositionBasePaise;
    annualCompositionCgstPaise += compositionCgstPaise;
    annualCompositionSgstPaise += compositionSgstPaise;
    annualRcmIgstPaise += rcmIgstPaise;
    annualRcmCgstPaise += rcmCgstPaise;
    annualRcmSgstPaise += rcmSgstPaise;
    annualRcmCessPaise += rcmCessPaise;
    annualTotalInterestPayablePaise += interestSec50Paise;

    return {
      quarter: q,
      label,
      dueDateIso,
      paymentDateIso,
      daysDelayed,
      arn: ov?.arn || null,
      status,
      outwardTaxablePaise,
      outwardExemptPaise,
      outwardCompositionBasePaise,
      compositionCgstPaise,
      compositionSgstPaise,
      compositionTotalPaise,
      rcmTaxablePaise,
      rcmIgstPaise,
      rcmCgstPaise,
      rcmSgstPaise,
      rcmCessPaise,
      rcmTotalPaise,
      interestSec50Paise,
      totalLiabilityPaise,
      cmp08PaidTotalPaise,
      balancePayablePaise,
    };
  });

  // Threshold & Statutory Section 10 Eligibility Verification
  const prevWithinLimit =
    input.precedingFyAggregateTurnoverPaise <= thresholdMeta.thresholdPaise;
  const currWithinLimit = currentFyAggregateTurnoverPaise <= thresholdMeta.thresholdPaise;
  const utilizationPct =
    thresholdMeta.thresholdPaise > 0
      ? Number(((currentFyAggregateTurnoverPaise / thresholdMeta.thresholdPaise) * 100).toFixed(2))
      : 0;
  const remainingHeadroomPaise = Math.max(
    0,
    thresholdMeta.thresholdPaise - currentFyAggregateTurnoverPaise,
  );

  // Second Proviso to Sec 10(1): max(10% of preceding FY turnover, ₹5,00,000)
  const tenPctPrev = Math.round((input.precedingFyAggregateTurnoverPaise * 10) / 100);
  const marginalServiceAllowancePaise =
    input.category === 'TRADER' || input.category === 'MANUFACTURER'
      ? Math.max(MARGINAL_SERVICE_FLOOR_PAISE, tenPctPrev)
      : thresholdMeta.thresholdPaise;

  const currentFyServiceSupplyPaise = input.currentFyServiceSupplyPaise ?? 0;
  const serviceWithinAllowance =
    input.category === 'SERVICE_10_2A' ||
    input.category === 'RESTAURANT' ||
    currentFyServiceSupplyPaise <= marginalServiceAllowancePaise;

  const checks: ThresholdCheckItem[] = [
    {
      code: 'PREV_FY_LIMIT',
      label: 'Preceding FY Aggregate Turnover Opt-In Check',
      passed: prevWithinLimit,
      severity: prevWithinLimit ? 'OK' : 'BREACH',
      detail: prevWithinLimit
        ? `Preceding FY turnover ₹${fromPaise(input.precedingFyAggregateTurnoverPaise)} is within ${thresholdMeta.label}.`
        : `Preceding FY turnover ₹${fromPaise(input.precedingFyAggregateTurnoverPaise)} exceeded ${thresholdMeta.label}. Ineligible for Composition scheme.`,
    },
    {
      code: 'CURR_FY_LIMIT',
      label: 'Current FY Cumulative Turnover Ceiling Check',
      passed: currWithinLimit,
      severity: currWithinLimit ? (utilizationPct >= 85 ? 'WARN' : 'OK') : 'BREACH',
      detail: currWithinLimit
        ? `Current FY turnover ₹${fromPaise(currentFyAggregateTurnoverPaise)} (${utilizationPct}% of limit; ₹${fromPaise(remainingHeadroomPaise)} remaining).`
        : `Current FY turnover ₹${fromPaise(currentFyAggregateTurnoverPaise)} crossed ${thresholdMeta.label}. Must file FORM GST CMP-04 within 7 days and switch to Regular taxpayer.`,
    },
    {
      code: 'INTERSTATE_BAN',
      label: 'No Inter-State Outward Supplies of Goods (Sec 10(2)(c))',
      passed: interStateOutwardCount === 0,
      severity: interStateOutwardCount === 0 ? 'OK' : 'BREACH',
      detail:
        interStateOutwardCount === 0
          ? 'All outward supplies are intra-state (POS matches supplier state).'
          : `${interStateOutwardCount} inter-state outward invoice(s) totalling ₹${fromPaise(interStateOutwardValPaise)} detected — prohibited under Section 10(2)(c).`,
    },
    {
      code: 'BILL_OF_SUPPLY_BAN',
      label: 'No Tax Collected from Recipients on Outward Bills (Sec 10(4))',
      passed: taxChargedOnOutwardCount === 0,
      severity: taxChargedOnOutwardCount === 0 ? 'OK' : 'BREACH',
      detail:
        taxChargedOnOutwardCount === 0
          ? 'Outward supplies issued properly as Bills of Supply without charging GST.'
          : `${taxChargedOnOutwardCount} outward invoice(s) charged ₹${fromPaise(taxChargedOnOutwardPaise)} tax to customers — violates Section 10(4).`,
    },
    {
      code: 'MARGINAL_SVC_CAP',
      label: 'Marginal Service Supply Allowance (Sec 10(1) Proviso)',
      passed: serviceWithinAllowance,
      severity: serviceWithinAllowance ? 'OK' : 'BREACH',
      detail:
        input.category === 'SERVICE_10_2A' || input.category === 'RESTAURANT'
          ? `Category permits service supply up to full ${thresholdMeta.label}.`
          : serviceWithinAllowance
            ? `Ancillary service turnover ₹${fromPaise(currentFyServiceSupplyPaise)} is within allowance of ₹${fromPaise(marginalServiceAllowancePaise)} (higher of 10% or ₹5L).`
            : `Ancillary service turnover ₹${fromPaise(currentFyServiceSupplyPaise)} exceeds allowance of ₹${fromPaise(marginalServiceAllowancePaise)}.`,
    },
  ];

  const eligibleToContinue = checks.every((c) => c.passed);
  const mustSwitchToRegular = !currWithinLimit || !prevWithinLimit || !serviceWithinAllowance;

  // Annual GSTR-4 Tax & Late Fee (Sec 47: ₹50/day capped at ₹2,000 non-nil; ₹20/day capped at ₹500 nil)
  const gstr4DueDateIso = getGstr4DueDateIso(input.fy);
  const totalAnnualTaxLiabilityPaise =
    annualCompositionCgstPaise +
    annualCompositionSgstPaise +
    annualRcmIgstPaise +
    annualRcmCgstPaise +
    annualRcmSgstPaise +
    annualRcmCessPaise;

  const gstr4DelayDays = input.gstr4FilingDateIso
    ? diffCalendarDays(input.gstr4FilingDateIso, gstr4DueDateIso)
    : 0;
  const isNilGstr4 =
    totalAnnualTaxLiabilityPaise === 0 &&
    totalCmp08OutwardTaxablePaise === 0 &&
    totalCmp08OutwardExemptPaise === 0;
  const gstr4LateFeePaise =
    gstr4DelayDays > 0
      ? isNilGstr4
        ? Math.min(50_000, gstr4DelayDays * 2_000) // ₹20/day capped at ₹500
        : Math.min(200_000, gstr4DelayDays * 5_000) // ₹50/day capped at ₹2,000
      : 0;

  const diffPaise = totalAnnualTaxLiabilityPaise - totalCmp08PaidPaise;
  const differentialTaxPayablePaise = Math.max(0, diffPaise);
  const excessTaxPaidPaise = Math.max(0, -diffPaise);
  const interestRemainingPaise = Math.max(
    0,
    annualTotalInterestPayablePaise - totalCmp08InterestPaidPaise,
  );
  const netCashPayableInGstr4Paise =
    differentialTaxPayablePaise + interestRemainingPaise + gstr4LateFeePaise;

  return {
    gstin: input.gstin,
    fy: input.fy,
    category: input.category,
    rateInfo,
    gstr4DueDateIso,
    gstr4LateFeePaise,
    thresholdVerification: {
      stateCode: input.stateCode,
      isSpecialCategoryState: thresholdMeta.isSpecialCategoryState,
      applicableThresholdPaise: thresholdMeta.thresholdPaise,
      applicableThresholdLabel: thresholdMeta.label,
      precedingFyTurnoverPaise: input.precedingFyAggregateTurnoverPaise,
      currentFyAggregateTurnoverPaise,
      utilizationPct,
      remainingHeadroomPaise,
      marginalServiceAllowancePaise,
      currentFyServiceSupplyPaise,
      eligibleToContinue,
      mustSwitchToRegular,
      checks,
    },
    quarters,
    table4Rcm: Object.values(table4Buckets),
    table5Cmp08Summary: {
      outwardTaxablePaise: totalCmp08OutwardTaxablePaise,
      outwardExemptPaise: totalCmp08OutwardExemptPaise,
      inwardRcmTaxablePaise: totalCmp08RcmTaxablePaise,
      totalTaxPaidViaCmp08Paise: totalCmp08PaidPaise,
      interestPaidPaise: totalCmp08InterestPaidPaise,
    },
    table6AnnualTax: {
      compositionBasePaise: annualCompositionBasePaise,
      compositionCgstPaise: annualCompositionCgstPaise,
      compositionSgstPaise: annualCompositionSgstPaise,
      rcmIgstPaise: annualRcmIgstPaise,
      rcmCgstPaise: annualRcmCgstPaise,
      rcmSgstPaise: annualRcmSgstPaise,
      rcmCessPaise: annualRcmCessPaise,
      totalAnnualTaxLiabilityPaise,
    },
    annualDifferential: {
      differentialTaxPayablePaise,
      excessTaxPaidPaise,
      interestPayablePaise: interestRemainingPaise,
      lateFeePayablePaise: gstr4LateFeePaise,
      netCashPayableInGstr4Paise,
    },
    disqualificationFlags: {
      interStateOutwardCount,
      interStateOutwardValPaise,
      taxChargedOnOutwardCount,
      taxChargedOnOutwardPaise,
    },
  };
}

export function buildGstr4OfflineJson(summary: Gstr4SummaryResult): Record<string, unknown> {
  return {
    gstin: summary.gstin,
    fp: `03${Number(summary.fy.slice(0, 4)) + 1}`,
    fy: summary.fy,
    schemaVersion: 'GSTR4_ANNUAL_V1',
    taxpayerCategory: summary.category,
    aggTurnOverPrevFy: Number(fromPaise(summary.thresholdVerification.precedingFyTurnoverPaise)),
    aggTurnOverCurrFy: Number(fromPaise(summary.thresholdVerification.currentFyAggregateTurnoverPaise)),
    thresholdEligible: summary.thresholdVerification.eligibleToContinue,
    cmp08: summary.quarters.map((q) => ({
      quarter: q.quarter,
      dueDate: q.dueDateIso,
      taxableVal: Number(fromPaise(q.outwardCompositionBasePaise)),
      cgst: Number(fromPaise(q.compositionCgstPaise + q.rcmCgstPaise)),
      sgst: Number(fromPaise(q.compositionSgstPaise + q.rcmSgstPaise)),
      igst: Number(fromPaise(q.rcmIgstPaise)),
      cess: Number(fromPaise(q.rcmCessPaise)),
      interest: Number(fromPaise(q.interestSec50Paise)),
      paidTotal: Number(fromPaise(q.cmp08PaidTotalPaise)),
      arn: q.arn,
    })),
    table4InwardRcm: summary.table4Rcm.map((row) => ({
      section: row.category,
      txval: Number(fromPaise(row.taxablePaise)),
      iamt: Number(fromPaise(row.igstPaise)),
      camt: Number(fromPaise(row.cgstPaise)),
      samt: Number(fromPaise(row.sgstPaise)),
      csamt: Number(fromPaise(row.cessPaise)),
    })),
    table6AnnualTax: {
      outwardTaxBase: Number(fromPaise(summary.table6AnnualTax.compositionBasePaise)),
      ratePct: summary.rateInfo.totalRatePct,
      cgst: Number(fromPaise(summary.table6AnnualTax.compositionCgstPaise + summary.table6AnnualTax.rcmCgstPaise)),
      sgst: Number(fromPaise(summary.table6AnnualTax.compositionSgstPaise + summary.table6AnnualTax.rcmSgstPaise)),
      igst: Number(fromPaise(summary.table6AnnualTax.rcmIgstPaise)),
      cess: Number(fromPaise(summary.table6AnnualTax.rcmCessPaise)),
      totalLiability: Number(fromPaise(summary.table6AnnualTax.totalAnnualTaxLiabilityPaise)),
    },
    table8NetPayable: {
      differentialTax: Number(fromPaise(summary.annualDifferential.differentialTaxPayablePaise)),
      interest: Number(fromPaise(summary.annualDifferential.interestPayablePaise)),
      lateFee: Number(fromPaise(summary.annualDifferential.lateFeePayablePaise)),
      netCashPayable: Number(fromPaise(summary.annualDifferential.netCashPayableInGstr4Paise)),
    },
  };
}

export function parseRupeesInputToPaise(raw: string): number {
  const cleaned = raw.replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return 0;
  try {
    return Math.max(0, toPaise(cleaned));
  } catch {
    return 0;
  }
}
