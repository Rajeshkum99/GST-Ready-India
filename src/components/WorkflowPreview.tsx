import type { GstinProfile, WorkspaceTab } from '../types/gst.ts';

interface WorkflowPreviewProps {
  tab: Exclude<WorkspaceTab, 'settings'>;
  profile: GstinProfile;
  onOpenSettings: () => void;
}

interface MilestoneStageContent {
  title: string;
  subtitle: string;
  milestoneNote: string;
  columns: string[];
  schemaSummary: { label: string; detail: string }[];
}

const STAGE_CONTENT: Record<Exclude<WorkspaceTab, 'settings'>, MilestoneStageContent> = {
  dashboard: {
    title: 'Unified Executive Dashboard',
    subtitle: 'All-in-one portfolio overview of GSTR-3B tax liabilities, Rule 88A tax offset, GSTR-2B reconciliation, and portal sync history.',
    milestoneNote: 'Live executive control center aggregating all multi-company filings and tax computations.',
    columns: ['Company GSTIN', 'Outward Tax', 'Inward RCM', 'Eligible ITC', 'Net Cash Payable', 'Filing Status'],
    schemaSummary: [
      { label: 'Target Tables', detail: 'gstr3b_summary + portal_sync_runs + filed_returns + audit_events' },
      { label: 'Computation', detail: 'Pure TypeScript integer-paise tax engine with Rule 88A sequencing' },
      { label: 'Compliance Export', detail: 'Printable A4 ledger view and formatted PDF export' },
    ],
  },
  upload: {
    title: 'Document Intake & Deduplication',
    subtitle: 'Ingest outward and inward source files (PDF, JPG, XLSX, JSON) with cryptographic SHA-256 deduplication before field extraction.',
    milestoneNote: 'Scheduled for Milestone 2 · OCR & Gemini draft field extraction are intentionally disabled in Milestone 1.',
    columns: ['Source Type', 'Direction', 'SHA-256 Digest', 'Page Map', 'Intake Status'],
    schemaSummary: [
      { label: 'Target Table', detail: 'documents (id, direction, source_type, file_sha256 UNIQUE, page_map, status)' },
      { label: 'Supported Formats', detail: 'PDF · JPG · XLSX · JSON' },
      { label: 'Status Lifecycle', detail: 'DRAFT → NEEDS_REVIEW → APPROVED | REJECTED' },
    ],
  },
  review: {
    title: 'Invoice Review Queue',
    subtitle: 'Inspect extracted headers and line items against deterministic paise totals, GSTIN checksums, POS tax splits, and HSN digit length rules.',
    milestoneNote: 'Scheduled for Milestone 2 · Queue population awaits document ingestion; test the live validation gates below.',
    columns: ['Invoice No.', 'Party GSTIN', 'POS / Split', 'HSN Digits', 'Taxable + Tax (₹)', 'Gate Status'],
    schemaSummary: [
      { label: 'Target Tables', detail: 'invoices + invoice_lines (UNIQUE direction, supplier_gstin, inum, fy)' },
      { label: 'Arithmetic Tolerance', detail: 'Integer paise sum(txval + iamt + camt + samt + csamt) vs val ≤ 1 paisa' },
      { label: 'Approval Gate', detail: 'Blocks approval on any GSTIN, POS, HSN, or total mismatch' },
    ],
  },
  period: {
    title: 'Return Period Builder',
    subtitle: 'Assemble approved outward invoices into monthly GSTR-1 or quarterly QRMP IFF + GSTR-1 return locks without double-reporting.',
    milestoneNote: 'Scheduled for Milestone 3 · IFF / GSTR-1 JSON export is intentionally disabled in Milestone 1.',
    columns: ['Filing Period (fp)', 'Scheme Mode', 'Return Type', 'Locked Invoices', 'Export Payload'],
    schemaSummary: [
      { label: 'Target Tables', detail: 'return_locks (invoice_id PK, return_type IFF | GSTR1, fp) + filed_returns' },
      { label: 'Active Scheme', detail: 'Respects GSTIN profile filing_scheme (QRMP or MONTHLY)' },
      { label: 'Lock Guarantee', detail: 'One invoice_id maps to at most one return lock' },
    ],
  },
  reconcile: {
    title: 'GSTR-2B Reconciliation & ITC Ledger',
    subtitle: 'Match inward purchase invoices against GSTR-2B portal snapshots via normalized invoice numbers and assign ITC eligibility buckets.',
    milestoneNote: 'Scheduled for Milestone 4 · 2B matching is intentionally disabled in Milestone 1; Offline JSON connector is staged.',
    columns: ['Supplier CTIN', '2B Invoice No.', 'Normalized Key', 'Book vs 2B Delta', 'ITC Bucket'],
    schemaSummary: [
      { label: 'Target Tables', detail: 'portal_sync_runs + portal_2b_entries + itc_decisions' },
      { label: 'Matching Key', detail: 'normalizeInum(inum) uppercases & strips spaces, -, /, leading zeros' },
      { label: 'ITC Buckets', detail: 'CLAIM · HOLD · BLOCKED_17_5 · RCM' },
    ],
  },
  ai_hub: {
    title: 'AI Compliance Copilot & Live Interpreter',
    subtitle: 'Analyze PDF/Office filings, search CBIC circulars & invoices, triage ITC eligibility, run live voice translation, and save compliance notes.',
    milestoneNote: 'Powered by server-side Gemini workflows and Firestore workspace persistence.',
    columns: ['Document Intake', 'Semantic & Search', 'ITC Decision Triage', 'Live Interpreter', 'Saved Notes'],
    schemaSummary: [
      { label: 'Workspace Store', detail: 'Firestore /users/{uid}/docAnalyses & /users/{uid}/complianceNotes' },
      { label: 'Document Formats', detail: 'PDF · DOCX · XLSX · PPTX with header byte verification' },
      { label: 'Compliance Guardrails', detail: 'Owner-scoped rules + verified auth + Cloud SQL ledger match' },
    ],
  },
};

export function WorkflowPreview({ tab, profile, onOpenSettings }: WorkflowPreviewProps) {
  const content = STAGE_CONTENT[tab];

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-6 py-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight text-balance">
            {content.title}
          </h1>
          <p className="text-sm text-slate-600 max-w-3xl leading-relaxed">
            {content.subtitle}
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenSettings}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Configure GSTIN Profile
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/50">
        {content.schemaSummary.map((item) => (
          <div key={item.label} className="px-6 py-4 space-y-1">
            <div className="text-xs font-medium text-slate-500">{item.label}</div>
            <div className="text-xs font-mono text-slate-800 leading-relaxed">{item.detail}</div>
          </div>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80">
              {content.columns.map((col) => (
                <th
                  key={col}
                  className="px-6 py-2.5 text-xs font-medium text-slate-500 whitespace-nowrap"
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={content.columns.length} className="px-6 py-8 text-center">
                <div className="max-w-xl mx-auto space-y-2">
                  <p className="text-sm font-medium text-slate-800">
                    Active Context: {profile.legal_name} ({profile.gstin})
                  </p>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    {content.milestoneNote}
                  </p>
                  <div className="pt-1 flex items-center justify-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
                    <span>State {profile.state_code}</span>
                    <span aria-hidden="true">·</span>
                    <span>Scheme {profile.filing_scheme}</span>
                    <span aria-hidden="true">·</span>
                    <span>AATO {profile.aato_band}</span>
                  </div>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
