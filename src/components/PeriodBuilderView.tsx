import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Calculator,
  CheckCircle2,
  Download,
  FileCode2,
  FileDown,
  FileSpreadsheet,
  Globe,
  Layers,
  Lock,
  PackageMinus,
  Printer,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Truck,
  Wallet,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { exportLedgerSummaryPdf } from '../lib/ledgerPdfExport.ts';
import { formatInr } from '../../server/tax_engine/paise.ts';
import { toStrictGstPortalPayload } from '../../server/tax_engine/gstr1Export.ts';
import { toGstr3bJsonPayload } from '../../server/tax_engine/gstr3bSummary.ts';
import type {
  ExportBuildResult,
  ExportReturnType,
  FiledReturnRecord,
  GstinProfile,
  Gstr3bSignatureEnvelope,
  Gstr3bSummaryResult,
  PeriodCandidateView,
} from '../types/gst.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';
import { PrintableLedgerSummary } from './PrintableLedgerSummary.tsx';
import { Gstr3bFilingModal } from './Gstr3bFilingModal.tsx';
import { Gstr9AnnualView } from './Gstr9AnnualView.tsx';
import { IffStatusTracker } from './IffStatusTracker.tsx';
import { Section50LateFeeCalculator } from './Section50LateFeeCalculator.tsx';
import { ElectronicCreditLedgerTracker } from './ElectronicCreditLedgerTracker.tsx';
import { EwayBillTracker } from './EwayBillTracker.tsx';
import { Gstr4CompositionView } from './Gstr4CompositionView.tsx';
import { LutExportTracker } from './LutExportTracker.tsx';
import { Gstr3bOffsetSimulator } from './Gstr3bOffsetSimulator.tsx';
import { Gstr10FinalReturnView } from './Gstr10FinalReturnView.tsx';

interface PeriodBuilderViewProps {
  profile: GstinProfile;
  isSignedIn: boolean;
  onSignIn: () => Promise<void>;
  onOpenSettings: () => void;
}

const FY_OPTIONS = ['2026-27', '2025-26', '2024-25'];

