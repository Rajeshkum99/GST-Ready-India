/**
 * Pure TypeScript Section 50 Interest & Section 47 Late Fee Calculator for GSTR-3B.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * All monetary arithmetic executes in integer paise.
 *
 * Statutory Basis:
 * 1. Section 50(1) Proviso (CGST Act, 2017): Interest @ 18% p.a. is payable ONLY on the portion of
 *    tax paid by debiting the Electronic Cash Ledger (net cash liability), unless proceedings under
 *    Section 73 or 74 have been initiated (where gross liability applies).
 * 2. Section 47 read with Notification No. 19/2021-Central Tax:
 *    - Nil Return: ₹20/day (₹10 CGST + ₹10 SGST), capped at ₹500 total (₹250 CGST + ₹250 SGST).
 *    - Non-Nil Return: ₹50/day (₹25 CGST + ₹25 SGST), capped by preceding FY AATO:
 *        * Up to ₹1.5 Cr: ₹2,000 total (₹1,000 CGST + ₹1,000 SGST)
 *        * >₹1.5 Cr up to ₹5 Cr: ₹5,000 total (₹2,500 CGST + ₹2,500 SGST)
 *        * Above ₹5 Cr: ₹10,000 total (₹5,000 CGST + ₹5,000 SGST)
 * 3. GSTR-3B Due Dates:
 *    - Monthly: 20th of succeeding month.
 *    - QRMP Quarterly: 22nd of month following quarter-end for Category X states, 24th for Category Y.
 */

import { isValidFp, getQuarterForFp, type IndianQuarter } from './periodCalendar.ts';
import type { AatoBand, FilingScheme } from './validators.ts';
import type { Gstr3bTable6Row } from './gstr3bSummary.ts';

export type Section50InterestBasis = 'NET_CASH_SEC50_PROVISO' | 'GROSS_LIABILITY_SEC73_74';

export type Gstr3bTurnoverSlab = 'UPTO_1_5_CR' | '1_5_TO_5_CR' | 'ABOVE_5_CR';

export interface Gstr3bDueDateInfo {
  fp: string;
  dueDate: string; // YYYY-MM-DD
  filingScheme: FilingScheme;
  stateCode: string;
  quarter: IndianQuarter;
  ruleDescription: string;
}

export interface TaxHeadsPaiseInput {
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
}

export interface Section50CalculationInput {
  fp: string;
  filingScheme: FilingScheme;
  stateCode: string;
  filingDate: string; // YYYY-MM-DD
  dueDateOverride?: string | null;
  interestBasis: Section50InterestBasis;
  annualRatePercent?: number; // Default 18% p.a. per Sec 50(1)
  netCashHeadsPaise: TaxHeadsPaiseInput;
  grossLiabilityHeadsPaise: TaxHeadsPaiseInput;
  isNilReturn: boolean;
  turnoverSlab: Gstr3bTurnoverSlab;
}

export interface Section50HeadInterest {
  head: 'IGST' | 'CGST' | 'SGST' | 'CESS';
  principalPaise: number;
  interestPaise: number;
}

export interface Section50CalculationResult {
  fp: string;
  filingScheme: FilingScheme;
  stateCode: string;
  statutoryDueDate: string;
  effectiveDueDate: string;
  dueDateRuleDescription: string;
  filingDate: string;
  delayDays: number;
  isDelayed: boolean;
  interestBasis: Section50InterestBasis;
  annualRatePercent: number;
  isNilReturn: boolean;
  turnoverSlab: Gstr3bTurnoverSlab;
  interestByHead: Section50HeadInterest[];
  totalPrincipalForInterestPaise: number;
  totalInterestPaise: number;
  lateFee: {
    dailyRateTotalPaise: number;
    dailyCgstPaise: number;
    dailySgstPaise: number;
    capTotalPaise: number;
    rawUncappedPaise: number;
    isCapApplied: boolean;
    cgstLateFeePaise: number;
    sgstLateFeePaise: number;
    totalLateFeePaise: number;
  };
  totalCashTaxPayablePaise: number;
  totalAdditionalOutflowPaise: number; // interest + late fee
  grandTotalChallanPaise: number; // cash tax + interest + late fee
}

// Category X States/UTs where QRMP GSTR-3B due date is 22nd of succeeding month
const QRMP_DAY_22_STATE_CODES = new Set([
  '22', // Chhattisgarh
  '24', // Gujarat
  '27', // Maharashtra
  '29', // Karnataka
  '30', // Goa
  '32', // Kerala
  '33', // Tamil Nadu
  '34', // Puducherry
  '35', // Andaman & Nicobar Islands
  '36', // Telangana
  '37', // Andhra Pradesh
  '38', // Ladakh
]);

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoDateUtcMs(isoDate: string): number {
  const match = ISO_DATE_REGEX.exec((isoDate ?? '').trim());
  if (!match) {
    throw new Error(`Invalid ISO date "${isoDate}". Expected YYYY-MM-DD.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Calendar date "${isoDate}" does not exist.`);
  }
  return ms;
}

