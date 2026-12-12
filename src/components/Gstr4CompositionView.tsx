import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { formatInr, fromPaise } from '../../server/tax_engine/paise.ts';
import {
  buildGstr4OfflineJson,
  computeGstr4CompositionSummary,
  getCompositionRateInfo,
  getGstr4DueDateIso,
  parseRupeesInputToPaise,
  type CompositionCategory,
  type Gstr4InputInvoice,
  type QuarterlyCmp08InputOverride,
} from '../../server/tax_engine/gstr4Composition.ts';
import type { IndianQuarter } from '../../server/tax_engine/periodCalendar.ts';
import type { GstinProfile } from '../types/gst.ts';

interface Gstr4CompositionViewProps {
  profile: GstinProfile;
  isSignedIn: boolean;
  defaultFy?: string;
}

interface PersistedCmp08State {
  category: CompositionCategory;
  precedingFyTurnoverRupees: string;
  currentFyServiceRupees: string;
  gstr4FilingDateIso: string;
  overrides: Partial<Record<IndianQuarter, QuarterlyCmp08InputOverride>>;
}

const FY_OPTIONS = ['2026-27', '2025-26', '2024-25'];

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

export function Gstr4CompositionView({
  profile,
  isSignedIn,
  defaultFy = '2026-27',
}: Gstr4CompositionViewProps) {
  const [fy, setFy] = useState(defaultFy);
  const gstinKey = profile.gstin || 'DEMO_COMP';
  const storageKey = `gst_gstr4_cmp08_${gstinKey}_${fy}`;

  const defaultState = (): PersistedCmp08State => ({
    category: 'TRADER',
    precedingFyTurnoverRupees: '0.00',
    currentFyServiceRupees: '0.00',
    gstr4FilingDateIso: getGstr4DueDateIso(fy),
    overrides: {},
  });

  const [persisted, setPersisted] = useState<PersistedCmp08State>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        return { ...defaultState(), ...(JSON.parse(raw) as Partial<PersistedCmp08State>) };
      }
    } catch {
      // ignore storage errors
    }
    return defaultState();
  });

  const [ledgerInvoices, setLedgerInvoices] = useState<Gstr4InputInvoice[]>([]);
  const [sandboxInvoices, setSandboxInvoices] = useState<Gstr4InputInvoice[]>([]);
  const [usingSandbox, setUsingSandbox] = useState(false);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Quarter CMP-08 edit modal state
  const [editingQuarter, setEditingQuarter] = useState<IndianQuarter | null>(null);
  const [qAddTaxable, setQAddTaxable] = useState('0.00');
  const [qAddExempt, setQAddExempt] = useState('0.00');
  const [qPaidCgst, setQPaidCgst] = useState('0.00');
  const [qPaidSgst, setQPaidSgst] = useState('0.00');
  const [qPaidIgst, setQPaidIgst] = useState('0.00');
  const [qPaidInterest, setQPaidInterest] = useState('0.00');
  const [qPayDate, setQPayDate] = useState('');
  const [qArn, setQArn] = useState('');

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        setPersisted({ ...defaultState(), ...(JSON.parse(raw) as Partial<PersistedCmp08State>) });
      } else {
        setPersisted(defaultState());
      }
    } catch {
      setPersisted(defaultState());
    }
  }, [storageKey]);

  const updatePersisted = (updater: (prev: PersistedCmp08State) => PersistedCmp08State) => {
    setPersisted((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const loadGstr4Ledger = async () => {
    if (!isSignedIn || !profile.gstin) {
      setLedgerInvoices([]);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        gstin: profile.gstin,
        fy,
        category: persisted.category,
      });
      const res = await authFetch(`/api/period/gstr4-summary?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load GSTR-4 composition ledger.');
      }
      const list = Array.isArray(data.invoices) ? (data.invoices as Gstr4InputInvoice[]) : [];
      setLedgerInvoices(list);
      if (list.length > 0) {
        setUsingSandbox(false);
      }
      if (
        typeof data.precedingFyLedgerTurnoverPaise === 'number' &&
        data.precedingFyLedgerTurnoverPaise > 0 &&
        persisted.precedingFyTurnoverRupees === '0.00'
      ) {
        updatePersisted((prev) => ({
          ...prev,
          precedingFyTurnoverRupees: fromPaise(data.precedingFyLedgerTurnoverPaise),
        }));
      }
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load GSTR-4 ledger.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadGstr4Ledger();
  }, [isSignedIn, profile.gstin, fy]);

  const effectiveInvoices = usingSandbox ? sandboxInvoices : ledgerInvoices;

  const summary = useMemo(() => {
    const ovList: QuarterlyCmp08InputOverride[] = Object.values(persisted.overrides).filter(
      (x): x is QuarterlyCmp08InputOverride => Boolean(x),
    );
    return computeGstr4CompositionSummary({
      gstin: profile.gstin || '27AAPFU0939F1Z5',
      stateCode: profile.state_code || '27',
      fy,
      category: persisted.category,
      precedingFyAggregateTurnoverPaise: parseRupeesInputToPaise(persisted.precedingFyTurnoverRupees),
      currentFyServiceSupplyPaise: parseRupeesInputToPaise(persisted.currentFyServiceRupees),
      invoices: effectiveInvoices,
      quarterlyOverrides: ovList,
      gstr4FilingDateIso: persisted.gstr4FilingDateIso || undefined,
    });
  }, [profile.gstin, profile.state_code, fy, persisted, effectiveInvoices]);

  const openQuarterModal = (q: IndianQuarter) => {
    const existing = persisted.overrides[q];
    setEditingQuarter(q);
    setQAddTaxable(fromPaise(existing?.additionalTaxableOutwardPaise ?? 0));
    setQAddExempt(fromPaise(existing?.additionalExemptOutwardPaise ?? 0));
    setQPaidCgst(fromPaise(existing?.cmp08PaidCgstPaise ?? 0));
    setQPaidSgst(fromPaise(existing?.cmp08PaidSgstPaise ?? 0));
    setQPaidIgst(fromPaise(existing?.cmp08PaidIgstPaise ?? 0));
    setQPaidInterest(fromPaise(existing?.cmp08PaidInterestPaise ?? 0));
    setQPayDate(existing?.paymentDateIso ?? '');
    setQArn(existing?.arn ?? '');
  };

  const handleSaveQuarterOverride = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingQuarter) return;

    const nextOv: QuarterlyCmp08InputOverride = {
      quarter: editingQuarter,
      additionalTaxableOutwardPaise: parseRupeesInputToPaise(qAddTaxable),
      additionalExemptOutwardPaise: parseRupeesInputToPaise(qAddExempt),
      cmp08PaidCgstPaise: parseRupeesInputToPaise(qPaidCgst),
      cmp08PaidSgstPaise: parseRupeesInputToPaise(qPaidSgst),
      cmp08PaidIgstPaise: parseRupeesInputToPaise(qPaidIgst),
      cmp08PaidInterestPaise: parseRupeesInputToPaise(qPaidInterest),
      paymentDateIso: qPayDate || undefined,
      arn: qArn.trim() || undefined,
    };

    updatePersisted((prev) => ({
      ...prev,
      overrides: {
        ...prev.overrides,
        [editingQuarter]: nextOv,
      },
    }));
    setFeedback({
      type: 'ok',
      text: `Updated CMP-08 declaration and challan payments for ${editingQuarter} (${fy}).`,
    });
    setEditingQuarter(null);
  };

  const handleMarkQuarterPaidInFull = (q: IndianQuarter) => {
    const qRow = summary.quarters.find((item) => item.quarter === q);
    if (!qRow) return;
    const existing = persisted.overrides[q];
    const totalCgst = qRow.compositionCgstPaise + qRow.rcmCgstPaise;
    const totalSgst = qRow.compositionSgstPaise + qRow.rcmSgstPaise;
    const totalIgst = qRow.rcmIgstPaise;

    updatePersisted((prev) => ({
      ...prev,
      overrides: {
        ...prev.overrides,
        [q]: {
          ...existing,
          quarter: q,
          cmp08PaidCgstPaise: totalCgst,
          cmp08PaidSgstPaise: totalSgst,
          cmp08PaidIgstPaise: totalIgst,
          cmp08PaidCessPaise: qRow.rcmCessPaise,
          cmp08PaidInterestPaise: qRow.interestSec50Paise,
          paymentDateIso: existing?.paymentDateIso || qRow.dueDateIso,
          arn: existing?.arn || `CM${q}${fy.slice(2, 4)}0049182`,
        },
      },
    }));
    setFeedback({
      type: 'ok',
      text: `Recorded full CMP-08 cash challan payment for ${q} (${formatInr(totalCgst + totalSgst + totalIgst + qRow.rcmCessPaise)}).`,
    });
  };

  const handleLoadCompositionSimulation = () => {
    const gstin = profile.gstin || '27AAPFU0939F1Z5';
    const state = profile.state_code || '27';
    const yr1 = Number(fy.slice(0, 4)) || 2026;
    const yr2 = yr1 + 1;

    const simInvoices: Gstr4InputInvoice[] = [
      {
        id: 'comp-sim-1',
        direction: 'OUTWARD',
        docType: 'BILL_OF_SUPPLY',
        supplierGstin: gstin,
        recipientGstin: null,
        inum: 'BOS/26-27/014',
        idt: `${yr1}-05-18`,
        pos: state,
        rchrg: 'N',
        val: '2250000.00',
        lines: [{ rate: '5', txval: '2250000.00', iamt: '0', camt: '0', samt: '0', csamt: '0' }],
      },
      {
        id: 'comp-sim-2',
        direction: 'OUTWARD',
        docType: 'BILL_OF_SUPPLY',
        supplierGstin: gstin,
        recipientGstin: null,
        inum: 'BOS/26-27/048',
        idt: `${yr1}-08-22`,
        pos: state,
        rchrg: 'N',
        val: '2800000.00',
        lines: [{ rate: '12', txval: '2800000.00', iamt: '0', camt: '0', samt: '0', csamt: '0' }],
      },
      {
        id: 'comp-sim-3',
        direction: 'OUTWARD',
        docType: 'BILL_OF_SUPPLY',
        supplierGstin: gstin,
        recipientGstin: null,
        inum: 'BOS/26-27/077',
        idt: `${yr1}-11-14`,
        pos: state,
        rchrg: 'N',
        val: '650000.00',
        lines: [{ rate: '0', txval: '650000.00', iamt: '0', camt: '0', samt: '0', csamt: '0' }],
      },
      {
        id: 'comp-sim-4',
        direction: 'OUTWARD',
        docType: 'BILL_OF_SUPPLY',
        supplierGstin: gstin,
        recipientGstin: null,
        inum: 'BOS/26-27/112',
        idt: `${yr2}-02-09`,
        pos: state,
        rchrg: 'N',
        val: '3100000.00',
        lines: [{ rate: '18', txval: '3100000.00', iamt: '0', camt: '0', samt: '0', csamt: '0' }],
      },
      {
        id: 'comp-sim-rcm-1',
        direction: 'INWARD',
        docType: 'TAX_INVOICE',
        supplierGstin: '',
        recipientGstin: gstin,
        inum: 'GTA/UNREG/09',
        idt: `${yr1}-09-10`,
        pos: state,
        rchrg: 'Y',
        val: '126000.00',
        lines: [{ rate: '5', txval: '120000.00', iamt: '0', camt: '3000.00', samt: '3000.00', csamt: '0' }],
      },
    ];

    setSandboxInvoices(simInvoices);
    setUsingSandbox(true);
    updatePersisted((prev) => ({
      ...prev,
      category: 'TRADER',
      precedingFyTurnoverRupees: '7450000.00',
      currentFyServiceRupees: '180000.00',
      overrides: {
        Q1: {
          quarter: 'Q1',
          cmp08PaidCgstPaise: 1125_000,
          cmp08PaidSgstPaise: 1125_000,
          paymentDateIso: `${yr1}-07-17`,
          arn: `CMQ1${String(yr1).slice(2)}084112`,
        },
        Q2: {
          quarter: 'Q2',
          cmp08PaidCgstPaise: 1400_000,
          cmp08PaidSgstPaise: 1400_000,
          paymentDateIso: `${yr1}-10-25`, // 7 days late -> triggers Sec 50 interest
          arn: `CMQ2${String(yr1).slice(2)}091244`,
        },
      },
    }));
    setFeedback({
      type: 'ok',
      text: `Loaded Composition simulation for FY ${fy}: 4 Bills of Supply (₹88.0L turnover), 1 Unregistered GTA RCM inward bill, and Q1/Q2 CMP-08 payments.`,
    });
  };

  const rateInfo = getCompositionRateInfo(persisted.category);
  const tv = summary.thresholdVerification;
  const barWidthPct = Math.min(100, Math.max(2, tv.utilizationPct));

  return (
    <div className="space-y-5">
      {/* Header & Controls */}
      <div className="glass-panel-elevated rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-medium text-indigo-700">
              Section 10 Composition Scheme · Rule 7 &amp; Rule 62 Compliance
            </div>
            <h2 className="text-xl font-bold tracking-tight text-slate-900">
              GSTR-4 Annual Return &amp; Quarterly CMP-08 Tracker
            </h2>
            <p className="text-xs text-slate-600 max-w-3xl">
              Manage quarterly CMP-08 self-assessed cash tax statements, Section 10 turnover threshold eligibility, and Table 4–8 annual GSTR-4 reconciliation for{' '}
              <span className="font-mono font-semibold text-slate-900">
                {profile.gstin || 'Active GSTIN'}
              </span>{' '}
              (State {profile.state_code} · Statutory GSTR-4 Due Date{' '}
              <span className="font-mono">{summary.gstr4DueDateIso}</span>).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleLoadCompositionSimulation}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 whitespace-nowrap cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Load Sample Composition FY
            </button>
            <button
              type="button"
              onClick={() => void loadGstr4Ledger()}
              disabled={!isSignedIn || !profile.gstin || loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Sync Ledger
            </button>
            <button
              type="button"
              onClick={() => {
                const payload = buildGstr4OfflineJson(summary);
                triggerJsonDownload(`GSTR4_${summary.gstin}_${fy.replace('-', '_')}.json`, payload);
                setFeedback({
                  type: 'ok',
                  text: `Downloaded GSTR-4 annual return JSON for FY ${fy}.`,
                });
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export GSTR-4 JSON
            </button>
          </div>
        </div>

        {/* Parameters Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-4 border-t border-slate-200/70">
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
            <span className="block text-xs font-medium text-slate-600">Composition Category</span>
            <select
              value={persisted.category}
              onChange={(e) =>
                updatePersisted((prev) => ({
                  ...prev,
                  category: e.target.value as CompositionCategory,
                }))
              }
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900"
            >
              <option value="TRADER">Trader · 1% (Taxable only)</option>
              <option value="MANUFACTURER">Manufacturer · 1% (Total)</option>
              <option value="RESTAURANT">Restaurant · 5% (Total)</option>
              <option value="SERVICE_10_2A">Service Sec 10(2A) · 6% (₹50L)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-xs font-medium text-slate-600">
              Preceding FY Turnover (₹)
            </span>
            <input
              type="text"
              value={persisted.precedingFyTurnoverRupees}
              onChange={(e) =>
                updatePersisted((prev) => ({
                  ...prev,
                  precedingFyTurnoverRupees: e.target.value,
                }))
              }
              className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </label>

          <label className="space-y-1">
            <span className="block text-xs font-medium text-slate-600">
              Current FY Services (₹)
            </span>
            <input
              type="text"
              value={persisted.currentFyServiceRupees}
              onChange={(e) =>
                updatePersisted((prev) => ({
                  ...prev,
                  currentFyServiceRupees: e.target.value,
                }))
              }
              className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </label>

          <label className="space-y-1">
            <span className="block text-xs font-medium text-slate-600">
              GSTR-4 Filing Date (Due {summary.gstr4DueDateIso})
            </span>
            <input
              type="date"
              value={persisted.gstr4FilingDateIso}
              onChange={(e) =>
                updatePersisted((prev) => ({
                  ...prev,
                  gstr4FilingDateIso: e.target.value,
                }))
              }
              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </label>
        </div>

        {feedback && (
          <div
            className={`px-4 py-2.5 text-xs rounded-lg border flex items-center justify-between gap-3 ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                : 'bg-rose-50 text-rose-900 border-rose-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {feedback.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-slate-500 hover:text-slate-800 cursor-pointer"
              aria-label="Dismiss notification"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Turnover Threshold Verification Panel */}
      <div className="glass-panel-elevated rounded-xl p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Section 10 Turnover Threshold &amp; Eligibility Verification
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              {tv.applicableThresholdLabel} · {rateInfo.label} ({rateInfo.cgstRatePct}% CGST + {rateInfo.sgstRatePct}% SGST on{' '}
              {rateInfo.taxBaseRule === 'TAXABLE_ONLY' ? 'Taxable Turnover only' : 'Total State Turnover'})
            </p>
          </div>

          <div
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border rounded-md shrink-0 ${
              tv.eligibleToContinue
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}
          >
            {tv.eligibleToContinue ? (
              <>
                <ShieldCheck className="w-4 h-4" />
                <span>Eligible for Composition Scheme</span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-4 h-4" />
                <span>
                  {tv.mustSwitchToRegular
                    ? 'Threshold Breached — File CMP-04 & Switch to Regular'
                    : 'Statutory Condition Violation Detected'}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Utilization Meter */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between text-xs font-mono tabular-nums">
            <span className="text-slate-700">
              Current FY Aggregate Turnover:{' '}
              <strong className="text-slate-900">
                {formatInr(tv.currentFyAggregateTurnoverPaise)}
              </strong>
            </span>
            <span className="text-slate-600">
              {tv.utilizationPct}% utilized · Headroom{' '}
              <strong className="text-slate-900">{formatInr(tv.remainingHeadroomPaise)}</strong> / Limit{' '}
              {formatInr(tv.applicableThresholdPaise)}
            </span>
          </div>
          <div className="h-2.5 w-full bg-slate-100 rounded-full overflow-hidden border border-slate-200/80">
            <div
              className={`h-full transition-all duration-300 ${
                tv.currentFyAggregateTurnoverPaise > tv.applicableThresholdPaise
                  ? 'bg-rose-600'
                  : tv.utilizationPct >= 85
                    ? 'bg-amber-500'
                    : 'bg-emerald-600'
              }`}
              style={{ width: `${barWidthPct}%` }}
            />
          </div>
        </div>

        {/* 5 Statutory Checks Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 pt-2">
          {tv.checks.map((chk) => (
            <div
              key={chk.code}
              className={`p-3.5 rounded-lg border text-xs space-y-1 ${
                chk.severity === 'BREACH'
                  ? 'bg-rose-50/70 border-rose-200 text-rose-950'
                  : chk.severity === 'WARN'
                    ? 'bg-amber-50/70 border-amber-200 text-amber-950'
                    : 'bg-slate-50/80 border-slate-200 text-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span>{chk.label}</span>
                {chk.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
                )}
              </div>
              <p className="text-[11px] leading-relaxed opacity-90">{chk.detail}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Quarterly CMP-08 Payment Tracker */}
      <div className="glass-panel-elevated rounded-xl overflow-hidden">
        <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Quarterly Form GST CMP-08 Statement-cum-Challan Tracker (FY {fy})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Composition tax + Inward RCM liability paid strictly in cash by the 18th of the month following each quarter.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              updatePersisted((prev) => ({ ...prev, overrides: {} }));
              setFeedback({ type: 'ok', text: 'Cleared manual CMP-08 quarterly payment entries.' });
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset CMP-08 Payments
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                <th className="px-5 py-3">Quarter · Due Date</th>
                <th className="px-4 py-3 text-right">Outward Base (₹)</th>
                <th className="px-4 py-3 text-right">Comp. Tax ({rateInfo.totalRatePct}%)</th>
                <th className="px-4 py-3 text-right">Inward RCM Tax</th>
                <th className="px-4 py-3 text-right">Sec 50 Interest</th>
                <th className="px-4 py-3 text-right">Paid via CMP-08</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-mono">
              {summary.quarters.map((q) => (
                <tr key={q.quarter} className="hover:bg-slate-50/50">
                  <td className="px-5 py-3.5">
                    <div className="font-semibold text-slate-900">{q.label}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Due {q.dueDateIso}
                      {q.arn ? ` · ARN ${q.arn}` : ''}
                    </div>
                  </td>
                  <td className="px-4 py-3.5 tabular-nums text-right text-slate-800">
                    <div>{formatInr(q.outwardCompositionBasePaise)}</div>
                    {q.outwardExemptPaise > 0 && (
                      <div className="text-[11px] text-slate-500">
                        Exempt {formatInr(q.outwardExemptPaise)}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3.5 tabular-nums text-right text-slate-900">
                    <div>{formatInr(q.compositionTotalPaise)}</div>
                    <div className="text-[11px] text-slate-500">
                      C {fromPaise(q.compositionCgstPaise)} + S {fromPaise(q.compositionSgstPaise)}
                    </div>
                  </td>
                  <td className="px-4 py-3.5 tabular-nums text-right text-slate-800">
                    {formatInr(q.rcmTotalPaise)}
                  </td>
                  <td className="px-4 py-3.5 tabular-nums text-right text-amber-800">
                    <div>{formatInr(q.interestSec50Paise)}</div>
                    {q.daysDelayed > 0 && (
                      <div className="text-[11px] text-rose-700">{q.daysDelayed}d late</div>
                    )}
                  </td>
                  <td className="px-4 py-3.5 tabular-nums text-right font-semibold text-emerald-800">
                    {formatInr(q.cmp08PaidTotalPaise)}
                  </td>
                  <td className="px-4 py-3.5 text-center font-sans">
                    <span
                      className={`inline-block px-2 py-0.5 text-[11px] font-semibold border rounded ${
                        q.status === 'PAID'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : q.status === 'OVERDUE'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : q.status === 'NIL_READY'
                              ? 'bg-slate-100 text-slate-700 border-slate-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {q.status.replace('_', ' ')}
                    </span>
                  </td>
                  <td className="px-5 py-3.5 text-right whitespace-nowrap space-x-1.5 font-sans">
                    <button
                      type="button"
                      onClick={() => openQuarterModal(q.quarter)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      Edit
                    </button>
                    {q.balancePayablePaise > 0 && (
                      <button
                        type="button"
                        onClick={() => handleMarkQuarterPaidInFull(q.quarter)}
                        className="px-2.5 py-1 text-xs font-medium text-white bg-slate-900 rounded hover:bg-slate-800 cursor-pointer"
                      >
                        Mark Paid
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* GSTR-4 Annual Return Tables 4, 5, 6 & 8 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Table 4: Inward RCM */}
        <div className="glass-panel rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 bg-slate-50/80 border-b border-slate-200">
            <h3 className="text-sm font-bold text-slate-900">
              GSTR-4 Table 4 — Inward Reverse Charge (RCM) Supplies
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Composition dealers pay full GST on RCM inward supplies without claiming ITC.
            </p>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/60 text-slate-500 font-medium">
                <th className="px-4 py-2.5">Section</th>
                <th className="px-2 py-2.5 text-right">Docs</th>
                <th className="px-3 py-2.5 text-right">Taxable</th>
                <th className="px-4 py-2.5 text-right">RCM Tax</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {summary.table4Rcm.map((row) => {
                const taxSum = row.igstPaise + row.cgstPaise + row.sgstPaise + row.cessPaise;
                return (
                  <tr key={row.category} className="text-slate-800">
                    <td className="px-4 py-2.5">{row.label}</td>
                    <td className="px-2 py-2.5 font-mono tabular-nums text-right">
                      {row.docCount}
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-right">
                      {formatInr(row.taxablePaise)}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-right font-semibold">
                      {formatInr(taxSum)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Table 5 vs Table 6 & Table 8 Annual Settlement */}
        <div className="glass-panel rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 bg-slate-50/80 border-b border-slate-200">
            <h3 className="text-sm font-bold text-slate-900">
              GSTR-4 Table 5, 6 &amp; 8 — Annual Liability vs CMP-08 Settlement
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Differential cash tax, Section 50 interest, and Section 47 late fee due in GSTR-4.
            </p>
          </div>
          <div className="divide-y divide-slate-200 text-xs">
            <div className="px-5 py-3 flex items-center justify-between">
              <span className="text-slate-700">
                Table 6 Outward Composition Tax ({rateInfo.totalRatePct}% on{' '}
                {formatInr(summary.table6AnnualTax.compositionBasePaise)})
              </span>
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {formatInr(
                  summary.table6AnnualTax.compositionCgstPaise +
                    summary.table6AnnualTax.compositionSgstPaise,
                )}
              </span>
            </div>
            <div className="px-5 py-3 flex items-center justify-between">
              <span className="text-slate-700">Table 6 Annual Inward RCM Tax (IGST + CGST + SGST + Cess)</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {formatInr(
                  summary.table6AnnualTax.rcmIgstPaise +
                    summary.table6AnnualTax.rcmCgstPaise +
                    summary.table6AnnualTax.rcmSgstPaise +
                    summary.table6AnnualTax.rcmCessPaise,
                )}
              </span>
            </div>
            <div className="px-5 py-3 flex items-center justify-between bg-slate-50/70 font-semibold">
              <span className="text-slate-900">Total Annual GSTR-4 Tax Liability</span>
              <span className="font-mono tabular-nums text-slate-900">
                {formatInr(summary.table6AnnualTax.totalAnnualTaxLiabilityPaise)}
              </span>
            </div>
            <div className="px-5 py-3 flex items-center justify-between">
              <span className="text-slate-700">Less: Table 5 Tax Already Paid via Quarterly CMP-08</span>
              <span className="font-mono tabular-nums font-semibold text-emerald-700">
                - {formatInr(summary.table5Cmp08Summary.totalTaxPaidViaCmp08Paise)}
              </span>
            </div>
            <div className="px-5 py-3 flex items-center justify-between">
              <span className="text-slate-700">Differential Tax Payable / (Excess Paid)</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {summary.annualDifferential.excessTaxPaidPaise > 0
                  ? `(${formatInr(summary.annualDifferential.excessTaxPaidPaise)} Excess)`
                  : formatInr(summary.annualDifferential.differentialTaxPayablePaise)}
              </span>
            </div>
            <div className="px-5 py-3 flex items-center justify-between">
              <span className="text-slate-700">Unpaid Sec 50 Interest + Sec 47 GSTR-4 Late Fee</span>
              <span className="font-mono tabular-nums text-amber-800">
                {formatInr(
                  summary.annualDifferential.interestPayablePaise +
                    summary.annualDifferential.lateFeePayablePaise,
                )}
              </span>
            </div>
            <div className="px-5 py-3.5 flex items-center justify-between bg-slate-900 text-white font-bold">
              <span>Table 8 Net Cash Payable in GSTR-4</span>
              <span className="font-mono tabular-nums text-sm">
                {formatInr(summary.annualDifferential.netCashPayableInGstr4Paise)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* EDIT QUARTER CMP-08 MODAL */}
      {editingQuarter && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleSaveQuarterOverride}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full shadow-xl overflow-hidden"
          >
            <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Update CMP-08 ({editingQuarter} · FY {fy})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Record offline/POS outward turnover adjustments and cash challan payments.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingQuarter(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                aria-label="Close CMP-08 modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Additional Taxable Outward (₹)</span>
                  <input
                    type="text"
                    value={qAddTaxable}
                    onChange={(e) => setQAddTaxable(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Additional Exempt Outward (₹)</span>
                  <input
                    type="text"
                    value={qAddExempt}
                    onChange={(e) => setQAddExempt(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">CMP-08 Paid CGST (₹)</span>
                  <input
                    type="text"
                    value={qPaidCgst}
                    onChange={(e) => setQPaidCgst(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">CMP-08 Paid SGST (₹)</span>
                  <input
                    type="text"
                    value={qPaidSgst}
                    onChange={(e) => setQPaidSgst(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">CMP-08 Paid IGST (₹)</span>
                  <input
                    type="text"
                    value={qPaidIgst}
                    onChange={(e) => setQPaidIgst(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Payment Date</span>
                  <input
                    type="date"
                    value={qPayDate}
                    onChange={(e) => setQPayDate(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Interest Paid (₹)</span>
                  <input
                    type="text"
                    value={qPaidInterest}
                    onChange={(e) => setQPaidInterest(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">ARN / Challan Ref</span>
                  <input
                    type="text"
                    value={qArn}
                    onChange={(e) => setQArn(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingQuarter(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
              >
                Save CMP-08 Entry
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
