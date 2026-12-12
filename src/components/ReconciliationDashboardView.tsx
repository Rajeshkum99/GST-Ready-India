import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Play,
  RefreshCw,
  Search,
  Truck,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { formatInr } from '../../server/tax_engine/paise.ts';
import type {
  GstinProfile,
  ReconcileItcBucket,
  ReconciliationMatchStatus,
  ReconciliationResult,
  ReconciliationRow,
} from '../types/gst.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';
import { JobWorkItcMatrix } from './JobWorkItcMatrix.tsx';
import { EwayBillTracker } from './EwayBillTracker.tsx';

interface ReconciliationDashboardViewProps {
  profile: GstinProfile;
  isSignedIn: boolean;
  onSignIn: () => Promise<void>;
  onOpenSettings: () => void;
  onOpenUpload: () => void;
}

type ReconcileScope = 'MONTHLY' | 'QUARTERLY';
type StatusFilter = 'ALL' | 'EXACT_MATCH' | 'MISMATCH' | 'ONLY_IN_BOOKS' | 'ONLY_IN_2B';

const FY_OPTIONS = ['2026-27', '2025-26', '2024-25', '2023-24'];

const TOLERANCE_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: '₹0.00 (Exact)' },
  { value: 1, label: '₹0.01 (1 paise)' },
  { value: 100, label: '₹1.00 (100 paise)' },
  { value: 1000, label: '₹10.00 (1000 paise)' },
];

const ITC_BUCKET_LABELS: Record<ReconcileItcBucket, string> = {
  CLAIM: 'CLAIM (Eligible ITC)',
  HOLD: 'HOLD (Defer Credit)',
  BLOCKED_17_5: 'BLOCKED Sec 17(5)',
  RCM: 'RCM (Reverse Charge)',
};

function buildMonthsForFy(fy: string): { fp: string; label: string }[] {
  const startYear = Number(fy.slice(0, 4)) || 2026;
  const seq: [number, string][] = [
    [4, 'Apr'],
    [5, 'May'],
    [6, 'Jun'],
    [7, 'Jul'],
    [8, 'Aug'],
    [9, 'Sep'],
    [10, 'Oct'],
    [11, 'Nov'],
    [12, 'Dec'],
    [1, 'Jan'],
    [2, 'Feb'],
    [3, 'Mar'],
  ];
  return seq.map(([m, name]) => {
    const yr = m >= 4 ? startYear : startYear + 1;
    return {
      fp: `${String(m).padStart(2, '0')}${yr}`,
      label: `${name} ${yr}`,
    };
  });
}

