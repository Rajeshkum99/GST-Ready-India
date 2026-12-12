/**
 * Pure TypeScript Automated GSTR-2B vs Purchase Register Matching Engine.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * All monetary comparisons execute in integer paise.
 */

import { fromPaise, toPaise } from './paise.ts';
import {
  normalizeInum,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
} from './validators.ts';

export type ReconcileItcBucket = 'CLAIM' | 'HOLD' | 'BLOCKED_17_5' | 'RCM';

export type ReconciliationMatchStatus =
  | 'EXACT_MATCH'
  | 'VALUE_MISMATCH'
  | 'DATE_OR_HEAD_MISMATCH'
  | 'ONLY_IN_BOOKS'
  | 'ONLY_IN_2B';

export interface ReconcileBookInvoice {
  id: string;
  header: InvoiceHeaderInput;
  lines: ReadonlyArray<InvoiceLineInput>;
  existingItcBucket?: ReconcileItcBucket | null;
  existingItcReason?: string | null;
}

export interface ReconcilePortal2bEntry {
  id: string;
  fp: string;
  ctin: string;
  inum: string;
  idt: string; // YYYY-MM-DD
  txval: string | number;
  igst: string | number;
  cgst: string | number;
  sgst: string | number;
}

export interface ReconciliationAmountSet {
  txvalPaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  totalTaxPaise: number;
}

export interface ReconciliationRow {
  rowKey: string;
  status: ReconciliationMatchStatus;
  matchConfidence: 'EXACT_KEY' | 'FUZZY_INUM' | 'UNMATCHED';
  supplierGstin: string;
  normalizedInum: string;
  fp: string;
  bookInvoiceId: string | null;
  bookInum: string | null;
  bookIdt: string | null;
  bookDocType: string | null;
  bookRchrg: 'Y' | 'N' | null;
  bookAmounts: ReconciliationAmountSet | null;
  portal2bId: string | null;
  portal2bInum: string | null;
  portal2bIdt: string | null;
  portal2bAmounts: ReconciliationAmountSet | null;
  deltaTxvalPaise: number;
  deltaIgstPaise: number;
  deltaCgstPaise: number;
  deltaSgstPaise: number;
  deltaTotalTaxPaise: number;
  dateDiffDays: number | null;
  recommendedBucket: ReconcileItcBucket | null;
  activeBucket: ReconcileItcBucket | null;
  reason: string;
}

export interface ReconciliationResult {
  gstin: string;
  fp: string;
  targetFps: string[];
  tolerancePaise: number;
  rows: ReconciliationRow[];
  summary: {
    totalBooksCount: number;
    total2bCount: number;
    exactMatchCount: number;
    valueMismatchCount: number;
    dateOrHeadMismatchCount: number;
    onlyInBooksCount: number;
    onlyIn2bCount: number;
    booksTxvalPaise: number;
    booksTaxPaise: number;
    portal2bTxvalPaise: number;
    portal2bTaxPaise: number;
    matchedTaxPaise: number;
    mismatchTaxDeltaPaise: number;
    onlyInBooksTaxPaise: number;
    onlyIn2bTaxPaise: number;
    claimableItcPaise: number;
    heldItcPaise: number;
    blockedItcPaise: number;
    rcmItcPaise: number;
  };
  suggestedLinks: {
    portal2bEntryId: string;
    invoiceId: string;
  }[];
  suggestedDecisions: {
    invoiceId: string;
    fp: string;
    bucket: ReconcileItcBucket;
    reason: string;
  }[];
}

function getIsoFp(isoDate: string): string {
  const [year, month] = isoDate.split('-');
  return `${month}${year}`;
}

function computeDateDiffDays(aIso: string, bIso: string): number | null {
  const aMs = Date.parse(`${aIso}T00:00:00Z`);
  const bMs = Date.parse(`${bIso}T00:00:00Z`);
  if (!Number.isFinite(aMs) || !Number.isFinite(bMs)) return null;
  return Math.round(Math.abs(aMs - bMs) / (1000 * 60 * 60 * 24));
}

