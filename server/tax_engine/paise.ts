/**
 * Pure TypeScript integer-paise money arithmetic utilities.
 * Zero LLM or HTTP calls. All GST arithmetic executes in integer paise.
 */

export function toPaise(amount: number | string | null | undefined): number {
  if (amount === null || amount === undefined || amount === '') {
    return 0;
  }
  const numeric = typeof amount === 'string' ? Number(amount.trim()) : Number(amount);
  if (!Number.isFinite(numeric)) {
    throw new Error(`Invalid monetary amount: ${String(amount)}`);
  }
  return Math.round(numeric * 100);
}

export function fromPaise(paise: number): string {
  const rounded = Math.round(paise);
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const rupees = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, '0');
  return `${sign}${rupees}.${rem}`;
}

export function formatInr(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, '0');
  const formattedRupees = rupees.toLocaleString('en-IN');
  return `${sign}₹${formattedRupees}.${rem}`;
}

export function sumPaise(values: ReadonlyArray<number | string | null | undefined>): number {
  let total = 0;
  for (const val of values) {
    total += toPaise(val);
  }
  return total;
}
