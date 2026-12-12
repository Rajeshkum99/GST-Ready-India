/**
 * Pure TypeScript IFF (Invoice Furnishing Facility) submission & status tracking engine for QRMP taxpayers.
 * Computes Month 1 and Month 2 IFF readiness, statutory filing windows, ₹50L ceiling utilization,
 * lock statuses, and Month 3 quarterly GSTR-1 roll-up reconciliation without external API or LLM calls.
 */

import {
  getFpsForQuarter,
  getQuarterForFp,
  isValidFp,
  type IndianQuarter,
} from './periodCalendar.ts';
import { toPaise } from './paise.ts';

export const IFF_MONTHLY_CEILING_PAISE = 50_00_000 * 100; // ₹50 Lakhs in paise = 500,000,000 paise

export type IffSubmissionState =
  | 'FILED_LOCKED'
  | 'READY_TO_FILE'
  | 'OVER_CEILING'
  | 'NO_B2B_INVOICES'
  | 'M3_GSTR1_PERIOD';

export interface IffCandidateInput {
  id: string;
  fp: string;
  inum: string;
  idt: string;
  recipientGstin: string | null;
  valPaise: number;
  txvalPaise: number;
  taxPaise: number;
  lockedReturnType: 'IFF' | 'GSTR1' | null;
  lockedFp: string | null;
  lockedAt: string | null;
}

export interface IffFiledReturnInput {
  id: string;
  returnType: 'GSTR1' | 'GSTR3B';
  exportReturnType?: 'IFF' | 'GSTR1';
  fp: string;
  arn?: string;
  createdAt: string;
  rawJson?: Record<string, unknown>;
}

export interface IffMonthStatus {
  monthIndex: 1 | 2 | 3;
  fp: string;
  monthName: string;
  calendarMonth: number;
  calendarYear: number;
  isIffEligible: boolean; // true for M1 and M2, false for M3
  window: {
    startDate: string; // YYYY-MM-DD
    dueDate: string;   // YYYY-MM-DD (13th of succeeding month)
    isWindowOpen: boolean;
    isPastDue: boolean;
  };
  b2bInvoicesTotal: number;
  b2bInvoicesLocked: number;
  b2bInvoicesPending: number;
  b2bTaxablePaise: number;
  b2bTaxPaise: number;
  lockedTaxablePaise: number;
  lockedTaxPaise: number;
  pendingTaxablePaise: number;
  pendingTaxPaise: number;
  ceilingLimitPaise: number;
  ceilingUtilizedPercent: number;
  exceedsCeiling: boolean;
  submissionState: IffSubmissionState;
  filedAt: string | null;
  arn: string | null;
  returnId: string | null;
}

