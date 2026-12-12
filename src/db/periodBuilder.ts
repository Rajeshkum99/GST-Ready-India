import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  documents,
  filedReturns,
  gstinProfiles,
  invoiceLines,
  invoices,
  itcDecisions,
  portal2bEntries,
  portalSyncRuns,
  returnLocks,
} from './schema.ts';
import {
  buildAndValidateReturnExport,
  getQuarterMonthPosition,
  type ExportCandidateInvoice,
  type ExportReturnType,
} from '../../server/tax_engine/gstr1Export.ts';
import {
  computeGstr3bSummary,
  type Gstr3bInputInvoice,
  type Gstr3bPortal2bEntry,
  type Gstr3bSummaryResult,
} from '../../server/tax_engine/gstr3bSummary.ts';
import {
  buildSignedGstr3bSimulation,
  type Gstr3bSignatureEnvelope,
  type Gstr3bSigningMethod,
} from '../../server/tax_engine/gstr3bFiling.ts';
import {
  getFpsForQuarter,
  getFyForFp,
  getQuarterForFp,
  isValidFp,
} from '../../server/tax_engine/periodCalendar.ts';
import type { GstinProfileInput } from '../../server/tax_engine/validators.ts';
import {
  computeGstr9AnnualSummary,
  type Gstr9SummaryResult,
  type Gstr9InputInvoice,
  type Gstr9Portal2bEntry,
} from '../../server/tax_engine/gstr9Annual.ts';
import {
  computeIffQuarterTracker,
  type IffQuarterTrackerResult,
  type IffCandidateInput,
  type IffFiledReturnInput,
} from '../../server/tax_engine/iffTracker.ts';
import { toPaise } from '../../server/tax_engine/paise.ts';
import type { IndianQuarter } from '../../server/tax_engine/periodCalendar.ts';
import {
  computeGstr4CompositionSummary,
  type CompositionCategory,
  type Gstr4InputInvoice,
  type Gstr4SummaryResult,
} from '../../server/tax_engine/gstr4Composition.ts';
import type {
  ZeroRatedExportSupply,
  ZeroRatedSupplyType,
} from '../../server/tax_engine/lutTracker.ts';
import type { Gstr10StockItem } from '../../server/tax_engine/gstr10FinalReturn.ts';

export interface PeriodCandidateView {
  id: string;
  doc_id: string;
  doc_type: string;
  inum: string;
  idt: string;
  pos: string;
  recipient_gstin: string | null;
  val: string;
  fp: string;
  locked_return_type: ExportReturnType | null;
  locked_fp: string | null;
  locked_at: string | null;
}

export interface FiledReturnRecord {
  id: string;
  gstin: string;
  return_type: 'GSTR1' | 'GSTR3B';
  fp: string;
  raw_json: Record<string, unknown>;
  created_at: string;
}

function getIsoDateFp(isoDate: string): string {
  const [year, month] = isoDate.split('-');
  return `${month}${year}`;
}

