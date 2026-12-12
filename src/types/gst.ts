import type {
  AatoBand,
  FilingScheme,
  GstinProfileInput,
  InvoiceDirection,
  InvoiceDocType,
  ReverseChargeFlag,
  ValidationResult,
} from '../../server/tax_engine/validators.ts';

export type WorkspaceTab =
  | 'dashboard'
  | 'upload'
  | 'review'
  | 'period'
  | 'reconcile'
  | 'ai_hub'
  | 'settings';

export type GstinProfile = GstinProfileInput;

export interface AuditEvent {
  id: string;
  entity_type: string;
  entity_id: string;
  field: string;
  old_val: string | null;
  new_val: string | null;
  actor: string;
  at: string;
}

export interface ConnectorStatusResponse {
  activeSource: 'OFFLINE' | 'GSP';
  sources: {
    source: 'OFFLINE' | 'GSP';
    enabled: boolean;
    label: string;
    description: string;
  }[];
}

export type DocumentSourceType = 'PDF' | 'JPG' | 'XLSX' | 'JSON';
export type DocumentStatus = 'DRAFT' | 'NEEDS_REVIEW' | 'APPROVED' | 'REJECTED';

export interface UploadedDocument {
  id: string;
  direction: InvoiceDirection;
  source_type: DocumentSourceType;
  file_sha256: string;
  page_map: Record<string, unknown> | null;
  status: DocumentStatus;
  created_at: string;
}