function sumBookAmounts(inv: ReconcileBookInvoice): ReconciliationAmountSet {
  const sign = inv.header.doc_type === 'CREDIT_NOTE' ? -1 : 1;
  let txvalPaise = 0;
  let igstPaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let cessPaise = 0;

  for (const line of inv.lines) {
    txvalPaise += sign * toPaise(line.txval);
    igstPaise += sign * toPaise(line.iamt);
    cgstPaise += sign * toPaise(line.camt);
    sgstPaise += sign * toPaise(line.samt);
    cessPaise += sign * toPaise(line.csamt ?? 0);
  }

  return {
    txvalPaise,
    igstPaise,
    cgstPaise,
    sgstPaise,
    cessPaise,
    totalTaxPaise: igstPaise + cgstPaise + sgstPaise + cessPaise,
  };
}

function sumPortalAmounts(entry: ReconcilePortal2bEntry): ReconciliationAmountSet {
  const txvalPaise = toPaise(entry.txval);
  const igstPaise = toPaise(entry.igst);
  const cgstPaise = toPaise(entry.cgst);
  const sgstPaise = toPaise(entry.sgst);
  return {
    txvalPaise,
    igstPaise,
    cgstPaise,
    sgstPaise,
    cessPaise: 0,
    totalTaxPaise: igstPaise + cgstPaise + sgstPaise,
  };
}

function isFuzzyInumMatch(aNorm: string, bNorm: string): boolean {
  if (!aNorm || !bNorm) return false;
  if (aNorm === bNorm) return true;
  const collapseZeros = (s: string) => s.replace(/([A-Z])0+(?=[1-9])/g, '$1');
  if (collapseZeros(aNorm) === collapseZeros(bNorm)) return true;
  if (aNorm.length >= 4 && bNorm.length >= 4) {
    return aNorm.endsWith(bNorm) || bNorm.endsWith(aNorm);
  }
  return false;
}