export async function getPeriodExportContext(params: {
  gstin: string;
  fp: string;
  returnType: ExportReturnType;
}): Promise<{
  profile: GstinProfileInput;
  targetFps: string[];
  candidates: ExportCandidateInvoice[];
  candidateViews: PeriodCandidateView[];
  filedHistory: FiledReturnRecord[];
}> {
  if (!isValidFp(params.fp)) {
    throw new Error(`Invalid filing period "${params.fp}". Expected MMYYYY.`);
  }

  const [profileRow] = await db
    .select()
    .from(gstinProfiles)
    .where(eq(gstinProfiles.gstin, params.gstin))
    .limit(1);

  if (!profileRow) {
    throw new Error(`GSTIN profile ${params.gstin} not found.`);
  }

  const profile: GstinProfileInput = {
    gstin: profileRow.gstin,
    legal_name: profileRow.legalName,
    state_code: profileRow.stateCode,
    filing_scheme: profileRow.filingScheme,
    aato_band: profileRow.aatoBand,
  };

  const fy = getFyForFp(params.fp);
  const quarter = getQuarterForFp(params.fp);
  const posInQuarter = getQuarterMonthPosition(params.fp);

  // For QRMP GSTR-1 in M3, inspect all 3 months of the quarter so unlocked M1/M2/M3 invoices roll up cleanly
  const targetFps =
    profile.filing_scheme === 'QRMP' && params.returnType === 'GSTR1' && posInQuarter === 3
      ? getFpsForQuarter(fy, quarter)
      : [params.fp];

  const invRows = await db
    .select({
      invoice: invoices,
      docStatus: documents.status,
    })
    .from(invoices)
    .innerJoin(documents, eq(invoices.docId, documents.id))
    .where(
      and(
        eq(invoices.direction, 'OUTWARD'),
        eq(invoices.supplierGstin, profile.gstin),
        eq(invoices.fy, fy),
        eq(documents.status, 'APPROVED'),
      ),
    );

  const periodInvRows = invRows.filter((row) => {
    const invFp = getIsoDateFp(row.invoice.idt);
    return targetFps.includes(invFp);
  });

  const invIds = periodInvRows.map((r) => r.invoice.id);
  const [lineRows, lockRows] =
    invIds.length > 0
      ? await Promise.all([
          db.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, invIds)),
          db.select().from(returnLocks).where(inArray(returnLocks.invoiceId, invIds)),
        ])
      : [[], []];

  const linesByInv = new Map<string, typeof lineRows>();
  for (const line of lineRows) {
    const arr = linesByInv.get(line.invoiceId) ?? [];
    arr.push(line);
    linesByInv.set(line.invoiceId, arr);
  }

  const lockByInv = new Map<string, typeof lockRows[number]>();
  for (const lk of lockRows) {
    lockByInv.set(lk.invoiceId, lk);
  }

  const candidates: ExportCandidateInvoice[] = [];
  const candidateViews: PeriodCandidateView[] = [];

  for (const row of periodInvRows) {
    const inv = row.invoice;
    const lk = lockByInv.get(inv.id);
    const lines = linesByInv.get(inv.id) ?? [];

    candidates.push({
      id: inv.id,
      lockedReturnType: lk ? lk.returnType : null,
      lockedFp: lk ? lk.fp : null,
      header: {
        doc_type: inv.docType,
        direction: inv.direction,
        fy: inv.fy,
        supplier_gstin: inv.supplierGstin,
        recipient_gstin: inv.recipientGstin,
        inum: inv.inum,
        idt: inv.idt,
        pos: inv.pos,
        rchrg: inv.rchrg,
        val: inv.val,
      },
      lines: lines.map((l) => ({
        description: l.description,
        hsn: l.hsn,
        uqc: l.uqc,
        qty: l.qty,
        rate: l.rate,
        txval: l.txval,
        iamt: l.iamt,
        camt: l.camt,
        samt: l.samt,
        csamt: l.csamt,
      })),
    });

    candidateViews.push({
      id: inv.id,
      doc_id: inv.docId,
      doc_type: inv.docType,
      inum: inv.inum,
      idt: inv.idt,
      pos: inv.pos,
      recipient_gstin: inv.recipientGstin,
      val: inv.val,
      fp: getIsoDateFp(inv.idt),
      locked_return_type: lk ? lk.returnType : null,
      locked_fp: lk ? lk.fp : null,
      locked_at: lk ? lk.lockedAt.toISOString() : null,
    });
  }

  const filed = await db
    .select()
    .from(filedReturns)
    .where(eq(filedReturns.gstin, profile.gstin))
    .orderBy(desc(filedReturns.createdAt))
    .limit(30);

  return {
    profile,
    targetFps,
    candidates,
    candidateViews,
    filedHistory: filed.map((f) => ({
      id: f.id,
      gstin: f.gstin,
      return_type: f.returnType,
      fp: f.fp,
      raw_json: f.rawJson,
      created_at: f.createdAt.toISOString(),
    })),
  };
}

