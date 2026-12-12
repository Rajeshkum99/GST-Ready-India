/**
 * Pure TypeScript GSTR-9 Annual Return Consolidation & Reconciliation Engine.
 * Aggregates outward invoices, inward invoices, GSTR-2B portal entries, and filed GSTR-3B returns
 * across all 12 periods of a Financial Year (FY) strictly in integer paise.
 */

import { toPaise, fromPaise } from './paise.ts';
import type { TaxBucketPaise } from './gstr3bSummary.ts';

export interface Gstr9InputInvoice {
  id: string;
  direction: 'OUTWARD' | 'INWARD';
  docType: string;
  supplierGstin: string;
  recipientGstin: string | null;
  inum: string;
  idt: string;
  fy: string;
  pos: string;
  rchrg: 'Y' | 'N';
  val: number | string;
  itcBucket?: string | null;
  lines: Array<{
    txval: number | string;
    iamt: number | string;
    camt: number | string;
    samt: number | string;
    csamt: number | string;
  }>;
}

export interface Gstr9Portal2bEntry {
  id: string;
  fp: string;
  ctin: string;
  txval: number | string;
  igst: number | string;
  cgst: number | string;
  sgst: number | string;
}

export interface Gstr9FiledReturnRecord {
  fp: string;
  returnType: 'GSTR3B' | 'GSTR1';
  rawJson: Record<string, unknown>;
}

