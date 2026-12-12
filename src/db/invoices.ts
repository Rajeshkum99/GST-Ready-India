import { desc, eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  documents,
  invoiceLines,
  invoices,
  type DocumentSourceType,
  type DocumentStatus,
} from './schema.ts';
import type { ExtractedInvoiceDraft } from '../../server/ai/invoiceExtractor.ts';
import type {
  InvoiceDirection,
  InvoiceDocType,
  ReverseChargeFlag,
} from '../../server/tax_engine/validators.ts';

export interface InvoiceLineRecord {
  id: string;
  invoice_id: string;
  description: string;
  hsn: string;
  uqc: string;
  qty: string;
  rate: string;
  txval: string;
  iamt: string;
  camt: string;
  samt: string;
  csamt: string;
}

export interface InvoiceWithLinesRecord {
  id: string;
  doc_id: string;
  doc_type: InvoiceDocType;
  direction: InvoiceDirection;
  fy: string;
  supplier_gstin: string;
  recipient_gstin: string | null;
  inum: string;
  idt: string;
  pos: string;
  rchrg: ReverseChargeFlag;
  val: string;
  doc_status: DocumentStatus;
  doc_source_type: DocumentSourceType;
  doc_file_name: string;
  doc_file_sha256: string;
  lines: InvoiceLineRecord[];
}

export class DuplicateInvoiceError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'DuplicateInvoiceError';
  }
}

export async function saveExtractedInvoiceForDocument(
  docId: string,
  draft: ExtractedInvoiceDraft,
  actor: string,
): Promise<InvoiceWithLinesRecord> {
  try {
    return await db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, docId))
        .limit(1);
      const doc = docRows[0];
      if (!doc) {
        throw new Error('Document record not found.');
      }

      const existingForDoc = await tx
        .select()
        .from(invoices)
        .where(eq(invoices.docId, docId))
        .limit(1);

      let savedInvoice: typeof invoices.$inferSelect;

      if (existingForDoc[0]) {
        const updated = await tx
          .update(invoices)
          .set({
            docType: draft.doc_type,
            direction: draft.direction,
            fy: draft.fy,
            supplierGstin: draft.supplier_gstin,
            recipientGstin: draft.recipient_gstin,
            inum: draft.inum,
            idt: draft.idt,
            pos: draft.pos,
            rchrg: draft.rchrg,
            val: draft.val,
          })
          .where(eq(invoices.id, existingForDoc[0].id))
          .returning();
        savedInvoice = updated[0];

        await tx
          .delete(invoiceLines)
          .where(eq(invoiceLines.invoiceId, savedInvoice.id));
      } else {
        const inserted = await tx
          .insert(invoices)
          .values({
            docId,
            docType: draft.doc_type,
            direction: draft.direction,
            fy: draft.fy,
            supplierGstin: draft.supplier_gstin,
            recipientGstin: draft.recipient_gstin,
            inum: draft.inum,
            idt: draft.idt,
            pos: draft.pos,
            rchrg: draft.rchrg,
            val: draft.val,
          })
          .returning();
        savedInvoice = inserted[0];
      }

      const insertedLines = await tx
        .insert(invoiceLines)
        .values(
          draft.lines.map((line) => ({
            invoiceId: savedInvoice.id,
            description: line.description,
            hsn: line.hsn,
            uqc: line.uqc,
            qty: line.qty,
            rate: line.rate,
            txval: line.txval,
            iamt: line.iamt,
            camt: line.camt,
            samt: line.samt,
            csamt: line.csamt,
          })),
        )
        .returning();

      await tx
        .update(documents)
        .set({ status: 'NEEDS_REVIEW' })
        .where(eq(documents.id, docId));

      await tx.insert(auditEvents).values({
        entityType: 'invoices',
        entityId: savedInvoice.id,
        field: 'gemini_extracted',
        oldVal: doc.status,
        newVal: `${draft.doc_type} ${draft.inum} (val ${draft.val}, ${insertedLines.length} lines)`,
        actor,
      });

      const pageMap = (doc.pageMap ?? {}) as Record<string, unknown>;
      const fileName =
        typeof pageMap.fileName === 'string'
          ? pageMap.fileName
          : `${doc.sourceType} Document`;

      return {
        id: savedInvoice.id,
        doc_id: savedInvoice.docId,
        doc_type: savedInvoice.docType,
        direction: savedInvoice.direction,
        fy: savedInvoice.fy,
        supplier_gstin: savedInvoice.supplierGstin,
        recipient_gstin: savedInvoice.recipientGstin,
        inum: savedInvoice.inum,
        idt: savedInvoice.idt,
        pos: savedInvoice.pos,
        rchrg: savedInvoice.rchrg,
        val: savedInvoice.val,
        doc_status: 'NEEDS_REVIEW',
        doc_source_type: doc.sourceType,
        doc_file_name: fileName,
        doc_file_sha256: doc.fileSha256,
        lines: insertedLines.map((l) => ({
          id: l.id,
          invoice_id: l.invoiceId,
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
  } catch (error: unknown) {
    const pgCode =
      typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: string }).code
        : typeof error === 'object' &&
            error !== null &&
            'cause' in error &&
            typeof (error as { cause?: { code?: string } }).cause?.code === 'string'
          ? (error as { cause: { code: string } }).cause.code
          : null;

    if (pgCode === '23505') {
      throw new DuplicateInvoiceError(
        `Invoice (${draft.direction}, ${draft.supplier_gstin}, ${draft.inum}, ${draft.fy}) already exists in the ledger.`,
      );
    }
    console.error('Failed to save extracted invoice:', error);
    throw new Error('Database save failed. Please try again later.', { cause: error });
  }
}

