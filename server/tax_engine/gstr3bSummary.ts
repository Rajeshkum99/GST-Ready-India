/**
 * Pure TypeScript GSTR-3B Summary Computation Engine.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * Implements Table 3.1 (Outward + RCM Inward), Table 4 (Eligible ITC vs Blocked/Held + GSTR-2B reference),
 * and Table 6.1 (Rule 88A / Section 49(5) cross-utilization & cash payable) strictly in integer paise.
 */

import { fromPaise, toPaise } from './paise.ts';
import type {
  FilingScheme,
  InvoiceHeaderInput,
  InvoiceLineInput,
} from './validators.ts';

export type Gstr3bItcBucket = 'CLAIM' | 'HOLD' | 'BLOCKED_17_5' | 'RCM';

export interface Gstr3bInputInvoice {
  id: string;
  header: InvoiceHeaderInput;
  lines: ReadonlyArray<InvoiceLineInput>;
  itcBucket?: Gstr3bItcBucket | null;
}

export interface Gstr3bPortal2bEntry {
  id: string;
  ctin: string;
  inum: string;
  idt: string;
  txval: string | number;
  igst: string | number;
  cgst: string | number;
  sgst: string | number;
}

export interface TaxBucketPaise {
  docCount: number;
  txvalPaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  totalTaxPaise: number;
}

export type TaxHead = 'IGST' | 'CGST' | 'SGST' | 'CESS' | 'TOTAL';

export interface Gstr3bTable6Row {
  head: TaxHead;
  outwardTaxPaise: number;
  rcmTaxPaise: number;
  totalTaxPayablePaise: number;
  paidViaIgstItcPaise: number;
  paidViaCgstItcPaise: number;
  paidViaSgstItcPaise: number;
  paidViaCessItcPaise: number;
  totalItcUtilizedPaise: number;
  netCashPayablePaise: number;
  closingItcPaise: number;
}

export interface Gstr3bLedgerInvoiceRow {
  id: string;
  direction: 'OUTWARD' | 'INWARD';
  inum: string;
  idt: string;
  fp: string;
  docType: string;
  counterpartyGstin: string | null;
  category: string;
  rchrg: 'Y' | 'N';
  sign: 1 | -1;
  txvalPaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  totalTaxPaise: number;
  valPaise: number;
  itcBucket: Gstr3bItcBucket | null;
}

export interface Gstr3bSummaryResult {
  gstin: string;
  fp: string;
  targetFps: string[];
  filingScheme: FilingScheme;
  table31: {
    outwardTaxable: TaxBucketPaise; // 3.1(a)
    outwardZeroRated: TaxBucketPaise; // 3.1(b)
    outwardNilExempt: TaxBucketPaise; // 3.1(c)
    inwardRcm: TaxBucketPaise; // 3.1(d)
    totalLiability: TaxBucketPaise;
  };
  table4: {
    rcmItc: TaxBucketPaise; // 4(A)(3)
    allOtherItc: TaxBucketPaise; // 4(A)(5)
    heldItc: TaxBucketPaise; // Held pending 2B reconciliation
    blocked175Itc: TaxBucketPaise; // 4(D)(1) / Sec 17(5)
    netEligibleItc: TaxBucketPaise; // 4(C) = 4(A)(3) + 4(A)(5)
    gstr2bReference: TaxBucketPaise;
    ledgerVs2bDiffPaise: number;
  };
  table6: Gstr3bTable6Row[];
  outwardBreakup: {
    b2b: TaxBucketPaise;
    b2cl: TaxBucketPaise;
    b2cs: TaxBucketPaise;
    creditDebitNotes: TaxBucketPaise;
    nilExempt: TaxBucketPaise;
  };
  outwardRows: Gstr3bLedgerInvoiceRow[];
  inwardRows: Gstr3bLedgerInvoiceRow[];
  totals: {
    outwardTaxablePaise: number;
    outwardTaxPaise: number;
    rcmTaxablePaise: number;
    rcmTaxPaise: number;
    inwardTaxablePaise: number;
    inwardGrossTaxPaise: number;
    eligibleItcPaise: number;
    itcUtilizedPaise: number;
    cashPayablePaise: number;
    closingItcPaise: number;
  };
}