function evaluateMatchedPair(params: {
  book: ReconcileBookInvoice;
  bookAmounts: ReconciliationAmountSet;
  entry: ReconcilePortal2bEntry;
  portalAmounts: ReconciliationAmountSet;
  tolerancePaise: number;
  matchConfidence: 'EXACT_KEY' | 'FUZZY_INUM';
}): ReconciliationRow {
  const { book, bookAmounts, entry, portalAmounts, tolerancePaise, matchConfidence } = params;

  const deltaTxvalPaise = bookAmounts.txvalPaise - portalAmounts.txvalPaise;
  const deltaIgstPaise = bookAmounts.igstPaise - portalAmounts.igstPaise;
  const deltaCgstPaise = bookAmounts.cgstPaise - portalAmounts.cgstPaise;
  const deltaSgstPaise = bookAmounts.sgstPaise - portalAmounts.sgstPaise;
  const deltaTotalTaxPaise = bookAmounts.totalTaxPaise - portalAmounts.totalTaxPaise;
  const dateDiffDays = computeDateDiffDays(book.header.idt, entry.idt);

  const txWithinTol = Math.abs(deltaTxvalPaise) <= tolerancePaise;
  const headTaxesWithinTol =
    Math.abs(deltaIgstPaise) <= tolerancePaise &&
    Math.abs(deltaCgstPaise) <= tolerancePaise &&
    Math.abs(deltaSgstPaise) <= tolerancePaise;
  const totalTaxWithinTol = Math.abs(deltaTotalTaxPaise) <= tolerancePaise;

  let status: ReconciliationMatchStatus;
  let recommendedBucket: ReconcileItcBucket;
  let reason: string;

  if (book.header.rchrg === 'Y') {
    status = txWithinTol && headTaxesWithinTol ? 'EXACT_MATCH' : 'VALUE_MISMATCH';
    recommendedBucket = 'RCM';
    reason =
      status === 'EXACT_MATCH'
        ? 'RCM inward supply matched with 2B; pay tax in cash & claim 4(A)(3) ITC.'
        : `RCM inward supply has value/tax delta of ₹${fromPaise(deltaTotalTaxPaise)} vs 2B.`;
  } else if (!txWithinTol || !totalTaxWithinTol) {
    status = 'VALUE_MISMATCH';
    recommendedBucket = 'HOLD';
    reason = `Tax/value mismatch vs GSTR-2B (Taxable Δ ₹${fromPaise(deltaTxvalPaise)}, Tax Δ ₹${fromPaise(deltaTotalTaxPaise)}).`;
  } else if (!headTaxesWithinTol || matchConfidence === 'FUZZY_INUM' || (dateDiffDays !== null && dateDiffDays > 5)) {
    status = 'DATE_OR_HEAD_MISMATCH';
    recommendedBucket = 'HOLD';
    const reasons: string[] = [];
    if (!headTaxesWithinTol) reasons.push('IGST/CGST/SGST tax-head split differs from 2B');
    if (matchConfidence === 'FUZZY_INUM') reasons.push(`invoice no. fuzzy-matched (${book.header.inum} vs ${entry.inum})`);
    if (dateDiffDays !== null && dateDiffDays > 5) reasons.push(`invoice date differs by ${dateDiffDays} day(s)`);
    reason = `Review required: ${reasons.join('; ')}.`;
  } else {
    status = 'EXACT_MATCH';
    recommendedBucket = 'CLAIM';
    reason =
      Math.abs(deltaTotalTaxPaise) === 0 && Math.abs(deltaTxvalPaise) === 0
        ? 'Exact match with GSTR-2B across GSTIN, invoice number, taxable value, and tax heads.'
        : `Matched within rounding tolerance (Tax Δ ₹${fromPaise(deltaTotalTaxPaise)}).`;
  }

  // Respect explicit manual BLOCKED_17_5 or RCM overrides if already decided
  const activeBucket: ReconcileItcBucket =
    book.existingItcBucket === 'BLOCKED_17_5'
      ? 'BLOCKED_17_5'
      : book.existingItcBucket === 'RCM'
        ? 'RCM'
        : book.existingItcBucket ?? recommendedBucket;

  return {
    rowKey: `match:${book.id}:${entry.id}`,
    status,
    matchConfidence,
    supplierGstin: book.header.supplier_gstin,
    normalizedInum: normalizeInum(book.header.inum),
    fp: entry.fp || getIsoFp(book.header.idt),
    bookInvoiceId: book.id,
    bookInum: book.header.inum,
    bookIdt: book.header.idt,
    bookDocType: book.header.doc_type,
    bookRchrg: book.header.rchrg,
    bookAmounts,
    portal2bId: entry.id,
    portal2bInum: entry.inum,
    portal2bIdt: entry.idt,
    portal2bAmounts: portalAmounts,
    deltaTxvalPaise,
    deltaIgstPaise,
    deltaCgstPaise,
    deltaSgstPaise,
    deltaTotalTaxPaise,
    dateDiffDays,
    recommendedBucket,
    activeBucket,
    reason,
  };
}