export interface IffQuarterTrackerResult {
  gstin: string;
  fy: string;
  quarter: IndianQuarter;
  filingScheme: 'QRMP' | 'MONTHLY';
  m1: IffMonthStatus;
  m2: IffMonthStatus;
  m3: IffMonthStatus;
  summary: {
    totalQuarterB2bInvoices: number;
    totalLockedViaIff: number;
    totalPendingQuarterlyGstr1: number;
    totalIffTaxablePaise: number;
    totalIffTaxPaise: number;
    doubleReportingPreventionActive: boolean;
  };
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function computeIffFilingWindow(fp: string, referenceDate: Date = new Date()): {
  startDate: string;
  dueDate: string;
  isWindowOpen: boolean;
  isPastDue: boolean;
} {
  if (!isValidFp(fp)) {
    throw new Error(`Invalid filing period "${fp}". Expected MMYYYY.`);
  }
  const month = Number(fp.slice(0, 2));
  const year = Number(fp.slice(2, 6));

  const succMonth = month === 12 ? 1 : month + 1;
  const succYear = month === 12 ? year + 1 : year;

  const mm = String(succMonth).padStart(2, '0');
  const startDate = `${succYear}-${mm}-01`;
  const dueDate = `${succYear}-${mm}-13`;

  const refIso = referenceDate.toISOString().slice(0, 10);
  const isWindowOpen = refIso >= startDate && refIso <= dueDate;
  const isPastDue = refIso > dueDate;

  return {
    startDate,
    dueDate,
    isWindowOpen,
    isPastDue,
  };
}

export function computeIffQuarterTracker(params: {
  gstin: string;
  fy: string;
  quarter: IndianQuarter;
  filingScheme: 'QRMP' | 'MONTHLY';
  invoices: IffCandidateInput[];
  filedReturns: IffFiledReturnInput[];
  referenceDate?: Date;
}): IffQuarterTrackerResult {
  const { gstin, fy, quarter, filingScheme, invoices, filedReturns } = params;
  const refDate = params.referenceDate ?? new Date();

  const fps = getFpsForQuarter(fy, quarter);
  if (fps.length !== 3) {
    throw new Error(`Unexpected quarter fps for ${quarter}: ${fps.join(', ')}`);
  }

  const buildMonth = (fp: string, monthIndex: 1 | 2 | 3): IffMonthStatus => {
    const calMonth = Number(fp.slice(0, 2));
    const calYear = Number(fp.slice(2, 6));
    const monthName = MONTH_NAMES[calMonth - 1] ?? fp;
    const window = computeIffFilingWindow(fp, refDate);
    const isIffEligible = filingScheme === 'QRMP' && monthIndex !== 3;

    // Filter invoices for this month with valid B2B recipient (or regular B2B)
    const monthInvs = invoices.filter((inv) => inv.fp === fp);
    const b2bInvs = monthInvs.filter((inv) => Boolean(inv.recipientGstin && inv.recipientGstin.trim().length === 15));

    let b2bTaxablePaise = 0;
    let b2bTaxPaise = 0;
    let lockedTaxablePaise = 0;
    let lockedTaxPaise = 0;
    let b2bInvoicesLocked = 0;
    let pendingTaxablePaise = 0;
    let pendingTaxPaise = 0;
    let b2bInvoicesPending = 0;

    for (const inv of b2bInvs) {
      b2bTaxablePaise += inv.txvalPaise;
      b2bTaxPaise += inv.taxPaise;

      if (inv.lockedReturnType === 'IFF') {
        b2bInvoicesLocked += 1;
        lockedTaxablePaise += inv.txvalPaise;
        lockedTaxPaise += inv.taxPaise;
      } else {
        b2bInvoicesPending += 1;
        pendingTaxablePaise += inv.txvalPaise;
        pendingTaxPaise += inv.taxPaise;
      }
    }

    const ceilingLimitPaise = IFF_MONTHLY_CEILING_PAISE;
    const ceilingUtilizedPercent = Math.min(
      100,
      Number(((b2bTaxablePaise / ceilingLimitPaise) * 100).toFixed(1)),
    );
    const exceedsCeiling = b2bTaxablePaise > ceilingLimitPaise;

    // Look for matching filedReturn record
    const filedMatch = filedReturns.find(
      (f) =>
        f.fp === fp &&
        (f.exportReturnType === 'IFF' ||
          (f.rawJson && f.rawJson._exportReturnType === 'IFF') ||
          (b2bInvoicesLocked > 0 && f.returnType === 'GSTR1')),
    );

    let submissionState: IffSubmissionState;
    if (monthIndex === 3) {
      submissionState = 'M3_GSTR1_PERIOD';
    } else if (b2bInvoicesLocked > 0 || filedMatch) {
      submissionState = 'FILED_LOCKED';
    } else if (b2bInvs.length === 0) {
      submissionState = 'NO_B2B_INVOICES';
    } else if (exceedsCeiling) {
      submissionState = 'OVER_CEILING';
    } else {
      submissionState = 'READY_TO_FILE';
    }

    return {
      monthIndex,
      fp,
      monthName,
      calendarMonth: calMonth,
      calendarYear: calYear,
      isIffEligible,
      window,
      b2bInvoicesTotal: b2bInvs.length,
      b2bInvoicesLocked,
      b2bInvoicesPending,
      b2bTaxablePaise,
      b2bTaxPaise,
      lockedTaxablePaise,
      lockedTaxPaise,
      pendingTaxablePaise,
      pendingTaxPaise,
      ceilingLimitPaise,
      ceilingUtilizedPercent,
      exceedsCeiling,
      submissionState,
      filedAt: filedMatch?.createdAt ?? (b2bInvs.find((i) => i.lockedAt)?.lockedAt ?? null),
      arn: filedMatch?.arn ?? (filedMatch?.rawJson?.arn ? String(filedMatch.rawJson.arn) : null),
      returnId: filedMatch?.id ?? null,
    };
  };

  const m1 = buildMonth(fps[0], 1);
  const m2 = buildMonth(fps[1], 2);
  const m3 = buildMonth(fps[2], 3);

  const totalQuarterB2bInvoices = m1.b2bInvoicesTotal + m2.b2bInvoicesTotal + m3.b2bInvoicesTotal;
  const totalLockedViaIff = m1.b2bInvoicesLocked + m2.b2bInvoicesLocked;
  const totalPendingQuarterlyGstr1 =
    m1.b2bInvoicesPending + m2.b2bInvoicesPending + m3.b2bInvoicesTotal;
  const totalIffTaxablePaise = m1.lockedTaxablePaise + m2.lockedTaxablePaise;
  const totalIffTaxPaise = m1.lockedTaxPaise + m2.lockedTaxPaise;

  return {
    gstin,
    fy,
    quarter,
    filingScheme,
    m1,
    m2,
    m3,
    summary: {
      totalQuarterB2bInvoices,
      totalLockedViaIff,
      totalPendingQuarterlyGstr1,
      totalIffTaxablePaise,
      totalIffTaxPaise,
      doubleReportingPreventionActive: totalLockedViaIff > 0,
    },
  };
}