export async function getGstr3bSummaryForPeriod(params: {
  gstin: string;
  fp: string;
}): Promise<Gstr3bSummaryResult> {
  if (!isValidFp(params.fp)) {
    throw new Error(`Invalid filing period "${params.fp}". Expected MMYYYY.`);
  }

  const [profileRow] = await db
    .select()
    .from(gstinProfiles)
    .where(eq(gstinProfiles.gstin, params.gstin))
    .limit(1);

  if (!profileRow) {
    throw new Error(`GSTIN profile ${params.gstin} not found.`);
  }

  const fy = getFyForFp(params.fp);
  const quarter = getQuarterForFp(params.fp);
  const posInQuarter = getQuarterMonthPosition(params.fp);

  const gstr3bTargetFps =
    profileRow.filingScheme === 'QRMP' && posInQuarter === 3
      ? getFpsForQuarter(fy, quarter)
      : [params.fp];

  const [approvedOutwardRows, approvedInwardRows, portal2bRows] = await Promise.all([
    db
      .select({ invoice: invoices })
      .from(invoices)
      .innerJoin(documents, eq(invoices.docId, documents.id))
      .where(
        and(
          eq(invoices.direction, 'OUTWARD'),
          eq(invoices.supplierGstin, profileRow.gstin),
          eq(invoices.fy, fy),
          eq(documents.status, 'APPROVED'),
        ),
      ),
    db
      .select({ invoice: invoices, docPageMap: documents.pageMap })
      .from(invoices)
      .innerJoin(documents, eq(invoices.docId, documents.id))
      .where(
        and(
          eq(invoices.direction, 'INWARD'),
          eq(invoices.fy, fy),
          eq(documents.status, 'APPROVED'),
        ),
      ),
    db
      .select({ entry: portal2bEntries })
      .from(portal2bEntries)
      .innerJoin(portalSyncRuns, eq(portal2bEntries.syncRunId, portalSyncRuns.id))
      .where(
        and(
          eq(portalSyncRuns.gstin, profileRow.gstin),
          inArray(portal2bEntries.fp, gstr3bTargetFps),
        ),
      ),
  ]);

  const periodOutward = approvedOutwardRows.filter((row) =>
    gstr3bTargetFps.includes(getIsoDateFp(row.invoice.idt)),
  );
  const periodInward = approvedInwardRows.filter((row) => {
    const matchesCompany =
      row.invoice.recipientGstin === profileRow.gstin ||
      (!row.invoice.recipientGstin &&
        (row.docPageMap as Record<string, unknown> | null)?.activeGstin === profileRow.gstin);
    return matchesCompany && gstr3bTargetFps.includes(getIsoDateFp(row.invoice.idt));
  });

  const allInvIds = [
    ...periodOutward.map((r) => r.invoice.id),
    ...periodInward.map((r) => r.invoice.id),
  ];

  const [lineRows, itcRows] =
    allInvIds.length > 0
      ? await Promise.all([
          db.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, allInvIds)),
          db.select().from(itcDecisions).where(inArray(itcDecisions.invoiceId, allInvIds)),
        ])
      : [[], []];

  const linesByInv = new Map<string, typeof lineRows>();
  for (const line of lineRows) {
    const list = linesByInv.get(line.invoiceId) ?? [];
    list.push(line);
    linesByInv.set(line.invoiceId, list);
  }

  const itcByInv = new Map<string, typeof itcRows[number]['bucket']>();
  for (const dec of itcRows) {
    itcByInv.set(dec.invoiceId, dec.bucket);
  }

  const mapToInput = (inv: typeof invoices.$inferSelect): Gstr3bInputInvoice => ({
    id: inv.id,
    itcBucket: itcByInv.get(inv.id) ?? null,
    header: {
      doc_type: inv.docType,
      direction: inv.direction,
      fy: inv.fy,
      supplier_gstin: inv.supplierGstin,
      recipient_gstin: inv.recipientGstin,
      inum: inv.inum,
      idt: inv.idt,
      pos: inv.pos,
      rchrg: inv.rchrg,
      val: inv.val,
    },
    lines: (linesByInv.get(inv.id) ?? []).map((l) => ({
      description: l.description,
      hsn: l.hsn,
      uqc: l.uqc,
      qty: l.qty,
      rate: l.rate,
      txval: l.txval,
      iamt: l.iamt,
      camt: l.camt,
      samt: l.samt,
      csamt: l.csamt,
    })),
  });

  const portal2bEntriesInput: Gstr3bPortal2bEntry[] = portal2bRows.map((row) => ({
    id: row.entry.id,
    ctin: row.entry.ctin,
    inum: row.entry.inum,
    idt: row.entry.idt,
    txval: row.entry.txval,
    igst: row.entry.igst,
    cgst: row.entry.cgst,
    sgst: row.entry.sgst,
  }));

  return computeGstr3bSummary({
    gstin: profileRow.gstin,
    fp: params.fp,
    targetFps: gstr3bTargetFps,
    filingScheme: profileRow.filingScheme,
    stateCode: profileRow.stateCode,
    outwardInvoices: periodOutward.map((r) => mapToInput(r.invoice)),
    inwardInvoices: periodInward.map((r) => mapToInput(r.invoice)),
    portal2bEntries: portal2bEntriesInput,
  });
}

