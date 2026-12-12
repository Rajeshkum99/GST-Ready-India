import { useEffect, useState } from 'react';
import {
  ArrowUpDown,
  CheckCircle2,
  Download,
  FileDown,
  FileJson,
  Layers,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { exportLedgerSummaryPdf } from '../lib/ledgerPdfExport.ts';
import { formatInr } from '../../server/tax_engine/paise.ts';
import type {
  GstinProfile,
  Gstr3bSignatureEnvelope,
  Gstr3bSummaryResult,
  YearlyPortalRollup,
} from '../types/gst.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';
import { PrintableLedgerSummary } from './PrintableLedgerSummary.tsx';
import { Gstr3bFilingModal } from './Gstr3bFilingModal.tsx';
import { HsnPosAuditModal } from './HsnPosAuditModal.tsx';
import { GstOfflineUtilityExportModal } from './GstOfflineUtilityExportModal.tsx';
import { ElectronicCreditLedgerTracker } from './ElectronicCreditLedgerTracker.tsx';

interface OnePageDashboardViewProps {
  profile: GstinProfile;
  profiles: GstinProfile[];
  isSignedIn: boolean;
  onSignIn: () => Promise<void>;
  onOpenSettings: () => void;
  onOpenUpload: () => void;
  onOpenReview: () => void;
}

const FY_OPTIONS = ['2026-27', '2025-26', '2024-25', '2023-24'];

function buildFyMonthOptions(fy: string): { fp: string; label: string }[] {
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
    return { fp: `${String(m).padStart(2, '0')}${yr}`, label: `${name} ${yr}` };
  });
}