function emptyBucket(): TaxBucketPaise {
  return {
    docCount: 0,
    txvalPaise: 0,
    igstPaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    cessPaise: 0,
    totalTaxPaise: 0,
  };
}

function addToBucket(
  bucket: TaxBucketPaise,
  amounts: {
    txvalPaise: number;
    igstPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    cessPaise: number;
  },
  sign: 1 | -1 = 1,
): void {
  bucket.docCount += 1;
  bucket.txvalPaise += sign * amounts.txvalPaise;
  bucket.igstPaise += sign * amounts.igstPaise;
  bucket.cgstPaise += sign * amounts.cgstPaise;
  bucket.sgstPaise += sign * amounts.sgstPaise;
  bucket.cessPaise += sign * amounts.cessPaise;
  bucket.totalTaxPaise =
    bucket.igstPaise + bucket.cgstPaise + bucket.sgstPaise + bucket.cessPaise;
}

function mergeBuckets(a: TaxBucketPaise, b: TaxBucketPaise): TaxBucketPaise {
  const igstPaise = a.igstPaise + b.igstPaise;
  const cgstPaise = a.cgstPaise + b.cgstPaise;
  const sgstPaise = a.sgstPaise + b.sgstPaise;
  const cessPaise = a.cessPaise + b.cessPaise;
  return {
    docCount: a.docCount + b.docCount,
    txvalPaise: a.txvalPaise + b.txvalPaise,
    igstPaise,
    cgstPaise,
    sgstPaise,
    cessPaise,
    totalTaxPaise: igstPaise + cgstPaise + sgstPaise + cessPaise,
  };
}

function getIsoFp(isoDate: string): string {
  const [year, month] = isoDate.split('-');
  return `${month}${year}`;
}

function sumInvoiceLinesPaise(lines: ReadonlyArray<InvoiceLineInput>) {
  let txvalPaise = 0;
  let igstPaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let cessPaise = 0;
  let allZeroRate = true;

  for (const line of lines) {
    const rate = Number(line.rate ?? 0);
    const tx = toPaise(line.txval);
    const i = toPaise(line.iamt);
    const c = toPaise(line.camt);
    const s = toPaise(line.samt);
    const cs = toPaise(line.csamt ?? 0);

    txvalPaise += tx;
    igstPaise += i;
    cgstPaise += c;
    sgstPaise += s;
    cessPaise += cs;

    if (rate > 0 || i > 0 || c > 0 || s > 0 || cs > 0) {
      allZeroRate = false;
    }
  }

  return {
    txvalPaise,
    igstPaise,
    cgstPaise,
    sgstPaise,
    cessPaise,
    totalTaxPaise: igstPaise + cgstPaise + sgstPaise + cessPaise,
    allZeroRate,
  };
}

function classifyOutwardCategory(
  inv: Gstr3bInputInvoice,
  supplierStateCode: string,
  allZeroRate: boolean,
): string {
  if (inv.header.doc_type === 'CREDIT_NOTE' || inv.header.doc_type === 'DEBIT_NOTE') {
    return inv.header.recipient_gstin ? 'CDNR' : 'CDNUR';
  }
  if (inv.header.doc_type === 'BILL_OF_SUPPLY' || allZeroRate) {
    return 'NIL_EXEMPT';
  }
  if (inv.header.recipient_gstin) {
    return 'B2B';
  }
  const valPaise = toPaise(inv.header.val);
  if (inv.header.pos !== supplierStateCode && valPaise > 250_000 * 100) {
    return 'B2CL';
  }
  return 'B2CS';
}