export async function lockAndPersistReturnExport(params: {
  gstin: string;
  fp: string;
  returnType: ExportReturnType;
  actor: string;
}) {
  const ctx = await getPeriodExportContext(params);
  const build = buildAndValidateReturnExport({
    profile: ctx.profile,
    fp: params.fp,
    returnType: params.returnType,
    candidates: ctx.candidates,
  });

  if (!build.valid || !build.payload) {
    return { ok: false as const, build };
  }

  const includedIds = build.summary.includedInvoiceIds;
  const savedReturn = await db.transaction(async (tx) => {
    const existingLocks = await tx
      .select()
      .from(returnLocks)
      .where(inArray(returnLocks.invoiceId, includedIds));

    if (existingLocks.length > 0) {
      throw new Error(
        `Concurrent lock conflict: ${existingLocks.length} invoice(s) were already locked in another return.`,
      );
    }

    await tx.insert(returnLocks).values(
      includedIds.map((invoiceId) => ({
        invoiceId,
        returnType: params.returnType,
        fp: params.fp,
      })),
    );

    const [filed] = await tx
      .insert(filedReturns)
      .values({
        gstin: ctx.profile.gstin,
        returnType: 'GSTR1',
        fp: params.fp,
        rawJson: {
          _exportReturnType: params.returnType,
          ...build.payload,
        },
      })
      .returning();

    await tx.insert(auditEvents).values({
      entityType: 'filed_return',
      entityId: filed.id,
      field: `${params.returnType}_${params.fp}`,
      oldVal: null,
      newVal: `Locked ${includedIds.length} invoice(s) · Taxable ₹${(build.summary.totalTaxablePaise / 100).toFixed(2)}`,
      actor: params.actor,
    });

    return filed;
  });

  return {
    ok: true as const,
    build,
    filedReturnId: savedReturn.id,
  };
}

export class DuplicateGstr3bFilingError extends Error {
  readonly arn: string;
  constructor(fp: string, arn: string) {
    super(`Simulated GSTR-3B return has already been filed for period ${fp} (ARN: ${arn}).`);
    this.arn = arn;
  }
}

export async function fileGstr3bReturnSimulation(params: {
  gstin: string;
  fp: string;
  signingMethod: Gstr3bSigningMethod;
  signatoryName: string;
  signatoryPan: string;
  dscSerial?: string;
  evcOtp?: string;
  nilReturnConfirmed?: boolean;
  actor: string;
}): Promise<{
  filedReturn: FiledReturnRecord;
  envelope: Gstr3bSignatureEnvelope;
}> {
  const summary = await getGstr3bSummaryForPeriod({
    gstin: params.gstin,
    fp: params.fp,
  });

  const envelope = buildSignedGstr3bSimulation({
    summary,
    signingMethod: params.signingMethod,
    signatoryName: params.signatoryName,
    signatoryPan: params.signatoryPan,
    dscSerial: params.dscSerial,
    evcOtp: params.evcOtp,
    nilReturnConfirmed: params.nilReturnConfirmed,
    actor: params.actor,
  });

  const saved = await db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(filedReturns)
      .where(
        and(
          eq(filedReturns.gstin, summary.gstin),
          eq(filedReturns.returnType, 'GSTR3B'),
          eq(filedReturns.fp, summary.fp),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      const prevArn =
        typeof existing[0].rawJson?.arn === 'string' ? existing[0].rawJson.arn : 'EXISTING';
      throw new DuplicateGstr3bFilingError(summary.fp, prevArn);
    }

    const [inserted] = await tx
      .insert(filedReturns)
      .values({
        gstin: summary.gstin,
        returnType: 'GSTR3B',
        fp: summary.fp,
        rawJson: envelope as unknown as Record<string, unknown>,
      })
      .returning();

    await tx.insert(auditEvents).values({
      entityType: 'filed_return',
      entityId: inserted.id,
      field: `GSTR3B_FILING_SIM_${summary.fp}`,
      oldVal: null,
      newVal: `ARN ${envelope.arn} · Signed via ${envelope.signing.method} (${envelope.signing.signatoryPan}) · Cash Rs.${envelope.liabilitySnapshot.netCashPayableRupees}`,
      actor: params.actor,
    });

    return inserted;
  });

  return {
    filedReturn: {
      id: saved.id,
      gstin: saved.gstin,
      return_type: saved.returnType,
      fp: saved.fp,
      raw_json: saved.rawJson,
      created_at: saved.createdAt.toISOString(),
    },
    envelope,
  };
}