export async function listInvoicesWithLines(limit = 50): Promise<InvoiceWithLinesRecord[]> {
  try {
    const rows = await db
      .select({
        invoice: invoices,
        docStatus: documents.status,
        docSourceType: documents.sourceType,
        docPageMap: documents.pageMap,
        docSha256: documents.fileSha256,
      })
      .from(invoices)
      .innerJoin(documents, eq(invoices.docId, documents.id))
      .orderBy(desc(documents.createdAt))
      .limit(limit);

    if (rows.length === 0) {
      return [];
    }

    const invoiceIds = rows.map((r) => r.invoice.id);
    const allLines = await db
      .select()
      .from(invoiceLines)
      .where(inArray(invoiceLines.invoiceId, invoiceIds));

    const linesByInvoice = new Map<string, InvoiceLineRecord[]>();
    for (const l of allLines) {
      const list = linesByInvoice.get(l.invoiceId) ?? [];
      list.push({
        id: l.id,
        invoice_id: l.invoiceId,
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
      });
      linesByInvoice.set(l.invoiceId, list);
    }

    return rows.map((r) => {
      const pageMap = (r.docPageMap ?? {}) as Record<string, unknown>;
      const fileName =
        typeof pageMap.fileName === 'string'
          ? pageMap.fileName
          : `${r.docSourceType} Document`;

      return {
        id: r.invoice.id,
        doc_id: r.invoice.docId,
        doc_type: r.invoice.docType,
        direction: r.invoice.direction,
        fy: r.invoice.fy,
        supplier_gstin: r.invoice.supplierGstin,
        recipient_gstin: r.invoice.recipientGstin,
        inum: r.invoice.inum,
        idt: r.invoice.idt,
        pos: r.invoice.pos,
        rchrg: r.invoice.rchrg,
        val: r.invoice.val,
        doc_status: r.docStatus,
        doc_source_type: r.docSourceType,
        doc_file_name: fileName,
        doc_file_sha256: r.docSha256,
        lines: linesByInvoice.get(r.invoice.id) ?? [],
      };
    });
  } catch (error) {
    console.error('Failed to list extracted invoices:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function getInvoiceWithLinesById(
  invoiceId: string,
): Promise<InvoiceWithLinesRecord | null> {
  try {
    const rows = await db
      .select({
        invoice: invoices,
        docStatus: documents.status,
        docSourceType: documents.sourceType,
        docPageMap: documents.pageMap,
        docSha256: documents.fileSha256,
      })
      .from(invoices)
      .innerJoin(documents, eq(invoices.docId, documents.id))
      .where(eq(invoices.id, invoiceId))
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    const lines = await db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoiceId));

    const pageMap = (row.docPageMap ?? {}) as Record<string, unknown>;
    const fileName =
      typeof pageMap.fileName === 'string'
        ? pageMap.fileName
        : `${row.docSourceType} Document`;

    return {
      id: row.invoice.id,
      doc_id: row.invoice.docId,
      doc_type: row.invoice.docType,
      direction: row.invoice.direction,
      fy: row.invoice.fy,
      supplier_gstin: row.invoice.supplierGstin,
      recipient_gstin: row.invoice.recipientGstin,
      inum: row.invoice.inum,
      idt: row.invoice.idt,
      pos: row.invoice.pos,
      rchrg: row.invoice.rchrg,
      val: row.invoice.val,
      doc_status: row.docStatus,
      doc_source_type: row.docSourceType,
      doc_file_name: fileName,
      doc_file_sha256: row.docSha256,
      lines: lines.map((l) => ({
        id: l.id,
        invoice_id: l.invoiceId,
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
  } catch (error) {
    console.error('Failed to get invoice by id:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function updateDocumentStatusForInvoice(
  invoiceId: string,
  newStatus: 'APPROVED' | 'REJECTED',
  actor: string,
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const invRows = await tx
        .select({ docId: invoices.docId, inum: invoices.inum })
        .from(invoices)
        .where(eq(invoices.id, invoiceId))
        .limit(1);
      const inv = invRows[0];
      if (!inv) {
        throw new Error('Invoice not found.');
      }

      const docRows = await tx
        .select({ status: documents.status })
        .from(documents)
        .where(eq(documents.id, inv.docId))
        .limit(1);
      const oldStatus = docRows[0]?.status ?? 'NEEDS_REVIEW';

      await tx
        .update(documents)
        .set({ status: newStatus })
        .where(eq(documents.id, inv.docId));

      await tx.insert(auditEvents).values({
        entityType: 'documents',
        entityId: inv.docId,
        field: 'status',
        oldVal: oldStatus,
        newVal: `${newStatus} (invoice ${inv.inum})`,
        actor,
      });
    });
  } catch (error) {
    console.error('Failed to update document review status:', error);
    throw new Error('Database update failed. Please try again later.', { cause: error });
  }
}

export async function listOutwardB2bInvoicesForEwayBill(params: {
  gstin: string;
  fy?: string;
  limit?: number;
}): Promise<{
  id: string;
  inum: string;
  idt: string;
  docType: string;
  supplierGstin: string;
  recipientGstin: string | null;
  pos: string;
  valPaise: number;
  txvalPaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  primaryHsn: string;
  primaryDesc: string;
  qty: string;
  uqc: string;
  rate: string;
  docStatus: string;
}[]> {
  const { and, isNotNull, ne } = await import('drizzle-orm');
  const { toPaise } = await import('../../server/tax_engine/paise.ts');

  const conditions = [
    eq(invoices.direction, 'OUTWARD'),
    eq(invoices.supplierGstin, params.gstin),
    isNotNull(invoices.recipientGstin),
    ne(documents.status, 'REJECTED'),
  ];
  if (params.fy) {
    conditions.push(eq(invoices.fy, params.fy));
  }

  const rows = await db
    .select({
      invoice: invoices,
      docStatus: documents.status,
    })
    .from(invoices)
    .innerJoin(documents, eq(invoices.docId, documents.id))
    .where(and(...conditions))
    .orderBy(desc(invoices.idt))
    .limit(params.limit ?? 200);

  if (rows.length === 0) return [];

  const invIds = rows.map((r) => r.invoice.id);
  const allLines = await db
    .select()
    .from(invoiceLines)
    .where(inArray(invoiceLines.invoiceId, invIds));

  const linesByInv = new Map<string, typeof allLines>();
  for (const l of allLines) {
    const arr = linesByInv.get(l.invoiceId) ?? [];
    arr.push(l);
    linesByInv.set(l.invoiceId, arr);
  }

  return rows.map((r) => {
    const inv = r.invoice;
    const lines = linesByInv.get(inv.id) ?? [];
    let txvalPaise = 0;
    let igstPaise = 0;
    let cgstPaise = 0;
    let sgstPaise = 0;
    let cessPaise = 0;
    for (const l of lines) {
      txvalPaise += toPaise(l.txval);
      igstPaise += toPaise(l.iamt);
      cgstPaise += toPaise(l.camt);
      sgstPaise += toPaise(l.samt);
      cessPaise += toPaise(l.csamt);
    }
    const primary = lines[0];
    return {
      id: inv.id,
      inum: inv.inum,
      idt: inv.idt,
      docType: inv.docType,
      supplierGstin: inv.supplierGstin,
      recipientGstin: inv.recipientGstin,
      pos: inv.pos,
      valPaise: toPaise(inv.val),
      txvalPaise,
      igstPaise,
      cgstPaise,
      sgstPaise,
      cessPaise,
      primaryHsn: primary?.hsn ?? '9999',
      primaryDesc: primary?.description ?? 'Taxable B2B Supply',
      qty: primary?.qty ?? '1',
      uqc: primary?.uqc ?? 'NOS',
      rate: primary?.rate ?? '18',
      docStatus: r.docStatus,
    };
  });
}

export async function recordEwayBillAuditEvent(params: {
  invoiceId: string;
  ewbNo: string;
  docNo: string;
  vehicleNo: string;
  validUntilIso: string;
  actor: string;
}): Promise<void> {
  await db.insert(auditEvents).values({
    entityType: 'eway_bill',
    entityId: params.invoiceId,
    field: 'ewb_generated',
    oldVal: null,
    newVal: `EWB ${params.ewbNo} for ${params.docNo} · Vehicle ${params.vehicleNo || 'PART-B-PENDING'} · Valid till ${params.validUntilIso}`,
    actor: params.actor,
  });
}