export function reconcilePurchaseRegister(params: {
  gstin: string;
  fp: string;
  targetFps: string[];
  purchaseInvoices: ReadonlyArray<ReconcileBookInvoice>;
  portal2bEntries: ReadonlyArray<ReconcilePortal2bEntry>;
  tolerancePaise?: number;
}): ReconciliationResult {
  const tolerancePaise = Math.max(0, Math.round(params.tolerancePaise ?? 100)); // Default ₹1.00 tolerance
  const targetFpSet = new Set(params.targetFps);

  const books = params.purchaseInvoices.filter((inv) =>
    targetFpSet.has(getIsoFp(inv.header.idt)),
  );
  const entries = params.portal2bEntries.filter((e) => targetFpSet.has(e.fp));

  const bookData = books.map((book) => ({
    book,
    amounts: sumBookAmounts(book),
    ctin: book.header.supplier_gstin.trim().toUpperCase(),
    normInum: normalizeInum(book.header.inum),
  }));

  const portalData = entries.map((entry) => ({
    entry,
    amounts: sumPortalAmounts(entry),
    ctin: entry.ctin.trim().toUpperCase(),
    normInum: normalizeInum(entry.inum),
  }));

  const matchedBookIds = new Set<string>();
  const matchedPortalIds = new Set<string>();
  const rows: ReconciliationRow[] = [];
  const suggestedLinks: { portal2bEntryId: string; invoiceId: string }[] = [];

  // Index portal entries by supplier + normalized invoice number
  const portalByExactKey = new Map<string, typeof portalData>();
  for (const p of portalData) {
    const key = `${p.ctin}::${p.normInum}`;
    const list = portalByExactKey.get(key) ?? [];
    list.push(p);
    portalByExactKey.set(key, list);
  }

  // Pass 1: Exact Supplier GSTIN + Normalized Invoice Number
  for (const b of bookData) {
    const key = `${b.ctin}::${b.normInum}`;
    const candidates = (portalByExactKey.get(key) ?? []).filter(
      (p) => !matchedPortalIds.has(p.entry.id),
    );
    if (candidates.length === 0) continue;

    // Pick closest tax amount if duplicate invoice numbers appear across months
    candidates.sort(
      (x, y) =>
        Math.abs(b.amounts.totalTaxPaise - x.amounts.totalTaxPaise) -
        Math.abs(b.amounts.totalTaxPaise - y.amounts.totalTaxPaise),
    );
    const chosen = candidates[0];
    matchedBookIds.add(b.book.id);
    matchedPortalIds.add(chosen.entry.id);

    suggestedLinks.push({ portal2bEntryId: chosen.entry.id, invoiceId: b.book.id });
    rows.push(
      evaluateMatchedPair({
        book: b.book,
        bookAmounts: b.amounts,
        entry: chosen.entry,
        portalAmounts: chosen.amounts,
        tolerancePaise,
        matchConfidence: 'EXACT_KEY',
      }),
    );
  }

  // Pass 2: Fuzzy invoice number suffix/prefix or exact same-day amount match per supplier GSTIN
  for (const b of bookData) {
    if (matchedBookIds.has(b.book.id)) continue;

    const sameSupplierUnmatched = portalData.filter(
      (p) => !matchedPortalIds.has(p.entry.id) && p.ctin === b.ctin,
    );
    if (sameSupplierUnmatched.length === 0) continue;

    const fuzzyCandidate = sameSupplierUnmatched.find((p) => {
      if (isFuzzyInumMatch(b.normInum, p.normInum)) return true;
      const sameDate = b.book.header.idt === p.entry.idt;
      const sameTax = Math.abs(b.amounts.totalTaxPaise - p.amounts.totalTaxPaise) <= tolerancePaise;
      const sameTxval = Math.abs(b.amounts.txvalPaise - p.amounts.txvalPaise) <= tolerancePaise;
      return sameDate && sameTax && sameTxval;
    });

    if (fuzzyCandidate) {
      matchedBookIds.add(b.book.id);
      matchedPortalIds.add(fuzzyCandidate.entry.id);
      suggestedLinks.push({ portal2bEntryId: fuzzyCandidate.entry.id, invoiceId: b.book.id });
      rows.push(
        evaluateMatchedPair({
          book: b.book,
          bookAmounts: b.amounts,
          entry: fuzzyCandidate.entry,
          portalAmounts: fuzzyCandidate.amounts,
          tolerancePaise,
          matchConfidence: 'FUZZY_INUM',
        }),
      );
    }
  }

  // Pass 3: Purchase Register only (Missing in GSTR-2B)
  for (const b of bookData) {
    if (matchedBookIds.has(b.book.id)) continue;

    const recommendedBucket: ReconcileItcBucket =
      b.book.existingItcBucket === 'BLOCKED_17_5'
        ? 'BLOCKED_17_5'
        : b.book.header.rchrg === 'Y'
          ? 'RCM'
          : 'HOLD';

    const activeBucket: ReconcileItcBucket =
      b.book.existingItcBucket ?? recommendedBucket;

    const reason =
      recommendedBucket === 'BLOCKED_17_5'
        ? 'Blocked under Sec 17(5); excluded from ITC claim.'
        : recommendedBucket === 'RCM'
          ? 'Inward RCM supply recorded in books; not present in B2B GSTR-2B.'
          : 'Invoice present in purchase register but missing in GSTR-2B (hold ITC until vendor files GSTR-1).';

    rows.push({
      rowKey: `book:${b.book.id}`,
      status: 'ONLY_IN_BOOKS',
      matchConfidence: 'UNMATCHED',
      supplierGstin: b.ctin,
      normalizedInum: b.normInum,
      fp: getIsoFp(b.book.header.idt),
      bookInvoiceId: b.book.id,
      bookInum: b.book.header.inum,
      bookIdt: b.book.header.idt,
      bookDocType: b.book.header.doc_type,
      bookRchrg: b.book.header.rchrg,
      bookAmounts: b.amounts,
      portal2bId: null,
      portal2bInum: null,
      portal2bIdt: null,
      portal2bAmounts: null,
      deltaTxvalPaise: b.amounts.txvalPaise,
      deltaIgstPaise: b.amounts.igstPaise,
      deltaCgstPaise: b.amounts.cgstPaise,
      deltaSgstPaise: b.amounts.sgstPaise,
      deltaTotalTaxPaise: b.amounts.totalTaxPaise,
      dateDiffDays: null,
      recommendedBucket,
      activeBucket,
      reason,
    });
  }

  // Pass 4: GSTR-2B only (Missing in Purchase Register)
  for (const p of portalData) {
    if (matchedPortalIds.has(p.entry.id)) continue;

    rows.push({
      rowKey: `2b:${p.entry.id}`,
      status: 'ONLY_IN_2B',
      matchConfidence: 'UNMATCHED',
      supplierGstin: p.ctin,
      normalizedInum: p.normInum,
      fp: p.entry.fp,
      bookInvoiceId: null,
      bookInum: null,
      bookIdt: null,
      bookDocType: null,
      bookRchrg: null,
      bookAmounts: null,
      portal2bId: p.entry.id,
      portal2bInum: p.entry.inum,
      portal2bIdt: p.entry.idt,
      portal2bAmounts: p.amounts,
      deltaTxvalPaise: -p.amounts.txvalPaise,
      deltaIgstPaise: -p.amounts.igstPaise,
      deltaCgstPaise: -p.amounts.cgstPaise,
      deltaSgstPaise: -p.amounts.sgstPaise,
      deltaTotalTaxPaise: -p.amounts.totalTaxPaise,
      dateDiffDays: null,
      recommendedBucket: null,
      activeBucket: null,
      reason: 'Reported by vendor in GSTR-2B, but missing from your approved purchase register.',
    });
  }

  const statusPriority: Record<ReconciliationMatchStatus, number> = {
    VALUE_MISMATCH: 1,
    DATE_OR_HEAD_MISMATCH: 2,
    ONLY_IN_BOOKS: 3,
    ONLY_IN_2B: 4,
    EXACT_MATCH: 5,
  };
  rows.sort(
    (a, b) =>
      statusPriority[a.status] - statusPriority[b.status] ||
      a.supplierGstin.localeCompare(b.supplierGstin) ||
      a.normalizedInum.localeCompare(b.normalizedInum),
  );

  // Summary aggregation
  let exactMatchCount = 0;
  let valueMismatchCount = 0;
  let dateOrHeadMismatchCount = 0;
  let onlyInBooksCount = 0;
  let onlyIn2bCount = 0;

  let booksTxvalPaise = 0;
  let booksTaxPaise = 0;
  let portal2bTxvalPaise = 0;
  let portal2bTaxPaise = 0;
  let matchedTaxPaise = 0;
  let mismatchTaxDeltaPaise = 0;
  let onlyInBooksTaxPaise = 0;
  let onlyIn2bTaxPaise = 0;
  let claimableItcPaise = 0;
  let heldItcPaise = 0;
  let blockedItcPaise = 0;
  let rcmItcPaise = 0;

  const suggestedDecisions: {
    invoiceId: string;
    fp: string;
    bucket: ReconcileItcBucket;
    reason: string;
  }[] = [];

  for (const row of rows) {
    if (row.bookAmounts) {
      booksTxvalPaise += row.bookAmounts.txvalPaise;
      booksTaxPaise += row.bookAmounts.totalTaxPaise;
    }
    if (row.portal2bAmounts) {
      portal2bTxvalPaise += row.portal2bAmounts.txvalPaise;
      portal2bTaxPaise += row.portal2bAmounts.totalTaxPaise;
    }

    if (row.status === 'EXACT_MATCH') {
      exactMatchCount += 1;
      matchedTaxPaise += row.bookAmounts?.totalTaxPaise ?? 0;
    } else if (row.status === 'VALUE_MISMATCH') {
      valueMismatchCount += 1;
      mismatchTaxDeltaPaise += Math.abs(row.deltaTotalTaxPaise);
    } else if (row.status === 'DATE_OR_HEAD_MISMATCH') {
      dateOrHeadMismatchCount += 1;
      mismatchTaxDeltaPaise += Math.abs(row.deltaTotalTaxPaise);
    } else if (row.status === 'ONLY_IN_BOOKS') {
      onlyInBooksCount += 1;
      onlyInBooksTaxPaise += row.bookAmounts?.totalTaxPaise ?? 0;
    } else if (row.status === 'ONLY_IN_2B') {
      onlyIn2bCount += 1;
      onlyIn2bTaxPaise += row.portal2bAmounts?.totalTaxPaise ?? 0;
    }

    if (row.bookInvoiceId && row.bookAmounts) {
      const tax = row.bookAmounts.totalTaxPaise;
      if (row.activeBucket === 'CLAIM') claimableItcPaise += tax;
      else if (row.activeBucket === 'HOLD') heldItcPaise += tax;
      else if (row.activeBucket === 'BLOCKED_17_5') blockedItcPaise += tax;
      else if (row.activeBucket === 'RCM') rcmItcPaise += tax;

      if (row.recommendedBucket) {
        suggestedDecisions.push({
          invoiceId: row.bookInvoiceId,
          fp: row.fp,
          bucket: row.recommendedBucket,
          reason: row.reason,
        });
      }
    }
  }

  return {
    gstin: params.gstin,
    fp: params.fp,
    targetFps: params.targetFps,
    tolerancePaise,
    rows,
    summary: {
      totalBooksCount: books.length,
      total2bCount: entries.length,
      exactMatchCount,
      valueMismatchCount,
      dateOrHeadMismatchCount,
      onlyInBooksCount,
      onlyIn2bCount,
      booksTxvalPaise,
      booksTaxPaise,
      portal2bTxvalPaise,
      portal2bTaxPaise,
      matchedTaxPaise,
      mismatchTaxDeltaPaise,
      onlyInBooksTaxPaise,
      onlyIn2bTaxPaise,
      claimableItcPaise,
      heldItcPaise,
      blockedItcPaise,
      rcmItcPaise,
    },
    suggestedLinks,
    suggestedDecisions,
  };
}