export async function getGstr9AnnualSummaryForFy(params: {
  gstin: string;
  fy: string;
}): Promise<Gstr9SummaryResult> {
  const [profileRow] = await db
    .select()
    .from(gstinProfiles)
    .where(eq(gstinProfiles.gstin, params.gstin))
    .limit(1);

  if (!profileRow) {
    throw new Error(`GSTIN profile ${params.gstin} not found.`);
  }

  const [invoicesRows, portal2bRows, filedRows] = await Promise.all([
    db
      .select({ invoice: invoices, docPageMap: documents.pageMap, docStatus: documents.status })
      .from(invoices)
      .innerJoin(documents, eq(invoices.docId, documents.id))
      .where(
        and(
          eq(invoices.fy, params.fy),
          eq(documents.status, 'APPROVED'),
        ),
      ),
    db
      .select({ entry: portal2bEntries })
      .from(portal2bEntries)
      .innerJoin(portalSyncRuns, eq(portal2bEntries.syncRunId, portalSyncRuns.id))
      .where(eq(portalSyncRuns.gstin, profileRow.gstin)),
    db
      .select()
      .from(filedReturns)
      .where(eq(filedReturns.gstin, profileRow.gstin)),
  ]);

  const relevantInvoices = invoicesRows.filter((r) => {
    if (r.invoice.direction === 'OUTWARD') {
      return r.invoice.supplierGstin === profileRow.gstin;
    } else {
      return (
        r.invoice.recipientGstin === profileRow.gstin ||
        (!r.invoice.recipientGstin &&
          (r.docPageMap as Record<string, unknown> | null)?.activeGstin === profileRow.gstin)
      );
    }
  });

  const invIds = relevantInvoices.map((r) => r.invoice.id);
  const [lineRows, itcRows] =
    invIds.length > 0
      ? await Promise.all([
          db.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, invIds)),
          db.select().from(itcDecisions).where(inArray(itcDecisions.invoiceId, invIds)),
        ])
      : [[], []];

  const linesByInv = new Map<string, typeof lineRows>();
  for (const l of lineRows) {
    const arr = linesByInv.get(l.invoiceId) ?? [];
    arr.push(l);
    linesByInv.set(l.invoiceId, arr);
  }

  const itcByInv = new Map<string, string>();
  for (const d of itcRows) {
    if (d.bucket) itcByInv.set(d.invoiceId, d.bucket);
  }

  const mappedInvoices: Gstr9InputInvoice[] = relevantInvoices.map((r) => ({
    id: r.invoice.id,
    direction: r.invoice.direction,
    docType: r.invoice.docType,
    supplierGstin: r.invoice.supplierGstin,
    recipientGstin: r.invoice.recipientGstin,
    inum: r.invoice.inum,
    idt: r.invoice.idt,
    fy: r.invoice.fy,
    pos: r.invoice.pos,
    rchrg: r.invoice.rchrg,
    val: r.invoice.val,
    itcBucket: itcByInv.get(r.invoice.id) ?? null,
    lines: (linesByInv.get(r.invoice.id) ?? []).map((l) => ({
      txval: l.txval,
      iamt: l.iamt,
      camt: l.camt,
      samt: l.samt,
      csamt: l.csamt,
    })),
  }));

  const mapped2b: Gstr9Portal2bEntry[] = portal2bRows.map((r) => ({
    id: r.entry.id,
    fp: r.entry.fp,
    ctin: r.entry.ctin,
    txval: r.entry.txval,
    igst: r.entry.igst,
    cgst: r.entry.cgst,
    sgst: r.entry.sgst,
  }));

  const mappedFiled = filedRows.map((f) => ({
    fp: f.fp,
    returnType: f.returnType,
    rawJson: f.rawJson as Record<string, unknown>,
  }));

  return computeGstr9AnnualSummary({
    gstin: profileRow.gstin,
    fy: params.fy,
    invoices: mappedInvoices,
    portal2bEntries: mapped2b,
    filedReturns: mappedFiled,
  });
}

