import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileCheck,
  Info,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { GstinProfileInput } from '../../server/tax_engine/validators.ts';
import type {
  IffMonthStatus,
  IffQuarterTrackerResult,
} from '../../server/tax_engine/iffTracker.ts';
import { formatInr } from '../../server/tax_engine/paise.ts';
import {
  getQuarterForFp,
  type IndianQuarter,
} from '../../server/tax_engine/periodCalendar.ts';
import { authFetch } from '../lib/firebase.ts';

interface IffStatusTrackerProps {
  profile: GstinProfileInput;
  activeFp: string;
  activeFy: string;
  onSelectPeriod: (fp: string, returnType: 'IFF' | 'GSTR1') => void;
}

const QUARTER_LABELS: Record<IndianQuarter, string> = {
  Q1: 'Q1 (Apr – Jun)',
  Q2: 'Q2 (Jul – Sep)',
  Q3: 'Q3 (Oct – Dec)',
  Q4: 'Q4 (Jan – Mar)',
};

export function IffStatusTracker({
  profile,
  activeFp,
  activeFy,
  onSelectPeriod,
}: IffStatusTrackerProps) {
  const initialQuarter: IndianQuarter =
    activeFp && activeFp.length === 6 ? getQuarterForFp(activeFp) : 'Q1';

  const [selectedQuarter, setSelectedQuarter] = useState<IndianQuarter>(initialQuarter);
  const [trackerData, setTrackerData] = useState<IffQuarterTrackerResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync selected quarter when active filing period changes
  useEffect(() => {
    if (activeFp && activeFp.length === 6) {
      try {
        const q = getQuarterForFp(activeFp);
        setSelectedQuarter(q);
      } catch {
        // keep current
      }
    }
  }, [activeFp]);

  const fetchTrackerData = async (quarterToFetch: IndianQuarter) => {
    if (!profile.gstin) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        gstin: profile.gstin,
        fy: activeFy,
        quarter: quarterToFetch,
      });
      const res = await authFetch(`/api/period/iff-tracker?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to fetch IFF status tracker data.');
      }
      setTrackerData(data.tracker ?? null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error loading IFF tracker.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchTrackerData(selectedQuarter);
  }, [profile.gstin, activeFy, selectedQuarter]);

  const renderStatusBadge = (month: IffMonthStatus) => {
    if (month.submissionState === 'FILED_LOCKED') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
          Locked & Furnished
        </span>
      );
    }
    if (month.submissionState === 'OVER_CEILING') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-800 bg-red-50 px-2 py-0.5 rounded">
          <AlertCircle className="w-3.5 h-3.5 text-red-700" aria-hidden="true" />
          Exceeds ₹50L Limit
        </span>
      );
    }
    if (month.submissionState === 'READY_TO_FILE') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800 bg-amber-50 px-2 py-0.5 rounded">
          <Clock className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
          Ready to Lock ({month.b2bInvoicesPending} pending)
        </span>
      );
    }
    if (month.submissionState === 'M3_GSTR1_PERIOD') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-800 bg-indigo-50 px-2 py-0.5 rounded">
          <FileCheck className="w-3.5 h-3.5 text-indigo-700" aria-hidden="true" />
          Quarterly GSTR-1 Period
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
        Optional · No Outward B2B
      </span>
    );
  };

  return (
    <div className="border border-slate-200 rounded-lg bg-white overflow-hidden shadow-xs">
      {/* Tracker Header */}
      <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900 tracking-tight">
              IFF (Invoice Furnishing Facility) Status Tracker
            </h2>
            <span className="text-xs font-mono font-medium text-slate-600 bg-slate-200/60 px-1.5 py-0.5 rounded">
              QRMP Rule 59(2)
            </span>
          </div>
          <p className="text-xs text-slate-500">
            Monitor Month 1 (M1) and Month 2 (M2) optional B2B outward invoice submissions up to the ₹50 Lakh ceiling, statutory due dates, and lock statuses.
          </p>
        </div>

        {/* Quarter Filter & Refresh */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex p-1 bg-slate-200/50 rounded-lg">
            {(['Q1', 'Q2', 'Q3', 'Q4'] as const).map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setSelectedQuarter(q)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  selectedQuarter === q
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {q}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void fetchTrackerData(selectedQuarter)}
            disabled={loading}
            aria-label="Refresh IFF Tracker"
            className="p-1.5 text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Scheme Advisory for Monthly Profiles */}
      {profile.filing_scheme !== 'QRMP' && (
        <div className="px-6 py-3 bg-amber-50/60 border-b border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <span className="font-semibold">Company is currently on the Monthly filing scheme.</span>{' '}
            IFF is exclusively available to quarterly QRMP taxpayers for M1 & M2. On the Monthly scheme, full GSTR-1 is filed every month. You can switch to QRMP anytime in Settings.
          </div>
        </div>
      )}

      {error && (
        <div className="px-6 py-3 bg-red-50 border-b border-red-200 text-xs text-red-900 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-red-700 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Summary KPI Bar */}
      {trackerData && (
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/30">
          <div className="px-5 py-3">
            <div className="text-xs text-slate-500">Selected Quarter</div>
            <div className="text-sm font-semibold text-slate-900 mt-0.5">
              {QUARTER_LABELS[trackerData.quarter]} · FY {trackerData.fy}
            </div>
          </div>
          <div className="px-5 py-3">
            <div className="text-xs text-slate-500">B2B Invoices Furnished via IFF</div>
            <div className="text-sm font-mono tabular-nums font-semibold text-emerald-800 mt-0.5">
              {trackerData.summary.totalLockedViaIff} of {trackerData.summary.totalQuarterB2bInvoices} docs
            </div>
          </div>
          <div className="px-5 py-3">
            <div className="text-xs text-slate-500">Locked IFF Taxable Value</div>
            <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
              {formatInr(trackerData.summary.totalIffTaxablePaise)}
            </div>
          </div>
          <div className="px-5 py-3">
            <div className="text-xs text-slate-500">Double-Reporting Protection</div>
            <div className="text-sm font-medium text-slate-800 mt-0.5 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-600" aria-hidden="true" />
              <span>{trackerData.summary.totalLockedViaIff} locked docs excluded from M3</span>
            </div>
          </div>
        </div>
      )}

      {/* 3-Column Quarter Grid: M1, M2, and M3 */}
      {trackerData ? (
        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200">
          {/* Month 1 (M1) */}
          <div
            className={`p-5 flex flex-col justify-between space-y-4 ${
              activeFp === trackerData.m1.fp ? 'bg-indigo-50/20' : 'bg-white'
            }`}
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Month 1 (M1)
                  </div>
                  <h3 className="text-base font-bold text-slate-900">
                    {trackerData.m1.monthName} ({trackerData.m1.fp})
                  </h3>
                </div>
                {renderStatusBadge(trackerData.m1)}
              </div>

              {/* Statutory Window & Due Date */}
              <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-md p-2.5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Statutory Filing Window:</span>
                  <span className="font-mono text-slate-800">
                    01 to 13 of {trackerData.m2.monthName}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">IFF Due Date:</span>
                  <span className="font-mono font-medium text-slate-900">
                    {trackerData.m1.window.dueDate}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-slate-200/60">
                  <span className="text-slate-500">Window Status:</span>
                  <span
                    className={`font-semibold ${
                      trackerData.m1.window.isWindowOpen
                        ? 'text-emerald-700'
                        : trackerData.m1.window.isPastDue
                          ? 'text-slate-600'
                          : 'text-amber-700'
                    }`}
                  >
                    {trackerData.m1.window.isWindowOpen
                      ? 'Window Open'
                      : trackerData.m1.window.isPastDue
                        ? 'Window Closed (Passed 13th)'
                        : 'Upcoming Window'}
                  </span>
                </div>
              </div>

              {/* Taxable Value & Invoices */}
              <div className="space-y-1 text-xs">
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">B2B Invoices:</span>
                  <span className="font-mono text-slate-900">
                    {trackerData.m1.b2bInvoicesLocked} locked · {trackerData.m1.b2bInvoicesPending} pending
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">B2B Taxable Total:</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {formatInr(trackerData.m1.b2bTaxablePaise)}
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">Total B2B Tax:</span>
                  <span className="font-mono tabular-nums text-slate-700">
                    {formatInr(trackerData.m1.b2bTaxPaise)}
                  </span>
                </div>
                {trackerData.m1.arn && (
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">ARN:</span>
                    <span className="font-mono text-emerald-800 font-semibold">{trackerData.m1.arn}</span>
                  </div>
                )}
              </div>

              {/* ₹50 Lakh Ceiling Monitor */}
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">Monthly ₹50L Ceiling:</span>
                  <span className="font-mono text-slate-800 font-medium">
                    {trackerData.m1.ceilingUtilizedPercent}% utilized
                  </span>
                </div>
                <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      trackerData.m1.exceedsCeiling
                        ? 'bg-red-600'
                        : trackerData.m1.ceilingUtilizedPercent > 80
                          ? 'bg-amber-500'
                          : 'bg-emerald-600'
                    }`}
                    style={{ width: `${Math.min(100, trackerData.m1.ceilingUtilizedPercent)}%` }}
                  />
                </div>
                <div className="text-[11px] text-slate-500 text-right font-mono">
                  {formatInr(trackerData.m1.b2bTaxablePaise)} / ₹50,00,000
                </div>
              </div>
            </div>

            {/* Action Button */}
            <div className="pt-2">
              <button
                type="button"
                onClick={() => onSelectPeriod(trackerData.m1.fp, 'IFF')}
                className="w-full py-2 px-3 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>Select M1 ({trackerData.m1.fp}) in Builder</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Month 2 (M2) */}
          <div
            className={`p-5 flex flex-col justify-between space-y-4 ${
              activeFp === trackerData.m2.fp ? 'bg-indigo-50/20' : 'bg-white'
            }`}
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Month 2 (M2)
                  </div>
                  <h3 className="text-base font-bold text-slate-900">
                    {trackerData.m2.monthName} ({trackerData.m2.fp})
                  </h3>
                </div>
                {renderStatusBadge(trackerData.m2)}
              </div>

              {/* Statutory Window & Due Date */}
              <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-md p-2.5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Statutory Filing Window:</span>
                  <span className="font-mono text-slate-800">
                    01 to 13 of {trackerData.m3.monthName}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">IFF Due Date:</span>
                  <span className="font-mono font-medium text-slate-900">
                    {trackerData.m2.window.dueDate}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-slate-200/60">
                  <span className="text-slate-500">Window Status:</span>
                  <span
                    className={`font-semibold ${
                      trackerData.m2.window.isWindowOpen
                        ? 'text-emerald-700'
                        : trackerData.m2.window.isPastDue
                          ? 'text-slate-600'
                          : 'text-amber-700'
                    }`}
                  >
                    {trackerData.m2.window.isWindowOpen
                      ? 'Window Open'
                      : trackerData.m2.window.isPastDue
                        ? 'Window Closed (Passed 13th)'
                        : 'Upcoming Window'}
                  </span>
                </div>
              </div>

              {/* Taxable Value & Invoices */}
              <div className="space-y-1 text-xs">
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">B2B Invoices:</span>
                  <span className="font-mono text-slate-900">
                    {trackerData.m2.b2bInvoicesLocked} locked · {trackerData.m2.b2bInvoicesPending} pending
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">B2B Taxable Total:</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {formatInr(trackerData.m2.b2bTaxablePaise)}
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">Total B2B Tax:</span>
                  <span className="font-mono tabular-nums text-slate-700">
                    {formatInr(trackerData.m2.b2bTaxPaise)}
                  </span>
                </div>
                {trackerData.m2.arn && (
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">ARN:</span>
                    <span className="font-mono text-emerald-800 font-semibold">{trackerData.m2.arn}</span>
                  </div>
                )}
              </div>

              {/* ₹50 Lakh Ceiling Monitor */}
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">Monthly ₹50L Ceiling:</span>
                  <span className="font-mono text-slate-800 font-medium">
                    {trackerData.m2.ceilingUtilizedPercent}% utilized
                  </span>
                </div>
                <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      trackerData.m2.exceedsCeiling
                        ? 'bg-red-600'
                        : trackerData.m2.ceilingUtilizedPercent > 80
                          ? 'bg-amber-500'
                          : 'bg-emerald-600'
                    }`}
                    style={{ width: `${Math.min(100, trackerData.m2.ceilingUtilizedPercent)}%` }}
                  />
                </div>
                <div className="text-[11px] text-slate-500 text-right font-mono">
                  {formatInr(trackerData.m2.b2bTaxablePaise)} / ₹50,00,000
                </div>
              </div>
            </div>

            {/* Action Button */}
            <div className="pt-2">
              <button
                type="button"
                onClick={() => onSelectPeriod(trackerData.m2.fp, 'IFF')}
                className="w-full py-2 px-3 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>Select M2 ({trackerData.m2.fp}) in Builder</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Month 3 (M3) Rollup */}
          <div
            className={`p-5 flex flex-col justify-between space-y-4 ${
              activeFp === trackerData.m3.fp ? 'bg-indigo-50/20' : 'bg-white'
            }`}
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Month 3 (M3)
                  </div>
                  <h3 className="text-base font-bold text-slate-900">
                    {trackerData.m3.monthName} ({trackerData.m3.fp})
                  </h3>
                </div>
                {renderStatusBadge(trackerData.m3)}
              </div>

              {/* QRMP Quarter Consolidation Note */}
              <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-md p-2.5 space-y-1.5">
                <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                  <Info className="w-3.5 h-3.5 text-indigo-700" aria-hidden="true" />
                  Quarterly GSTR-1 Consolidation
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  In M3, IFF is not furnished. Taxpayers file full quarterly GSTR-1 covering all 3 months. Invoices already locked via M1 & M2 IFF are automatically excluded to prevent double-reporting.
                </p>
              </div>

              {/* M3 Breakdown */}
              <div className="space-y-1 text-xs">
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">M1 & M2 IFF Excluded:</span>
                  <span className="font-mono text-emerald-800 font-semibold">
                    {trackerData.summary.totalLockedViaIff} docs ({formatInr(trackerData.summary.totalIffTaxablePaise)})
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">Pending for M3 GSTR-1:</span>
                  <span className="font-mono text-slate-900 font-medium">
                    {trackerData.summary.totalPendingQuarterlyGstr1} docs
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">M3 Month Invoices:</span>
                  <span className="font-mono tabular-nums text-slate-700">
                    {trackerData.m3.b2bInvoicesTotal} docs ({formatInr(trackerData.m3.b2bTaxablePaise)})
                  </span>
                </div>
              </div>

              <div className="p-2.5 bg-indigo-50/50 rounded-md border border-indigo-100 text-[11px] text-indigo-900 space-y-1">
                <span className="font-semibold">M3 Filing Due Date:</span> 13th of month following quarter end. Includes all B2CS, B2CL, exports, and any remaining M1/M2/M3 B2B invoices.
              </div>
            </div>

            {/* Action Button */}
            <div className="pt-2">
              <button
                type="button"
                onClick={() => onSelectPeriod(trackerData.m3.fp, 'GSTR1')}
                className="w-full py-2 px-3 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>Select M3 ({trackerData.m3.fp}) GSTR-1</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-300" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="p-8 text-center text-xs text-slate-500">
          Loading IFF submission status...
        </div>
      )}
    </div>
  );
}
