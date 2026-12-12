import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  CalendarClock,
  CheckCircle2,
  Download,
  RotateCcw,
} from 'lucide-react';
import { formatInr, fromPaise, toPaise } from '../../server/tax_engine/paise.ts';
import {
  computeGstr3bStatutoryDueDate,
  computeSection50InterestAndLateFee,
  defaultTurnoverSlabForAato,
  extractTaxHeadsFromTable6,
  type Gstr3bTurnoverSlab,
  type Section50InterestBasis,
} from '../../server/tax_engine/section50Interest.ts';
import type { GstinProfile, Gstr3bSummaryResult } from '../types/gst.ts';

interface Section50LateFeeCalculatorProps {
  profile: GstinProfile;
  fp: string;
  gstr3bSummary: Gstr3bSummaryResult | null;
  compact?: boolean;
}

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function paiseToRupeeInput(paise: number): string {
  return fromPaise(Math.max(0, Math.round(paise)));
}

function safeRupeeInputToPaise(val: string): number {
  const cleaned = val.replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return 0;
  try {
    return Math.max(0, toPaise(cleaned));
  } catch {
    return 0;
  }
}

export function Section50LateFeeCalculator({
  profile,
  fp,
  gstr3bSummary,
  compact = false,
}: Section50LateFeeCalculatorProps) {
  const statutoryDueInfo = useMemo(() => {
    try {
      return computeGstr3bStatutoryDueDate({
        fp,
        filingScheme: gstr3bSummary?.filingScheme ?? profile.filing_scheme,
        stateCode: profile.state_code || '07',
      });
    } catch {
      return {
        fp,
        dueDate: getTodayIso(),
        filingScheme: profile.filing_scheme,
        stateCode: profile.state_code || '07',
        quarter: 'Q1' as const,
        ruleDescription: 'Monthly GSTR-3B statutory due date: 20th of succeeding month.',
      };
    }
  }, [fp, gstr3bSummary?.filingScheme, profile.filing_scheme, profile.state_code]);

  const ledgerHeads = useMemo(() => {
    if (!gstr3bSummary) {
      return {
        netCashHeadsPaise: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
        grossLiabilityHeadsPaise: { igstPaise: 0, cgstPaise: 0, sgstPaise: 0, cessPaise: 0 },
      };
    }
    return extractTaxHeadsFromTable6(gstr3bSummary.table6);
  }, [gstr3bSummary]);

  const ledgerIsNil = Boolean(
    gstr3bSummary &&
      gstr3bSummary.totals.outwardTaxablePaise === 0 &&
      gstr3bSummary.totals.outwardTaxPaise === 0 &&
      gstr3bSummary.totals.rcmTaxPaise === 0 &&
      gstr3bSummary.totals.eligibleItcPaise === 0,
  );

  const [filingDate, setFilingDate] = useState<string>(getTodayIso);
  const [dueDateOverride, setDueDateOverride] = useState<string>('');
  const [interestBasis, setInterestBasis] = useState<Section50InterestBasis>(
    'NET_CASH_SEC50_PROVISO',
  );
  const [turnoverSlab, setTurnoverSlab] = useState<Gstr3bTurnoverSlab>(() =>
    defaultTurnoverSlabForAato(profile.aato_band),
  );
  const [isNilReturn, setIsNilReturn] = useState<boolean>(ledgerIsNil);

  const [cashIgstInput, setCashIgstInput] = useState<string>(() =>
    paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.igstPaise),
  );
  const [cashCgstInput, setCashCgstInput] = useState<string>(() =>
    paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.cgstPaise),
  );
  const [cashSgstInput, setCashSgstInput] = useState<string>(() =>
    paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.sgstPaise),
  );
  const [cashCessInput, setCashCessInput] = useState<string>(() =>
    paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.cessPaise),
  );
  const [isManualOverride, setIsManualOverride] = useState(false);

  // Sync automatically with ledger computation whenever period or summary updates (unless user manually edited heads)
  useEffect(() => {
    setTurnoverSlab(defaultTurnoverSlabForAato(profile.aato_band));
  }, [profile.aato_band]);

  useEffect(() => {
    if (!isManualOverride) {
      setCashIgstInput(paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.igstPaise));
      setCashCgstInput(paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.cgstPaise));
      setCashSgstInput(paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.sgstPaise));
      setCashCessInput(paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.cessPaise));
      setIsNilReturn(ledgerIsNil);
    }
  }, [ledgerHeads, ledgerIsNil, isManualOverride]);

  // Reset manual override when switching periods
  useEffect(() => {
    setIsManualOverride(false);
    setDueDateOverride('');
  }, [fp, profile.gstin]);

  const handleResetToLedger = () => {
    setIsManualOverride(false);
    setDueDateOverride('');
    setFilingDate(getTodayIso());
    setInterestBasis('NET_CASH_SEC50_PROVISO');
    setTurnoverSlab(defaultTurnoverSlabForAato(profile.aato_band));
    setIsNilReturn(ledgerIsNil);
    setCashIgstInput(paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.igstPaise));
    setCashCgstInput(paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.cgstPaise));
    setCashSgstInput(paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.sgstPaise));
    setCashCessInput(paiseToRupeeInput(ledgerHeads.netCashHeadsPaise.cessPaise));
  };

  const calculation = useMemo(() => {
    const netCashHeadsPaise = {
      igstPaise: safeRupeeInputToPaise(cashIgstInput),
      cgstPaise: safeRupeeInputToPaise(cashCgstInput),
      sgstPaise: safeRupeeInputToPaise(cashSgstInput),
      cessPaise: safeRupeeInputToPaise(cashCessInput),
    };

    const grossLiabilityHeadsPaise = isManualOverride
      ? netCashHeadsPaise
      : ledgerHeads.grossLiabilityHeadsPaise;

    return computeSection50InterestAndLateFee({
      fp,
      filingScheme: gstr3bSummary?.filingScheme ?? profile.filing_scheme,
      stateCode: profile.state_code || '07',
      filingDate: filingDate || getTodayIso(),
      dueDateOverride: dueDateOverride || null,
      interestBasis,
      annualRatePercent: 18,
      netCashHeadsPaise,
      grossLiabilityHeadsPaise,
      isNilReturn,
      turnoverSlab,
    });
  }, [
    fp,
    gstr3bSummary?.filingScheme,
    profile.filing_scheme,
    profile.state_code,
    filingDate,
    dueDateOverride,
    interestBasis,
    cashIgstInput,
    cashCgstInput,
    cashSgstInput,
    cashCessInput,
    isManualOverride,
    ledgerHeads.grossLiabilityHeadsPaise,
    isNilReturn,
    turnoverSlab,
  ]);

  const handleDownloadMemo = () => {
    const memo = {
      title: 'GSTR-3B Section 50 Interest & Section 47 Late Fee Computation Memo',
      gstin: profile.gstin,
      legalName: profile.legal_name,
      generatedAt: new Date().toISOString(),
      ...calculation,
    };
    const blob = new Blob([JSON.stringify(memo, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `GSTR3B_Sec50_Interest_LateFee_${profile.gstin || 'TAXPAYER'}_${fp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className={compact ? 'space-y-4' : 'border-t border-slate-200'}>
      {/* Section Header */}
      <div
        className={`${
          compact
            ? 'p-4 rounded-xl bg-slate-50/80 border border-slate-200/80'
            : 'px-6 py-4 bg-slate-50/70 border-b border-slate-200'
        } flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3`}
      >
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Calculator className="w-4 h-4 text-indigo-600 shrink-0" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-900">
              Section 50 Interest &amp; Section 47 Late Fee Calculator (GSTR-3B · {fp})
            </h3>
            {calculation.isDelayed ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-semibold bg-amber-100 text-amber-900 border border-amber-300 rounded">
                <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                {calculation.delayDays} Day{calculation.delayDays === 1 ? '' : 's'} Delayed
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                Within Due Date
              </span>
            )}
          </div>
          <p className="text-xs text-slate-600">{calculation.dueDateRuleDescription}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleResetToLedger}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Reset to Ledger
          </button>
          <button
            type="button"
            onClick={handleDownloadMemo}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export Memo JSON
          </button>
        </div>
      </div>

      {/* Controls Grid */}
      <div className={compact ? 'space-y-4' : 'p-6 space-y-5'}>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700 flex items-center gap-1">
              <CalendarClock className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              Statutory Due Date
            </span>
            <input
              type="date"
              value={dueDateOverride || statutoryDueInfo.dueDate}
              onChange={(e) => setDueDateOverride(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-indigo-500"
            />
            <span className="text-[11px] text-slate-500 block">
              {dueDateOverride && dueDateOverride !== statutoryDueInfo.dueDate
                ? `Override active (Statutory: ${statutoryDueInfo.dueDate})`
                : `${calculation.filingScheme} schedule · State ${calculation.stateCode}`}
            </span>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Actual / Proposed Filing Date</span>
            <input
              type="date"
              value={filingDate}
              onChange={(e) => setFilingDate(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-indigo-500"
            />
            <span className="text-[11px] text-slate-500 block">
              Delay computed: <span className="font-mono font-semibold">{calculation.delayDays}</span> day(s)
            </span>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Section 50 Interest Basis (18% p.a.)</span>
            <select
              value={interestBasis}
              onChange={(e) => setInterestBasis(e.target.value as Section50InterestBasis)}
              className="w-full px-3 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-indigo-500"
            >
              <option value="NET_CASH_SEC50_PROVISO">
                Sec 50(1) Proviso — Net Cash Payable
              </option>
              <option value="GROSS_LIABILITY_SEC73_74">
                Sec 73/74 Notice — Gross Tax Liability
              </option>
            </select>
            <span className="text-[11px] text-slate-500 block">
              {interestBasis === 'NET_CASH_SEC50_PROVISO'
                ? 'ITC-offset tax is exempt from interest.'
                : 'Applies to full tax payable before ITC.'}
            </span>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Turnover Cap Slab (Notif. 19/2021)</span>
            <select
              value={isNilReturn ? 'NIL_RETURN' : turnoverSlab}
              onChange={(e) => {
                if (e.target.value === 'NIL_RETURN') {
                  setIsNilReturn(true);
                } else {
                  setIsNilReturn(false);
                  setTurnoverSlab(e.target.value as Gstr3bTurnoverSlab);
                }
              }}
              className="w-full px-3 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-indigo-500"
            >
              <option value="NIL_RETURN">Nil Return (₹20/day · Max ₹500)</option>
              <option value="UPTO_1_5_CR">AATO ≤ ₹1.5 Cr (₹50/day · Max ₹2,000)</option>
              <option value="1_5_TO_5_CR">AATO ₹1.5–5 Cr (₹50/day · Max ₹5,000)</option>
              <option value="ABOVE_5_CR">AATO &gt; ₹5 Cr (₹50/day · Max ₹10,000)</option>
            </select>
            <span className="text-[11px] text-slate-500 block">
              Split 50% CGST + 50% SGST under Sec 47.
            </span>
          </label>
        </div>

        {/* Editable Cash Tax Heads (for Ledger or What-If Simulation) */}
        <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-800">
              Net Cash Tax Heads (₹) — {isManualOverride ? 'Custom Simulation Values' : 'Synced from Table 6.1'}
            </span>
            {isManualOverride && (
              <span className="text-[11px] font-mono text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                Manual override active
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'IGST Cash (₹)', value: cashIgstInput, setter: setCashIgstInput },
              { label: 'CGST Cash (₹)', value: cashCgstInput, setter: setCashCgstInput },
              { label: 'SGST Cash (₹)', value: cashSgstInput, setter: setCashSgstInput },
              { label: 'Cess Cash (₹)', value: cashCessInput, setter: setCashCessInput },
            ].map((field) => (
              <label key={field.label} className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">{field.label}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={field.value}
                  onChange={(e) => {
                    setIsManualOverride(true);
                    field.setter(e.target.value);
                  }}
                  disabled={interestBasis === 'GROSS_LIABILITY_SEC73_74' && !isManualOverride}
                  className="w-full px-3 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-indigo-500 disabled:bg-slate-100 disabled:text-slate-500"
                />
              </label>
            ))}
          </div>
        </div>

        {/* Executive Result Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Interest Principal Basis
            </div>
            <div className="text-base font-bold font-mono tabular-nums text-slate-900">
              {formatInr(calculation.totalPrincipalForInterestPaise)}
            </div>
            <div className="text-[11px] text-slate-500">
              {calculation.interestBasis === 'NET_CASH_SEC50_PROVISO'
                ? 'Net Electronic Cash Debit'
                : 'Gross Tax Liability (Sec 73/74)'}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Sec 50 Interest (18% p.a.)
            </div>
            <div
              className={`text-base font-bold font-mono tabular-nums ${
                calculation.totalInterestPaise > 0 ? 'text-amber-800' : 'text-slate-900'
              }`}
            >
              {formatInr(calculation.totalInterestPaise)}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500">
              {calculation.delayDays}d / 365d × 18%
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Sec 47 Late Fee
            </div>
            <div
              className={`text-base font-bold font-mono tabular-nums ${
                calculation.lateFee.totalLateFeePaise > 0 ? 'text-amber-800' : 'text-slate-900'
              }`}
            >
              {formatInr(calculation.lateFee.totalLateFeePaise)}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500">
              CGST {formatInr(calculation.lateFee.cgstLateFeePaise)} + SGST{' '}
              {formatInr(calculation.lateFee.sgstLateFeePaise)}
              {calculation.lateFee.isCapApplied ? ' (Capped)' : ''}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-slate-900 text-white shadow-sm space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-300">
              Total Cash Challan (PMT-06)
            </div>
            <div className="text-base font-bold font-mono tabular-nums text-white">
              {formatInr(calculation.grandTotalChallanPaise)}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-300">
              Tax + {formatInr(calculation.totalAdditionalOutflowPaise)} (Int. &amp; Fee)
            </div>
          </div>
        </div>

        {/* Detailed Head-wise Breakdown Table */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
            <div className="px-4 py-2.5 bg-slate-50/80 border-b border-slate-200 text-xs font-semibold text-slate-900">
              Head-wise Section 50(1) Interest Breakdown (18% p.a.)
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/40 text-slate-500 font-medium">
                  <th className="px-4 py-2">Tax Head</th>
                  <th className="px-3 py-2 text-right">Principal</th>
                  <th className="px-3 py-2 text-right">Delay</th>
                  <th className="px-4 py-2 text-right">Interest Payable</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {calculation.interestByHead.map((row) => (
                  <tr key={row.head} className="hover:bg-slate-50/40">
                    <td className="px-4 py-2 font-mono font-medium text-slate-900">{row.head}</td>
                    <td className="px-3 py-2 font-mono tabular-nums text-right text-slate-700">
                      {formatInr(row.principalPaise)}
                    </td>
                    <td className="px-3 py-2 font-mono tabular-nums text-right text-slate-500">
                      {calculation.delayDays}d
                    </td>
                    <td className="px-4 py-2 font-mono tabular-nums text-right font-semibold text-slate-900">
                      {formatInr(row.interestPaise)}
                    </td>
                  </tr>
                ))}
                <tr className="bg-slate-50 font-bold text-slate-900 border-t border-slate-200">
                  <td className="px-4 py-2 font-mono">TOTAL</td>
                  <td className="px-3 py-2 font-mono tabular-nums text-right">
                    {formatInr(calculation.totalPrincipalForInterestPaise)}
                  </td>
                  <td className="px-3 py-2 font-mono tabular-nums text-right">18% p.a.</td>
                  <td className="px-4 py-2 font-mono tabular-nums text-right text-indigo-900">
                    {formatInr(calculation.totalInterestPaise)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
            <div className="px-4 py-2.5 bg-slate-50/80 border-b border-slate-200 text-xs font-semibold text-slate-900">
              Section 47 Late Fee Breakdown (Notification No. 19/2021-CT)
            </div>
            <div className="p-4 space-y-2.5 text-xs">
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-600">Applicable Daily Rate</span>
                <span className="font-mono font-medium text-slate-900">
                  {formatInr(calculation.lateFee.dailyRateTotalPaise)}/day (
                  {formatInr(calculation.lateFee.dailyCgstPaise)} CGST +{' '}
                  {formatInr(calculation.lateFee.dailySgstPaise)} SGST)
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-600">Uncapped Fee ({calculation.delayDays} days)</span>
                <span className="font-mono tabular-nums text-slate-800">
                  {formatInr(calculation.lateFee.rawUncappedPaise)}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-600">Statutory Maximum Cap</span>
                <span className="font-mono tabular-nums font-medium text-slate-900">
                  {formatInr(calculation.lateFee.capTotalPaise)}
                  {calculation.lateFee.isCapApplied && (
                    <span className="ml-1.5 text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                      Cap Applied
                    </span>
                  )}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-600">CGST + SGST Late Fee Split</span>
                <span className="font-mono tabular-nums text-slate-900">
                  {formatInr(calculation.lateFee.cgstLateFeePaise)} CGST +{' '}
                  {formatInr(calculation.lateFee.sgstLateFeePaise)} SGST
                </span>
              </div>
              <div className="flex justify-between pt-1 font-bold text-slate-900">
                <span>Total Late Fee Payable in Cash</span>
                <span className="font-mono tabular-nums text-indigo-900">
                  {formatInr(calculation.lateFee.totalLateFeePaise)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