function statusMeta(status: ReconciliationMatchStatus): {
  label: string;
  classes: string;
} {
  switch (status) {
    case 'EXACT_MATCH':
      return {
        label: 'Exact Match',
        classes: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'VALUE_MISMATCH':
      return {
        label: 'Value Mismatch',
        classes: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'DATE_OR_HEAD_MISMATCH':
      return {
        label: 'Date / Head Diff',
        classes: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'ONLY_IN_BOOKS':
      return {
        label: 'Only in Books',
        classes: 'bg-rose-50 text-rose-800 border-rose-200',
      };
    case 'ONLY_IN_2B':
      return {
        label: 'Only in GSTR-2B',
        classes: 'bg-sky-50 text-sky-800 border-sky-200',
      };
  }
}

function escapeCsvCell(val: string | number | null | undefined): string {
  const raw = val === null || val === undefined ? '' : String(val);
  if (/[",\n]/.test(raw)) {
    return `"${raw.replaceAll('"', '""')}"`;
  }
  return raw;
}

function formatPaiseSigned(paise: number): string {
  if (paise === 0) return '₹0.00';
  const sign = paise > 0 ? '+' : '-';
  return `${sign}${formatInr(Math.abs(paise))}`;
}

export function ReconciliationDashboardView({
  profile,
  isSignedIn,
  onSignIn,
  onOpenSettings,
  onOpenUpload,
}: ReconciliationDashboardViewProps) {
  const [fy, setFy] = useState('2026-27');
  const [fp, setFp] = useState('042026');
  const [scope, setScope] = useState<ReconcileScope>('MONTHLY');
  const [tolerancePaise, setTolerancePaise] = useState<number>(100);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [result, setResult] = useState<ReconciliationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [runningAuto, setRunningAuto] = useState(false);
  const [updatingInvoiceId, setUpdatingInvoiceId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [reconcileViewMode, setReconcileViewMode] = useState<'reconciliation' | 'eway_bill' | 'jobwork'>('reconciliation');

  const months = buildMonthsForFy(fy);

  useEffect(() => {
    if (!months.some((m) => m.fp === fp)) {
      setFp(months[0].fp);
    }
  }, [fy]);

  const loadSummary = async () => {
    if (!isSignedIn || !profile.gstin) {
      setResult(null);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        gstin: profile.gstin,
        fp,
        scope,
        tolerance_paise: String(tolerancePaise),
      });
      const res = await authFetch(`/api/reconcile/summary?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load reconciliation summary.');
      }
      setResult(data.result ?? null);
    } catch (err: unknown) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to compute reconciliation summary.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSummary();
  }, [isSignedIn, profile.gstin, fp, scope, tolerancePaise]);

  const handleRunAutoReconcile = async () => {
    if (!isSignedIn || !profile.gstin) return;
    setRunningAuto(true);
    setMessage(null);
    try {
      const res = await authFetch('/api/reconcile/run', {
        method: 'POST',
        body: JSON.stringify({
          gstin: profile.gstin,
          fp,
          scope,
          tolerance_paise: tolerancePaise,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Auto-reconciliation failed.');
      }
      const next: ReconciliationResult | null = data.result ?? null;
      setResult(next);
      if (next) {
        const mismatchCount =
          next.summary.valueMismatchCount + next.summary.dateOrHeadMismatchCount;
        setMessage({
          type: 'ok',
          text: `Reconciliation saved for ${next.targetFps.join(', ')}: ${next.summary.exactMatchCount} exact, ${mismatchCount} mismatch, ${next.summary.onlyInBooksCount} only in books, ${next.summary.onlyIn2bCount} only in GSTR-2B.`,
        });
      }
    } catch (err: unknown) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to run automated reconciliation.',
      });
    } finally {
      setRunningAuto(false);
    }
  };

  const handleManualDecision = async (row: ReconciliationRow, nextBucket: ReconcileItcBucket) => {
    if (!row.bookInvoiceId || !profile.gstin) return;
    setUpdatingInvoiceId(row.bookInvoiceId);
    setMessage(null);
    try {
      const res = await authFetch('/api/reconcile/decision', {
        method: 'PUT',
        body: JSON.stringify({
          gstin: profile.gstin,
          invoice_id: row.bookInvoiceId,
          fp: row.fp,
          bucket: nextBucket,
          reason: `Manual override in Reconciliation Dashboard (${row.status})`,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update ITC decision.');
      }
      await loadSummary();
      setMessage({
        type: 'ok',
        text: `Updated ITC bucket for ${row.bookInum ?? row.normalizedInum} to ${nextBucket}.`,
      });
    } catch (err: unknown) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save manual ITC decision.',
      });
    } finally {
      setUpdatingInvoiceId(null);
    }
  };

  const filteredRows = useMemo(() => {
    if (!result) return [];
    const q = searchQuery.trim().toUpperCase();
    return result.rows.filter((row) => {
      if (statusFilter === 'EXACT_MATCH' && row.status !== 'EXACT_MATCH') return false;
      if (
        statusFilter === 'MISMATCH' &&
        row.status !== 'VALUE_MISMATCH' &&
        row.status !== 'DATE_OR_HEAD_MISMATCH'
      ) {
        return false;
      }
      if (statusFilter === 'ONLY_IN_BOOKS' && row.status !== 'ONLY_IN_BOOKS') return false;
      if (statusFilter === 'ONLY_IN_2B' && row.status !== 'ONLY_IN_2B') return false;

      if (q) {
        const hay = [
          row.supplierGstin,
          row.normalizedInum,
          row.bookInum ?? '',
          row.portal2bInum ?? '',
          row.reason,
        ]
          .join(' ')
          .toUpperCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [result, statusFilter, searchQuery]);

  const handleExportCsv = () => {
    if (!result) return;
    const headers = [
      'Status',
      'MatchConfidence',
      'FilingPeriod',
      'SupplierGSTIN',
      'BookInvoiceNo',
      'BookDate',
      'BookTaxableINR',
      'BookTaxINR',
      'Portal2BInvoiceNo',
      'Portal2BDate',
      'Portal2BTaxableINR',
      'Portal2BTaxINR',
      'DeltaTaxableINR',
      'DeltaTotalTaxINR',
      'ActiveITCBucket',
      'RecommendedBucket',
      'Reason',
    ];
    const lines = [headers.join(',')];
    for (const row of filteredRows) {
      lines.push(
        [
          row.status,
          row.matchConfidence,
          row.fp,
          row.supplierGstin,
          row.bookInum ?? '',
          row.bookIdt ?? '',
          row.bookAmounts ? (row.bookAmounts.txvalPaise / 100).toFixed(2) : '',
          row.bookAmounts ? (row.bookAmounts.totalTaxPaise / 100).toFixed(2) : '',
          row.portal2bInum ?? '',
          row.portal2bIdt ?? '',
          row.portal2bAmounts ? (row.portal2bAmounts.txvalPaise / 100).toFixed(2) : '',
          row.portal2bAmounts ? (row.portal2bAmounts.totalTaxPaise / 100).toFixed(2) : '',
          (row.deltaTxvalPaise / 100).toFixed(2),
          (row.deltaTotalTaxPaise / 100).toFixed(2),
          row.activeBucket ?? '',
          row.recommendedBucket ?? '',
          row.reason,
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `RECON_2B_${profile.gstin}_${fp}_${scope}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (!isSignedIn) {
    return (
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              GSTR-2B Reconciliation Dashboard
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Sign in with Google to match purchase register invoices against GSTR-2B and manage ITC claim decisions.
            </p>
          </div>
          <GoogleSignInButton onClick={() => void onSignIn()} />
        </div>
      </section>
    );
  }

  if (!profile.gstin) {
    return (
      <section className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            GSTR-2B Reconciliation Dashboard
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Add your company GSTIN profile in Settings before running automated GSTR-2B vs purchase register matching.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 whitespace-nowrap cursor-pointer"
        >
          Open Settings
        </button>
      </section>
    );
  }

  const mismatchCount = result
    ? result.summary.valueMismatchCount + result.summary.dateOrHeadMismatchCount
    : 0;

  if (reconcileViewMode === 'eway_bill') {
    return (
      <section className="space-y-6">
        <div className="flex flex-wrap items-center p-1 bg-slate-100 rounded-xl border border-slate-200 w-fit gap-1">
          <button
            type="button"
            onClick={() => setReconcileViewMode('reconciliation')}
            className="px-4 py-2 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            GSTR-2B vs Books Reconciliation
          </button>
          <button
            type="button"
            onClick={() => setReconcileViewMode('eway_bill')}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-white text-slate-900 shadow-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Truck className="w-3.5 h-3.5 text-indigo-600" />
            <span>E-Way Bills &amp; Dispatch Matching</span>
          </button>
          <button
            type="button"
            onClick={() => setReconcileViewMode('jobwork')}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Truck className="w-3.5 h-3.5 text-indigo-600" />
            <span>ITC-02 / ITC-04 Job Work &amp; Transfer Matrix</span>
          </button>
        </div>
        <EwayBillTracker profile={profile} isSignedIn={isSignedIn} defaultFy={fy} />
      </section>
    );
  }

  if (reconcileViewMode === 'jobwork') {
    return (
      <section className="space-y-6">
        {/* View Mode Selector Tabs */}
        <div className="flex flex-wrap items-center p-1 bg-slate-100 rounded-xl border border-slate-200 w-fit gap-1">
          <button
            type="button"
            onClick={() => setReconcileViewMode('reconciliation')}
            className="px-4 py-2 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            GSTR-2B vs Books Reconciliation
          </button>
          <button
            type="button"
            onClick={() => setReconcileViewMode('eway_bill')}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Truck className="w-3.5 h-3.5 text-indigo-600" />
            <span>E-Way Bills &amp; Dispatch Matching</span>
          </button>
          <button
            type="button"
            onClick={() => setReconcileViewMode('jobwork')}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-white text-slate-900 shadow-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Truck className="w-3.5 h-3.5 text-indigo-600" />
            <span>ITC-02 / ITC-04 Job Work &amp; Transfer Matrix</span>
          </button>
        </div>
        <JobWorkItcMatrix profile={profile} isSignedIn={isSignedIn} />
      </section>
    );
  }

  return (
    <section className="space-y-6">
      {/* View Mode Selector Tabs */}
      <div className="flex flex-wrap items-center p-1 bg-slate-100 rounded-xl border border-slate-200 w-fit gap-1">
        <button
          type="button"
          onClick={() => setReconcileViewMode('reconciliation')}
          className="px-4 py-2 text-xs font-semibold rounded-lg bg-white text-slate-900 shadow-xs whitespace-nowrap shrink-0 cursor-pointer"
        >
          GSTR-2B vs Books Reconciliation
        </button>
        <button
          type="button"
          onClick={() => setReconcileViewMode('eway_bill')}
          className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Truck className="w-3.5 h-3.5 text-indigo-600" />
          <span>E-Way Bills &amp; Dispatch Matching</span>
        </button>
        <button
          type="button"
          onClick={() => setReconcileViewMode('jobwork')}
          className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Truck className="w-3.5 h-3.5 text-indigo-600" />
          <span>ITC-02 / ITC-04 Job Work &amp; Transfer Matrix</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              GSTR-2B vs Purchase Register Reconciliation
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Automated supplier GSTIN &amp; normalized invoice matching for{' '}
              <span className="font-mono font-medium text-slate-900">{profile.gstin}</span>{' '}
              with paise-level variance detection and ITC eligibility tagging.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!result || filteredRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 text-slate-800 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => void loadSummary()}
              disabled={loading || runningAuto}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 text-slate-800 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void handleRunAutoReconcile()}
              disabled={runningAuto || loading}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {runningAuto ? 'Matching...' : 'Run Auto-Reconciliation'}
            </button>
          </div>
        </div>

        {/* Period & Tolerance Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-100">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-600">Financial Year</span>
            <select
              value={fy}
              onChange={(e) => setFy(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
            >
              {FY_OPTIONS.map((item) => (
                <option key={item} value={item}>
                  FY {item}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-600">Filing Period</span>
            <select
              value={fp}
              onChange={(e) => setFp(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
            >
              {months.map((m) => (
                <option key={m.fp} value={m.fp}>
                  {m.label} ({m.fp})
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-600">Reconciliation Scope</span>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as ReconcileScope)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
            >
              <option value="MONTHLY">MONTHLY ({fp})</option>
              <option value="QUARTERLY">QUARTERLY (3-Month Quarter)</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-600">Rounding Tolerance</span>
            <select
              value={tolerancePaise}
              onChange={(e) => setTolerancePaise(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
            >
              {TOLERANCE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {message && (
          <div
            className={`px-4 py-3 text-xs border rounded-md flex items-center gap-2 ${
              message.type === 'ok'
                ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                : 'bg-red-50 text-red-800 border-red-200'
            }`}
          >
            {message.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
        )}
      </div>

      {/* 5-Column KPI Summary Strip */}
      {result && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Exact Matches
            </div>
            <div className="text-xl font-bold font-mono tabular-nums text-emerald-700">
              {result.summary.exactMatchCount}
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600">
              Tax {formatInr(result.summary.matchedTaxPaise)}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Value / Date Mismatches
            </div>
            <div className="text-xl font-bold font-mono tabular-nums text-amber-700">
              {mismatchCount}
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600">
              Diff {formatPaiseSigned(result.summary.mismatchTaxDeltaPaise)}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Only in Books
            </div>
            <div className="text-xl font-bold font-mono tabular-nums text-rose-700">
              {result.summary.onlyInBooksCount}
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600">
              Tax {formatInr(result.summary.onlyInBooksTaxPaise)}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Only in GSTR-2B
            </div>
            <div className="text-xl font-bold font-mono tabular-nums text-sky-700">
              {result.summary.onlyIn2bCount}
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600">
              Tax {formatInr(result.summary.onlyIn2bTaxPaise)}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              ITC Allocation
            </div>
            <div className="text-xs font-mono tabular-nums space-y-0.5 text-slate-700">
              <div className="flex justify-between">
                <span>Claim:</span>
                <span className="font-semibold text-emerald-700">
                  {formatInr(result.summary.claimableItcPaise)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Hold:</span>
                <span className="font-semibold text-amber-700">
                  {formatInr(result.summary.heldItcPaise)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Blocked / RCM:</span>
                <span className="font-semibold text-slate-800">
                  {formatInr(result.summary.blockedItcPaise + result.summary.rcmItcPaise)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reconciliation Detail Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                {
                  id: 'ALL',
                  label: `All (${result?.rows.length ?? 0})`,
                },
                {
                  id: 'EXACT_MATCH',
                  label: `Exact (${result?.summary.exactMatchCount ?? 0})`,
                },
                {
                  id: 'MISMATCH',
                  label: `Mismatch (${mismatchCount})`,
                },
                {
                  id: 'ONLY_IN_BOOKS',
                  label: `Only Books (${result?.summary.onlyInBooksCount ?? 0})`,
                },
                {
                  id: 'ONLY_IN_2B',
                  label: `Only 2B (${result?.summary.onlyIn2bCount ?? 0})`,
                },
              ] as { id: StatusFilter; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors cursor-pointer ${
                  statusFilter === tab.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter supplier GSTIN or invoice..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
            />
          </div>
        </div>

        {loading && !result ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Computing purchase register vs GSTR-2B matches...
          </div>
        ) : !result || result.rows.length === 0 ? (
          <div className="p-8 text-center space-y-3">
            <p className="text-sm font-medium text-slate-800">
              No inward purchase invoices or GSTR-2B records found for {fp}.
            </p>
            <p className="text-xs text-slate-500 max-w-lg mx-auto">
              Upload and approve inward purchase bills in the Upload / Review Queue tabs, and import or fetch GSTR-2B JSON below to match records automatically.
            </p>
            <div>
              <button
                type="button"
                onClick={onOpenUpload}
                className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 cursor-pointer"
              >
                Upload Purchase Invoices
              </button>
            </div>
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No reconciliation rows match the current filter or search query.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[11px] tracking-wider">
                  <th className="py-3 px-4 font-semibold">Match Status</th>
                  <th className="py-3 px-4 font-semibold">Supplier GSTIN</th>
                  <th className="py-3 px-4 font-semibold">Purchase Register (Books)</th>
                  <th className="py-3 px-4 font-semibold">GSTR-2B Portal</th>
                  <th className="py-3 px-4 font-semibold text-right">Tax Variance</th>
                  <th className="py-3 px-4 font-semibold">Audit Note</th>
                  <th className="py-3 px-4 font-semibold">ITC Decision</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.map((row) => {
                  const meta = statusMeta(row.status);
                  const isBusy = updatingInvoiceId === row.bookInvoiceId;
                  return (
                    <tr key={row.rowKey} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3 px-4 whitespace-nowrap space-y-1">
                        <span
                          className={`inline-block px-2 py-0.5 text-[11px] font-medium border rounded ${meta.classes}`}
                        >
                          {meta.label}
                        </span>
                        <div className="text-[11px] font-mono text-slate-500">
                          {row.matchConfidence} · FP {row.fp}
                        </div>
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono font-medium text-slate-900">
                          {row.supplierGstin}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">
                          Norm: {row.normalizedInum || '—'}
                        </div>
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums">
                        {row.bookAmounts ? (
                          <div className="space-y-0.5">
                            <div className="font-medium text-slate-900">
                              {row.bookInum}{' '}
                              {row.bookRchrg === 'Y' && (
                                <span className="ml-1 px-1.5 py-0.5 text-[10px] bg-slate-100 border border-slate-300 rounded text-slate-700">
                                  RCM
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {row.bookIdt} · {row.bookDocType}
                            </div>
                            <div className="text-[11px] text-slate-700">
                              Taxable {formatInr(row.bookAmounts.txvalPaise)} · Tax{' '}
                              {formatInr(row.bookAmounts.totalTaxPaise)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">Not in Purchase Books</span>
                        )}
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums">
                        {row.portal2bAmounts ? (
                          <div className="space-y-0.5">
                            <div className="font-medium text-slate-900">{row.portal2bInum}</div>
                            <div className="text-[11px] text-slate-500">{row.portal2bIdt}</div>
                            <div className="text-[11px] text-slate-700">
                              Taxable {formatInr(row.portal2bAmounts.txvalPaise)} · Tax{' '}
                              {formatInr(row.portal2bAmounts.totalTaxPaise)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">Missing in GSTR-2B</span>
                        )}
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap text-right font-mono tabular-nums">
                        <div
                          className={`font-medium ${
                            row.deltaTotalTaxPaise === 0 ? 'text-slate-600' : 'text-amber-800'
                          }`}
                        >
                          {formatPaiseSigned(row.deltaTotalTaxPaise)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Txval {formatPaiseSigned(row.deltaTxvalPaise)}
                        </div>
                        {row.dateDiffDays !== null && row.dateDiffDays !== 0 && (
                          <div className="text-[11px] text-slate-500">
                            {row.dateDiffDays}d diff
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 min-w-[200px] max-w-[260px] text-slate-600 leading-relaxed">
                        {row.reason}
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap">
                        {row.bookInvoiceId ? (
                          <div className="space-y-1">
                            <select
                              value={row.activeBucket ?? row.recommendedBucket ?? 'HOLD'}
                              disabled={isBusy}
                              onChange={(e) =>
                                void handleManualDecision(
                                  row,
                                  e.target.value as ReconcileItcBucket,
                                )
                              }
                              aria-label={`ITC decision for ${row.bookInum ?? row.normalizedInum}`}
                              className="px-2 py-1 text-xs font-mono bg-slate-50 border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-slate-400 disabled:opacity-50"
                            >
                              {(['CLAIM', 'HOLD', 'BLOCKED_17_5', 'RCM'] as ReconcileItcBucket[]).map(
                                (bucket) => (
                                  <option key={bucket} value={bucket}>
                                    {ITC_BUCKET_LABELS[bucket]}
                                  </option>
                                ),
                              )}
                            </select>
                            {row.recommendedBucket &&
                              row.activeBucket &&
                              row.activeBucket !== row.recommendedBucket && (
                                <div className="text-[11px] font-mono text-slate-500">
                                  Engine suggested: {row.recommendedBucket}
                                </div>
                              )}
                          </div>
                        ) : (
                          <span className="text-[11px] font-mono text-slate-400">
                            Follow up supplier
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {result && result.rows.length > 0 && (
          <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4 text-xs font-mono tabular-nums text-slate-600">
            <div>
              Books Total ({result.summary.totalBooksCount}): Taxable{' '}
              {formatInr(result.summary.booksTxvalPaise)} · Tax{' '}
              {formatInr(result.summary.booksTaxPaise)}
            </div>
            <div>
              GSTR-2B Total ({result.summary.total2bCount}): Taxable{' '}
              {formatInr(result.summary.portal2bTxvalPaise)} · Tax{' '}
              {formatInr(result.summary.portal2bTaxPaise)}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