export function computeGstr3bSummary(params: {
  gstin: string;
  fp: string;
  targetFps: string[];
  filingScheme: FilingScheme;
  stateCode: string;
  outwardInvoices: ReadonlyArray<Gstr3bInputInvoice>;
  inwardInvoices: ReadonlyArray<Gstr3bInputInvoice>;
  portal2bEntries?: ReadonlyArray<Gstr3bPortal2bEntry>;
}): Gstr3bSummaryResult {
  const targetFpSet = new Set(params.targetFps);

  const outwardTaxable = emptyBucket();
  const outwardZeroRated = emptyBucket();
  const outwardNilExempt = emptyBucket();
  const inwardRcm = emptyBucket();

  const b2bBucket = emptyBucket();
  const b2clBucket = emptyBucket();
  const b2csBucket = emptyBucket();
  const cdnBucket = emptyBucket();
  const nilExemptBucket = emptyBucket();

  const rcmItc = emptyBucket();
  const allOtherItc = emptyBucket();
  const heldItc = emptyBucket();
  const blocked175Itc = emptyBucket();
  const gstr2bReference = emptyBucket();

  const outwardRows: Gstr3bLedgerInvoiceRow[] = [];
  const inwardRows: Gstr3bLedgerInvoiceRow[] = [];

  // 1. Process Outward Invoices
  for (const inv of params.outwardInvoices) {
    const invFp = getIsoFp(inv.header.idt);
    if (!targetFpSet.has(invFp)) continue;

    const sign: 1 | -1 = inv.header.doc_type === 'CREDIT_NOTE' ? -1 : 1;
    const sums = sumInvoiceLinesPaise(inv.lines);
    const valPaise = toPaise(inv.header.val);
    const isNilExempt =
      inv.header.doc_type === 'BILL_OF_SUPPLY' ||
      (sums.allZeroRate && sums.totalTaxPaise === 0);

    const category = classifyOutwardCategory(inv, params.stateCode, sums.allZeroRate);

    if (isNilExempt) {
      addToBucket(outwardNilExempt, sums, sign);
      addToBucket(nilExemptBucket, sums, sign);
    } else {
      addToBucket(outwardTaxable, sums, sign);
      if (category === 'B2B') addToBucket(b2bBucket, sums, sign);
      else if (category === 'B2CL') addToBucket(b2clBucket, sums, sign);
      else if (category === 'B2CS') addToBucket(b2csBucket, sums, sign);
      else addToBucket(cdnBucket, sums, sign);
    }

    outwardRows.push({
      id: inv.id,
      direction: 'OUTWARD',
      inum: inv.header.inum,
      idt: inv.header.idt,
      fp: invFp,
      docType: inv.header.doc_type,
      counterpartyGstin: inv.header.recipient_gstin ?? null,
      category,
      rchrg: inv.header.rchrg,
      sign,
      txvalPaise: sign * sums.txvalPaise,
      igstPaise: sign * sums.igstPaise,
      cgstPaise: sign * sums.cgstPaise,
      sgstPaise: sign * sums.sgstPaise,
      cessPaise: sign * sums.cessPaise,
      totalTaxPaise: sign * sums.totalTaxPaise,
      valPaise: sign * valPaise,
      itcBucket: null,
    });
  }

  // 2. Process Inward Invoices (Purchases + Reverse Charge)
  let inwardTaxableGrossPaise = 0;
  let inwardTaxGrossPaise = 0;

  for (const inv of params.inwardInvoices) {
    const invFp = getIsoFp(inv.header.idt);
    if (!targetFpSet.has(invFp)) continue;

    const sign: 1 | -1 = inv.header.doc_type === 'CREDIT_NOTE' ? -1 : 1;
    const sums = sumInvoiceLinesPaise(inv.lines);
    const valPaise = toPaise(inv.header.val);
    const bucket = inv.itcBucket ?? null;

    inwardTaxableGrossPaise += sign * sums.txvalPaise;
    inwardTaxGrossPaise += sign * sums.totalTaxPaise;

    const isRcm = inv.header.rchrg === 'Y' || bucket === 'RCM';
    if (isRcm) {
      // RCM output liability always belongs in Table 3.1(d)
      addToBucket(inwardRcm, sums, sign);
    }

    let category = 'ITC_CLAIM_4A5';
    if (bucket === 'BLOCKED_17_5') {
      category = 'BLOCKED_17_5';
      addToBucket(blocked175Itc, sums, sign);
    } else if (bucket === 'HOLD') {
      category = 'ITC_HELD';
      addToBucket(heldItc, sums, sign);
    } else if (isRcm) {
      category = 'RCM_3_1_D';
      addToBucket(rcmItc, sums, sign);
    } else {
      category = bucket === 'CLAIM' ? 'ITC_CLAIM_4A5' : 'LEDGER_ITC';
      addToBucket(allOtherItc, sums, sign);
    }

    inwardRows.push({
      id: inv.id,
      direction: 'INWARD',
      inum: inv.header.inum,
      idt: inv.header.idt,
      fp: invFp,
      docType: inv.header.doc_type,
      counterpartyGstin: inv.header.supplier_gstin,
      category,
      rchrg: inv.header.rchrg,
      sign,
      txvalPaise: sign * sums.txvalPaise,
      igstPaise: sign * sums.igstPaise,
      cgstPaise: sign * sums.cgstPaise,
      sgstPaise: sign * sums.sgstPaise,
      cessPaise: sign * sums.cessPaise,
      totalTaxPaise: sign * sums.totalTaxPaise,
      valPaise: sign * valPaise,
      itcBucket: bucket,
    });
  }

  // 3. Process synced GSTR-2B Reference Entries
  for (const entry of params.portal2bEntries ?? []) {
    addToBucket(
      gstr2bReference,
      {
        txvalPaise: toPaise(entry.txval),
        igstPaise: toPaise(entry.igst),
        cgstPaise: toPaise(entry.cgst),
        sgstPaise: toPaise(entry.sgst),
        cessPaise: 0,
      },
      1,
    );
  }

  const netEligibleItc = mergeBuckets(rcmItc, allOtherItc);
  const totalLiability = mergeBuckets(
    mergeBuckets(outwardTaxable, outwardZeroRated),
    mergeBuckets(outwardNilExempt, inwardRcm),
  );

  // 4. Table 6.1: Statutory Rule 88A / Section 49(5) ITC Cross-Utilization Offset
  // RCM liability cannot be paid using ITC -> paid strictly in cash.
  const outIgst = Math.max(0, outwardTaxable.igstPaise + outwardZeroRated.igstPaise);
  const outCgst = Math.max(0, outwardTaxable.cgstPaise + outwardZeroRated.cgstPaise);
  const outSgst = Math.max(0, outwardTaxable.sgstPaise + outwardZeroRated.sgstPaise);
  const outCess = Math.max(0, outwardTaxable.cessPaise + outwardZeroRated.cessPaise);

  const rcmIgst = Math.max(0, inwardRcm.igstPaise);
  const rcmCgst = Math.max(0, inwardRcm.cgstPaise);
  const rcmSgst = Math.max(0, inwardRcm.sgstPaise);
  const rcmCess = Math.max(0, inwardRcm.cessPaise);

  let availIgstItc = Math.max(0, netEligibleItc.igstPaise);
  let availCgstItc = Math.max(0, netEligibleItc.cgstPaise);
  let availSgstItc = Math.max(0, netEligibleItc.sgstPaise);
  let availCessItc = Math.max(0, netEligibleItc.cessPaise);

  let remOutIgst = outIgst;
  let remOutCgst = outCgst;
  let remOutSgst = outSgst;
  let remOutCess = outCess;

  // Step 1: Exhaust IGST ITC completely first -> IGST, then CGST, then SGST
  const igstViaIgst = Math.min(availIgstItc, remOutIgst);
  availIgstItc -= igstViaIgst;
  remOutIgst -= igstViaIgst;

  const cgstViaIgst = Math.min(availIgstItc, remOutCgst);
  availIgstItc -= cgstViaIgst;
  remOutCgst -= cgstViaIgst;

  const sgstViaIgst = Math.min(availIgstItc, remOutSgst);
  availIgstItc -= sgstViaIgst;
  remOutSgst -= sgstViaIgst;

  // Step 2: CGST ITC -> remaining CGST, then remaining IGST (never SGST)
  const cgstViaCgst = Math.min(availCgstItc, remOutCgst);
  availCgstItc -= cgstViaCgst;
  remOutCgst -= cgstViaCgst;

  const igstViaCgst = Math.min(availCgstItc, remOutIgst);
  availCgstItc -= igstViaCgst;
  remOutIgst -= igstViaCgst;

  // Step 3: SGST ITC -> remaining SGST, then remaining IGST (never CGST)
  const sgstViaSgst = Math.min(availSgstItc, remOutSgst);
  availSgstItc -= sgstViaSgst;
  remOutSgst -= sgstViaSgst;

  const igstViaSgst = Math.min(availSgstItc, remOutIgst);
  availSgstItc -= igstViaSgst;
  remOutIgst -= igstViaSgst;

  // Step 4: Cess ITC -> Cess liability only
  const cessViaCess = Math.min(availCessItc, remOutCess);
  availCessItc -= cessViaCess;
  remOutCess -= cessViaCess;

  const rowIgst: Gstr3bTable6Row = {
    head: 'IGST',
    outwardTaxPaise: outIgst,
    rcmTaxPaise: rcmIgst,
    totalTaxPayablePaise: outIgst + rcmIgst,
    paidViaIgstItcPaise: igstViaIgst,
    paidViaCgstItcPaise: igstViaCgst,
    paidViaSgstItcPaise: igstViaSgst,
    paidViaCessItcPaise: 0,
    totalItcUtilizedPaise: igstViaIgst + igstViaCgst + igstViaSgst,
    netCashPayablePaise: remOutIgst + rcmIgst,
    closingItcPaise: availIgstItc,
  };

  const rowCgst: Gstr3bTable6Row = {
    head: 'CGST',
    outwardTaxPaise: outCgst,
    rcmTaxPaise: rcmCgst,
    totalTaxPayablePaise: outCgst + rcmCgst,
    paidViaIgstItcPaise: cgstViaIgst,
    paidViaCgstItcPaise: cgstViaCgst,
    paidViaSgstItcPaise: 0,
    paidViaCessItcPaise: 0,
    totalItcUtilizedPaise: cgstViaIgst + cgstViaCgst,
    netCashPayablePaise: remOutCgst + rcmCgst,
    closingItcPaise: availCgstItc,
  };

  const rowSgst: Gstr3bTable6Row = {
    head: 'SGST',
    outwardTaxPaise: outSgst,
    rcmTaxPaise: rcmSgst,
    totalTaxPayablePaise: outSgst + rcmSgst,
    paidViaIgstItcPaise: sgstViaIgst,
    paidViaCgstItcPaise: 0,
    paidViaSgstItcPaise: sgstViaSgst,
    paidViaCessItcPaise: 0,
    totalItcUtilizedPaise: sgstViaIgst + sgstViaSgst,
    netCashPayablePaise: remOutSgst + rcmSgst,
    closingItcPaise: availSgstItc,
  };

  const rowCess: Gstr3bTable6Row = {
    head: 'CESS',
    outwardTaxPaise: outCess,
    rcmTaxPaise: rcmCess,
    totalTaxPayablePaise: outCess + rcmCess,
    paidViaIgstItcPaise: 0,
    paidViaCgstItcPaise: 0,
    paidViaSgstItcPaise: 0,
    paidViaCessItcPaise: cessViaCess,
    totalItcUtilizedPaise: cessViaCess,
    netCashPayablePaise: remOutCess + rcmCess,
    closingItcPaise: availCessItc,
  };

  const heads = [rowIgst, rowCgst, rowSgst, rowCess];
  const rowTotal: Gstr3bTable6Row = {
    head: 'TOTAL',
    outwardTaxPaise: heads.reduce((acc, r) => acc + r.outwardTaxPaise, 0),
    rcmTaxPaise: heads.reduce((acc, r) => acc + r.rcmTaxPaise, 0),
    totalTaxPayablePaise: heads.reduce((acc, r) => acc + r.totalTaxPayablePaise, 0),
    paidViaIgstItcPaise: heads.reduce((acc, r) => acc + r.paidViaIgstItcPaise, 0),
    paidViaCgstItcPaise: heads.reduce((acc, r) => acc + r.paidViaCgstItcPaise, 0),
    paidViaSgstItcPaise: heads.reduce((acc, r) => acc + r.paidViaSgstItcPaise, 0),
    paidViaCessItcPaise: heads.reduce((acc, r) => acc + r.paidViaCessItcPaise, 0),
    totalItcUtilizedPaise: heads.reduce((acc, r) => acc + r.totalItcUtilizedPaise, 0),
    netCashPayablePaise: heads.reduce((acc, r) => acc + r.netCashPayablePaise, 0),
    closingItcPaise: heads.reduce((acc, r) => acc + r.closingItcPaise, 0),
  };

  outwardRows.sort((a, b) => a.idt.localeCompare(b.idt) || a.inum.localeCompare(b.inum));
  inwardRows.sort((a, b) => a.idt.localeCompare(b.idt) || a.inum.localeCompare(b.inum));

  return {
    gstin: params.gstin,
    fp: params.fp,
    targetFps: params.targetFps,
    filingScheme: params.filingScheme,
    table31: {
      outwardTaxable,
      outwardZeroRated,
      outwardNilExempt,
      inwardRcm,
      totalLiability,
    },
    table4: {
      rcmItc,
      allOtherItc,
      heldItc,
      blocked175Itc,
      netEligibleItc,
      gstr2bReference,
      ledgerVs2bDiffPaise: allOtherItc.totalTaxPaise - gstr2bReference.totalTaxPaise,
    },
    table6: [...heads, rowTotal],
    outwardBreakup: {
      b2b: b2bBucket,
      b2cl: b2clBucket,
      b2cs: b2csBucket,
      creditDebitNotes: cdnBucket,
      nilExempt: nilExemptBucket,
    },
    outwardRows,
    inwardRows,
    totals: {
      outwardTaxablePaise: outwardTaxable.txvalPaise + outwardNilExempt.txvalPaise,
      outwardTaxPaise: outwardTaxable.totalTaxPaise,
      rcmTaxablePaise: inwardRcm.txvalPaise,
      rcmTaxPaise: inwardRcm.totalTaxPaise,
      inwardTaxablePaise: inwardTaxableGrossPaise,
      inwardGrossTaxPaise: inwardTaxGrossPaise,
      eligibleItcPaise: netEligibleItc.totalTaxPaise,
      itcUtilizedPaise: rowTotal.totalItcUtilizedPaise,
      cashPayablePaise: rowTotal.netCashPayablePaise,
      closingItcPaise: rowTotal.closingItcPaise,
    },
  };
}