export function defaultTurnoverSlabForAato(aatoBand: AatoBand): Gstr3bTurnoverSlab {
  return aatoBand === 'ABOVE_5CR' ? 'ABOVE_5_CR' : '1_5_TO_5_CR';
}

export function computeGstr3bStatutoryDueDate(params: {
  fp: string;
  filingScheme: FilingScheme;
  stateCode: string;
}): Gstr3bDueDateInfo {
  const fp = (params.fp ?? '').trim();
  if (!isValidFp(fp)) {
    throw new Error(`Invalid filing period "${fp}". Expected MMYYYY.`);
  }
  const month = Number(fp.slice(0, 2));
  const year = Number(fp.slice(2, 6));
  const stateCode = (params.stateCode ?? '').trim().padStart(2, '0');
  const quarter = getQuarterForFp(fp);

  if (params.filingScheme === 'MONTHLY') {
    const dueMonth = month === 12 ? 1 : month + 1;
    const dueYear = month === 12 ? year + 1 : year;
    const dueDate = `${dueYear}-${String(dueMonth).padStart(2, '0')}-20`;
    return {
      fp,
      dueDate,
      filingScheme: params.filingScheme,
      stateCode,
      quarter,
      ruleDescription: 'Monthly GSTR-3B statutory due date: 20th of the succeeding month.',
    };
  }

  // QRMP quarterly due date falls in the month following the quarter-ending month
  let quarterEndMonth: number;
  let quarterEndYear = year;
  if (quarter === 'Q1') {
    quarterEndMonth = 6;
  } else if (quarter === 'Q2') {
    quarterEndMonth = 9;
  } else if (quarter === 'Q3') {
    quarterEndMonth = 12;
  } else {
    quarterEndMonth = 3;
    // If fp is Jan/Feb/Mar of e.g. 2027, quarterEndYear is 2027
    quarterEndYear = year;
  }

  const dueMonth = quarterEndMonth === 12 ? 1 : quarterEndMonth + 1;
  const dueYear = quarterEndMonth === 12 ? quarterEndYear + 1 : quarterEndYear;
  const dueDay = QRMP_DAY_22_STATE_CODES.has(stateCode) ? 22 : 24;
  const dueDate = `${dueYear}-${String(dueMonth).padStart(2, '0')}-${String(dueDay).padStart(2, '0')}`;

  return {
    fp,
    dueDate,
    filingScheme: params.filingScheme,
    stateCode,
    quarter,
    ruleDescription: `QRMP ${quarter} GSTR-3B statutory due date: ${dueDay}th of month following quarter end (State ${stateCode}).`,
  };
}

export function computeDelayDays(dueDateIso: string, filingDateIso: string): number {
  const dueMs = parseIsoDateUtcMs(dueDateIso);
  const filingMs = parseIsoDateUtcMs(filingDateIso);
  if (filingMs <= dueMs) {
    return 0;
  }
  return Math.floor((filingMs - dueMs) / 86_400_000);
}

export function extractTaxHeadsFromTable6(
  table6Rows: ReadonlyArray<Gstr3bTable6Row>,
): {
  netCashHeadsPaise: TaxHeadsPaiseInput;
  grossLiabilityHeadsPaise: TaxHeadsPaiseInput;
} {
  const findRow = (head: 'IGST' | 'CGST' | 'SGST' | 'CESS') =>
    table6Rows.find((r) => r.head === head);

  const igst = findRow('IGST');
  const cgst = findRow('CGST');
  const sgst = findRow('SGST');
  const cess = findRow('CESS');

  return {
    netCashHeadsPaise: {
      igstPaise: Math.max(0, igst?.netCashPayablePaise ?? 0),
      cgstPaise: Math.max(0, cgst?.netCashPayablePaise ?? 0),
      sgstPaise: Math.max(0, sgst?.netCashPayablePaise ?? 0),
      cessPaise: Math.max(0, cess?.netCashPayablePaise ?? 0),
    },
    grossLiabilityHeadsPaise: {
      igstPaise: Math.max(0, igst?.totalTaxPayablePaise ?? 0),
      cgstPaise: Math.max(0, cgst?.totalTaxPayablePaise ?? 0),
      sgstPaise: Math.max(0, sgst?.totalTaxPayablePaise ?? 0),
      cessPaise: Math.max(0, cess?.totalTaxPayablePaise ?? 0),
    },
  };
}

