/**
 * Pure TypeScript Indian GST Financial Year, Quarter, and Month period resolver.
 * Zero LLM or HTTP calls.
 */

export type PeriodGranularity = 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
export type IndianQuarter = 'Q1' | 'Q2' | 'Q3' | 'Q4';

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const FY_MONTH_SEQUENCE = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3] as const;

export function isValidIndianFy(fy: string): boolean {
  const match = /^(\d{4})-(\d{2})$/.exec((fy ?? '').trim());
  if (!match) return false;
  const startYear = Number(match[1]);
  const expectedEndSuffix = String((startYear + 1) % 100).padStart(2, '0');
  return match[2] === expectedEndSuffix;
}

export function isValidFp(fp: string): boolean {
  const match = /^(0[1-9]|1[0-2])(\d{4})$/.exec((fp ?? '').trim());
  return Boolean(match);
}

export function getFyStartYear(fy: string): number {
  if (!isValidIndianFy(fy)) {
    throw new Error(`Invalid Indian Financial Year format "${fy}". Expected YYYY-YY (e.g. 2026-27).`);
  }
  return Number(fy.slice(0, 4));
}

export function getFyForFp(fp: string): string {
  if (!isValidFp(fp)) {
    throw new Error(`Invalid filing period "${fp}". Expected MMYYYY.`);
  }
  const month = Number(fp.slice(0, 2));
  const year = Number(fp.slice(2, 6));
  const startYear = month >= 4 ? year : year - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

export function getQuarterForFp(fp: string): IndianQuarter {
  if (!isValidFp(fp)) {
    throw new Error(`Invalid filing period "${fp}". Expected MMYYYY.`);
  }
  const month = Number(fp.slice(0, 2));
  if (month >= 4 && month <= 6) return 'Q1';
  if (month >= 7 && month <= 9) return 'Q2';
  if (month >= 10 && month <= 12) return 'Q3';
  return 'Q4';
}

export function getFpForMonthInFy(fy: string, month: number): string {
  const startYear = getFyStartYear(fy);
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid calendar month ${month}.`);
  }
  const calendarYear = month >= 4 ? startYear : startYear + 1;
  return `${String(month).padStart(2, '0')}${calendarYear}`;
}

export function getAllFpsForFy(fy: string): string[] {
  return FY_MONTH_SEQUENCE.map((month) => getFpForMonthInFy(fy, month));
}

export function getFpsForQuarter(fy: string, quarter: IndianQuarter): string[] {
  const quarterMonths: Record<IndianQuarter, readonly number[]> = {
    Q1: [4, 5, 6],
    Q2: [7, 8, 9],
    Q3: [10, 11, 12],
    Q4: [1, 2, 3],
  };
  return quarterMonths[quarter].map((month) => getFpForMonthInFy(fy, month));
}

export function resolveFpsForScope(params: {
  granularity: PeriodGranularity;
  fy: string;
  quarter?: IndianQuarter;
  fp?: string;
}): string[] {
  if (params.granularity === 'YEARLY') {
    return getAllFpsForFy(params.fy);
  }
  if (params.granularity === 'QUARTERLY') {
    return getFpsForQuarter(params.fy, params.quarter ?? 'Q1');
  }
  const targetFp = (params.fp ?? '').trim();
  if (!isValidFp(targetFp)) {
    throw new Error('Monthly fetch requires a valid 6-digit MMYYYY filing period (fp).');
  }
  return [targetFp];
}

export function formatFpLabel(fp: string): string {
  if (!isValidFp(fp)) return fp;
  const month = Number(fp.slice(0, 2));
  const year = fp.slice(2, 6);
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

export function getCurrentIndianFy(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

export function getAvailableIndianFys(now: Date = new Date()): string[] {
  const currentStart = getFyStartYear(getCurrentIndianFy(now));
  const fys: string[] = [];
  for (let y = currentStart; y >= currentStart - 4; y -= 1) {
    fys.push(`${y}-${String((y + 1) % 100).padStart(2, '0')}`);
  }
  return fys;
}