export async function getIffTrackerForQuarter(params: {
  gstin: string;
  fy: string;
  quarter: IndianQuarter;
}): Promise<IffQuarterTrackerResult> {
  const [profileRow] = await db
    .select()
    .from(gstinProfiles)
    .where(eq(gstinProfiles.gstin, params.gstin))
    .limit(1);

  if (!profileRow) {
    throw new Error(`GSTIN profile ${params.gstin} not found.`);
  }

  const fps = getFpsForQuarter(params.fy, params.quarter);

  // Load outward approved invoices
  const invRows = await db
    .select({
      invoice: invoices,
    })
    .from(invoices)
    .innerJoin(documents, eq(invoices.docId, documents.id))
    .where(
      and(
        eq(invoices.direction, 'OUTWARD'),
        eq(invoices.supplierGstin, profileRow.gstin),
        eq(invoices.fy, params.fy),
        eq(documents.status, 'APPROVED'),
      ),
    );

  const quarterInvRows = invRows.filter((r) => {
    const invFp = getIsoDateFp(r.invoice.idt);
    return fps.includes(invFp);
  });

  const invIds = quarterInvRows.map((r) => r.invoice.id);
  const [lineRows, lockRows] =
    invIds.length > 0
      ? await Promise.all([
          db.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, invIds)),
          db.select().from(returnLocks).where(inArray(returnLocks.invoiceId, invIds)),
        ])
      : [[], []];

  const linesByInv = new Map<string, typeof lineRows>();
  for (const line of lineRows) {
    const arr = linesByInv.get(line.invoiceId) ?? [];
    arr.push(line);
    linesByInv.set(line.invoiceId, arr);
  }

  const lockByInv = new Map<string, typeof lockRows[number]>();
  for (const lk of lockRows) {
    lockByInv.set(lk.invoiceId, lk);
  }

  const mappedInvoices: IffCandidateInput[] = quarterInvRows.map((r) => {
    const inv = r.invoice;
    const lines = linesByInv.get(inv.id) ?? [];
    const lk = lockByInv.get(inv.id);

    let txvalPaise = 0;
    let taxPaise = 0;
    for (const l of lines) {
      txvalPaise += toPaise(l.txval);
      taxPaise += toPaise(l.iamt) + toPaise(l.camt) + toPaise(l.samt) + toPaise(l.csamt);
    }

    return {
      id: inv.id,
      fp: getIsoDateFp(inv.idt),
      inum: inv.inum,
      idt: inv.idt,
      recipientGstin: inv.recipientGstin,
      valPaise: toPaise(inv.val),
      txvalPaise,
      taxPaise,
      lockedReturnType: lk ? lk.returnType : null,
      lockedFp: lk ? lk.fp : null,
      lockedAt: lk ? lk.lockedAt.toISOString() : null,
    };
  });

  const filedRows = await db
    .select()
    .from(filedReturns)
    .where(eq(filedReturns.gstin, profileRow.gstin));

  const mappedFiled: IffFiledReturnInput[] = filedRows
    .filter((f) => fps.includes(f.fp))
    .map((f) => ({
      id: f.id,
      returnType: f.returnType,
      exportReturnType:
        f.rawJson && typeof f.rawJson._exportReturnType === 'string'
          ? (f.rawJson._exportReturnType as 'IFF' | 'GSTR1')
          : undefined,
      fp: f.fp,
      arn: typeof f.rawJson?.arn === 'string' ? f.rawJson.arn : undefined,
      createdAt: f.createdAt.toISOString(),
      rawJson: f.rawJson,
    }));

  return computeIffQuarterTracker({
    gstin: profileRow.gstin,
    fy: params.fy,
    quarter: params.quarter,
    filingScheme: profileRow.filingScheme,
    invoices: mappedInvoices,
    filedReturns: mappedFiled,
  });
}

function getPrecedingIndianFy(fy: string): string | null {
  const start = Number(fy.slice(0, 4));
  if (!Number.isInteger(start) || start <= 2000) return null;
  const prevStart = start - 1;
  const prevEndShort = String(start).slice(-2);
  return `${prevStart}-${prevEndShort}`;
}