function toRupeesNumber(paise: number): number {
  return Number(fromPaise(paise));
}

export function toGstr3bJsonPayload(summary: Gstr3bSummaryResult): Record<string, unknown> {
  const t31 = summary.table31;
  const t4 = summary.table4;
  const igstRow = summary.table6.find((r) => r.head === 'IGST')!;
  const cgstRow = summary.table6.find((r) => r.head === 'CGST')!;
  const sgstRow = summary.table6.find((r) => r.head === 'SGST')!;
  const cessRow = summary.table6.find((r) => r.head === 'CESS')!;

  return {
    gstin: summary.gstin,
    ret_period: summary.fp,
    sup_details: {
      osup_det: {
        txval: toRupeesNumber(t31.outwardTaxable.txvalPaise),
        iamt: toRupeesNumber(t31.outwardTaxable.igstPaise),
        camt: toRupeesNumber(t31.outwardTaxable.cgstPaise),
        samt: toRupeesNumber(t31.outwardTaxable.sgstPaise),
        csamt: toRupeesNumber(t31.outwardTaxable.cessPaise),
      },
      osup_zero: {
        txval: toRupeesNumber(t31.outwardZeroRated.txvalPaise),
        iamt: toRupeesNumber(t31.outwardZeroRated.igstPaise),
        csamt: toRupeesNumber(t31.outwardZeroRated.cessPaise),
      },
      osup_nil_exmp: {
        txval: toRupeesNumber(t31.outwardNilExempt.txvalPaise),
      },
      isup_rev: {
        txval: toRupeesNumber(t31.inwardRcm.txvalPaise),
        iamt: toRupeesNumber(t31.inwardRcm.igstPaise),
        camt: toRupeesNumber(t31.inwardRcm.cgstPaise),
        samt: toRupeesNumber(t31.inwardRcm.sgstPaise),
        csamt: toRupeesNumber(t31.inwardRcm.cessPaise),
      },
    },
    itc_elg: {
      itc_avl: [
        {
          ty: 'ISRC',
          iamt: toRupeesNumber(t4.rcmItc.igstPaise),
          camt: toRupeesNumber(t4.rcmItc.cgstPaise),
          samt: toRupeesNumber(t4.rcmItc.sgstPaise),
          csamt: toRupeesNumber(t4.rcmItc.cessPaise),
        },
        {
          ty: 'OTH',
          iamt: toRupeesNumber(t4.allOtherItc.igstPaise),
          camt: toRupeesNumber(t4.allOtherItc.cgstPaise),
          samt: toRupeesNumber(t4.allOtherItc.sgstPaise),
          csamt: toRupeesNumber(t4.allOtherItc.cessPaise),
        },
      ],
      itc_net: {
        iamt: toRupeesNumber(t4.netEligibleItc.igstPaise),
        camt: toRupeesNumber(t4.netEligibleItc.cgstPaise),
        samt: toRupeesNumber(t4.netEligibleItc.sgstPaise),
        csamt: toRupeesNumber(t4.netEligibleItc.cessPaise),
      },
      itc_inelg: [
        {
          ty: 'RUL',
          iamt: toRupeesNumber(t4.blocked175Itc.igstPaise),
          camt: toRupeesNumber(t4.blocked175Itc.cgstPaise),
          samt: toRupeesNumber(t4.blocked175Itc.sgstPaise),
          csamt: toRupeesNumber(t4.blocked175Itc.cessPaise),
        },
      ],
    },
    tx_pmt: {
      tx_py: [
        {
          trans_typ: 30002,
          liab_ldg_id: 0,
          igst: { tx: toRupeesNumber(igstRow.totalTaxPayablePaise), intr: 0, fee: 0 },
          cgst: { tx: toRupeesNumber(cgstRow.totalTaxPayablePaise), intr: 0, fee: 0 },
          sgst: { tx: toRupeesNumber(sgstRow.totalTaxPayablePaise), intr: 0, fee: 0 },
          cess: { tx: toRupeesNumber(cessRow.totalTaxPayablePaise), intr: 0, fee: 0 },
        },
      ],
      pdcash: [
        {
          ipd: toRupeesNumber(igstRow.netCashPayablePaise),
          cpd: toRupeesNumber(cgstRow.netCashPayablePaise),
          spd: toRupeesNumber(sgstRow.netCashPayablePaise),
          cspd: toRupeesNumber(cessRow.netCashPayablePaise),
        },
      ],
      pditc: {
        i_pdi: toRupeesNumber(igstRow.paidViaIgstItcPaise),
        i_pdc: toRupeesNumber(igstRow.paidViaCgstItcPaise),
        i_pds: toRupeesNumber(igstRow.paidViaSgstItcPaise),
        c_pdi: toRupeesNumber(cgstRow.paidViaIgstItcPaise),
        c_pdc: toRupeesNumber(cgstRow.paidViaCgstItcPaise),
        s_pdi: toRupeesNumber(sgstRow.paidViaIgstItcPaise),
        s_pds: toRupeesNumber(sgstRow.paidViaSgstItcPaise),
        cs_pdcs: toRupeesNumber(cessRow.paidViaCessItcPaise),
      },
    },
  };
}