export interface InvoiceLine {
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

export interface InvoiceWithLines {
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
  lines: InvoiceLine[];
  validation?: ValidationResult | null;
}

export interface DecodedGstinInfo {
  valid: boolean;
  gstin: string;
  state_code: string;
  state_name: string | null;
  pan: string;
  pan_holder_code: string;
  entity_type: string;
  registration_number: string;
  check_digit: string;
}

export interface GstinLookupResponse {
  source: 'DATABASE' | 'PUBLIC_SEARCH' | 'INBUILT_DECODER';
  decoded: DecodedGstinInfo;
  existingProfile: GstinProfile | null;
  publicInfo: {
    found: boolean;
    legal_name: string | null;
    trade_name: string | null;
    gstin_status: string | null;
    taxpayer_type: string | null;
    principal_place: string | null;
  } | null;
  sources: { title: string; uri: string }[];
  note: string;
}

export type PeriodGranularity = 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
export type IndianQuarter = 'Q1' | 'Q2' | 'Q3' | 'Q4';
export type PortalReturnType = 'GSTR2B' | 'GSTR1' | 'GSTR3B';

export interface PeriodReturnStats {
  synced: boolean;
  syncRunId: string | null;
  source: 'OFFLINE' | 'GSP' | null;
  fetchedAt: string | null;
  payloadSha256: string | null;
  txval: string;
  taxTotal: string;
  recordCount: number;
}

export interface MonthlyPortalBreakdown {
  fp: string;
  label: string;
  quarter: IndianQuarter;
  gstinCount: number;
  gstr1: PeriodReturnStats;
  gstr2b: PeriodReturnStats;
  gstr3b: PeriodReturnStats;
  ledgerOutwardCount: number;
  ledgerInwardCount: number;
}

export interface QuarterlyPortalBreakdown {
  quarter: IndianQuarter;
  label: string;
  fps: string[];
  gstr1Txval: string;
  gstr1Tax: string;
  gstr2bTxval: string;
  gstr2bItcTax: string;
  gstr3bTax: string;
  syncedReturnsCount: number;
  entries2bCount: number;
}

export interface YearlyPortalRollup {
  fy: string;
  scopeLabel: string;
  totalSyncedRuns: number;
  total2bEntries: number;
  gstr1Txval: string;
  gstr1Tax: string;
  gstr2bTxval: string;
  gstr2bItcTax: string;
  gstr3bTxval: string;
  gstr3bTax: string;
  monthly: MonthlyPortalBreakdown[];
  quarterly: QuarterlyPortalBreakdown[];
  recentRuns: {
    id: string;
    gstin: string;
    return_type: PortalReturnType;
    fp: string;
    source: 'OFFLINE' | 'GSP';
    payload_sha256: string;
    fetched_at: string;
    record_count: number;
    txval: string;
    tax_total: string;
  }[];
}

export type ExportReturnType = 'IFF' | 'GSTR1';

export interface ExportSchemaIssue {
  code: string;
  invoiceId?: string;
  inum?: string;
  path?: string;
  message: string;
}

export interface ExportBuildResult {
  valid: boolean;
  issues: ExportSchemaIssue[];
  schemaIssues: ExportSchemaIssue[];
  payload: Record<string, unknown> | null;
  summary: {
    returnType: ExportReturnType;
    fp: string;
    includedInvoiceIds: string[];
    skippedLockedIds: string[];
    b2bCount: number;
    b2clCount: number;
    b2csCount: number;
    cdnrCount: number;
    cdnurCount: number;
    hsnRowCount: number;
    totalTaxablePaise: number;
    totalTaxPaise: number;
    totalInvoiceValPaise: number;
  };
}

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

export interface TaxBucketPaise {
  docCount: number;
  txvalPaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  totalTaxPaise: number;
}

export type Gstr3bTaxHead = 'IGST' | 'CGST' | 'SGST' | 'CESS' | 'TOTAL';

export interface Gstr3bTable6Row {
  head: Gstr3bTaxHead;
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
  itcBucket: 'CLAIM' | 'HOLD' | 'BLOCKED_17_5' | 'RCM' | null;
}

export interface Gstr3bSummaryResult {
  gstin: string;
  fp: string;
  targetFps: string[];
  filingScheme: FilingScheme;
  table31: {
    outwardTaxable: TaxBucketPaise;
    outwardZeroRated: TaxBucketPaise;
    outwardNilExempt: TaxBucketPaise;
    inwardRcm: TaxBucketPaise;
    totalLiability: TaxBucketPaise;
  };
  table4: {
    rcmItc: TaxBucketPaise;
    allOtherItc: TaxBucketPaise;
    heldItc: TaxBucketPaise;
    blocked175Itc: TaxBucketPaise;
    netEligibleItc: TaxBucketPaise;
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

export type ReconcileItcBucket = 'CLAIM' | 'HOLD' | 'BLOCKED_17_5' | 'RCM';

export type ReconciliationMatchStatus =
  | 'EXACT_MATCH'
  | 'VALUE_MISMATCH'
  | 'DATE_OR_HEAD_MISMATCH'
  | 'ONLY_IN_BOOKS'
  | 'ONLY_IN_2B';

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

export type Gstr3bSigningMethod = 'DSC' | 'EVC';

export interface Gstr3bSignatureEnvelope {
  simulation: true;
  filingMode: 'SIMULATED_PORTAL_FILING';
  arn: string;
  gstin: string;
  fp: string;
  filedAt: string;
  filedBy: string;
  isNilReturn: boolean;
  signing: {
    method: Gstr3bSigningMethod;
    algorithm: 'SHA256withRSA-SIM' | 'HMAC-SHA256-EVC-SIM';
    signatoryName: string;
    signatoryPan: string;
    credentialRef: string;
    payloadSha256: string;
    signatureHex: string;
  };
  liabilitySnapshot: {
    outwardTaxablePaise: number;
    outwardTaxPaise: number;
    rcmTaxPaise: number;
    eligibleItcPaise: number;
    itcUtilizedPaise: number;
    netCashPayablePaise: number;
    closingItcPaise: number;
    outwardTaxRupees: string;
    rcmTaxRupees: string;
    itcUtilizedRupees: string;
    netCashPayableRupees: string;
  };
  gstr3bPayload: Record<string, unknown>;
}

export type {
  AatoBand,
  FilingScheme,
  InvoiceDirection,
  InvoiceDocType,
  ReverseChargeFlag,
  ValidationResult,
};