export async function getGstr4CompositionContextForFy(params: {
  gstin: string;
  fy: string;
  category?: CompositionCategory;
  precedingFyTurnoverPaise?: number;
}): Promise<{
  gstin: string;
  stateCode: string;
  fy: string;
  precedingFyLedgerTurnoverPaise: number;
  invoices: Gstr4InputInvoice[];
  summary: Gstr4SummaryResult;
}> {
  const [profileRow] = await db
    .select()
    .from(gstinProfiles)
    .where(eq(gstinProfiles.gstin, params.gstin))
    .limit(1);

  if (!profileRow) {
    throw new Error(`GSTIN profile ${params.gstin} not found.`);
  }

  const prevFy = getPrecedingIndianFy(params.fy);
  const fyList = prevFy ? [params.fy, prevFy] : [params.fy];

  const rows = await db
    .select({
      invoice: invoices,
      docPageMap: documents.pageMap,
    })
    .from(invoices)
    .innerJoin(documents, eq(invoices.docId, documents.id))
    .where(and(inArray(invoices.fy, fyList), eq(documents.status, 'APPROVED')));

  const relevant = rows.filter((r) => {
    if (r.invoice.direction === 'OUTWARD') {
      return r.invoice.supplierGstin === profileRow.gstin;
    }
    return (
      r.invoice.recipientGstin === profileRow.gstin ||
      (!r.invoice.recipientGstin &&
        (r.docPageMap as Record<string, unknown> | null)?.activeGstin === profileRow.gstin)
    );
  });

  const currRows = relevant.filter((r) => r.invoice.fy === params.fy);
  const prevOutwardRows = relevant.filter(
    (r) => r.invoice.fy === prevFy && r.invoice.direction === 'OUTWARD',
  );

  const allIds = relevant.map((r) => r.invoice.id);
  const lineRows =
    allIds.length > 0
      ? await db.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, allIds))
      : [];

  const linesByInv = new Map<string, typeof lineRows>();
  for (const l of lineRows) {
    const arr = linesByInv.get(l.invoiceId) ?? [];
    arr.push(l);
    linesByInv.set(l.invoiceId, arr);
  }

  let precedingFyLedgerTurnoverPaise = 0;
  for (const r of prevOutwardRows) {
    const sign = r.invoice.docType === 'CREDIT_NOTE' ? -1 : 1;
    const invLines = linesByInv.get(r.invoice.id) ?? [];
    for (const l of invLines) {
      precedingFyLedgerTurnoverPaise += sign * toPaise(l.txval);
    }
  }
  precedingFyLedgerTurnoverPaise = Math.max(0, precedingFyLedgerTurnoverPaise);

  const mappedInvoices: Gstr4InputInvoice[] = currRows.map((r) => ({
    id: r.invoice.id,
    direction: r.invoice.direction,
    docType: r.invoice.docType,
    supplierGstin: r.invoice.supplierGstin,
    recipientGstin: r.invoice.recipientGstin,
    inum: r.invoice.inum,
    idt: r.invoice.idt,
    pos: r.invoice.pos,
    rchrg: r.invoice.rchrg,
    val: r.invoice.val,
    lines: (linesByInv.get(r.invoice.id) ?? []).map((l) => ({
      rate: l.rate,
      txval: l.txval,
      iamt: l.iamt,
      camt: l.camt,
      samt: l.samt,
      csamt: l.csamt,
    })),
  }));

  const category = params.category ?? 'TRADER';
  const prevTurnover =
    params.precedingFyTurnoverPaise !== undefined
      ? params.precedingFyTurnoverPaise
      : precedingFyLedgerTurnoverPaise;

  const summary = computeGstr4CompositionSummary({
    gstin: profileRow.gstin,
    stateCode: profileRow.stateCode,
    fy: params.fy,
    category,
    precedingFyAggregateTurnoverPaise: prevTurnover,
    invoices: mappedInvoices,
  });

  return {
    gstin: profileRow.gstin,
    stateCode: profileRow.stateCode,
    fy: params.fy,
    precedingFyLedgerTurnoverPaise,
    invoices: mappedInvoices,
    summary,
  };
}

export async function getLutLedgerContextForFy(params: {
  gstin: string;
  fy: string;
}): Promise<{
  gstin: string;
  legalName: string;
  fy: string;
  supplies: ZeroRatedExportSupply[];
}> {
  const [profileRow] = await db
    .select()
    .from(gstinProfiles)
    .where(eq(gstinProfiles.gstin, params.gstin))
    .limit(1);

  if (!profileRow) {
    throw new Error(`GSTIN profile ${params.gstin} not found.`);
  }

  const outwardRows = await db
    .select({ invoice: invoices })
    .from(invoices)
    .innerJoin(documents, eq(invoices.docId, documents.id))
    .where(
      and(
        eq(invoices.direction, 'OUTWARD'),
        eq(invoices.supplierGstin, profileRow.gstin),
        eq(invoices.fy, params.fy),
        eq(documents.status, 'APPROVED'),
      ),
    );

  const invIds = outwardRows.map((r) => r.invoice.id);
  const lineRows =
    invIds.length > 0
      ? await db.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, invIds))
      : [];

  const linesByInv = new Map<string, typeof lineRows>();
  for (const l of lineRows) {
    const arr = linesByInv.get(l.invoiceId) ?? [];
    arr.push(l);
    linesByInv.set(l.invoiceId, arr);
  }

  const supplies: ZeroRatedExportSupply[] = [];
  for (const row of outwardRows) {
    const inv = row.invoice;
    const lines = linesByInv.get(inv.id) ?? [];

    let txvalPaise = 0;
    let igstPaise = 0;
    let cgstPaise = 0;
    let sgstPaise = 0;
    let maxRate = 0;
    let hasServiceSac = false;

    for (const l of lines) {
      txvalPaise += toPaise(l.txval);
      igstPaise += toPaise(l.iamt);
      cgstPaise += toPaise(l.camt);
      sgstPaise += toPaise(l.samt);
      const r = Number(l.rate);
      if (Number.isFinite(r) && r > maxRate) maxRate = r;
      if (l.hsn.trim().startsWith('99')) hasServiceSac = true;
    }

    const isExportPos = inv.pos === '96';
    const isZeroTaxOutward = txvalPaise > 0 && igstPaise === 0 && cgstPaise === 0 && sgstPaise === 0;
    if (!isExportPos && !isZeroTaxOutward) {
      continue;
    }

    let supplyType: ZeroRatedSupplyType;
    if (isExportPos && igstPaise > 0) {
      supplyType = 'EXPORT_WITH_IGST';
    } else if (inv.recipientGstin) {
      supplyType = 'SEZ_UNIT_LUT';
    } else if (hasServiceSac) {
      supplyType = 'EXPORT_SERVICES_LUT';
    } else {
      supplyType = 'EXPORT_GOODS_LUT';
    }

    supplies.push({
      id: inv.id,
      inum: inv.inum,
      idt: inv.idt,
      supplyType,
      recipientName: inv.recipientGstin
        ? `SEZ Unit (${inv.recipientGstin})`
        : 'Overseas Customer',
      recipientGstin: inv.recipientGstin,
      destinationCountryOrState: isExportPos
        ? 'Outside India (POS 96)'
        : `State ${inv.pos} (SEZ / Zero-Rated)`,
      taxableValuePaise: txvalPaise,
      igstChargedPaise: igstPaise,
      notionalIgstRatePct: maxRate > 0 ? maxRate : 18,
    });
  }

  return {
    gstin: profileRow.gstin,
    legalName: profileRow.legalName,
    fy: params.fy,
    supplies,
  };
}

