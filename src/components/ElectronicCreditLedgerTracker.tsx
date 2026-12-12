import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  Info,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { formatInr, fromPaise, toPaise } from '../../server/tax_engine/paise.ts';
import {
  extractEclDefaultsFromGstr3bSummary,
  simulateElectronicCreditLedger,
  type EclHeadBalancesPaise,
  type EclIgstOrderStrategy,
} from '../../server/tax_engine/eclTracker.ts';
import type { GstinProfile, Gstr3bSummaryResult } from '../types/gst.ts';

interface ElectronicCreditLedgerTrackerProps {
  profile: GstinProfile;
  fp: string;
  gstr3bSummary: Gstr3bSummaryResult | null;
}

interface HeadStringInputs {
  igst: string;
  cgst: string;
  sgst: string;
  cess: string;
}

const ZERO_STRING_HEADS: HeadStringInputs = {
  igst: '0.00',
  cgst: '0.00',
  sgst: '0.00',
  cess: '0.00',
};

function headsPaiseToStrings(h: EclHeadBalancesPaise): HeadStringInputs {
  return {
    igst: fromPaise(Math.max(0, h.igstPaise)),
    cgst: fromPaise(Math.max(0, h.cgstPaise)),
    sgst: fromPaise(Math.max(0, h.sgstPaise)),
    cess: fromPaise(Math.max(0, h.cessPaise)),
  };
}

function safeRupeeToPaise(raw: string): number {
  const cleaned = raw.replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return 0;
  try {
    return Math.max(0, toPaise(cleaned));
  } catch {
    return 0;
  }
}

function stringsToHeadsPaise(s: HeadStringInputs): EclHeadBalancesPaise {
  return {
    igstPaise: safeRupeeToPaise(s.igst),
    cgstPaise: safeRupeeToPaise(s.cgst),
    sgstPaise: safeRupeeToPaise(s.sgst),
    cessPaise: safeRupeeToPaise(s.cess),
  };
}

function strategyLabel(s: EclIgstOrderStrategy): string {
  switch (s) {
    case 'CGST_FIRST':
      return 'IGST → CGST First, then SGST';
    case 'SGST_FIRST':
      return 'IGST → SGST First, then CGST';
    case 'BALANCED_SPLIT':
      return 'IGST → 50:50 Split (CGST / SGST)';
  }
}