export interface Gstr9SummaryResult {
  gstin: string;
  fy: string;
  partII_Table4: {
    b2cUnregistered: TaxBucketPaise; // 4A
    b2bRegistered: TaxBucketPaise; // 4B
    exportsWithPayment: TaxBucketPaise; // 4C
    exportsWithoutPayment: TaxBucketPaise; // 4D
    rcmInwardSupplies: TaxBucketPaise; // 4E
    creditNotesIssued: TaxBucketPaise; // 4F
    debitNotesIssued: TaxBucketPaise; // 4G
    totalOutwardSupplies: TaxBucketPaise;
  };
  partIII_Table6: {
    b2bInwardAvailed: TaxBucketPaise; // 6B
    rcmInwardAvailed: TaxBucketPaise; // 6C / 6D
    importOfGoods: TaxBucketPaise; // 6E
    importOfServices: TaxBucketPaise; // 6F
    totalItcAvailed: TaxBucketPaise; // 6M
  };
  partIII_Table7: {
    section17_5Blocked: TaxBucketPaise; // 7E
    otherReversals: TaxBucketPaise; // 7A-7D
    totalItcReversed: TaxBucketPaise;
  };
  partIII_Table8: {
    gstr2bItcAvailable: TaxBucketPaise; // 8A
    itcAvailedBooks: TaxBucketPaise; // 8B (matches Table 6(B) + 6(H))
    itcDifference: TaxBucketPaise; // 8A - 8B
    unavailedItcLapsed: TaxBucketPaise; // 8E
  };
  partIV_Table9: {
    igstPaidPaise: number;
    cgstPaidPaise: number;
    sgstPaidPaise: number;
    cessPaidPaise: number;
    interestPaidPaise: number;
    lateFeePaidPaise: number;
    totalTaxPaidPaise: number;
  };
  metadata: {
    totalInvoicesProcessed: number;
    totalPortal2bEntriesProcessed: number;
    totalFiledReturnsProcessed: number;
    generatedAt: string;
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

function accumulateBucket(target: TaxBucketPaise, inv: Gstr9InputInvoice): void {
  target.docCount += 1;
  let lineTx = 0;
  let lineIgst = 0;
  let lineCgst = 0;
  let lineSamt = 0;
  let lineCess = 0;

  for (const l of inv.lines) {
    lineTx += toPaise(l.txval);
    lineIgst += toPaise(l.iamt);
    lineCgst += toPaise(l.camt);
    lineSamt += toPaise(l.samt);
    lineCess += toPaise(l.csamt);
  }

  const sign = inv.docType === 'CREDIT_NOTE' ? -1 : 1;

  target.txvalPaise += lineTx * sign;
  target.igstPaise += lineIgst * sign;
  target.cgstPaise += lineCgst * sign;
  target.sgstPaise += lineSamt * sign;
  target.cessPaise += lineCess * sign;
  target.totalTaxPaise += (lineIgst + lineCgst + lineSamt + lineCess) * sign;
}

export function computeGstr9AnnualSummary(params: {
  gstin: string;
  fy: string;
  invoices: ReadonlyArray<Gstr9InputInvoice>;
  portal2bEntries: ReadonlyArray<Gstr9Portal2bEntry>;
  filedReturns: ReadonlyArray<Gstr9FiledReturnRecord>;
}): Gstr9SummaryResult {
  const { gstin, fy, invoices, portal2bEntries, filedReturns } = params;

  const partII_Table4 = {
    b2cUnregistered: emptyBucket(),
    b2bRegistered: emptyBucket(),
    exportsWithPayment: emptyBucket(),
    exportsWithoutPayment: emptyBucket(),
    rcmInwardSupplies: emptyBucket(),
    creditNotesIssued: emptyBucket(),
    debitNotesIssued: emptyBucket(),
    totalOutwardSupplies: emptyBucket(),
  };

  const partIII_Table6 = {
    b2bInwardAvailed: emptyBucket(),
    rcmInwardAvailed: emptyBucket(),
    importOfGoods: emptyBucket(),
    importOfServices: emptyBucket(),
    totalItcAvailed: emptyBucket(),
  };

  const partIII_Table7 = {
    section17_5Blocked: emptyBucket(),
    otherReversals: emptyBucket(),
    totalItcReversed: emptyBucket(),
  };

  const partIII_Table8 = {
    gstr2bItcAvailable: emptyBucket(),
    itcAvailedBooks: emptyBucket(),
    itcDifference: emptyBucket(),
    unavailedItcLapsed: emptyBucket(),
  };

  let igstPaid = 0;
  let cgstPaid = 0;
  let sgstPaid = 0;
  let cessPaid = 0;
  let interestPaid = 0;
  let lateFeePaid = 0;

  // Process Invoices
  for (const inv of invoices) {
    if (inv.direction === 'OUTWARD') {
      if (inv.docType === 'CREDIT_NOTE') {
        accumulateBucket(partII_Table4.creditNotesIssued, inv);
      } else if (inv.docType === 'DEBIT_NOTE') {
        accumulateBucket(partII_Table4.debitNotesIssued, inv);
      } else if (inv.rchrg === 'Y') {
        accumulateBucket(partII_Table4.rcmInwardSupplies, inv);
      } else if (inv.recipientGstin) {
        accumulateBucket(partII_Table4.b2bRegistered, inv);
      } else {
        // check export vs b2c
        if (inv.pos === '96' || inv.pos === 'EX') {
          accumulateBucket(partII_Table4.exportsWithPayment, inv);
        } else {
          accumulateBucket(partII_Table4.b2cUnregistered, inv);
        }
      }
    } else {
      // INWARD
      if (inv.itcBucket === 'BLOCKED_17_5') {
        accumulateBucket(partIII_Table7.section17_5Blocked, inv);
      } else if (inv.itcBucket === 'CLAIM' || !inv.itcBucket) {
        if (inv.rchrg === 'Y') {
          accumulateBucket(partIII_Table6.rcmInwardAvailed, inv);
        } else if (inv.docType === 'IMP_G') {
          accumulateBucket(partIII_Table6.importOfGoods, inv);
        } else if (inv.docType === 'IMP_S') {
          accumulateBucket(partIII_Table6.importOfServices, inv);
        } else {
          accumulateBucket(partIII_Table6.b2bInwardAvailed, inv);
        }
      }
    }
  }

  // Aggregate Total Outward Supplies (Table 4 sum)
  const allOutBuckets = [
    partII_Table4.b2cUnregistered,
    partII_Table4.b2bRegistered,
    partII_Table4.exportsWithPayment,
    partII_Table4.exportsWithoutPayment,
    partII_Table4.rcmInwardSupplies,
    partII_Table4.debitNotesIssued,
  ];
  for (const b of allOutBuckets) {
    partII_Table4.totalOutwardSupplies.docCount += b.docCount;
    partII_Table4.totalOutwardSupplies.txvalPaise += b.txvalPaise;
    partII_Table4.totalOutwardSupplies.igstPaise += b.igstPaise;
    partII_Table4.totalOutwardSupplies.cgstPaise += b.cgstPaise;
    partII_Table4.totalOutwardSupplies.sgstPaise += b.sgstPaise;
    partII_Table4.totalOutwardSupplies.cessPaise += b.cessPaise;
    partII_Table4.totalOutwardSupplies.totalTaxPaise += b.totalTaxPaise;
  }
  // Subtract credit notes from total outward
  partII_Table4.totalOutwardSupplies.docCount += partII_Table4.creditNotesIssued.docCount;
  partII_Table4.totalOutwardSupplies.txvalPaise -= Math.abs(partII_Table4.creditNotesIssued.txvalPaise);
  partII_Table4.totalOutwardSupplies.igstPaise -= Math.abs(partII_Table4.creditNotesIssued.igstPaise);
  partII_Table4.totalOutwardSupplies.cgstPaise -= Math.abs(partII_Table4.creditNotesIssued.cgstPaise);
  partII_Table4.totalOutwardSupplies.sgstPaise -= Math.abs(partII_Table4.creditNotesIssued.sgstPaise);
  partII_Table4.totalOutwardSupplies.cessPaise -= Math.abs(partII_Table4.creditNotesIssued.cessPaise);
  partII_Table4.totalOutwardSupplies.totalTaxPaise -= Math.abs(partII_Table4.creditNotesIssued.totalTaxPaise);

  // Aggregate Total ITC Availed (Table 6M)
  const allItcBuckets = [
    partIII_Table6.b2bInwardAvailed,
    partIII_Table6.rcmInwardAvailed,
    partIII_Table6.importOfGoods,
    partIII_Table6.importOfServices,
  ];
  for (const b of allItcBuckets) {
    partIII_Table6.totalItcAvailed.docCount += b.docCount;
    partIII_Table6.totalItcAvailed.txvalPaise += b.txvalPaise;
    partIII_Table6.totalItcAvailed.igstPaise += b.igstPaise;
    partIII_Table6.totalItcAvailed.cgstPaise += b.cgstPaise;
    partIII_Table6.totalItcAvailed.sgstPaise += b.sgstPaise;
    partIII_Table6.totalItcAvailed.cessPaise += b.cessPaise;
    partIII_Table6.totalItcAvailed.totalTaxPaise += b.totalTaxPaise;
  }

  // Aggregate Total ITC Reversed (Table 7H)
  partIII_Table7.totalItcReversed.docCount = partIII_Table7.section17_5Blocked.docCount + partIII_Table7.otherReversals.docCount;
  partIII_Table7.totalItcReversed.txvalPaise = partIII_Table7.section17_5Blocked.txvalPaise + partIII_Table7.otherReversals.txvalPaise;
  partIII_Table7.totalItcReversed.igstPaise = partIII_Table7.section17_5Blocked.igstPaise + partIII_Table7.otherReversals.igstPaise;
  partIII_Table7.totalItcReversed.cgstPaise = partIII_Table7.section17_5Blocked.cgstPaise + partIII_Table7.otherReversals.cgstPaise;
  partIII_Table7.totalItcReversed.sgstPaise = partIII_Table7.section17_5Blocked.sgstPaise + partIII_Table7.otherReversals.sgstPaise;
  partIII_Table7.totalItcReversed.cessPaise = partIII_Table7.section17_5Blocked.cessPaise + partIII_Table7.otherReversals.cessPaise;
  partIII_Table7.totalItcReversed.totalTaxPaise = partIII_Table7.section17_5Blocked.totalTaxPaise + partIII_Table7.otherReversals.totalTaxPaise;

  // Process Portal 2B Entries for Table 8A
  partIII_Table8.gstr2bItcAvailable.docCount = portal2bEntries.length;
  for (const entry of portal2bEntries) {
    partIII_Table8.gstr2bItcAvailable.txvalPaise += toPaise(entry.txval);
    const igst = toPaise(entry.igst);
    const cgst = toPaise(entry.cgst);
    const sgst = toPaise(entry.sgst);
    partIII_Table8.gstr2bItcAvailable.igstPaise += igst;
    partIII_Table8.gstr2bItcAvailable.cgstPaise += cgst;
    partIII_Table8.gstr2bItcAvailable.sgstPaise += sgst;
    partIII_Table8.gstr2bItcAvailable.totalTaxPaise += igst + cgst + sgst;
  }

  // 8B: ITC availed as per Table 6(B) and 6(H)
  partIII_Table8.itcAvailedBooks = { ...partIII_Table6.b2bInwardAvailed };

  // 8C: Difference (8A - 8B)
  partIII_Table8.itcDifference.igstPaise = partIII_Table8.gstr2bItcAvailable.igstPaise - partIII_Table8.itcAvailedBooks.igstPaise;
  partIII_Table8.itcDifference.cgstPaise = partIII_Table8.gstr2bItcAvailable.cgstPaise - partIII_Table8.itcAvailedBooks.cgstPaise;
  partIII_Table8.itcDifference.sgstPaise = partIII_Table8.gstr2bItcAvailable.sgstPaise - partIII_Table8.itcAvailedBooks.sgstPaise;
  partIII_Table8.itcDifference.cessPaise = partIII_Table8.gstr2bItcAvailable.cessPaise - partIII_Table8.itcAvailedBooks.cessPaise;
  partIII_Table8.itcDifference.totalTaxPaise = partIII_Table8.gstr2bItcAvailable.totalTaxPaise - partIII_Table8.itcAvailedBooks.totalTaxPaise;

  // 8E: Unavailed ITC lapsed (if 8A > 8B, difference unavailed)
  if (partIII_Table8.itcDifference.totalTaxPaise > 0) {
    partIII_Table8.unavailedItcLapsed = { ...partIII_Table8.itcDifference };
  }

  // Process Filed Returns for Table 9 (Tax Paid)
  for (const fr of filedReturns) {
    if (fr.returnType === 'GSTR3B' && fr.rawJson) {
      const summarySnap = fr.rawJson.summary as any;
      const liabilitySnap = fr.rawJson.liabilitySnapshot as any;
      if (summarySnap?.table61) {
        // sum net cash or tax paid from GSTR-3B filings
        for (const row of summarySnap.table61) {
          if (row.head === 'IGST') igstPaid += (row.netCashPayablePaise || 0) + (row.paidViaIgstItcPaise || 0);
          if (row.head === 'CGST') cgstPaid += (row.netCashPayablePaise || 0) + (row.paidViaCgstItcPaise || 0);
          if (row.head === 'SGST') sgstPaid += (row.netCashPayablePaise || 0) + (row.paidViaSgstItcPaise || 0);
          if (row.head === 'CESS') cessPaid += (row.netCashPayablePaise || 0) + (row.paidViaCessItcPaise || 0);
        }
      } else if (liabilitySnap) {
        igstPaid += toPaise(liabilitySnap.igstCashPayableRupees || 0);
        cgstPaid += toPaise(liabilitySnap.cgstCashPayableRupees || 0);
        sgstPaid += toPaise(liabilitySnap.sgstCashPayableRupees || 0);
      }
    }
  }

  // Fallback if no filed returns yet, compute from outward tax liability
  if (igstPaid === 0 && cgstPaid === 0 && sgstPaid === 0) {
    igstPaid = partII_Table4.totalOutwardSupplies.igstPaise;
    cgstPaid = partII_Table4.totalOutwardSupplies.cgstPaise;
    sgstPaid = partII_Table4.totalOutwardSupplies.sgstPaise;
    cessPaid = partII_Table4.totalOutwardSupplies.cessPaise;
  }

  const totalTaxPaid = igstPaid + cgstPaid + sgstPaid + cessPaid;

  return {
    gstin,
    fy,
    partII_Table4,
    partIII_Table6,
    partIII_Table7,
    partIII_Table8,
    partIV_Table9: {
      igstPaidPaise: igstPaid,
      cgstPaidPaise: cgstPaid,
      sgstPaidPaise: sgstPaid,
      cessPaidPaise: cessPaid,
      interestPaidPaise: 0,
      lateFeePaidPaise: 0,
      totalTaxPaidPaise: totalTaxPaid,
    },
    metadata: {
      totalInvoicesProcessed: invoices.length,
      totalPortal2bEntriesProcessed: portal2bEntries.length,
      totalFiledReturnsProcessed: filedReturns.length,
      generatedAt: new Date().toISOString(),
    },
  };
}