export function computeSection50InterestAndLateFee(
  input: Section50CalculationInput,
): Section50CalculationResult {
  const dueInfo = computeGstr3bStatutoryDueDate({
    fp: input.fp,
    filingScheme: input.filingScheme,
    stateCode: input.stateCode,
  });

  const effectiveDueDate =
    input.dueDateOverride && ISO_DATE_REGEX.test(input.dueDateOverride.trim())
      ? input.dueDateOverride.trim()
      : dueInfo.dueDate;

  // Validate effective due date & filing date
  parseIsoDateUtcMs(effectiveDueDate);
  parseIsoDateUtcMs(input.filingDate);

  const delayDays = computeDelayDays(effectiveDueDate, input.filingDate);
  const annualRatePercent =
    typeof input.annualRatePercent === 'number' &&
    Number.isFinite(input.annualRatePercent) &&
    input.annualRatePercent >= 0
      ? input.annualRatePercent
      : 18;

  const principalHeads =
    input.interestBasis === 'GROSS_LIABILITY_SEC73_74'
      ? input.grossLiabilityHeadsPaise
      : input.netCashHeadsPaise;

  const calcHeadInterest = (
    head: 'IGST' | 'CGST' | 'SGST' | 'CESS',
    rawPrincipal: number,
  ): Section50HeadInterest => {
    const principalPaise = Math.max(0, Math.round(rawPrincipal));
    const interestPaise =
      delayDays > 0 && principalPaise > 0 && annualRatePercent > 0
        ? Math.round((principalPaise * annualRatePercent * delayDays) / (100 * 365))
        : 0;
    return {
      head,
      principalPaise,
      interestPaise,
    };
  };

  const interestByHead: Section50HeadInterest[] = [
    calcHeadInterest('IGST', principalHeads.igstPaise),
    calcHeadInterest('CGST', principalHeads.cgstPaise),
    calcHeadInterest('SGST', principalHeads.sgstPaise),
    calcHeadInterest('CESS', principalHeads.cessPaise),
  ];

  const totalPrincipalForInterestPaise = interestByHead.reduce(
    (sum, item) => sum + item.principalPaise,
    0,
  );
  const totalInterestPaise = interestByHead.reduce((sum, item) => sum + item.interestPaise, 0);

  // Section 47 Late Fee + Notification 19/2021-CT
  const dailyRateTotalPaise = input.isNilReturn ? 2000 : 5000; // ₹20/day Nil or ₹50/day Non-Nil
  const dailyCgstPaise = dailyRateTotalPaise / 2;
  const dailySgstPaise = dailyRateTotalPaise / 2;

  let capTotalPaise: number;
  if (input.isNilReturn) {
    capTotalPaise = 50_000; // ₹500 total (₹250 CGST + ₹250 SGST)
  } else if (input.turnoverSlab === 'UPTO_1_5_CR') {
    capTotalPaise = 200_000; // ₹2,000 total
  } else if (input.turnoverSlab === '1_5_TO_5_CR') {
    capTotalPaise = 500_000; // ₹5,000 total
  } else {
    capTotalPaise = 1_000_000; // ₹10,000 total
  }

  const rawUncappedPaise = delayDays * dailyRateTotalPaise;
  const totalLateFeePaise = delayDays > 0 ? Math.min(rawUncappedPaise, capTotalPaise) : 0;
  const cgstLateFeePaise = Math.floor(totalLateFeePaise / 2);
  const sgstLateFeePaise = totalLateFeePaise - cgstLateFeePaise;
  const isCapApplied = delayDays > 0 && rawUncappedPaise > capTotalPaise;

  const totalCashTaxPayablePaise =
    Math.max(0, Math.round(input.netCashHeadsPaise.igstPaise)) +
    Math.max(0, Math.round(input.netCashHeadsPaise.cgstPaise)) +
    Math.max(0, Math.round(input.netCashHeadsPaise.sgstPaise)) +
    Math.max(0, Math.round(input.netCashHeadsPaise.cessPaise));

  const totalAdditionalOutflowPaise = totalInterestPaise + totalLateFeePaise;
  const grandTotalChallanPaise = totalCashTaxPayablePaise + totalAdditionalOutflowPaise;

  return {
    fp: input.fp,
    filingScheme: input.filingScheme,
    stateCode: dueInfo.stateCode,
    statutoryDueDate: dueInfo.dueDate,
    effectiveDueDate,
    dueDateRuleDescription:
      effectiveDueDate !== dueInfo.dueDate
        ? `Custom notified due date override (${effectiveDueDate}); statutory baseline was ${dueInfo.dueDate}.`
        : dueInfo.ruleDescription,
    filingDate: input.filingDate,
    delayDays,
    isDelayed: delayDays > 0,
    interestBasis: input.interestBasis,
    annualRatePercent,
    isNilReturn: input.isNilReturn,
    turnoverSlab: input.turnoverSlab,
    interestByHead,
    totalPrincipalForInterestPaise,
    totalInterestPaise,
    lateFee: {
      dailyRateTotalPaise,
      dailyCgstPaise,
      dailySgstPaise,
      capTotalPaise,
      rawUncappedPaise,
      isCapApplied,
      cgstLateFeePaise,
      sgstLateFeePaise,
      totalLateFeePaise,
    },
    totalCashTaxPayablePaise,
    totalAdditionalOutflowPaise,
    grandTotalChallanPaise,
  };
}
