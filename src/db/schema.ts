import {
  char,
  date,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  AatoBand,
  FilingScheme,
  InvoiceDirection,
  InvoiceDocType,
  ReverseChargeFlag,
} from '../../server/tax_engine/validators.ts';

export type DocumentSourceType = 'PDF' | 'JPG' | 'XLSX' | 'JSON';
export type DocumentStatus = 'DRAFT' | 'NEEDS_REVIEW' | 'APPROVED' | 'REJECTED';
export type ReturnLockType = 'IFF' | 'GSTR1';
export type PortalReturnType = 'GSTR2B' | 'GSTR1' | 'GSTR3B';
export type PortalSource = 'OFFLINE' | 'GSP';
export type ItcBucket = 'CLAIM' | 'HOLD' | 'BLOCKED_17_5' | 'RCM';
export type FiledReturnType = 'GSTR1' | 'GSTR3B';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 1. gstin_profiles
export const gstinProfiles = pgTable('gstin_profiles', {
  gstin: varchar('gstin', { length: 15 }).primaryKey(),
  legalName: text('legal_name').notNull(),
  stateCode: char('state_code', { length: 2 }).notNull(),
  filingScheme: varchar('filing_scheme', { length: 16 }).$type<FilingScheme>().notNull(),
  aatoBand: varchar('aato_band', { length: 16 }).$type<AatoBand>().notNull(),
});

// 2. documents
export const documents = pgTable('documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  direction: varchar('direction', { length: 16 }).$type<InvoiceDirection>().notNull(),
  sourceType: varchar('source_type', { length: 16 }).$type<DocumentSourceType>().notNull(),
  fileSha256: varchar('file_sha256', { length: 64 }).notNull().unique(),
  pageMap: jsonb('page_map').$type<Record<string, unknown>>(),
  status: varchar('status', { length: 24 }).$type<DocumentStatus>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 3. invoices
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    docId: uuid('doc_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    docType: varchar('doc_type', { length: 24 }).$type<InvoiceDocType>().notNull(),
    direction: varchar('direction', { length: 16 }).$type<InvoiceDirection>().notNull(),
    fy: varchar('fy', { length: 7 }).notNull(),
    supplierGstin: varchar('supplier_gstin', { length: 15 }).notNull(),
    recipientGstin: varchar('recipient_gstin', { length: 15 }),
    inum: text('inum').notNull(),
    idt: date('idt').notNull(),
    pos: char('pos', { length: 2 }).notNull(),
    rchrg: char('rchrg', { length: 1 }).$type<ReverseChargeFlag>().notNull(),
    val: numeric('val', { precision: 14, scale: 2 }).notNull(),
  },
  (table) => [
    uniqueIndex('invoices_direction_supplier_inum_fy_uniq').on(
      table.direction,
      table.supplierGstin,
      table.inum,
      table.fy,
    ),
  ],
);

// 4. invoice_lines
export const invoiceLines = pgTable('invoice_lines', {
  id: uuid('id').defaultRandom().primaryKey(),
  invoiceId: uuid('invoice_id')
    .notNull()
    .references(() => invoices.id, { onDelete: 'cascade' }),
  description: text('description').notNull(),
  hsn: varchar('hsn', { length: 12 }).notNull(),
  uqc: varchar('uqc', { length: 12 }).notNull(),
  qty: numeric('qty', { precision: 14, scale: 3 }).notNull(),
  rate: numeric('rate', { precision: 5, scale: 2 }).notNull(),
  txval: numeric('txval', { precision: 14, scale: 2 }).notNull(),
  iamt: numeric('iamt', { precision: 14, scale: 2 }).notNull(),
  camt: numeric('camt', { precision: 14, scale: 2 }).notNull(),
  samt: numeric('samt', { precision: 14, scale: 2 }).notNull(),
  csamt: numeric('csamt', { precision: 14, scale: 2 }).default('0.00').notNull(),
});

// 5. return_locks
export const returnLocks = pgTable('return_locks', {
  invoiceId: uuid('invoice_id')
    .primaryKey()
    .references(() => invoices.id, { onDelete: 'cascade' }),
  returnType: varchar('return_type', { length: 16 }).$type<ReturnLockType>().notNull(),
  fp: char('fp', { length: 6 }).notNull(),
  lockedAt: timestamp('locked_at', { withTimezone: true }).defaultNow().notNull(),
});

// 6. portal_sync_runs
export const portalSyncRuns = pgTable('portal_sync_runs', {
  id: uuid('id').defaultRandom().primaryKey(),
  gstin: varchar('gstin', { length: 15 }).notNull(),
  returnType: varchar('return_type', { length: 16 }).$type<PortalReturnType>().notNull(),
  fp: char('fp', { length: 6 }).notNull(),
  source: varchar('source', { length: 16 }).$type<PortalSource>().notNull(),
  payloadSha256: varchar('payload_sha256', { length: 64 }).notNull(),
  rawJson: jsonb('raw_json').$type<Record<string, unknown>>().notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).defaultNow().notNull(),
});

// 7. portal_2b_entries
export const portal2bEntries = pgTable('portal_2b_entries', {
  id: uuid('id').defaultRandom().primaryKey(),
  syncRunId: uuid('sync_run_id')
    .notNull()
    .references(() => portalSyncRuns.id, { onDelete: 'cascade' }),
  fp: char('fp', { length: 6 }).notNull(),
  ctin: varchar('ctin', { length: 15 }).notNull(),
  inum: text('inum').notNull(),
  idt: date('idt').notNull(),
  txval: numeric('txval', { precision: 14, scale: 2 }).notNull(),
  igst: numeric('igst', { precision: 14, scale: 2 }).notNull(),
  cgst: numeric('cgst', { precision: 14, scale: 2 }).notNull(),
  sgst: numeric('sgst', { precision: 14, scale: 2 }).notNull(),
  matchedInvoiceId: uuid('matched_invoice_id').references(() => invoices.id, {
    onDelete: 'set null',
  }),
});

// 8. itc_decisions
export const itcDecisions = pgTable('itc_decisions', {
  invoiceId: uuid('invoice_id')
    .primaryKey()
    .references(() => invoices.id, { onDelete: 'cascade' }),
  fp: char('fp', { length: 6 }).notNull(),
  bucket: varchar('bucket', { length: 24 }).$type<ItcBucket>().notNull(),
  reason: text('reason').notNull(),
  decidedAt: timestamp('decided_at', { withTimezone: true }).defaultNow().notNull(),
});

// 9. filed_returns
export const filedReturns = pgTable('filed_returns', {
  id: uuid('id').defaultRandom().primaryKey(),
  gstin: varchar('gstin', { length: 15 }).notNull(),
  returnType: varchar('return_type', { length: 16 }).$type<FiledReturnType>().notNull(),
  fp: char('fp', { length: 6 }).notNull(),
  rawJson: jsonb('raw_json').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 10. audit_events (append-only; no UPDATE/DELETE routes)
export const auditEvents = pgTable('audit_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  field: text('field').notNull(),
  oldVal: text('old_val'),
  newVal: text('new_val'),
  actor: text('actor').notNull(),
  at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
});