function triggerJsonDownload(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function OnePageDashboardView({
  profile,
  profiles,
  isSignedIn,
  onSignIn,
  onOpenSettings,
  onOpenUpload,
  onOpenReview,
}: OnePageDashboardViewProps) {
  const [fy, setFy] = useState('2026-27');
  const [fp, setFp] = useState('042026');
  const [allCompanies, setAllCompanies] = useState(false);

  const [gstr3bSummary, setGstr3bSummary] = useState<Gstr3bSummaryResult | null>(null);
  const [portalRollup, setPortalRollup] = useState<YearlyPortalRollup | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );

  const [showPrintableSummary, setShowPrintableSummary] = useState(false);
  const [gstr3bModalOpen, setGstr3bModalOpen] = useState(false);
  const [showHsnAuditModal, setShowHsnAuditModal] = useState(false);
  const [showOfflineJsonModal, setShowOfflineJsonModal] = useState(false);

  const monthOptions = buildFyMonthOptions(fy);

  useEffect(() => {
    if (!monthOptions.some((m) => m.fp === fp)) {
      setFp(monthOptions[0].fp);
    }
  }, [fy]);

  const loadDashboardData = async () => {
    if (!isSignedIn || (!allCompanies && !profile.gstin)) {
      setGstr3bSummary(null);
      setPortalRollup(null);
      return;
    }
    setLoading(true);
    setStatusMessage(null);
    try {
      const gstr3bParams = new URLSearchParams({
        gstin: profile.gstin || profiles[0]?.gstin || '',
        fp,
      });
      const portalParams = new URLSearchParams({
        fy,
        gstin: profile.gstin || '',
        all_companies: allCompanies ? 'true' : 'false',
      });

      const [summaryRes, portalRes] = await Promise.all([
        authFetch(`/api/period/gstr3b-summary?${gstr3bParams.toString()}`),
        authFetch(`/api/portal/summary?${portalParams.toString()}`),
      ]);

      const summaryData = await summaryRes.json();
      const portalData = await portalRes.json();

      if (!summaryRes.ok) {
        throw new Error(summaryData.error || 'Failed to load period GSTR-3B summary.');
      }
      if (!portalRes.ok) {
        throw new Error(portalData.error || 'Failed to load portal rollup summary.');
      }

      setGstr3bSummary(summaryData.summary ?? null);
      setPortalRollup(portalData.summary ?? null);
    } catch (err: unknown) {
      setStatusMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load comprehensive dashboard reports.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDashboardData();
  }, [isSignedIn, profile.gstin, fp, fy, allCompanies]);

  if (showPrintableSummary && gstr3bSummary && profile.gstin) {
    return (
      <PrintableLedgerSummary
        profile={profile}
        fp={fp}
        returnType="GSTR1"
        targetFps={gstr3bSummary.targetFps}
        previewBuild={null}
        gstr3bSummary={gstr3bSummary}
        onClose={() => setShowPrintableSummary(false)}
      />
    );
  }

  return (
    <>
      {gstr3bSummary && profile.gstin && (
        <div className="hidden print:block">
          <PrintableLedgerSummary
            profile={profile}
            fp={fp}
            returnType="GSTR1"
            targetFps={gstr3bSummary.targetFps}
            previewBuild={null}
            gstr3bSummary={gstr3bSummary}
          />
        </div>
      )}

      <div className="space-y-6 print:hidden">
        {/* Electronic GSTR-3B Filing Modal */}
        {gstr3bModalOpen && gstr3bSummary && profile.gstin && (
          <Gstr3bFilingModal
            profile={profile}
            fp={fp}
            gstr3bSummary={gstr3bSummary}
            onClose={() => setGstr3bModalOpen(false)}
            onFiled={async (envelope) => {
              setStatusMessage({
                type: 'ok',
                text: `Simulated GSTR-3B filed for ${fp} with ARN ${envelope.arn} (${envelope.signing.method}).`,
              });
              await loadDashboardData();
            }}
            onDownloadReceipt={(envelope) => {
              triggerJsonDownload(
                `GSTR3B_SIGNED_${envelope.gstin}_${envelope.fp}_${envelope.arn}.json`,
                envelope,
              );
            }}
          />
        )}

        {/* Master Control Bar */}
        <section className="glass-panel-elevated rounded-xl p-6 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-500 font-semibold">
                Unified Compliance Intelligence
              </div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 mt-0.5">
                All-in-One GST Executive Dashboard
              </h1>
              <p className="text-xs text-slate-600 mt-1">
                Centralized multi-company portfolio monitoring for{' '}
                <span className="font-mono font-medium text-slate-900">
                  {allCompanies ? 'All Companies Portfolio' : profile.gstin || 'No active GSTIN'}
                </span>{' '}
                with real-time GSTR-3B liability, ITC utilization, GSTR-2B reconciliation, and portal filing status.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowPrintableSummary(true)}
                disabled={!isSignedIn || !gstr3bSummary}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
              >
                <Printer className="w-3.5 h-3.5" />
                Printable Ledger
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!gstr3bSummary || !profile.gstin) return;
                  const filename = exportLedgerSummaryPdf({
                    profile,
                    fp,
                    returnType: 'GSTR1',
                    targetFps: gstr3bSummary.targetFps,
                    previewBuild: null,
                    gstr3bSummary,
                  });
                  setStatusMessage({
                    type: 'ok',
                    text: `Exported formatted ledger summary PDF "${filename}".`,
                  });
                }}
                disabled={!isSignedIn || !gstr3bSummary}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
              >
                <FileDown className="w-3.5 h-3.5" />
                Export PDF
              </button>
              <button
                type="button"
                onClick={() => void loadDashboardData()}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => setShowHsnAuditModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                AI HSN & POS Audit
              </button>
              <button
                type="button"
                onClick={() => setShowOfflineJsonModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 whitespace-nowrap cursor-pointer"
              >
                <FileJson className="w-3.5 h-3.5" />
                Offline JSON Export
              </button>
            </div>
          </div>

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
                {monthOptions.map((m) => (
                  <option key={m.fp} value={m.fp}>
                    {m.label} ({m.fp})
                  </option>
                ))}
              </select>
            </label>

            <div className="flex items-center justify-between sm:justify-start gap-4 pt-5">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allCompanies}
                  onChange={(e) => setAllCompanies(e.target.checked)}
                  className="rounded"
                />
                <span>Aggregate All Companies ({profiles.length})</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-4">
              <button
                type="button"
                onClick={onOpenUpload}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded hover:bg-slate-200 cursor-pointer"
              >
                Upload Bills
              </button>
              <button
                type="button"
                onClick={onOpenReview}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded hover:bg-slate-200 cursor-pointer"
              >
                Review Queue
              </button>
            </div>
          </div>

          {statusMessage && (
            <div
              className={`px-4 py-2.5 text-xs rounded border flex items-center gap-2 ${
                statusMessage.type === 'ok'
                  ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                  : 'bg-red-50 text-red-900 border-red-200'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{statusMessage.text}</span>
            </div>
          )}
        </section>

        {!isSignedIn ? (
          <section className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-4">
            <h2 className="text-lg font-bold text-slate-900">Sign in to view Dashboard Intelligence</h2>
            <p className="text-xs text-slate-600 max-w-md mx-auto">
              Sign in with your verified Google account to aggregate live Cloud SQL invoices, portal sync logs, and GSTR-3B tax calculations.
            </p>
            <div className="flex justify-center">
              <GoogleSignInButton onClick={() => void onSignIn()} />
            </div>
          </section>
        ) : !profile.gstin && !allCompanies ? (
          <section className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-4">
            <h2 className="text-lg font-bold text-slate-900">No Active Company Profile</h2>
            <p className="text-xs text-slate-600 max-w-md mx-auto">
              Add your company GSTIN profile in Settings before reviewing liability metrics on the dashboard.
            </p>
            <div>
              <button
                type="button"
                onClick={onOpenSettings}
                className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 cursor-pointer"
              >
                Open Settings
              </button>
            </div>
          </section>
        ) : (
          <>
            {/* Executive KPI Strip */}
            {gstr3bSummary && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="glass-panel rounded-xl p-4 space-y-1">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 flex items-center justify-between">
                    <span>Outward Output Tax</span>
                    <TrendingUp className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                    {formatInr(gstr3bSummary.totals.outwardTaxPaise)}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-500">
                    Taxable {formatInr(gstr3bSummary.totals.outwardTaxablePaise)}
                  </div>
                </div>

                <div className="glass-panel rounded-xl p-4 space-y-1">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 flex items-center justify-between">
                    <span>Inward RCM Liability</span>
                    <Layers className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                    {formatInr(gstr3bSummary.totals.rcmTaxPaise)}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-500">
                    Table 3.1(d) RCM
                  </div>
                </div>

                <div className="glass-panel rounded-xl p-4 space-y-1">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 flex items-center justify-between">
                    <span>Net Eligible ITC (4C)</span>
                    <TrendingDown className="w-3.5 h-3.5 text-emerald-600" />
                  </div>
                  <div className="text-xl font-bold font-mono tabular-nums text-emerald-700">
                    {formatInr(gstr3bSummary.totals.eligibleItcPaise)}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-500">
                    Rule 88A offset ready
                  </div>
                </div>

                <div className="glass-panel rounded-xl p-4 space-y-1">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 flex items-center justify-between">
                    <span>Net Cash Payable</span>
                    <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                    {formatInr(gstr3bSummary.totals.cashPayablePaise)}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-500">
                    PMT-06 cash challan
                  </div>
                </div>

                <div className="glass-panel rounded-xl p-4 space-y-1.5">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    GSTR-3B Action
                  </div>
                  <div className="pt-0.5">
                    <button
                      type="button"
                      onClick={() => setGstr3bModalOpen(true)}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded hover:bg-slate-800 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      File GSTR-3B ({fp})
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* GSTR-3B Summary & Table 6.1 Offset Grid */}
            {gstr3bSummary && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Table 3.1 & Table 4 Overview */}
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-sm">
                  <div className="px-6 py-4 bg-slate-50 border-b border-slate-200">
                    <h2 className="text-sm font-bold text-slate-900">
                      GSTR-3B Table 3.1 &amp; Table 4 Breakdown ({fp})
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Outward taxable supplies, inward RCM, and eligible ITC allocation.
                    </p>
                  </div>
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/60 text-slate-500 font-medium">
                        <th className="px-5 py-2.5">Category / Particulars</th>
                        <th className="px-3 py-2.5 text-right">Docs</th>
                        <th className="px-4 py-2.5 text-right">Taxable Value</th>
                        <th className="px-5 py-2.5 text-right">Total Tax</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {[
                        {
                          label: '3.1(a) Outward Taxable Supplies',
                          bucket: gstr3bSummary.table31.outwardTaxable,
                          bold: true,
                        },
                        {
                          label: '3.1(c) Nil Rated / Exempt',
                          bucket: gstr3bSummary.table31.outwardNilExempt,
                          bold: false,
                        },
                        {
                          label: '3.1(d) Inward RCM Liability',
                          bucket: gstr3bSummary.table31.inwardRcm,
                          bold: true,
                        },
                        {
                          label: '4(A)(3) Inward RCM Eligible ITC',
                          bucket: gstr3bSummary.table4.rcmItc,
                          bold: false,
                        },
                        {
                          label: '4(A)(5) All Other Eligible ITC',
                          bucket: gstr3bSummary.table4.allOtherItc,
                          bold: false,
                        },
                        {
                          label: 'Held Pending 2B Reconciliation',
                          bucket: gstr3bSummary.table4.heldItc,
                          bold: false,
                        },
                        {
                          label: '4(D)(1) Blocked ITC (Sec 17(5))',
                          bucket: gstr3bSummary.table4.blocked175Itc,
                          bold: false,
                        },
                        {
                          label: '4(C) Net Eligible ITC Available',
                          bucket: gstr3bSummary.table4.netEligibleItc,
                          bold: true,
                        },
                      ].map((row) => (
                        <tr
                          key={row.label}
                          className={row.bold ? 'bg-slate-50/50 font-medium text-slate-900' : 'text-slate-700'}
                        >
                          <td className="px-5 py-2.5">{row.label}</td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-right">
                            {row.bucket.docCount}
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.txvalPaise)}
                          </td>
                          <td className="px-5 py-2.5 font-mono tabular-nums text-right font-semibold">
                            {formatInr(row.bucket.totalTaxPaise)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Table 6.1 Rule 88A Tax Offset */}
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-sm">
                  <div className="px-6 py-4 bg-slate-50 border-b border-slate-200">
                    <h2 className="text-sm font-bold text-slate-900">
                      Table 6.1 Rule 88A Tax Offset &amp; Cash Payable
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Statutory tax offset sequencing across IGST, CGST, and SGST.
                    </p>
                  </div>
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/60 text-slate-500 font-medium">
                        <th className="px-5 py-2.5">Tax Head</th>
                        <th className="px-3 py-2.5 text-right">Total Payable</th>
                        <th className="px-3 py-2.5 text-right">Paid via ITC</th>
                        <th className="px-4 py-2.5 text-right">Net Cash Payable</th>
                        <th className="px-5 py-2.5 text-right">Closing ITC</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {gstr3bSummary.table6.map((row) => (
                        <tr
                          key={row.head}
                          className={
                            row.head === 'TOTAL'
                              ? 'bg-slate-50 font-bold text-slate-900'
                              : 'text-slate-800'
                          }
                        >
                          <td className="px-5 py-2.5 font-mono">{row.head}</td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-right">
                            {formatInr(row.totalTaxPayablePaise)}
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-right text-emerald-700">
                            {formatInr(row.totalItcUtilizedPaise)}
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-right font-semibold text-slate-900">
                            {formatInr(row.netCashPayablePaise)}
                          </td>
                          <td className="px-5 py-2.5 font-mono tabular-nums text-right text-slate-600">
                            {formatInr(row.closingItcPaise)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Interactive Electronic Credit Ledger (ECL) Tracker */}
            {gstr3bSummary && (
              <ElectronicCreditLedgerTracker
                profile={profile}
                fp={fp}
                gstr3bSummary={gstr3bSummary}
              />
            )}

            {/* Portal Rollup & Multi-Company Status */}
            {portalRollup && (
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-sm">
                <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      GSTN Portal Rollup &amp; Return Sync Status ({portalRollup.fy})
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Aggregated portfolio overview of GSTR-1, GSTR-2B, and GSTR-3B sync runs across months.
                    </p>
                  </div>
                  <div className="text-xs font-mono text-slate-600">
                    {portalRollup.totalSyncedRuns} portal sync run(s) · {portalRollup.total2bEntries} GSTR-2B item(s)
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/60 text-slate-500 font-medium">
                        <th className="px-6 py-2.5">Filing Period</th>
                        <th className="px-4 py-2.5 text-right">Ledger Outward</th>
                        <th className="px-4 py-2.5 text-right">Ledger Inward</th>
                        <th className="px-4 py-2.5 text-center">GSTR-1 Status</th>
                        <th className="px-4 py-2.5 text-center">GSTR-2B Status</th>
                        <th className="px-6 py-2.5 text-center">GSTR-3B Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono">
                      {portalRollup.monthly.map((m) => (
                        <tr key={m.fp} className="hover:bg-slate-50/50">
                          <td className="px-6 py-3 font-medium text-slate-900">
                            {m.label} ({m.fp})
                          </td>
                          <td className="px-4 py-3 tabular-nums text-right text-slate-700">
                            {m.ledgerOutwardCount} doc(s)
                          </td>
                          <td className="px-4 py-3 tabular-nums text-right text-slate-700">
                            {m.ledgerInwardCount} doc(s)
                          </td>
                          <td className="px-4 py-3 text-center">
                            {m.gstr1.synced ? (
                              <span className="inline-block px-2 py-0.5 text-[11px] bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                                SYNCED ({m.gstr1.recordCount})
                              </span>
                            ) : (
                              <span className="text-slate-400 text-[11px]">Pending</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-center">
                            {m.gstr2b.synced ? (
                              <span className="inline-block px-2 py-0.5 text-[11px] bg-sky-50 text-sky-800 border border-sky-200 rounded">
                                SYNCED ({m.gstr2b.recordCount})
                              </span>
                            ) : (
                              <span className="text-slate-400 text-[11px]">Pending</span>
                            )}
                          </td>
                          <td className="px-6 py-3 text-center">
                            {m.gstr3b.synced ? (
                              <span className="inline-block px-2 py-0.5 text-[11px] bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                                FILED
                              </span>
                            ) : (
                              <span className="text-slate-400 text-[11px]">Pending</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <HsnPosAuditModal
        isOpen={showHsnAuditModal}
        onClose={() => setShowHsnAuditModal(false)}
      />

      <GstOfflineUtilityExportModal
        isOpen={showOfflineJsonModal}
        onClose={() => setShowOfflineJsonModal(false)}
        profile={profile}
        defaultFp={fp}
        defaultFy={fy}
      />
    </>
  );
}
