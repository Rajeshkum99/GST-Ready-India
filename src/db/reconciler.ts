import { and, eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  documents,
  gstinProfiles,
  invoiceLines,
  invoices,
  itcDecisions,
  portal2bEntries,
  portalSyncRuns,
} from './schema.ts';
import {
  getFpsForQuarter,
  getFyForFp,
  getQuarterForFp,
  isValidFp,
} from '../../server/tax_engine/periodCalendar.ts';
import {
  reconcilePurchaseRegister,
  type ReconcileBookInvoice,
  type ReconcileItcBucket,
  type ReconcilePortal2bEntry,
  type ReconciliationResult,
} from '../../server/tax_engine/reconciler.ts';

export type ReconcileScope = 'MONTHLY' | 'QUARTERLY';

function getIsoDateFp(isoDate: string): string {
  const [year, month] = isoDate.split('-');
  return `${month}${year}`;
}

async function loadReconcileInputs(params: {
  gstin: string;
  fp: string;
  scope: ReconcileScope;
}): Promise<{
  targetFps: string[];
  purchaseInvoices: ReconcileBookInvoice[];
  portal2bEntries: ReconcilePortal2bEntry[];
  portal2bIds: string[];
  existingDecisionMap: Map<string, { bucket: ReconcileItcBucket; reason: string }>;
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

  const fy = getFyForFp(params.fp);
  const targetFps =
    params.scope === 'QUARTERLY'
      ? getFpsForQuarter(fy, getQuarterForFp(params.fp))
      : [params.fp];

  const [inwardRows, portal2bRows] = await Promise.all([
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
          inArray(portal2bEntries.fp, targetFps),
        ),
      ),
  ]);

  const periodInward = inwardRows.filter((row) => {
    const matchesCompany =
      row.invoice.recipientGstin === profileRow.gstin ||
      (!row.invoice.recipientGstin &&
        (row.docPageMap as Record<string, unknown> | null)?.activeGstin === profileRow.gstin);
    return matchesCompany && targetFps.includes(getIsoDateFp(row.invoice.idt));
  });

  const invIds = periodInward.map((r) => r.invoice.id);
  const [lineRows, decisionRows] =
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

  const existingDecisionMap = new Map<string, { bucket: ReconcileItcBucket; reason: string }>();
  for (const dec of decisionRows) {
    existingDecisionMap.set(dec.invoiceId, {
      bucket: dec.bucket,
      reason: dec.reason,
    });
  }

  const purchaseInvoices: ReconcileBookInvoice[] = periodInward.map(({ invoice }) => {
    const dec = existingDecisionMap.get(invoice.id);
    return {
      id: invoice.id,
      existingItcBucket: dec?.bucket ?? null,
      existingItcReason: dec?.reason ?? null,
      header: {
        doc_type: invoice.docType,
        direction: invoice.direction,
        fy: invoice.fy,
        supplier_gstin: invoice.supplierGstin,
        recipient_gstin: invoice.recipientGstin,
        inum: invoice.inum,
        idt: invoice.idt,
        pos: invoice.pos,
        rchrg: invoice.rchrg,
        val: invoice.val,
      },
      lines: (linesByInv.get(invoice.id) ?? []).map((l) => ({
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
    };
  });

  const portal2bList: ReconcilePortal2bEntry[] = portal2bRows.map(({ entry }) => ({
    id: entry.id,
    fp: entry.fp,
    ctin: entry.ctin,
    inum: entry.inum,
    idt: entry.idt,
    txval: entry.txval,
    igst: entry.igst,
    cgst: entry.cgst,
    sgst: entry.sgst,
  }));

  return {
    targetFps,
    purchaseInvoices,
    portal2bEntries: portal2bList,
    portal2bIds: portal2bList.map((e) => e.id),
    existingDecisionMap,
  };
}

export async function getReconciliationSummary(params: {
  gstin: string;
  fp: string;
  scope: ReconcileScope;
  tolerancePaise?: number;
}): Promise<ReconciliationResult> {
  const inputs = await loadReconcileInputs(params);
  return reconcilePurchaseRegister({
    gstin: params.gstin,
    fp: params.fp,
    targetFps: inputs.targetFps,
    purchaseInvoices: inputs.purchaseInvoices,
    portal2bEntries: inputs.portal2bEntries,
    tolerancePaise: params.tolerancePaise,
  });
}

export async function runAutomatedReconciliation(params: {
  gstin: string;
  fp: string;
  scope: ReconcileScope;
  tolerancePaise?: number;
  actor: string;
}): Promise<ReconciliationResult> {
  const inputs = await loadReconcileInputs(params);
  const result = reconcilePurchaseRegister({
    gstin: params.gstin,
    fp: params.fp,
    targetFps: inputs.targetFps,
    purchaseInvoices: inputs.purchaseInvoices,
    portal2bEntries: inputs.portal2bEntries,
    tolerancePaise: params.tolerancePaise,
  });

  await db.transaction(async (tx) => {
    if (inputs.portal2bIds.length > 0) {
      await tx
        .update(portal2bEntries)
        .set({ matchedInvoiceId: null })
        .where(inArray(portal2bEntries.id, inputs.portal2bIds));
    }

    for (const link of result.suggestedLinks) {
      await tx
        .update(portal2bEntries)
        .set({ matchedInvoiceId: link.invoiceId })
        .where(eq(portal2bEntries.id, link.portal2bEntryId));
    }

    for (const dec of result.suggestedDecisions) {
      const existing = inputs.existingDecisionMap.get(dec.invoiceId);
      // Preserve explicit manual BLOCKED_17_5 tags during automated reconciliation
      const nextBucket: ReconcileItcBucket =
        existing?.bucket === 'BLOCKED_17_5' ? 'BLOCKED_17_5' : dec.bucket;
      const nextReason =
        existing?.bucket === 'BLOCKED_17_5' ? existing.reason : dec.reason;

      await tx
        .insert(itcDecisions)
        .values({
          invoiceId: dec.invoiceId,
          fp: dec.fp,
          bucket: nextBucket,
          reason: nextReason,
        })
        .onConflictDoUpdate({
          target: itcDecisions.invoiceId,
          set: {
            fp: dec.fp,
            bucket: nextBucket,
            reason: nextReason,
            decidedAt: new Date(),
          },
        });
    }

    await tx.insert(auditEvents).values({
      entityType: 'reconciliation_run',
      entityId: `${params.gstin}:${params.fp}:${params.scope}`,
      field: 'auto_match',
      oldVal: null,
      newVal: `Matched ${result.summary.exactMatchCount} exact · ${result.summary.valueMismatchCount + result.summary.dateOrHeadMismatchCount} mismatch · ${result.summary.onlyInBooksCount} only-books · ${result.summary.onlyIn2bCount} only-2B`,
      actor: params.actor,
    });
  });

  return getReconciliationSummary(params);
}

export async function setManualItcDecision(params: {
  gstin: string;
  invoiceId: string;
  fp: string;
  bucket: ReconcileItcBucket;
  reason: string;
  actor: string;
}) {
  const [row] = await db
    .select({ invoice: invoices, docPageMap: documents.pageMap })
    .from(invoices)
    .innerJoin(documents, eq(invoices.docId, documents.id))
    .where(eq(invoices.id, params.invoiceId))
    .limit(1);

  if (!row || row.invoice.direction !== 'INWARD') {
    throw new Error('Inward purchase invoice not found.');
  }

  const matchesCompany =
    row.invoice.recipientGstin === params.gstin ||
    (!row.invoice.recipientGstin &&
      (row.docPageMap as Record<string, unknown> | null)?.activeGstin === params.gstin);

  if (!matchesCompany) {
    throw new Error(`Invoice does not belong to GSTIN ${params.gstin}.`);
  }

  const invFp = getIsoDateFp(row.invoice.idt);
  const targetFp = isValidFp(params.fp) ? params.fp : invFp;

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(itcDecisions)
      .where(eq(itcDecisions.invoiceId, params.invoiceId))
      .limit(1);

    await tx
      .insert(itcDecisions)
      .values({
        invoiceId: params.invoiceId,
        fp: targetFp,
        bucket: params.bucket,
        reason: params.reason,
      })
      .onConflictDoUpdate({
        target: itcDecisions.invoiceId,
        set: {
          fp: targetFp,
          bucket: params.bucket,
          reason: params.reason,
          decidedAt: new Date(),
        },
      });

    await tx.insert(auditEvents).values({
      entityType: 'itc_decisions',
      entityId: params.invoiceId,
      field: 'bucket',
      oldVal: existing?.bucket ?? null,
      newVal: `${params.bucket} (${params.reason})`,
      actor: params.actor,
    });
  });
}