export function ElectronicCreditLedgerTracker({
  profile,
  fp,
  gstr3bSummary,
}: ElectronicCreditLedgerTrackerProps) {
  const storageKey = `gst_ecl_opening_${profile.gstin || 'default'}_${fp}`;

  const [openingInputs, setOpeningInputs] = useState<HeadStringInputs>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<HeadStringInputs>;
        return {
          igst: parsed.igst ?? '0.00',
          cgst: parsed.cgst ?? '0.00',
          sgst: parsed.sgst ?? '0.00',
          cess: parsed.cess ?? '0.00',
        };
      }
    } catch {
      // ignore storage read errors
    }
    return ZERO_STRING_HEADS;
  });

  const ledgerDefaults = useMemo(
    () => extractEclDefaultsFromGstr3bSummary(gstr3bSummary),
    [gstr3bSummary],
  );

  const [strategy, setStrategy] = useState<EclIgstOrderStrategy>('CGST_FIRST');
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [manualAdditions, setManualAdditions] = useState<HeadStringInputs | null>(null);
  const [manualReversals, setManualReversals] = useState<HeadStringInputs>(ZERO_STRING_HEADS);
  const [manualOutward, setManualOutward] = useState<HeadStringInputs | null>(null);

  // Reload saved opening balance when GSTIN or period changes
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<HeadStringInputs>;
        setOpeningInputs({
          igst: parsed.igst ?? '0.00',
          cgst: parsed.cgst ?? '0.00',
          sgst: parsed.sgst ?? '0.00',
          cess: parsed.cess ?? '0.00',
        });
      } else {
        setOpeningInputs(ZERO_STRING_HEADS);
      }
    } catch {
      setOpeningInputs(ZERO_STRING_HEADS);
    }
    setManualAdditions(null);
    setManualOutward(null);
    setManualReversals(ZERO_STRING_HEADS);
  }, [storageKey]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(openingInputs));
    } catch {
      // ignore storage write errors
    }
  }, [storageKey, openingInputs]);

  const activeAdditionsStrings =
    manualAdditions ?? headsPaiseToStrings(ledgerDefaults.currentAdditions);
  const activeOutwardStrings =
    manualOutward ?? headsPaiseToStrings(ledgerDefaults.outwardLiability);

  const simulation = useMemo(() => {
    return simulateElectronicCreditLedger({
      openingBalance: stringsToHeadsPaise(openingInputs),
      currentAdditions: manualAdditions
        ? stringsToHeadsPaise(manualAdditions)
        : ledgerDefaults.currentAdditions,
      reversals: stringsToHeadsPaise(manualReversals),
      outwardLiability: manualOutward
        ? stringsToHeadsPaise(manualOutward)
        : ledgerDefaults.outwardLiability,
      rcmLiability: ledgerDefaults.rcmLiability,
      igstOrderStrategy: strategy,
    });
  }, [
    openingInputs,
    manualAdditions,
    manualReversals,
    manualOutward,
    ledgerDefaults,
    strategy,
  ]);

  const handleResetSimulation = () => {
    setOpeningInputs(ZERO_STRING_HEADS);
    setManualAdditions(null);
    setManualReversals(ZERO_STRING_HEADS);
    setManualOutward(null);
    setStrategy('CGST_FIRST');
  };

  const handleDownloadStatement = () => {
    const payload = {
      statement: 'Electronic Credit Ledger (ECL) Real-Time Utilization & Rule 88A Breakdown',
      gstin: profile.gstin,
      legalName: profile.legal_name,
      fp,
      generatedAt: new Date().toISOString(),
      ...simulation,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ECL_Statement_${profile.gstin || 'TAXPAYER'}_${fp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const primaryHeads = simulation.ledgerRows.filter((r) => r.head !== 'CESS');

  return (
    <section className="glass-panel-elevated rounded-xl overflow-hidden print:hidden">
      {/* Header Bar */}
      <div className="px-6 py-4 bg-white/60 border-b border-slate-200/80 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="p-1.5 bg-indigo-600/10 text-indigo-700 rounded-lg">
              <Wallet className="w-4 h-4" aria-hidden="true" />
            </span>
            <h2 className="text-base font-bold text-slate-900 tracking-tight">
              Interactive Electronic Credit Ledger (ECL) Tracker ({fp})
            </h2>
            <span className="px-2 py-0.5 text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
              Rule 88A · Sec 49(5)
            </span>
          </div>
          <p className="text-xs text-slate-600">
            Real-time IGST, CGST, and SGST credit pool tracking, cross-head offset breakdown, opening balance carry-forward, and Rule 88A order optimization.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setWhatIfOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
              whatIfOpen || manualAdditions !== null || manualOutward !== null
                ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{whatIfOpen ? 'Hide Adjustments' : 'Adjust Opening / What-If'}</span>
          </button>
          <button
            type="button"
            onClick={handleResetSimulation}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Reset</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadStatement}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Export ECL JSON</span>
          </button>
        </div>
      </div>

      <div className="p-6 space-y-6">
        {/* Rule 88A IGST Utilization Order Selector & Optimizer Banner */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 p-4 rounded-xl bg-slate-50/80 border border-slate-200/80">
          <div className="space-y-1">
            <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
              <span>Circular 98/17/2019-GST · IGST Cross-Utilization Sequence</span>
            </div>
            <p className="text-[11px] text-slate-600">{simulation.recommendationNote}</p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-white rounded-xl border border-slate-200/80 shrink-0">
            {(['CGST_FIRST', 'SGST_FIRST', 'BALANCED_SPLIT'] as EclIgstOrderStrategy[]).map(
              (strat) => {
                const isSelected = strategy === strat;
                const isRecommended = simulation.recommendedStrategy === strat;
                return (
                  <button
                    key={strat}
                    type="button"
                    onClick={() => setStrategy(strat)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-slate-900 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                    }`}
                  >
                    <span>
                      {strat === 'CGST_FIRST'
                        ? 'CGST First'
                        : strat === 'SGST_FIRST'
                          ? 'SGST First'
                          : '50:50 Split'}
                    </span>
                    {isRecommended && (
                      <span
                        className={`px-1.5 py-0.2 text-[9px] font-mono uppercase rounded ${
                          isSelected
                            ? 'bg-emerald-500/25 text-emerald-200'
                            : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        }`}
                      >
                        Optimal
                      </span>
                    )}
                  </button>
                );
              },
            )}
          </div>
        </div>

        {/* Interactive Inputs Drawer (Opening Balance, Reversals & What-If Modeling) */}
        {whatIfOpen && (
          <div className="p-4 rounded-xl bg-white/80 border border-indigo-200/70 space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Opening Balance */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  1. Opening ECL Balance Brought Forward (₹)
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(['igst', 'cgst', 'sgst', 'cess'] as const).map((h) => (
                    <label key={h} className="block space-y-0.5">
                      <span className="text-[11px] font-mono uppercase text-slate-500">{h}</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={openingInputs[h]}
                        onChange={(e) =>
                          setOpeningInputs((prev) => ({ ...prev, [h]: e.target.value }))
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-indigo-500"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* Current Additions (Table 4C) & Reversals */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    2. Period Additions / ITC (4C) (₹)
                  </span>
                  {manualAdditions !== null && (
                    <button
                      type="button"
                      onClick={() => setManualAdditions(null)}
                      className="text-[11px] text-indigo-700 hover:underline cursor-pointer"
                    >
                      Sync 3B
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(['igst', 'cgst', 'sgst', 'cess'] as const).map((h) => (
                    <label key={h} className="block space-y-0.5">
                      <span className="text-[11px] font-mono uppercase text-slate-500">{h}</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={activeAdditionsStrings[h]}
                        onChange={(e) =>
                          setManualAdditions({
                            ...activeAdditionsStrings,
                            [h]: e.target.value,
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-indigo-500"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* Reversals or Outward Liability Simulation */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    3. ITC Reversals (Rule 42/43) (₹)
                  </span>
                  {manualOutward === null ? (
                    <button
                      type="button"
                      onClick={() => setManualOutward(activeOutwardStrings)}
                      className="text-[11px] text-slate-600 hover:text-slate-900 underline cursor-pointer"
                    >
                      Edit Outward Tax
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setManualOutward(null)}
                      className="text-[11px] text-indigo-700 hover:underline cursor-pointer"
                    >
                      Sync Outward
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(['igst', 'cgst', 'sgst', 'cess'] as const).map((h) => (
                    <label key={h} className="block space-y-0.5">
                      <span className="text-[11px] font-mono uppercase text-slate-500">
                        Rev {h}
                      </span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={manualReversals[h]}
                        onChange={(e) =>
                          setManualReversals((prev) => ({ ...prev, [h]: e.target.value }))
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-indigo-500"
                      />
                    </label>
                  ))}
                </div>
              </div>
            </div>

            {manualOutward !== null && (
              <div className="pt-3 border-t border-slate-200 space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  Simulated Outward Tax Liability (₹)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {(['igst', 'cgst', 'sgst', 'cess'] as const).map((h) => (
                    <label key={h} className="block space-y-0.5">
                      <span className="text-[11px] font-mono uppercase text-slate-500">
                        Outward {h}
                      </span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={manualOutward[h]}
                        onChange={(e) =>
                          setManualOutward((prev) => ({
                            ...(prev ?? activeOutwardStrings),
                            [h]: e.target.value,
                          }))
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-indigo-500"
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Executive ECL KPI Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-xl bg-white/80 border border-slate-200/80 space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Total Available Credit
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900">
              {formatInr(simulation.totals.totalAvailablePaise)}
            </div>
            <div className="text-[11px] font-mono text-slate-500">
              Open {formatInr(simulation.totals.openingPaise)} + Add {formatInr(simulation.totals.additionsPaise)}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white/80 border border-slate-200/80 space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Total ITC Utilized
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-indigo-700">
              {formatInr(simulation.totals.totalItcUtilizedPaise)}
            </div>
            <div className="text-[11px] font-mono text-slate-500">
              Covers {simulation.totals.cashSavingsPercent}% of gross tax
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white/80 border border-slate-200/80 space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Closing ECL Carry-Forward
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-emerald-700">
              {formatInr(simulation.totals.totalClosingBalancePaise)}
            </div>
            <div className="text-[11px] text-slate-500">Available for next period</div>
          </div>

          <div className="p-4 rounded-xl bg-slate-900 text-white space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-300">
              Net Cash Tax Payable
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-white">
              {formatInr(simulation.totals.totalCashPayablePaise)}
            </div>
            <div className="text-[11px] font-mono text-slate-300">
              Includes RCM {formatInr(simulation.totals.totalRcmLiabilityPaise)}
            </div>
          </div>
        </div>

        {/* Real-Time Visual Breakdown Across IGST, CGST, SGST */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {primaryHeads.map((row) => {
            const avail = row.totalAvailablePaise;
            const sameHeadUsed =
              row.head === 'IGST'
                ? row.utilizedForIgstPaise
                : row.head === 'CGST'
                  ? row.utilizedForCgstPaise
                  : row.utilizedForSgstPaise;
            const crossHeadUsed = row.totalUtilizedPaise - sameHeadUsed;

            const samePct = avail > 0 ? Math.round((sameHeadUsed / avail) * 100) : 0;
            const crossPct = avail > 0 ? Math.round((crossHeadUsed / avail) * 100) : 0;
            const closingPct = avail > 0 ? Math.max(0, 100 - samePct - crossPct) : 0;

            return (
              <div
                key={row.head}
                className="p-4 rounded-xl bg-white/90 border border-slate-200/90 space-y-3 shadow-2xs"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 text-xs font-mono font-bold bg-slate-900 text-white rounded">
                      {row.head}
                    </span>
                    <span className="text-xs font-medium text-slate-600">Credit Pool</span>
                  </div>
                  <span className="text-xs font-mono font-semibold text-indigo-700">
                    {row.utilizationPercent}% Used
                  </span>
                </div>

                <div className="flex items-baseline justify-between">
                  <div>
                    <div className="text-[11px] text-slate-500">Available</div>
                    <div className="text-sm font-bold font-mono tabular-nums text-slate-900">
                      {formatInr(row.totalAvailablePaise)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-slate-500">Closing Balance</div>
                    <div className="text-sm font-bold font-mono tabular-nums text-emerald-700">
                      {formatInr(row.closingBalancePaise)}
                    </div>
                  </div>
                </div>

                {/* Stacked Utilization Bar */}
                <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex">
                  {samePct > 0 && (
                    <div
                      style={{ width: `${samePct}%` }}
                      className="bg-indigo-600 h-full"
                      title={`Used for ${row.head}: ${formatInr(sameHeadUsed)}`}
                    />
                  )}
                  {crossPct > 0 && (
                    <div
                      style={{ width: `${crossPct}%` }}
                      className="bg-sky-400 h-full"
                      title={`Cross-head utilization: ${formatInr(crossHeadUsed)}`}
                    />
                  )}
                  {closingPct > 0 && (
                    <div
                      style={{ width: `${closingPct}%` }}
                      className="bg-emerald-300 h-full"
                      title={`Closing balance: ${formatInr(row.closingBalancePaise)}`}
                    />
                  )}
                </div>

                {/* Micro Flow Breakdown */}
                <div className="space-y-1 pt-1 border-t border-slate-100 text-[11px] font-mono tabular-nums">
                  {row.head === 'IGST' ? (
                    <>
                      <div className="flex justify-between text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-indigo-600" />
                          Offset IGST Liab
                        </span>
                        <span>{formatInr(row.utilizedForIgstPaise)}</span>
                      </div>
                      <div className="flex justify-between text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-sky-400" />
                          Offset CGST + SGST
                        </span>
                        <span>{formatInr(row.utilizedForCgstPaise + row.utilizedForSgstPaise)}</span>
                      </div>
                    </>
                  ) : row.head === 'CGST' ? (
                    <>
                      <div className="flex justify-between text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-indigo-600" />
                          Offset CGST Liab
                        </span>
                        <span>{formatInr(row.utilizedForCgstPaise)}</span>
                      </div>
                      <div className="flex justify-between text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-sky-400" />
                          Offset IGST Liab
                        </span>
                        <span>{formatInr(row.utilizedForIgstPaise)}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-indigo-600" />
                          Offset SGST Liab
                        </span>
                        <span>{formatInr(row.utilizedForSgstPaise)}</span>
                      </div>
                      <div className="flex justify-between text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-sky-400" />
                          Offset IGST Liab
                        </span>
                        <span>{formatInr(row.utilizedForIgstPaise)}</span>
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Complete ECL Movement & Cross-Utilization Ledger Table */}
        <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white/95">
          <div className="px-4 py-3 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-900">
              Electronic Credit Ledger Movement &amp; Cross-Utilization Matrix
            </span>
            <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
              <Info className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              CGST ITC cannot offset SGST; SGST ITC cannot offset CGST (Sec 49(5))
            </span>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/50 text-slate-600 font-medium">
                <th className="px-4 py-2.5">Credit Pool</th>
                <th className="px-3 py-2.5 text-right">Opening</th>
                <th className="px-3 py-2.5 text-right">(+) ITC 4C</th>
                <th className="px-3 py-2.5 text-right">(-) Reversals</th>
                <th className="px-3 py-2.5 text-right">Total Avail.</th>
                <th className="px-3 py-2.5 text-right">→ IGST</th>
                <th className="px-3 py-2.5 text-right">→ CGST</th>
                <th className="px-3 py-2.5 text-right">→ SGST</th>
                <th className="px-3 py-2.5 text-right">Total Used</th>
                <th className="px-4 py-2.5 text-right">Closing Bal.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {simulation.ledgerRows.map((row) => (
                <tr key={row.head} className="hover:bg-slate-50/60 text-slate-800">
                  <td className="px-4 py-2.5 font-bold text-slate-900">{row.head}</td>
                  <td className="px-3 py-2.5 text-right text-slate-600">
                    {formatInr(row.openingPaise)}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-800">
                    {formatInr(row.additionsPaise)}
                  </td>
                  <td className="px-3 py-2.5 text-right text-rose-700">
                    {formatInr(row.reversalsPaise)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-900">
                    {formatInr(row.totalAvailablePaise)}
                  </td>
                  <td className="px-3 py-2.5 text-right text-indigo-700">
                    {formatInr(row.utilizedForIgstPaise)}
                  </td>
                  <td className="px-3 py-2.5 text-right text-indigo-700">
                    {row.head === 'SGST' || row.head === 'CESS' ? (
                      <span className="text-slate-300">—</span>
                    ) : (
                      formatInr(row.utilizedForCgstPaise)
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right text-indigo-700">
                    {row.head === 'CGST' || row.head === 'CESS' ? (
                      <span className="text-slate-300">—</span>
                    ) : (
                      formatInr(row.utilizedForSgstPaise)
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-900">
                    {formatInr(row.totalUtilizedPaise)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-bold text-emerald-700">
                    {formatInr(row.closingBalancePaise)}
                  </td>
                </tr>
              ))}
              <tr className="bg-slate-50 font-bold text-slate-900 border-t border-slate-200">
                <td className="px-4 py-2.5">TOTAL</td>
                <td className="px-3 py-2.5 text-right">
                  {formatInr(simulation.totals.openingPaise)}
                </td>
                <td className="px-3 py-2.5 text-right">
                  {formatInr(simulation.totals.additionsPaise)}
                </td>
                <td className="px-3 py-2.5 text-right text-rose-700">
                  {formatInr(simulation.totals.reversalsPaise)}
                </td>
                <td className="px-3 py-2.5 text-right">
                  {formatInr(simulation.totals.totalAvailablePaise)}
                </td>
                <td className="px-3 py-2.5 text-right text-indigo-800" colSpan={3}>
                  <span className="inline-flex items-center gap-1 text-[11px] font-sans font-medium text-slate-600">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    {strategyLabel(simulation.strategy)}
                    <ArrowRight className="w-3 h-3" />
                  </span>
                </td>
                <td className="px-3 py-2.5 text-right text-indigo-800">
                  {formatInr(simulation.totals.totalItcUtilizedPaise)}
                </td>
                <td className="px-4 py-2.5 text-right text-emerald-800">
                  {formatInr(simulation.totals.totalClosingBalancePaise)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
