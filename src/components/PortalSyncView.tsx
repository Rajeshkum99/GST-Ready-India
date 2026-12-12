import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileUp,
  RefreshCw,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type {
  GstinProfile,
  IndianQuarter,
  PeriodGranularity,
  PortalReturnType,
  YearlyPortalRollup,
} from '../types/gst.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';

interface PortalSyncViewProps {
  profile: GstinProfile;
  profiles: GstinProfile[];
  isSignedIn: boolean;
  onSignIn: () => Promise<void>;
}

const DEFAULT_FYS = ['2026-27', '2025-26', '2024-25', '2023-24'];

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

function shortHash(hash: string | null): string {
  if (!hash) return '—';
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

export function PortalSyncView({
  profile,
  profiles,
  isSignedIn,
  onSignIn,
}: PortalSyncViewProps) {
  const [fy, setFy] = useState<string>('2026-27');
  const [availableFys, setAvailableFys] = useState<string[]>(DEFAULT_FYS);
  const [granularity, setGranularity] = useState<PeriodGranularity>('YEARLY');
  const [quarter, setQuarter] = useState<IndianQuarter>('Q1');
  const [selectedFp, setSelectedFp] = useState<string>('042026');
  const [allCompanies, setAllCompanies] = useState<boolean>(false);
  const [connectorSource, setConnectorSource] = useState<'OFFLINE' | 'GSP'>('OFFLINE');
  const [viewMode, setViewMode] = useState<'monthly' | 'quarterly' | 'runs'>('monthly');

  const [rollup, setRollup] = useState<YearlyPortalRollup | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [fetchingPortal, setFetchingPortal] = useState(false);
  const [importingJson, setImportingJson] = useState(false);
  const [importReturnType, setImportReturnType] = useState<PortalReturnType>('GSTR2B');
  const [statusMessage, setStatusMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );

  const jsonInputRef = useRef<HTMLInputElement | null>(null);

  const monthOptions = buildFyMonthOptions(fy);

  useEffect(() => {
    if (!monthOptions.some((m) => m.fp === selectedFp)) {
      setSelectedFp(monthOptions[0].fp);
    }
  }, [fy]);

  const loadPortalSummary = async () => {
    if (!isSignedIn || (!allCompanies && !profile.gstin) || (allCompanies && profiles.length === 0)) {
      setRollup(null);
      return;
    }
    setLoadingSummary(true);
    try {
      const params = new URLSearchParams({
        fy,
        gstin: profile.gstin,
        all_companies: allCompanies ? 'true' : 'false',
      });
      const res = await authFetch(`/api/portal/summary?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load portal rollup.');
      }
      setRollup(data.summary ?? null);
      if (Array.isArray(data.availableFys) && data.availableFys.length > 0) {
        setAvailableFys(data.availableFys);
      }
    } catch (err: unknown) {
      setStatusMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load GST portal summary.',
      });
    } finally {
      setLoadingSummary(false);
    }
  };

  useEffect(() => {
    void loadPortalSummary();
  }, [isSignedIn, profile.gstin, fy, allCompanies]);

  const handleFetchPortalAll = async () => {
    if (!isSignedIn || (!allCompanies && !profile.gstin) || profiles.length === 0) return;
    setFetchingPortal(true);
    setStatusMessage(null);
    try {
      const res = await authFetch('/api/portal/fetch-all', {
        method: 'POST',
        body: JSON.stringify({
          source: connectorSource,
          granularity,
          fy,
          quarter,
          fp: selectedFp,
          all_companies: allCompanies,
          gstin: profile.gstin,
          return_types: ['GSTR1', 'GSTR2B', 'GSTR3B'],
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'GST portal fetch failed.');
      }
      setRollup(data.summary ?? null);
      setStatusMessage({
        type: 'ok',
        text: `Fetched ${granularity} GST portal data for FY ${fy} across ${data.resolvedFps?.length ?? 0} month(s) (${allCompanies ? `${profiles.length} companies` : profile.gstin}).`,
      });
    } catch (err: unknown) {
      setStatusMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'GST portal fetch failed.',
      });
    } finally {
      setFetchingPortal(false);
    }
  };

  const handleImportPortalJsonFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !isSignedIn || !profile.gstin) return;

    setImportingJson(true);
    setStatusMessage(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('gstin', profile.gstin);
      formData.append('fp', selectedFp);
      formData.append('return_type', importReturnType);

      const res = await authFetch('/api/portal/import-json', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to import GSTN JSON file.');
      }

      const imp = data.imported;
      setStatusMessage({
        type: 'ok',
        text: `Imported ${imp.syncRun.return_type} (${imp.syncRun.fp}) · ${imp.totals.recordCount} records · Taxable ₹${imp.totals.txval} · Tax ₹${imp.totals.taxTotal}.`,
      });
      await loadPortalSummary();
    } catch (err: unknown) {
      setStatusMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to parse GSTN portal JSON.',
      });
    } finally {
      setImportingJson(false);
    }
  };

  const handleExportSummaryReport = () => {
    if (!rollup) return;
    const blob = new Blob([JSON.stringify(rollup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gst-portal-rollup-${rollup.fy}-${allCompanies ? 'all-companies' : profile.gstin}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-6 py-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight text-balance">
            GST Portal Data Fetch: Monthly, Quarterly & Yearly Rollup
          </h1>
          <p className="text-sm text-slate-600">
            Import official GSTN portal JSON returns (GSTR-1, GSTR-2B, GSTR-3B) and consolidate across any Month, Quarter (Q1–Q4), or full Financial Year for{' '}
            <span className="font-mono text-slate-900">
              {allCompanies
                ? `All ${profiles.length} Companies`
                : profile.gstin || 'No active company GSTIN'}
            </span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportSummaryReport}
            disabled={!rollup}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export FY JSON
          </button>
          <button
            type="button"
            onClick={() => void loadPortalSummary()}
            disabled={!isSignedIn || (!allCompanies && !profile.gstin) || loadingSummary}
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
            Sign in with Google to import GSTN portal JSON files and query Monthly, Quarterly, and Yearly return data stored in Cloud SQL.
          </p>
          <GoogleSignInButton onClick={() => void onSignIn()} />
        </div>
      ) : profiles.length === 0 ? (
        <div className="px-6 py-8 text-xs text-slate-600">
          No company GSTIN configured yet. Add a company in Settings before fetching or importing GST portal returns.
        </div>
      ) : (
        <>
          {/* Sync Controls */}
          <div className="px-6 py-4 bg-slate-50/50 border-b border-slate-200 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
              <label className="space-y-1">
                <span className="block text-xs font-medium text-slate-600">Fetch Horizon</span>
                <select
                  value={granularity}
                  onChange={(e) => setGranularity(e.target.value as PeriodGranularity)}
                  className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  <option value="MONTHLY">Monthly</option>
                  <option value="QUARTERLY">Quarterly (QRMP / Q1–Q4)</option>
                  <option value="YEARLY">Yearly (All Over FY)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-xs font-medium text-slate-600">Financial Year</span>
                <select
                  value={fy}
                  onChange={(e) => setFy(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  {availableFys.map((item) => (
                    <option key={item} value={item}>
                      FY {item}
                    </option>
                  ))}
                </select>
              </label>

              {granularity === 'QUARTERLY' ? (
                <label className="space-y-1">
                  <span className="block text-xs font-medium text-slate-600">Quarter</span>
                  <select
                    value={quarter}
                    onChange={(e) => setQuarter(e.target.value as IndianQuarter)}
                    className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900"
                  >
                    <option value="Q1">Q1 (Apr – Jun)</option>
                    <option value="Q2">Q2 (Jul – Sep)</option>
                    <option value="Q3">Q3 (Oct – Dec)</option>
                    <option value="Q4">Q4 (Jan – Mar)</option>
                  </select>
                </label>
              ) : (
                <label className="space-y-1">
                  <span className="block text-xs font-medium text-slate-600">Target Month (fp)</span>
                  <select
                    value={selectedFp}
                    onChange={(e) => setSelectedFp(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                  >
                    {monthOptions.map((m) => (
                      <option key={m.fp} value={m.fp}>
                        {m.label} ({m.fp})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="space-y-1">
                <span className="block text-xs font-medium text-slate-600">Company Scope</span>
                <select
                  value={allCompanies ? 'ALL' : 'ACTIVE'}
                  onChange={(e) => setAllCompanies(e.target.value === 'ALL')}
                  className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  <option value="ACTIVE">Active ({profile.gstin})</option>
                  <option value="ALL">All Companies ({profiles.length})</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-xs font-medium text-slate-600">Portal Source</span>
                <select
                  value={connectorSource}
                  onChange={(e) => setConnectorSource(e.target.value as 'OFFLINE' | 'GSP')}
                  className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  <option value="OFFLINE">Offline GSTN JSON + DB</option>
                  <option value="GSP">Direct GSP API (Stub)</option>
                </select>
              </label>

              <button
                type="button"
                disabled={fetchingPortal}
                onClick={() => void handleFetchPortalAll()}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer"
              >
                {fetchingPortal
                  ? 'Syncing...'
                  : granularity === 'YEARLY'
                    ? 'Fetch Yearly All Over'
                    : granularity === 'QUARTERLY'
                      ? `Fetch ${quarter} Data`
                      : `Fetch ${selectedFp}`}
              </button>
            </div>

            {/* Import Real GSTN Portal JSON Bar */}
            <div className="pt-3 border-t border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <div className="text-xs text-slate-600">
                Download <span className="font-mono text-slate-800">GSTR-1</span>,{' '}
                <span className="font-mono text-slate-800">GSTR-2B</span>, or{' '}
                <span className="font-mono text-slate-800">GSTR-3B</span> JSON from{' '}
                <span className="font-mono text-slate-800">gst.gov.in</span> and import it into Cloud SQL for{' '}
                <span className="font-mono text-slate-900">{profile.gstin}</span> ({selectedFp}):
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <select
                  value={importReturnType}
                  onChange={(e) => setImportReturnType(e.target.value as PortalReturnType)}
                  className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  <option value="GSTR2B">GSTR-2B</option>
                  <option value="GSTR1">GSTR-1</option>
                  <option value="GSTR3B">GSTR-3B</option>
                </select>

                <input
                  ref={jsonInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleImportPortalJsonFile(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={importingJson}
                  onClick={() => jsonInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5" aria-hidden="true" />
                  {importingJson ? 'Importing JSON...' : 'Import GSTN Portal JSON'}
                </button>
              </div>
            </div>
          </div>

          {statusMessage && (
            <div
              className={`px-6 py-3 text-xs border-b border-slate-200 flex items-center gap-2 ${
                statusMessage.type === 'ok'
                  ? 'bg-emerald-50 text-emerald-900'
                  : 'bg-red-50 text-red-900'
              }`}
            >
              {statusMessage.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0" aria-hidden="true" />
              )}
              <span>{statusMessage.text}</span>
            </div>
          )}

          {/* Yearly All-Over Totals Summary */}
          {rollup && (
            <div className="grid grid-cols-2 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-200 border-b border-slate-200">
              <div className="px-5 py-4">
                <div className="text-xs text-slate-500">FY Scope · Synced Runs</div>
                <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-1">
                  FY {rollup.fy} · {rollup.totalSyncedRuns}
                </div>
              </div>
              <div className="px-5 py-4">
                <div className="text-xs text-slate-500">GSTR-1 Taxable (FY)</div>
                <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-1">
                  ₹{rollup.gstr1Txval}
                </div>
              </div>
              <div className="px-5 py-4">
                <div className="text-xs text-slate-500">GSTR-1 Output Tax (FY)</div>
                <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-1">
                  ₹{rollup.gstr1Tax}
                </div>
              </div>
              <div className="px-5 py-4">
                <div className="text-xs text-slate-500">GSTR-2B Eligible ITC ({rollup.total2bEntries})</div>
                <div className="text-base font-semibold font-mono tabular-nums text-emerald-800 mt-1">
                  ₹{rollup.gstr2bItcTax}
                </div>
              </div>
              <div className="px-5 py-4">
                <div className="text-xs text-slate-500">GSTR-3B Liability (FY)</div>
                <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-1">
                  ₹{rollup.gstr3bTax}
                </div>
              </div>
            </div>
          )}

          {/* Sub-navigation for Monthly / Quarterly / Runs */}
          <div className="px-6 py-3 border-b border-slate-200 bg-slate-50/40 flex items-center gap-2">
            {(
              [
                ['monthly', 'Monthly View (12 Months)'],
                ['quarterly', 'Quarterly View (Q1 – Q4)'],
                ['runs', 'Portal Sync Runs (SHA-256)'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setViewMode(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  viewMode === key
                    ? 'bg-slate-900 text-white'
                    : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Tables */}
          <div className="overflow-x-auto">
            {loadingSummary ? (
              <div className="px-6 py-10 text-center text-xs text-slate-500">
                Aggregating Monthly, Quarterly, and Yearly GST portal data from Cloud SQL...
              </div>
            ) : !rollup ? (
              <div className="px-6 py-10 text-center text-xs text-slate-500">
                No portal summary loaded.
              </div>
            ) : viewMode === 'monthly' ? (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                    <th className="px-6 py-2.5">Period</th>
                    <th className="px-3 py-2.5">Quarter</th>
                    <th className="px-4 py-2.5 text-right">GSTR-1 Taxable (₹)</th>
                    <th className="px-4 py-2.5 text-right">GSTR-1 Tax (₹)</th>
                    <th className="px-4 py-2.5 text-right">GSTR-2B ITC (₹)</th>
                    <th className="px-4 py-2.5 text-right">GSTR-3B Tax (₹)</th>
                    <th className="px-4 py-2.5 text-right">Ledger Docs</th>
                    <th className="px-6 py-2.5 text-right">Sync State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {rollup.monthly.map((m) => {
                    const anySynced = m.gstr1.synced || m.gstr2b.synced || m.gstr3b.synced;
                    return (
                      <tr key={m.fp} className="hover:bg-slate-50/50">
                        <td className="px-6 py-2.5 font-mono font-medium text-slate-900 whitespace-nowrap">
                          {m.label} <span className="text-slate-400">({m.fp})</span>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-700">{m.quarter}</td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-800">
                          {m.gstr1.synced ? m.gstr1.txval : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-800">
                          {m.gstr1.synced ? m.gstr1.taxTotal : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-800">
                          {m.gstr2b.synced
                            ? `${m.gstr2b.taxTotal} (${m.gstr2b.recordCount})`
                            : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-800">
                          {m.gstr3b.synced ? m.gstr3b.taxTotal : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-600">
                          {m.ledgerOutwardCount} Out · {m.ledgerInwardCount} In
                        </td>
                        <td className="px-6 py-2.5 font-mono text-right whitespace-nowrap">
                          {anySynced ? (
                            <span className="text-emerald-700 font-medium">
                              Synced ({[m.gstr1.synced && '1', m.gstr2b.synced && '2B', m.gstr3b.synced && '3B'].filter(Boolean).join('·')})
                            </span>
                          ) : (
                            <span className="text-slate-400">Pending Import</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : viewMode === 'quarterly' ? (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                    <th className="px-6 py-2.5">Quarter</th>
                    <th className="px-4 py-2.5">Periods</th>
                    <th className="px-4 py-2.5 text-right">GSTR-1 Taxable (₹)</th>
                    <th className="px-4 py-2.5 text-right">GSTR-1 Tax (₹)</th>
                    <th className="px-4 py-2.5 text-right">GSTR-2B Taxable (₹)</th>
                    <th className="px-4 py-2.5 text-right">GSTR-2B ITC (₹)</th>
                    <th className="px-4 py-2.5 text-right">GSTR-3B Tax (₹)</th>
                    <th className="px-6 py-2.5 text-right">Synced Returns</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {rollup.quarterly.map((q) => (
                    <tr key={q.quarter} className="hover:bg-slate-50/50">
                      <td className="px-6 py-3 font-medium text-slate-900 whitespace-nowrap">
                        {q.label}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">
                        {q.fps.join(' · ')}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-800">
                        {q.gstr1Txval}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-800">
                        {q.gstr1Tax}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-800">
                        {q.gstr2bTxval}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-emerald-800 font-medium">
                        {q.gstr2bItcTax} ({q.entries2bCount})
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-800">
                        {q.gstr3bTax}
                      </td>
                      <td className="px-6 py-3 font-mono tabular-nums text-right text-slate-700">
                        {q.syncedReturnsCount} / 9
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                    <th className="px-6 py-2.5">Fetched At</th>
                    <th className="px-4 py-2.5">GSTIN</th>
                    <th className="px-4 py-2.5">Return</th>
                    <th className="px-4 py-2.5">Period</th>
                    <th className="px-4 py-2.5">Source</th>
                    <th className="px-4 py-2.5 text-right">Records</th>
                    <th className="px-4 py-2.5 text-right">Tax Total (₹)</th>
                    <th className="px-6 py-2.5">Payload SHA-256</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {rollup.recentRuns.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-6 py-8 text-center text-slate-500">
                        No portal sync runs recorded for FY {rollup.fy}. Import a GSTN portal JSON file above to populate Monthly, Quarterly, and Yearly figures.
                      </td>
                    </tr>
                  ) : (
                    rollup.recentRuns.map((run) => (
                      <tr key={run.id} className="hover:bg-slate-50/50">
                        <td className="px-6 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {new Date(run.fetched_at).toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-900 whitespace-nowrap">
                          {run.gstin}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-800">{run.return_type}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-700">{run.fp}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-700">{run.source}</td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-700">
                          {run.record_count}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-900">
                          {run.tax_total}
                        </td>
                        <td
                          className="px-6 py-2.5 font-mono tabular-nums text-slate-600"
                          title={run.payload_sha256}
                        >
                          {shortHash(run.payload_sha256)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </section>
  );
}