function buildMonthsForFy(fy: string): { fp: string; label: string; posInQuarter: 1 | 2 | 3 }[] {
  const startYear = Number(fy.slice(0, 4)) || 2026;
  const seq: [number, string, 1 | 2 | 3][] = [
    [4, 'Apr', 1],
    [5, 'May', 2],
    [6, 'Jun', 3],
    [7, 'Jul', 1],
    [8, 'Aug', 2],
    [9, 'Sep', 3],
    [10, 'Oct', 1],
    [11, 'Nov', 2],
    [12, 'Dec', 3],
    [1, 'Jan', 1],
    [2, 'Feb', 2],
    [3, 'Mar', 3],
  ];
  return seq.map(([m, name, pos]) => {
    const yr = m >= 4 ? startYear : startYear + 1;
    return {
      fp: `${String(m).padStart(2, '0')}${yr}`,
      label: `${name} ${yr}`,
      posInQuarter: pos,
    };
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

export function PeriodBuilderView({
  profile,
  isSignedIn,
  onSignIn,
  onOpenSettings,
}: PeriodBuilderViewProps) {
  const [fy, setFy] = useState('2026-27');
  const [fp, setFp] = useState('042026');
  const [returnType, setReturnType] = useState<ExportReturnType>(
    profile.filing_scheme === 'QRMP' ? 'IFF' : 'GSTR1',
  );

  const [candidates, setCandidates] = useState<PeriodCandidateView[]>([]);
  const [filedHistory, setFiledHistory] = useState<FiledReturnRecord[]>([]);
  const [targetFps, setTargetFps] = useState<string[]>([fp]);
  const [previewBuild, setPreviewBuild] = useState<ExportBuildResult | null>(null);
  const [gstr3bSummary, setGstr3bSummary] = useState<Gstr3bSummaryResult | null>(null);
  const [showJsonPreview, setShowJsonPreview] = useState(false);
  const [showPrintableSummary, setShowPrintableSummary] = useState(false);
  const [gstr3bModalOpen, setGstr3bModalOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'regular' | 'iff_tracker' | 'ecl_tracker' | 'offset_sim' | 'eway_bill' | 'sec50_calc' | 'gstr4' | 'lut_exports' | 'gstr10' | 'gstr9'>('regular');

  const [loading, setLoading] = useState(false);
  const [locking, setLocking] = useState(false);
  const [confirmLockOpen, setConfirmLockOpen] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const filedGstr3bRecord = filedHistory.find(
    (item) => item.return_type === 'GSTR3B' && item.fp === fp,
  );
  const filedGstr3bEnvelope =
    filedGstr3bRecord && typeof filedGstr3bRecord.raw_json?.arn === 'string'
      ? (filedGstr3bRecord.raw_json as unknown as Gstr3bSignatureEnvelope)
      : null;

  const months = buildMonthsForFy(fy);
  const activeMonthMeta = months.find((m) => m.fp === fp) ?? months[0];

  useEffect(() => {
    if (!months.some((m) => m.fp === fp)) {
      setFp(months[0].fp);
    }
  }, [fy]);

  useEffect(() => {
    if (profile.filing_scheme === 'MONTHLY' && returnType === 'IFF') {
      setReturnType('GSTR1');
    } else if (
      profile.filing_scheme === 'QRMP' &&
      activeMonthMeta.posInQuarter === 3 &&
      returnType === 'IFF'
    ) {
      setReturnType('GSTR1');
    }
  }, [profile.filing_scheme, activeMonthMeta.posInQuarter]);

  const loadCandidates = async () => {
    if (!isSignedIn || !profile.gstin) {
      setCandidates([]);
      setFiledHistory([]);
      setPreviewBuild(null);
      setGstr3bSummary(null);
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      const params = new URLSearchParams({
        gstin: profile.gstin,
        fp,
        return_type: returnType,
      });
      const res = await authFetch(`/api/period/candidates?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load period export candidates.');
      }
      setCandidates(data.candidates ?? []);
      setFiledHistory(data.filedHistory ?? []);
      setTargetFps(data.targetFps ?? [fp]);
      setPreviewBuild(data.previewBuild ?? null);
      setGstr3bSummary(data.gstr3bSummary ?? null);
    } catch (err: unknown) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load Period Builder data.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCandidates();
  }, [isSignedIn, profile.gstin, fp, returnType]);

  const handleLockAndExport = async () => {
    setConfirmLockOpen(false);
    if (!isSignedIn || !profile.gstin) return;
    setLocking(true);
    setMessage(null);
    try {
      const res = await authFetch('/api/period/lock-export', {
        method: 'POST',
        body: JSON.stringify({
          gstin: profile.gstin,
          fp,
          return_type: returnType,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.build) setPreviewBuild(data.build);
        throw new Error(data.error || 'Return lock & JSON export failed.');
      }

      setPreviewBuild(data.build);
      if (data.build?.payload) {
        const strictPayload = toStrictGstPortalPayload(data.build.payload, returnType);
        triggerJsonDownload(`${returnType}_${profile.gstin}_${fp}.json`, strictPayload);
      }
      setMessage({
        type: 'ok',
        text: `Locked ${data.build.summary.includedInvoiceIds.length} outward invoice(s) into ${returnType} (${fp}) and downloaded GSTN JSON.`,
      });
      await loadCandidates();
    } catch (err: unknown) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to lock period.',
      });
    } finally {
      setLocking(false);
    }
  };

  if (showPrintableSummary && gstr3bSummary && profile.gstin) {
    return (
      <PrintableLedgerSummary
        profile={profile}
        fp={fp}
        returnType={returnType}
        targetFps={targetFps}
        previewBuild={previewBuild}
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
            returnType={returnType}
            targetFps={targetFps}
            previewBuild={previewBuild}
            gstr3bSummary={gstr3bSummary}
          />
        </div>
      )}
      <section className="glass-panel-elevated rounded-xl overflow-hidden print:hidden">
      {/* Electronic GSTR-3B Filing & Digital Signature Simulation Modal */}
      {gstr3bModalOpen && gstr3bSummary && profile.gstin && (
        <Gstr3bFilingModal
          profile={profile}
          fp={fp}
          gstr3bSummary={gstr3bSummary}
          existingEnvelope={filedGstr3bEnvelope}
          onClose={() => setGstr3bModalOpen(false)}
          onFiled={async (envelope) => {
            setMessage({
              type: 'ok',
              text: `Simulated GSTR-3B filed for ${fp} with ARN ${envelope.arn} (${envelope.signing.method}).`,
            });
            await loadCandidates();
          }}
          onDownloadReceipt={(envelope) => {
            triggerJsonDownload(
              `GSTR3B_SIGNED_${envelope.gstin}_${envelope.fp}_${envelope.arn}.json`,
              envelope,
            );
          }}
        />
      )}

      {/* Custom Confirmation Dialog */}
      {confirmLockOpen && previewBuild && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4 shadow-lg">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900">
                Confirm Return Period Lock ({returnType} · {fp})
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Locking {previewBuild.summary.includedInvoiceIds.length} approved outward invoice(s) into{' '}
                <span className="font-mono">{returnType}</span> for{' '}
                <span className="font-mono">{fp}</span> prevents double-reporting in future GSTR-1 returns and records an immutable snapshot in{' '}
                <span className="font-mono">filed_returns</span>.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmLockOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleLockAndExport()}
                className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
              >
                Lock & Download JSON
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mode Tab Switcher */}
      <div className="px-6 pt-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setViewMode('regular')}
          className={`px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'regular'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          IFF / GSTR-1 & GSTR-3B Period Builder
        </button>
        <button
          type="button"
          onClick={() => setViewMode('iff_tracker')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'iff_tracker'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Layers className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
          <span>QRMP IFF Status Tracker (M1 / M2)</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('ecl_tracker')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'ecl_tracker'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Wallet className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
          <span>Credit Ledger (ECL)</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('offset_sim')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'offset_sim'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
          <span>3B Offset Simulator (6.1)</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('eway_bill')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'eway_bill'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Truck className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
          <span>E-Way Bills (Rule 138)</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('sec50_calc')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'sec50_calc'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Calculator className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
          <span>Sec 50 Interest &amp; Late Fee</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('gstr4')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'gstr4'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
          <span>GSTR-4 &amp; CMP-08 (Composition)</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('lut_exports')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'lut_exports'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Globe className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
          <span>LUT &amp; Exports (RFD-11)</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('gstr10')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'gstr10'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <PackageMinus className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
          <span>GSTR-10 Final Return</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('gstr9')}
          className={`px-4 py-2 text-xs font-semibold rounded-t-md border-b-2 cursor-pointer transition-colors ${
            viewMode === 'gstr9'
              ? 'bg-white border-indigo-600 text-indigo-900 shadow-xs'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          GSTR-9 Annual Return & Reconciliation
        </button>
      </div>

      {viewMode === 'iff_tracker' ? (
        <div className="p-6">
          <IffStatusTracker
            profile={profile}
            activeFp={fp}
            activeFy={fy}
            onSelectPeriod={(selectedFp, selectedReturnType) => {
              setFp(selectedFp);
              setReturnType(selectedReturnType);
              setViewMode('regular');
            }}
          />
        </div>
      ) : viewMode === 'ecl_tracker' ? (
        <div className="p-6">
          <ElectronicCreditLedgerTracker
            profile={profile}
            fp={fp}
            gstr3bSummary={gstr3bSummary}
          />
        </div>
      ) : viewMode === 'offset_sim' ? (
        <div className="p-6">
          <Gstr3bOffsetSimulator
            profile={profile}
            fp={fp}
            gstr3bSummary={gstr3bSummary}
            onProceedToFile={() => setGstr3bModalOpen(true)}
          />
        </div>
      ) : viewMode === 'eway_bill' ? (
        <div className="p-6">
          <EwayBillTracker
            profile={profile}
            isSignedIn={isSignedIn}
            defaultFy={fy}
          />
        </div>
      ) : viewMode === 'sec50_calc' ? (
        <div>
          <Section50LateFeeCalculator
            profile={profile}
            fp={fp}
            gstr3bSummary={gstr3bSummary}
          />
        </div>
      ) : viewMode === 'gstr4' ? (
        <div className="p-6">
          <Gstr4CompositionView
            profile={profile}
            isSignedIn={isSignedIn}
            defaultFy={fy}
          />
        </div>
      ) : viewMode === 'lut_exports' ? (
        <div className="p-6">
          <LutExportTracker
            profile={profile}
            isSignedIn={isSignedIn}
            defaultFy={fy}
          />
        </div>
      ) : viewMode === 'gstr10' ? (
        <div className="p-6">
          <Gstr10FinalReturnView
            profile={profile}
            isSignedIn={isSignedIn}
          />
        </div>
      ) : viewMode === 'gstr9' ? (
        <div className="p-6">
          <Gstr9AnnualView profile={profile} />
        </div>
      ) : (
        <div>
      <div className="px-6 py-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight text-balance">
            IFF & GSTR-1 Return Period Builder
          </h1>
          <p className="text-sm text-slate-600">
            Assemble approved outward invoices for{' '}
            <span className="font-mono text-slate-900">
              {profile.gstin || 'No active company'}
            </span>{' '}
            ({profile.filing_scheme} · {profile.aato_band}) into schema-validated GSTN offline JSON with double-reporting locks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowPrintableSummary(true)}
            disabled={!isSignedIn || !profile.gstin || !gstr3bSummary}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            Printable Ledger Summary
          </button>
          <button
            type="button"
            onClick={() => {
              if (!gstr3bSummary || !profile.gstin) return;
              const filename = exportLedgerSummaryPdf({
                profile,
                fp,
                returnType,
                targetFps,
                previewBuild,
                gstr3bSummary,
              });
              setMessage({
                type: 'ok',
                text: `Exported formatted ledger summary PDF "${filename}".`,
              });
            }}
            disabled={!isSignedIn || !profile.gstin || !gstr3bSummary}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            <FileDown className="w-3.5 h-3.5" aria-hidden="true" />
            Export PDF
          </button>
          <button
            type="button"
            onClick={() => setViewMode('iff_tracker')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 whitespace-nowrap cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
            IFF Tracker (M1/M2)
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            Scheme Settings
          </button>
          <button
            type="button"
            onClick={() => void loadCandidates()}
            disabled={!isSignedIn || !profile.gstin || loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {!isSignedIn ? (
        <div className="px-6 py-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <p className="text-xs text-slate-600">
            Sign in with Google to assemble IFF / GSTR-1 JSON payloads from approved Cloud SQL invoices and manage return locks.
          </p>
          <GoogleSignInButton onClick={() => void onSignIn()} />
        </div>
      ) : !profile.gstin ? (
        <div className="px-6 py-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <p className="text-xs text-slate-600">
            No active company GSTIN configured. Add a company in Settings before assembling IFF or GSTR-1 return payloads.
          </p>
          <button
            type="button"
            onClick={onOpenSettings}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            Add Company in Settings
          </button>
        </div>
      ) : (
        <>
          {/* Builder Controls */}
          <div className="px-6 py-4 bg-slate-50/50 border-b border-slate-200 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1">
                <span className="block text-xs font-medium text-slate-600">Financial Year</span>
                <select
                  value={fy}
                  onChange={(e) => setFy(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  {FY_OPTIONS.map((item) => (
                    <option key={item} value={item}>
                      FY {item}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-xs font-medium text-slate-600">
                  Filing Period (fp)
                </span>
                <select
                  value={fp}
                  onChange={(e) => setFp(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  {months.map((m) => (
                    <option key={m.fp} value={m.fp}>
                      {m.label} ({m.fp}) · M{m.posInQuarter}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-xs font-medium text-slate-600">Return Type</span>
                <select
                  value={returnType}
                  onChange={(e) => setReturnType(e.target.value as ExportReturnType)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  <option
                    value="IFF"
                    disabled={
                      profile.filing_scheme !== 'QRMP' || activeMonthMeta.posInQuarter === 3
                    }
                  >
                    IFF (QRMP M1/M2 B2B only)
                  </option>
                  <option value="GSTR1">
                    {profile.filing_scheme === 'QRMP'
                      ? 'GSTR-1 (Quarterly / Full)'
                      : 'GSTR-1 (Monthly)'}
                  </option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={!previewBuild?.payload}
                onClick={() => setShowJsonPreview((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
              >
                <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
                {showJsonPreview ? 'Hide GSTN JSON' : 'Preview GSTN JSON'}
              </button>

              <button
                type="button"
                disabled={!previewBuild?.valid || !previewBuild?.payload}
                onClick={() => {
                  if (!previewBuild?.payload) return;
                  const strictPayload = toStrictGstPortalPayload(previewBuild.payload, returnType);
                  triggerJsonDownload(`${returnType}_${profile.gstin}_${fp}.json`, strictPayload);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {`Download ${returnType} Portal JSON`}
              </button>

              <button
                type="button"
                disabled={!previewBuild?.valid || locking}
                onClick={() => setConfirmLockOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
              >
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                {locking ? 'Locking...' : `Lock ${returnType} & Export`}
              </button>
            </div>
          </div>

          {message && (
            <div
              className={`px-6 py-3 text-xs border-b border-slate-200 flex items-center gap-2 ${
                message.type === 'ok'
                  ? 'bg-emerald-50 text-emerald-900'
                  : 'bg-red-50 text-red-900'
              }`}
            >
              {message.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0" aria-hidden="true" />
              )}
              <span>{message.text}</span>
            </div>
          )}

          {/* IFF Contextual Indicator */}
          {returnType === 'IFF' && (
            <div className="px-6 py-3 bg-indigo-50/60 border-b border-indigo-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-indigo-950">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-indigo-600 shrink-0" aria-hidden="true" />
                <div>
                  <span className="font-semibold">Invoice Furnishing Facility (IFF) Active:</span>{' '}
                  Furnishing optional B2B outward supplies for <span className="font-mono font-medium">{fp}</span> (M{activeMonthMeta.posInQuarter}).
                  Due by 13th of succeeding month up to ₹50,00,000 statutory limit.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewMode('iff_tracker')}
                className="px-2.5 py-1 text-xs font-semibold text-indigo-900 bg-white border border-indigo-200 rounded-md shadow-2xs hover:bg-indigo-50 whitespace-nowrap cursor-pointer shrink-0"
              >
                Open Quarter IFF Tracker →
              </button>
            </div>
          )}

          {/* Export Builder Summary & Schema Gate */}
          {previewBuild && (
            <div className="border-b border-slate-200">
              <div className="grid grid-cols-2 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-200">
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500">Scope Periods</div>
                  <div className="text-sm font-mono font-semibold text-slate-900 mt-1">
                    {targetFps.join(' · ')}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500">Eligible · IFF Skipped</div>
                  <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
                    {previewBuild.summary.includedInvoiceIds.length} ·{' '}
                    {previewBuild.summary.skippedLockedIds.length}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500">Taxable Value</div>
                  <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
                    {formatInr(previewBuild.summary.totalTaxablePaise)}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500">Total Tax</div>
                  <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
                    {formatInr(previewBuild.summary.totalTaxPaise)}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500">GSTN Schema Validation</div>
                  <div
                    className={`text-sm font-semibold mt-1 inline-flex items-center gap-1.5 ${
                      previewBuild.valid ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {previewBuild.valid ? (
                      <>
                        <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                        Schema Valid ({previewBuild.summary.b2bCount} B2B · {previewBuild.summary.b2clCount} B2CL · {previewBuild.summary.b2csCount} B2CS · {previewBuild.summary.hsnRowCount} HSN)
                      </>
                    ) : (
                      <>
                        <AlertCircle className="w-4 h-4" aria-hidden="true" />
                        {previewBuild.issues.length} Issue(s)
                      </>
                    )}
                  </div>
                </div>
              </div>

              {!previewBuild.valid && previewBuild.issues.length > 0 && (
                <ul className="border-t border-slate-200 divide-y divide-slate-200 bg-amber-50/40">
                  {previewBuild.issues.map((issue, idx) => (
                    <li
                      key={idx}
                      className="px-6 py-2.5 text-xs flex items-center justify-between gap-3"
                    >
                      <span className="text-amber-950">{issue.message}</span>
                      <span className="font-mono text-amber-800 shrink-0">{issue.code}</span>
                    </li>
                  ))}
                </ul>
              )}

              {showJsonPreview && previewBuild.payload && (
                <pre className="p-6 bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto max-h-96 border-t border-slate-200">
                  {JSON.stringify(previewBuild.payload, null, 2)}
                </pre>
              )}
            </div>
          )}

          {/* Candidate Outward Invoices Table */}
          <div className="overflow-x-auto border-b border-slate-200">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                  <th className="px-6 py-2.5">Invoice No.</th>
                  <th className="px-4 py-2.5">Date · fp</th>
                  <th className="px-4 py-2.5">Doc Type</th>
                  <th className="px-4 py-2.5">Recipient GSTIN</th>
                  <th className="px-4 py-2.5">POS</th>
                  <th className="px-4 py-2.5 text-right">Value (₹)</th>
                  <th className="px-6 py-2.5 text-right">Return Lock Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-8 text-center text-slate-500">
                      Loading approved outward invoices for {fp}...
                    </td>
                  </tr>
                ) : candidates.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-8 text-center text-slate-500">
                      No APPROVED outward invoices found for {targetFps.join(', ')}. Approve extracted outward invoices in Review Queue first.
                    </td>
                  </tr>
                ) : (
                  candidates.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/50">
                      <td className="px-6 py-2.5 font-mono font-medium text-slate-900">
                        {row.inum}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700">
                        {row.idt} · {row.fp}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-700">{row.doc_type}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-700">
                        {row.recipient_gstin ?? 'B2C (Unregistered)'}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700">
                        {row.pos}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-900 font-medium">
                        {row.val}
                      </td>
                      <td className="px-6 py-2.5 font-mono text-right whitespace-nowrap">
                        {row.locked_return_type ? (
                          <span className="text-slate-600">
                            LOCKED ({row.locked_return_type} · {row.locked_fp})
                          </span>
                        ) : (
                          <span className="text-emerald-700 font-medium">READY</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Past Locked / Exported Returns */}
          {filedHistory.length > 0 && (
            <div>
              <div className="px-6 py-3 bg-slate-50/80 border-b border-slate-200 text-xs font-semibold text-slate-700">
                Exported Return Snapshots (filed_returns)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/40 text-xs font-medium text-slate-500">
                      <th className="px-6 py-2">Generated At</th>
                      <th className="px-4 py-2">Period (fp)</th>
                      <th className="px-4 py-2">Export Mode</th>
                      <th className="px-6 py-2 text-right">Download</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {filedHistory.map((item) => {
                      const isGstr3b = item.return_type === 'GSTR3B';
                      const arn =
                        isGstr3b && typeof item.raw_json.arn === 'string'
                          ? item.raw_json.arn
                          : null;
                      const mode = isGstr3b
                        ? `GSTR3B (SIM${arn ? ` · ARN ${arn}` : ''})`
                        : typeof item.raw_json._exportReturnType === 'string'
                          ? item.raw_json._exportReturnType
                          : item.return_type;
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/50">
                          <td className="px-6 py-2.5 font-mono tabular-nums text-slate-600">
                            {new Date(item.created_at).toLocaleString('en-IN')}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-900">{item.fp}</td>
                          <td className="px-4 py-2.5 font-mono text-slate-700">{mode}</td>
                          <td className="px-6 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                if (isGstr3b) {
                                  triggerJsonDownload(
                                    `GSTR3B_SIGNED_${item.gstin}_${item.fp}${arn ? `_${arn}` : ''}.json`,
                                    item.raw_json,
                                  );
                                  return;
                                }
                                const exportMode: ExportReturnType = mode === 'IFF' ? 'IFF' : 'GSTR1';
                                const strictPayload = toStrictGstPortalPayload(
                                  item.raw_json,
                                  exportMode,
                                );
                                triggerJsonDownload(
                                  `${exportMode}_${item.gstin}_${item.fp}.json`,
                                  strictPayload,
                                );
                              }}
                              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-900 hover:underline underline-offset-2 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>
                                {isGstr3b ? 'Download Signed GSTR-3B Receipt' : `Download ${mode} Portal JSON`}
                              </span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* GSTR-3B Computation Engine: Outward vs Inward Liability & Rule 88A Tax Offset */}
          {gstr3bSummary && (
            <div className="border-t border-slate-200">
              <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    GSTR-3B Liability & ITC Computation ({gstr3bSummary.targetFps.join(' · ')})
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Pure TypeScript integer-paise computation of Outward Supplies vs Inward Reverse Charge (RCM), Eligible ITC (Table 4), and Rule 88A Tax Offset (Table 6.1).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setViewMode('offset_sim')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 whitespace-nowrap cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                    Simulate Offset Rules (6.1)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const payload = toGstr3bJsonPayload(gstr3bSummary);
                      triggerJsonDownload(
                        `GSTR3B_${gstr3bSummary.gstin}_${gstr3bSummary.fp}.json`,
                        payload,
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Download GSTR-3B JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => setGstr3bModalOpen(true)}
                    className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                      filedGstr3bEnvelope
                        ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                        : 'bg-slate-900 text-white hover:bg-slate-800'
                    }`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                    {filedGstr3bEnvelope
                      ? `Filed (Sim · ${filedGstr3bEnvelope.arn})`
                      : 'File GSTR-3B (DSC / EVC)'}
                  </button>
                </div>
              </div>

              {/* Net GSTR-3B Summary Strip */}
              <div className="grid grid-cols-2 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-200 border-b border-slate-200">
                <div className="px-5 py-3.5">
                  <div className="text-xs text-slate-500">Outward Output Tax</div>
                  <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
                    {formatInr(gstr3bSummary.totals.outwardTaxPaise)}
                  </div>
                </div>
                <div className="px-5 py-3.5">
                  <div className="text-xs text-slate-500">Inward RCM Liability</div>
                  <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
                    {formatInr(gstr3bSummary.totals.rcmTaxPaise)}
                  </div>
                </div>
                <div className="px-5 py-3.5">
                  <div className="text-xs text-slate-500">Net Eligible ITC (4C)</div>
                  <div className="text-sm font-mono tabular-nums font-semibold text-emerald-800 mt-1">
                    {formatInr(gstr3bSummary.totals.eligibleItcPaise)}
                  </div>
                </div>
                <div className="px-5 py-3.5">
                  <div className="text-xs text-slate-500">Net Cash Payable</div>
                  <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
                    {formatInr(gstr3bSummary.totals.cashPayablePaise)}
                  </div>
                </div>
                <div className="px-5 py-3.5">
                  <div className="text-xs text-slate-500">Closing ITC Balance</div>
                  <div className="text-sm font-mono tabular-nums font-semibold text-slate-700 mt-1">
                    {formatInr(gstr3bSummary.totals.closingItcPaise)}
                  </div>
                </div>
              </div>

              {/* Outward vs Inward Liability Tables */}
              <div className="grid grid-cols-1 xl:grid-cols-2 divide-y xl:divide-y-0 xl:divide-x divide-slate-200 border-b border-slate-200">
                {/* Outward Liability Table (Table 3.1 a-c) */}
                <div className="overflow-x-auto">
                  <div className="px-6 py-3 bg-slate-50/50 border-b border-slate-200 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      Outward Supplies Liability (GSTR-3B Table 3.1 a–c)
                    </span>
                    <span className="text-xs font-mono tabular-nums text-slate-500">
                      {gstr3bSummary.outwardRows.length} invoice(s)
                    </span>
                  </div>
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                        <th className="px-4 py-2">Category</th>
                        <th className="px-2 py-2 text-right">Docs</th>
                        <th className="px-3 py-2 text-right">Taxable</th>
                        <th className="px-3 py-2 text-right">IGST</th>
                        <th className="px-3 py-2 text-right">CGST</th>
                        <th className="px-3 py-2 text-right">SGST</th>
                        <th className="px-4 py-2 text-right">Total Tax</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-xs">
                      {[
                        {
                          label: '3.1(a) Outward Taxable',
                          bucket: gstr3bSummary.table31.outwardTaxable,
                          strong: true,
                        },
                        {
                          label: '· B2B Registered',
                          bucket: gstr3bSummary.outwardBreakup.b2b,
                          strong: false,
                        },
                        {
                          label: '· B2CL Inter-State >₹2.5L',
                          bucket: gstr3bSummary.outwardBreakup.b2cl,
                          strong: false,
                        },
                        {
                          label: '· B2CS Small / Intra',
                          bucket: gstr3bSummary.outwardBreakup.b2cs,
                          strong: false,
                        },
                        {
                          label: '· Credit / Debit Notes',
                          bucket: gstr3bSummary.outwardBreakup.creditDebitNotes,
                          strong: false,
                        },
                        {
                          label: '3.1(c) Nil Rated / Exempt',
                          bucket: gstr3bSummary.table31.outwardNilExempt,
                          strong: true,
                        },
                      ].map((row) => (
                        <tr
                          key={row.label}
                          className={row.strong ? 'bg-slate-50/40 font-medium text-slate-900' : 'text-slate-600'}
                        >
                          <td className="px-4 py-2 whitespace-nowrap">{row.label}</td>
                          <td className="px-2 py-2 font-mono tabular-nums text-right">
                            {row.bucket.docCount}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.txvalPaise)}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.igstPaise)}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.cgstPaise)}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.sgstPaise)}
                          </td>
                          <td className="px-4 py-2 font-mono tabular-nums text-right text-slate-900">
                            {formatInr(row.bucket.totalTaxPaise)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Inward Liability (RCM) & Eligible ITC Table (Table 3.1d + Table 4) */}
                <div className="overflow-x-auto">
                  <div className="px-6 py-3 bg-slate-50/50 border-b border-slate-200 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      Inward RCM Liability & Eligible ITC (Table 3.1d & Table 4)
                    </span>
                    <span className="text-xs font-mono tabular-nums text-slate-500">
                      {gstr3bSummary.inwardRows.length} inward · {gstr3bSummary.table4.gstr2bReference.docCount} in 2B
                    </span>
                  </div>
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                        <th className="px-4 py-2">Inward Component</th>
                        <th className="px-2 py-2 text-right">Docs</th>
                        <th className="px-3 py-2 text-right">Taxable</th>
                        <th className="px-3 py-2 text-right">IGST</th>
                        <th className="px-3 py-2 text-right">CGST</th>
                        <th className="px-3 py-2 text-right">SGST</th>
                        <th className="px-4 py-2 text-right">Total Tax</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-xs">
                      {[
                        {
                          label: '3.1(d) Inward RCM Liability',
                          bucket: gstr3bSummary.table31.inwardRcm,
                          tone: 'text-slate-900 font-medium bg-slate-50/40',
                        },
                        {
                          label: '4(A)(3) Inward RCM Eligible ITC',
                          bucket: gstr3bSummary.table4.rcmItc,
                          tone: 'text-slate-700',
                        },
                        {
                          label: '4(A)(5) All Other Eligible ITC',
                          bucket: gstr3bSummary.table4.allOtherItc,
                          tone: 'text-slate-700',
                        },
                        {
                          label: 'Held Pending 2B Reconciliation',
                          bucket: gstr3bSummary.table4.heldItc,
                          tone: 'text-amber-800',
                        },
                        {
                          label: '4(D)(1) Blocked ITC (Sec 17(5))',
                          bucket: gstr3bSummary.table4.blocked175Itc,
                          tone: 'text-red-700',
                        },
                        {
                          label: '4(C) Net Eligible ITC Available',
                          bucket: gstr3bSummary.table4.netEligibleItc,
                          tone: 'text-emerald-900 font-semibold bg-emerald-50/40',
                        },
                        {
                          label: 'Synced GSTR-2B Reference',
                          bucket: gstr3bSummary.table4.gstr2bReference,
                          tone: 'text-slate-600',
                        },
                      ].map((row) => (
                        <tr key={row.label} className={row.tone}>
                          <td className="px-4 py-2 whitespace-nowrap">{row.label}</td>
                          <td className="px-2 py-2 font-mono tabular-nums text-right">
                            {row.bucket.docCount}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.txvalPaise)}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.igstPaise)}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.cgstPaise)}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.sgstPaise)}
                          </td>
                          <td className="px-4 py-2 font-mono tabular-nums text-right">
                            {formatInr(row.bucket.totalTaxPaise)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Table 6.1: Statutory Rule 88A Cross-Utilization & Cash Payable */}
              <div className="overflow-x-auto border-b border-slate-200">
                <div className="px-6 py-3 bg-slate-50/50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    Table 6.1 — Payment of Tax & Rule 88A ITC Offset
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-600">
                    Ledger vs 2B Variance: {formatInr(gstr3bSummary.table4.ledgerVs2bDiffPaise)}
                  </span>
                </div>
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                      <th className="px-6 py-2">Tax Head</th>
                      <th className="px-3 py-2 text-right">Outward Tax</th>
                      <th className="px-3 py-2 text-right">RCM (Cash)</th>
                      <th className="px-3 py-2 text-right">Total Payable</th>
                      <th className="px-3 py-2 text-right">Via IGST ITC</th>
                      <th className="px-3 py-2 text-right">Via CGST ITC</th>
                      <th className="px-3 py-2 text-right">Via SGST ITC</th>
                      <th className="px-3 py-2 text-right">Via Cess ITC</th>
                      <th className="px-3 py-2 text-right">Net Cash Payable</th>
                      <th className="px-6 py-2 text-right">Closing ITC</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {gstr3bSummary.table6.map((row) => (
                      <tr
                        key={row.head}
                        className={
                          row.head === 'TOTAL'
                            ? 'bg-slate-50/80 font-semibold text-slate-900'
                            : 'hover:bg-slate-50/40 text-slate-800'
                        }
                      >
                        <td className="px-6 py-2 font-mono">{row.head}</td>
                        <td className="px-3 py-2 font-mono tabular-nums text-right">
                          {formatInr(row.outwardTaxPaise)}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-right">
                          {formatInr(row.rcmTaxPaise)}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-right">
                          {formatInr(row.totalTaxPayablePaise)}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-right">
                          {formatInr(row.paidViaIgstItcPaise)}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-right">
                          {formatInr(row.paidViaCgstItcPaise)}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-right">
                          {formatInr(row.paidViaSgstItcPaise)}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-right">
                          {formatInr(row.paidViaCessItcPaise)}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-right font-medium text-slate-900">
                          {formatInr(row.netCashPayablePaise)}
                        </td>
                        <td className="px-6 py-2 font-mono tabular-nums text-right text-slate-600">
                          {formatInr(row.closingItcPaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Automated Section 50 Interest & Section 47 Late Fee Calculator */}
              <Section50LateFeeCalculator
                profile={profile}
                fp={fp}
                gstr3bSummary={gstr3bSummary}
              />

              {/* Invoice-level Outward vs Inward Liability Ledger Breakdown */}
              {(gstr3bSummary.outwardRows.length > 0 || gstr3bSummary.inwardRows.length > 0) && (
                <div className="grid grid-cols-1 xl:grid-cols-2 divide-y xl:divide-y-0 xl:divide-x divide-slate-200">
                  <div className="overflow-x-auto">
                    <div className="px-6 py-2.5 bg-slate-50/40 border-b border-slate-200 text-xs font-semibold text-slate-700">
                      Outward Invoices Included in 3.1
                    </div>
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                          <th className="px-4 py-2">Invoice</th>
                          <th className="px-2 py-2">Type</th>
                          <th className="px-3 py-2 text-right">Taxable</th>
                          <th className="px-4 py-2 text-right">Output Tax</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 text-xs">
                        {gstr3bSummary.outwardRows.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="px-4 py-4 text-slate-500">
                              No approved outward invoices in this period.
                            </td>
                          </tr>
                        ) : (
                          gstr3bSummary.outwardRows.map((row) => (
                            <tr key={row.id} className="hover:bg-slate-50/40">
                              <td className="px-4 py-2 font-mono text-slate-900">
                                {row.inum}
                                <span className="text-slate-400 ml-1.5">{row.idt}</span>
                              </td>
                              <td className="px-2 py-2 font-mono text-slate-600">
                                {row.category}
                              </td>
                              <td className="px-3 py-2 font-mono tabular-nums text-right text-slate-800">
                                {formatInr(row.txvalPaise)}
                              </td>
                              <td className="px-4 py-2 font-mono tabular-nums text-right text-slate-900">
                                {formatInr(row.totalTaxPaise)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div className="overflow-x-auto">
                    <div className="px-6 py-2.5 bg-slate-50/40 border-b border-slate-200 text-xs font-semibold text-slate-700">
                      Inward Invoices Included in 3.1(d) & Table 4 ITC
                    </div>
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                          <th className="px-4 py-2">Supplier Invoice</th>
                          <th className="px-2 py-2">Bucket</th>
                          <th className="px-3 py-2 text-right">Taxable</th>
                          <th className="px-4 py-2 text-right">Tax / ITC</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 text-xs">
                        {gstr3bSummary.inwardRows.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="px-4 py-4 text-slate-500">
                              No approved inward invoices in this period.
                            </td>
                          </tr>
                        ) : (
                          gstr3bSummary.inwardRows.map((row) => (
                            <tr key={row.id} className="hover:bg-slate-50/40">
                              <td className="px-4 py-2 font-mono text-slate-900">
                                {row.inum}
                                <span className="text-slate-400 ml-1.5">{row.idt}</span>
                              </td>
                              <td className="px-2 py-2 font-mono text-slate-600">
                                {row.category}
                              </td>
                              <td className="px-3 py-2 font-mono tabular-nums text-right text-slate-800">
                                {formatInr(row.txvalPaise)}
                              </td>
                              <td className="px-4 py-2 font-mono tabular-nums text-right text-slate-900">
                                {formatInr(row.totalTaxPaise)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
          </div>
        )}
        </>
      )}
        </div>
      )}
      </section>
    </>
  );
}