export async function getGstr10LedgerContext(params: {
  gstin: string;
}): Promise<{
  gstin: string;
  legalName: string;
  inwardPurchaseCandidates: Gstr10StockItem[];
}> {
  const [profileRow] = await db
    .select()
    .from(gstinProfiles)
    .where(eq(gstinProfiles.gstin, params.gstin))
    .limit(1);

  if (!profileRow) {
    throw new Error(`GSTIN profile ${params.gstin} not found.`);
  }

  const inwardRows = await db
    .select({
      invoice: invoices,
      docPageMap: documents.pageMap,
    })
    .from(invoices)
    .innerJoin(documents, eq(invoices.docId, documents.id))
    .where(and(eq(invoices.direction, 'INWARD'), eq(documents.status, 'APPROVED')));

  const relevantInward = inwardRows.filter(
    (r) =>
      r.invoice.recipientGstin === profileRow.gstin ||
      (!r.invoice.recipientGstin &&
        (r.docPageMap as Record<string, unknown> | null)?.activeGstin === profileRow.gstin),
  );

  const invIds = relevantInward.map((r) => r.invoice.id);
  const lineRows =
    invIds.length > 0
      ? await db.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, invIds))
      : [];

  const linesByInv = new Map<string, typeof lineRows>();
  for (const l of lineRows) {
    const arr = linesByInv.get(l.invoiceId) ?? [];
    arr.push(l);
    linesByInv.set(l.invoiceId, arr);
  }

  const candidates: Gstr10StockItem[] = [];
  for (const r of relevantInward) {
    const inv = r.invoice;
    const lines = linesByInv.get(inv.id) ?? [];
    for (let idx = 0; idx < lines.length; idx++) {
      const l = lines[idx];
      const txvalPaise = toPaise(l.txval);
      const igstPaise = toPaise(l.iamt);
      const cgstPaise = toPaise(l.camt);
      const sgstPaise = toPaise(l.samt);
      const cessPaise = toPaise(l.csamt ?? 0);

      if (txvalPaise <= 0) continue;

      const isCapitalHsn = l.hsn.trim().startsWith('84') || l.hsn.trim().startsWith('85') || l.hsn.trim().startsWith('90');
      candidates.push({
        id: `inv_${inv.id}_${idx}`,
        section: isCapitalHsn ? '8B_CAPITAL_GOODS' : '8A_INPUTS_WITH_INV',
        category: isCapitalHsn ? 'CAPITAL_GOODS' : 'INPUTS_RAW_MATERIAL',
        description: l.description,
        hsn: l.hsn,
        uqc: l.uqc || 'NOS',
        qty: Number(l.qty) || 1,
        supplierGstin: inv.supplierGstin,
        invoiceNo: inv.inum,
        invoiceDateIso: inv.idt,
        taxRatePct: Number(l.rate) || 18,
        isInterState: igstPaise > 0 && cgstPaise === 0,
        originalTaxablePaise: txvalPaise,
        originalIgstPaise: igstPaise,
        originalCgstPaise: cgstPaise,
        originalSgstPaise: sgstPaise,
        originalCessPaise: cessPaise,
        marketValuePaise: txvalPaise,
      });
    }
  }

  return {
    gstin: profileRow.gstin,
    legalName: profileRow.legalName,
    inwardPurchaseCandidates: candidates,
  };
}



