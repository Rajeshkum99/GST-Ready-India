import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { formatInr, fromPaise } from '../../server/tax_engine/paise.ts';
import {
  buildSimulatedTable6ExportJson,
  evaluateGstr3bOffsetSimulation,
  extractOffsetSimulatorInputFromGstr3b,
  generatePresetAllocation,
  parseOffsetRupeePaise,
  RULE_86B_MONTHLY_TURNOVER_LIMIT_PAISE,
  type CustomItcAllocationMatrix,
  type OffsetPresetStrategy,
  type TaxHeadSetPaise,
} from '../../server/tax_engine/gstr3bOffsetSimulator.ts';
import type { GstinProfile, Gstr3bSummaryResult } from '../types/gst.ts';

interface Gstr3bOffsetSimulatorProps {
  profile: GstinProfile;
  fp: string;
  gstr3bSummary: Gstr3bSummaryResult | null;
  onProceedToFile?: () => void;
}

interface HeadInputsText {
  igst: string;
  cgst: string;
  sgst: string;
  cess: string;
}

interface AllocationText {
  igstViaIgst: string;
  igstViaCgst: string;
  igstViaSgst: string;
  cgstViaIgst: string;
  cgstViaCgst: string;
  cgstViaSgst: string;
  sgstViaIgst: string;
  sgstViaCgst: string;
  sgstViaSgst: string;
  cessViaCess: string;
}

const ZERO_TEXT_HEADS: HeadInputsText = {
  igst: '0.00',
  cgst: '0.00',
  sgst: '0.00',
  cess: '0.00',
};

function headsToText(h: TaxHeadSetPaise): HeadInputsText {
  return {
    igst: fromPaise(Math.max(0, h.igstPaise)),
    cgst: fromPaise(Math.max(0, h.cgstPaise)),
    sgst: fromPaise(Math.max(0, h.sgstPaise)),
    cess: fromPaise(Math.max(0, h.cessPaise)),
  };
}

function textToHeads(t: HeadInputsText): TaxHeadSetPaise {
  return {
    igstPaise: parseOffsetRupeePaise(t.igst),
    cgstPaise: parseOffsetRupeePaise(t.cgst),
    sgstPaise: parseOffsetRupeePaise(t.sgst),
    cessPaise: parseOffsetRupeePaise(t.cess),
  };
}

function matrixToText(m: CustomItcAllocationMatrix): AllocationText {
  return {
    igstViaIgst: fromPaise(m.igstPaidViaIgstPaise),
    igstViaCgst: fromPaise(m.igstPaidViaCgstPaise),
    igstViaSgst: fromPaise(m.igstPaidViaSgstPaise),
    cgstViaIgst: fromPaise(m.cgstPaidViaIgstPaise),
    cgstViaCgst: fromPaise(m.cgstPaidViaCgstPaise),
    cgstViaSgst: fromPaise(m.cgstPaidViaSgstPaise ?? 0),
    sgstViaIgst: fromPaise(m.sgstPaidViaIgstPaise),
    sgstViaCgst: fromPaise(m.sgstPaidViaCgstPaise ?? 0),
    sgstViaSgst: fromPaise(m.sgstPaidViaSgstPaise),
    cessViaCess: fromPaise(m.cessPaidViaCessPaise),
  };
}

function textToMatrix(t: AllocationText): CustomItcAllocationMatrix {
  return {
    igstPaidViaIgstPaise: parseOffsetRupeePaise(t.igstViaIgst),
    igstPaidViaCgstPaise: parseOffsetRupeePaise(t.igstViaCgst),
    igstPaidViaSgstPaise: parseOffsetRupeePaise(t.igstViaSgst),
    cgstPaidViaIgstPaise: parseOffsetRupeePaise(t.cgstViaIgst),
    cgstPaidViaCgstPaise: parseOffsetRupeePaise(t.cgstViaCgst),
    cgstPaidViaSgstPaise: parseOffsetRupeePaise(t.cgstViaSgst),
    sgstPaidViaIgstPaise: parseOffsetRupeePaise(t.sgstViaIgst),
    sgstPaidViaCgstPaise: parseOffsetRupeePaise(t.sgstViaCgst),
    sgstPaidViaSgstPaise: parseOffsetRupeePaise(t.sgstViaSgst),
    cessPaidViaCessPaise: parseOffsetRupeePaise(t.cessViaCess),
  };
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

export function Gstr3bOffsetSimulator({
  profile,
  fp,
  gstr3bSummary,
  onProceedToFile,
}: Gstr3bOffsetSimulatorProps) {
  const ledgerDefaults = useMemo(
    () => extractOffsetSimulatorInputFromGstr3b(gstr3bSummary),
    [gstr3bSummary],
  );

  const [strategy, setStrategy] = useState<OffsetPresetStrategy>('RULE_88A_CGST_FIRST');
  const [turnoverText, setTurnoverText] = useState<string>(() =>
    fromPaise(ledgerDefaults.monthlyTaxableTurnoverPaise),
  );
  const [rule86bExempted, setRule86bExempted] = useState(false);

  const [availItcText, setAvailItcText] = useState<HeadInputsText>(() =>
    headsToText(ledgerDefaults.availableItc),
  );
  const [openingCashText, setOpeningCashText] = useState<HeadInputsText>(ZERO_TEXT_HEADS);
  const [outwardText, setOutwardText] = useState<HeadInputsText>(() =>
    headsToText(ledgerDefaults.outwardLiability),
  );
  const [rcmText, setRcmText] = useState<HeadInputsText>(() =>
    headsToText(ledgerDefaults.rcmLiability),
  );
  const [interestText, setInterestText] = useState<HeadInputsText>(ZERO_TEXT_HEADS);
  const [unlockCrossRuleTest, setUnlockCrossRuleTest] = useState(false);

  const [allocationText, setAllocationText] = useState<AllocationText>(() =>
    matrixToText(
      generatePresetAllocation({
        availableItc: ledgerDefaults.availableItc,
        outwardLiability: ledgerDefaults.outwardLiability,
        monthlyTaxableTurnoverPaise: ledgerDefaults.monthlyTaxableTurnoverPaise,
        rule86bExempted: false,
        strategy: 'RULE_88A_CGST_FIRST',
      }),
    ),
  );

  // Re-sync when active GSTIN, period, or ledger summary changes
  useEffect(() => {
    setTurnoverText(fromPaise(ledgerDefaults.monthlyTaxableTurnoverPaise));
    setRule86bExempted(false);
    setAvailItcText(headsToText(ledgerDefaults.availableItc));
    setOpeningCashText(ZERO_TEXT_HEADS);
    setOutwardText(headsToText(ledgerDefaults.outwardLiability));
    setRcmText(headsToText(ledgerDefaults.rcmLiability));
    setInterestText(ZERO_TEXT_HEADS);
    setStrategy('RULE_88A_CGST_FIRST');
    setUnlockCrossRuleTest(false);
    setAllocationText(
      matrixToText(
        generatePresetAllocation({
          availableItc: ledgerDefaults.availableItc,
          outwardLiability: ledgerDefaults.outwardLiability,
          monthlyTaxableTurnoverPaise: ledgerDefaults.monthlyTaxableTurnoverPaise,
          rule86bExempted: false,
          strategy: 'RULE_88A_CGST_FIRST',
        }),
      ),
    );
  }, [ledgerDefaults, profile.gstin, fp]);

  const parsedInput = useMemo(() => {
    return {
      gstin: profile.gstin || '27AAPFU0939F1Z5',
      fp: fp || '042026',
      monthlyTaxableTurnoverPaise: parseOffsetRupeePaise(turnoverText),
      rule86bExempted,
      availableItc: textToHeads(availItcText),
      openingCashLedger: textToHeads(openingCashText),
      outwardLiability: textToHeads(outwardText),
      rcmLiability: textToHeads(rcmText),
      interestAndLateFee: textToHeads(interestText),
      allocation: textToMatrix(allocationText),
    };
  }, [
    profile.gstin,
    fp,
    turnoverText,
    rule86bExempted,
    availItcText,
    openingCashText,
    outwardText,
    rcmText,
    interestText,
    allocationText,
  ]);

  const result = useMemo(
    () => evaluateGstr3bOffsetSimulation(parsedInput),
    [parsedInput],
  );

  const applyPreset = (nextStrategy: Exclude<OffsetPresetStrategy, 'CUSTOM'>) => {
    setStrategy(nextStrategy);
    setUnlockCrossRuleTest(false);
    const nextMatrix = generatePresetAllocation({
      availableItc: parsedInput.availableItc,
      outwardLiability: parsedInput.outwardLiability,
      monthlyTaxableTurnoverPaise: parsedInput.monthlyTaxableTurnoverPaise,
      rule86bExempted: parsedInput.rule86bExempted,
      strategy: nextStrategy,
    });
    setAllocationText(matrixToText(nextMatrix));
  };

  const handleLoadSampleScenario = () => {
    const sampleAvail: TaxHeadSetPaise = {
      igstPaise: 180_000 * 100,
      cgstPaise: 45_000 * 100,
      sgstPaise: 45_000 * 100,
      cessPaise: 0,
    };
    const sampleCash: TaxHeadSetPaise = {
      igstPaise: 10_000 * 100,
      cgstPaise: 15_000 * 100,
      sgstPaise: 15_000 * 100,
      cessPaise: 0,
    };
    const sampleOutward: TaxHeadSetPaise = {
      igstPaise: 75_000 * 100,
      cgstPaise: 110_000 * 100,
      sgstPaise: 110_000 * 100,
      cessPaise: 0,
    };
    const sampleRcm: TaxHeadSetPaise = {
      igstPaise: 0,
      cgstPaise: 9_000 * 100,
      sgstPaise: 9_000 * 100,
      cessPaise: 0,
    };
    const sampleIntr: TaxHeadSetPaise = {
      igstPaise: 0,
      cgstPaise: 750 * 100,
      sgstPaise: 750 * 100,
      cessPaise: 0,
    };
    const sampleTurnover = 5_850_000 * 100; // ₹58.50L (triggers Rule 86B > ₹50L!)

    setTurnoverText(fromPaise(sampleTurnover));
    setRule86bExempted(false);
    setAvailItcText(headsToText(sampleAvail));
    setOpeningCashText(headsToText(sampleCash));
    setOutwardText(headsToText(sampleOutward));
    setRcmText(headsToText(sampleRcm));
    setInterestText(headsToText(sampleIntr));
    setStrategy('RULE_88A_BALANCED');
    setUnlockCrossRuleTest(false);
    setAllocationText(
      matrixToText(
        generatePresetAllocation({
          availableItc: sampleAvail,
          outwardLiability: sampleOutward,
          monthlyTaxableTurnoverPaise: sampleTurnover,
          rule86bExempted: false,
          strategy: 'RULE_88A_BALANCED',
        }),
      ),
    );
  };

  const handleResetToLedger = () => {
    setTurnoverText(fromPaise(ledgerDefaults.monthlyTaxableTurnoverPaise));
    setRule86bExempted(false);
    setAvailItcText(headsToText(ledgerDefaults.availableItc));
    setOpeningCashText(ZERO_TEXT_HEADS);
    setOutwardText(headsToText(ledgerDefaults.outwardLiability));
    setRcmText(headsToText(ledgerDefaults.rcmLiability));
    setInterestText(ZERO_TEXT_HEADS);
    setStrategy('RULE_88A_CGST_FIRST');
    setUnlockCrossRuleTest(false);
    setAllocationText(
      matrixToText(
        generatePresetAllocation({
          availableItc: ledgerDefaults.availableItc,
          outwardLiability: ledgerDefaults.outwardLiability,
          monthlyTaxableTurnoverPaise: ledgerDefaults.monthlyTaxableTurnoverPaise,
          rule86bExempted: false,
          strategy: 'RULE_88A_CGST_FIRST',
        }),
      ),
    );
  };

  const handleTestSec49aBreach = () => {
    setStrategy('CUSTOM');
    const halfIgst = Math.floor(parsedInput.availableItc.igstPaise / 2);
    const cgstUse = Math.min(parsedInput.availableItc.cgstPaise, parsedInput.outwardLiability.cgstPaise);
    const sgstUse = Math.min(parsedInput.availableItc.sgstPaise, parsedInput.outwardLiability.sgstPaise);
    setAllocationText((prev) => ({
      ...prev,
      igstViaIgst: fromPaise(Math.min(halfIgst, parsedInput.outwardLiability.igstPaise)),
      cgstViaIgst: '0.00',
      sgstViaIgst: '0.00',
      cgstViaCgst: fromPaise(cgstUse > 0 ? cgstUse : 1000 * 100),
      sgstViaSgst: fromPaise(sgstUse > 0 ? sgstUse : 1000 * 100),
    }));
  };

  const updateAllocationCell = (key: keyof AllocationText, val: string) => {
    setStrategy('CUSTOM');
    setAllocationText((prev) => ({ ...prev, [key]: val }));
  };

  const updateHeadField = (
    setter: React.Dispatch<React.SetStateAction<HeadInputsText>>,
    field: keyof HeadInputsText,
    val: string,
  ) => {
    setter((prev) => ({ ...prev, [field]: val }));
  };

  const igstRow = result.rows.find((r) => r.head === 'IGST')!;
  const cgstRow = result.rows.find((r) => r.head === 'CGST')!;
  const sgstRow = result.rows.find((r) => r.head === 'SGST')!;
  const cessRow = result.rows.find((r) => r.head === 'CESS')!;
  const totalRow = result.rows.find((r) => r.head === 'TOTAL')!;

  return (
    <div className="space-y-6">
      {/* Header & Strategy Presets */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-5 h-5 text-indigo-600 shrink-0" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-slate-900 tracking-tight">
              GSTR-3B Table 6.1 Tax Liability Offset Simulator
            </h2>
          </div>
          <p className="text-xs text-slate-600">
            Test Section 49A IGST exhaustion, Rule 88A cross-head ITC ordering, Rule 86B (1% cash floor), and PMT-06 challan cash exposure for{' '}
            <span className="font-mono text-slate-900">{parsedInput.gstin}</span> ·{' '}
            <span className="font-mono text-slate-900">{parsedInput.fp}</span> before final filing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {result.totals.totalLiabilityPaise === 0 && (
            <button
              type="button"
              onClick={handleLoadSampleScenario}
              className="px-3 py-2 text-xs font-medium text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 whitespace-nowrap cursor-pointer"
            >
              Load Sample ₹58.5L Offset Scenario
            </button>
          )}
          <button
            type="button"
            onClick={handleResetToLedger}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Sync from Ledger
          </button>
          <button
            type="button"
            onClick={() => {
              const payload = buildSimulatedTable6ExportJson(parsedInput, result);
              triggerJsonDownload(
                `GSTR3B_OFFSET_SIM_${parsedInput.gstin}_${parsedInput.fp}.json`,
                payload,
              );
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export Offset JSON
          </button>
          {onProceedToFile && (
            <button
              type="button"
              disabled={!gstr3bSummary || !result.validForFiling}
              onClick={onProceedToFile}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              Proceed to File GSTR-3B
            </button>
          )}
        </div>
      </div>

      {/* Strategy Bar */}
      <div className="glass-panel rounded-xl border border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['RULE_88A_CGST_FIRST', 'Rule 88A: IGST → CGST First'],
              ['RULE_88A_SGST_FIRST', 'Rule 88A: IGST → SGST First'],
              ['RULE_88A_BALANCED', 'Rule 88A: 50:50 Balanced'],
              ['RULE_86B_99_PCT_CAP', 'Rule 86B: 99% ITC Cap'],
              ['CASH_ONLY_TEST', '100% Cash Stress Test'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => applyPreset(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap cursor-pointer transition-colors ${
                strategy === key
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {label}
            </button>
          ))}
          {strategy === 'CUSTOM' && (
            <span className="px-2.5 py-1 text-xs font-mono text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-md">
              Custom Manual Matrix
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleTestSec49aBreach}
            className="px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md hover:bg-amber-100 whitespace-nowrap cursor-pointer"
          >
            Test Sec 49A Error
          </button>
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={unlockCrossRuleTest}
              onChange={(e) => setUnlockCrossRuleTest(e.target.checked)}
            />
            <span className="whitespace-nowrap">Unlock forbidden CGST↔SGST cells</span>
          </label>
        </div>
      </div>

      {/* 5-Column KPI Summary Strip */}
      <div className="glass-panel rounded-xl border border-slate-200 grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 overflow-hidden">
        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Total Liability (Tax + RCM + Int)</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
            {formatInr(result.totals.totalLiabilityPaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {result.totals.effectiveItcCoveragePct}% offset via ITC
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">ITC Utilized (Table 6.1)</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-emerald-700 mt-1">
            {formatInr(result.totals.totalItcUsedPaise)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
            of {formatInr(result.totals.totalItcAvailablePaise)} available
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Total Cash Discharge Required</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
            {formatInr(result.totals.totalCashPayablePaise)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
            Existing cash used: {formatInr(result.totals.totalExistingCashUsedPaise)}
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Net PMT-06 Challan Payable</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-indigo-900 mt-1">
            {formatInr(result.totals.totalChallanPmt06Paise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Fresh cash deposit needed
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Pre-Filing Gate &amp; Closing ITC</div>
          <div
            className={`text-sm font-semibold mt-1 inline-flex items-center gap-1.5 ${
              result.validForFiling ? 'text-emerald-700' : 'text-red-700'
            }`}
          >
            {result.validForFiling ? (
              <>
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                Statutory Valid
              </>
            ) : (
              <>
                <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                {result.issues.length} Rule Violation(s)
              </>
            )}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
            Carry-forward ITC: {formatInr(result.totals.totalClosingItcPaise)}
          </div>
        </div>
      </div>

      {/* Statutory Validation Diagnostics */}
      {result.issues.length > 0 ? (
        <div className="rounded-xl border border-red-200 bg-red-50/80 divide-y divide-red-200">
          {result.issues.map((issue, idx) => (
            <div key={idx} className="px-4 py-3 text-xs flex items-start justify-between gap-4">
              <div className="flex items-start gap-2 text-red-900">
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{issue.message}</span>
              </div>
              <span className="font-mono text-[11px] text-red-800 shrink-0">{issue.code}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
            <span>
              Allocation passes Section 49A IGST exhaustion, Rule 88A cross-head limits, and Rule 86B 1% mandatory cash check.
            </span>
          </div>
          <span className="font-mono text-[11px] text-emerald-800 shrink-0">
            {result.rule86bStatus.applicable
              ? `Rule 86B Active (Max 99% ITC: ${formatInr(result.rule86bStatus.maxAllowedItcPaise)})`
              : `Rule 86B Not Applicable (Turnover ≤ ₹${(RULE_86B_MONTHLY_TURNOVER_LIMIT_PAISE / 100).toLocaleString('en-IN')})`}
          </span>
        </div>
      )}

      {/* Editable Pre-Filing Ledger Inputs (Liability, Available Credit, Cash Ledger, Rule 86B) */}
      <div className="glass-panel rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="text-xs font-semibold text-slate-800">
            Step 1 — Configure Liabilities, Credit Pool &amp; Rule 86B Turnover Parameters (₹)
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-2 text-slate-700">
              <span>Monthly Taxable Turnover (₹)</span>
              <input
                type="text"
                value={turnoverText}
                onChange={(e) => setTurnoverText(e.target.value)}
                className="w-36 px-2.5 py-1 font-mono tabular-nums bg-white border border-slate-200 rounded text-right text-slate-900"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={rule86bExempted}
                onChange={(e) => setRule86bExempted(e.target.checked)}
              />
              <span className="whitespace-nowrap">Rule 86B Exempted (Income Tax &gt; ₹1L / Export Refund)</span>
            </label>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="px-5 py-2.5">Ledger Parameter</th>
                <th className="px-4 py-2.5 text-right">IGST (₹)</th>
                <th className="px-4 py-2.5 text-right">CGST (₹)</th>
                <th className="px-4 py-2.5 text-right">SGST (₹)</th>
                <th className="px-5 py-2.5 text-right">Cess (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {(
                [
                  ['Outward Tax Liability (Table 3.1a/b)', outwardText, setOutwardText],
                  ['Inward RCM Liability — Cash Only (3.1d)', rcmText, setRcmText],
                  ['Interest (Sec 50) & Late Fee — Cash Only', interestText, setInterestText],
                  ['Available Credit Ledger (Opening + 4C)', availItcText, setAvailItcText],
                  ['Existing Electronic Cash Ledger Balance', openingCashText, setOpeningCashText],
                ] as const
              ).map(([label, state, setter]) => (
                <tr key={label} className="hover:bg-slate-50/50">
                  <td className="px-5 py-2 font-medium text-slate-800 whitespace-nowrap">{label}</td>
                  {(['igst', 'cgst', 'sgst', 'cess'] as const).map((head) => (
                    <td key={head} className="px-4 py-1.5 text-right">
                      <input
                        type="text"
                        aria-label={`${label} ${head.toUpperCase()}`}
                        value={state[head]}
                        onChange={(e) => updateHeadField(setter, head, e.target.value)}
                        className="w-28 px-2 py-1 text-xs font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-indigo-500"
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Step 2 — Interactive Table 6.1 Cash vs. Credit Offset Matrix */}
      <div className="glass-panel rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="text-xs font-semibold text-slate-800">
            Step 2 — Interactive GSTR-3B Table 6.1 Offset Matrix (Edit ITC Cells to Test Custom Scenarios)
          </div>
          <div className="text-xs font-mono text-slate-500">
            Cash Discharge = Remaining Outward + RCM + Interest/Late Fee
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="px-5 py-2.5">Tax Head</th>
                <th className="px-3 py-2.5 text-right">Outward Tax</th>
                <th className="px-3 py-2.5 text-right">Via IGST ITC</th>
                <th className="px-3 py-2.5 text-right">Via CGST ITC</th>
                <th className="px-3 py-2.5 text-right">Via SGST ITC</th>
                <th className="px-3 py-2.5 text-right">Via Cess ITC</th>
                <th className="px-3 py-2.5 text-right">RCM + Int (Cash)</th>
                <th className="px-3 py-2.5 text-right">Total Cash Due</th>
                <th className="px-3 py-2.5 text-right">PMT-06 Challan</th>
                <th className="px-5 py-2.5 text-right">Closing ITC</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {/* IGST Row */}
              <tr className="hover:bg-slate-50/50">
                <td className="px-5 py-2.5 font-mono font-semibold text-slate-900">IGST</td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-800">
                  {formatInr(igstRow.outwardTaxPaise)}
                </td>
                <td className="px-3 py-2 text-right">
                  <input
                    type="text"
                    aria-label="IGST paid via IGST ITC"
                    value={allocationText.igstViaIgst}
                    onChange={(e) => updateAllocationCell('igstViaIgst', e.target.value)}
                    className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900"
                  />
                </td>
                <td className="px-3 py-2 text-right">
                  <input
                    type="text"
                    aria-label="IGST paid via CGST ITC"
                    value={allocationText.igstViaCgst}
                    onChange={(e) => updateAllocationCell('igstViaCgst', e.target.value)}
                    className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900"
                  />
                </td>
                <td className="px-3 py-2 text-right">
                  <input
                    type="text"
                    aria-label="IGST paid via SGST ITC"
                    value={allocationText.igstViaSgst}
                    onChange={(e) => updateAllocationCell('igstViaSgst', e.target.value)}
                    className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900"
                  />
                </td>
                <td className="px-3 py-2.5 text-right font-mono text-slate-400">—</td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-600">
                  {formatInr(igstRow.rcmTaxPaise + igstRow.interestLateFeePaise)}
                </td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right font-medium text-slate-900">
                  {formatInr(igstRow.paidInCashTotalPaise)}
                </td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right font-semibold text-indigo-800">
                  {formatInr(igstRow.additionalChallanPmt06Paise)}
                </td>
                <td className="px-5 py-2.5 font-mono tabular-nums text-right text-slate-600">
                  {formatInr(igstRow.closingItcBalancePaise)}
                </td>
              </tr>

              {/* CGST Row */}
              <tr className="hover:bg-slate-50/50">
                <td className="px-5 py-2.5 font-mono font-semibold text-slate-900">CGST</td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-800">
                  {formatInr(cgstRow.outwardTaxPaise)}
                </td>
                <td className="px-3 py-2 text-right">
                  <input
                    type="text"
                    aria-label="CGST paid via IGST ITC"
                    value={allocationText.cgstViaIgst}
                    onChange={(e) => updateAllocationCell('cgstViaIgst', e.target.value)}
                    className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900"
                  />
                </td>
                <td className="px-3 py-2 text-right">
                  <input
                    type="text"
                    aria-label="CGST paid via CGST ITC"
                    value={allocationText.cgstViaCgst}
                    onChange={(e) => updateAllocationCell('cgstViaCgst', e.target.value)}
                    className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900"
                  />
                </td>
                <td className="px-3 py-2 text-right">
                  {unlockCrossRuleTest ? (
                    <input
                      type="text"
                      aria-label="CGST paid via SGST ITC"
                      value={allocationText.cgstViaSgst}
                      onChange={(e) => updateAllocationCell('cgstViaSgst', e.target.value)}
                      className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-red-50 border border-red-300 rounded text-red-900"
                    />
                  ) : (
                    <span className="font-mono text-[11px] text-slate-400 whitespace-nowrap">
                      Blocked (49(5))
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right font-mono text-slate-400">—</td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-600">
                  {formatInr(cgstRow.rcmTaxPaise + cgstRow.interestLateFeePaise)}
                </td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right font-medium text-slate-900">
                  {formatInr(cgstRow.paidInCashTotalPaise)}
                </td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right font-semibold text-indigo-800">
                  {formatInr(cgstRow.additionalChallanPmt06Paise)}
                </td>
                <td className="px-5 py-2.5 font-mono tabular-nums text-right text-slate-600">
                  {formatInr(cgstRow.closingItcBalancePaise)}
                </td>
              </tr>

              {/* SGST Row */}
              <tr className="hover:bg-slate-50/50">
                <td className="px-5 py-2.5 font-mono font-semibold text-slate-900">SGST</td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-800">
                  {formatInr(sgstRow.outwardTaxPaise)}
                </td>
                <td className="px-3 py-2 text-right">
                  <input
                    type="text"
                    aria-label="SGST paid via IGST ITC"
                    value={allocationText.sgstViaIgst}
                    onChange={(e) => updateAllocationCell('sgstViaIgst', e.target.value)}
                    className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900"
                  />
                </td>
                <td className="px-3 py-2 text-right">
                  {unlockCrossRuleTest ? (
                    <input
                      type="text"
                      aria-label="SGST paid via CGST ITC"
                      value={allocationText.sgstViaCgst}
                      onChange={(e) => updateAllocationCell('sgstViaCgst', e.target.value)}
                      className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-red-50 border border-red-300 rounded text-red-900"
                    />
                  ) : (
                    <span className="font-mono text-[11px] text-slate-400 whitespace-nowrap">
                      Blocked (49(5))
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 text-right">
                  <input
                    type="text"
                    aria-label="SGST paid via SGST ITC"
                    value={allocationText.sgstViaSgst}
                    onChange={(e) => updateAllocationCell('sgstViaSgst', e.target.value)}
                    className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900"
                  />
                </td>
                <td className="px-3 py-2.5 text-right font-mono text-slate-400">—</td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-600">
                  {formatInr(sgstRow.rcmTaxPaise + sgstRow.interestLateFeePaise)}
                </td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right font-medium text-slate-900">
                  {formatInr(sgstRow.paidInCashTotalPaise)}
                </td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right font-semibold text-indigo-800">
                  {formatInr(sgstRow.additionalChallanPmt06Paise)}
                </td>
                <td className="px-5 py-2.5 font-mono tabular-nums text-right text-slate-600">
                  {formatInr(sgstRow.closingItcBalancePaise)}
                </td>
              </tr>

              {/* CESS Row */}
              <tr className="hover:bg-slate-50/50">
                <td className="px-5 py-2.5 font-mono font-semibold text-slate-900">CESS</td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-800">
                  {formatInr(cessRow.outwardTaxPaise)}
                </td>
                <td className="px-3 py-2.5 text-right font-mono text-slate-400">—</td>
                <td className="px-3 py-2.5 text-right font-mono text-slate-400">—</td>
                <td className="px-3 py-2.5 text-right font-mono text-slate-400">—</td>
                <td className="px-3 py-2 text-right">
                  <input
                    type="text"
                    aria-label="Cess paid via Cess ITC"
                    value={allocationText.cessViaCess}
                    onChange={(e) => updateAllocationCell('cessViaCess', e.target.value)}
                    className="w-24 px-2 py-1 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900"
                  />
                </td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-600">
                  {formatInr(cessRow.rcmTaxPaise + cessRow.interestLateFeePaise)}
                </td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right font-medium text-slate-900">
                  {formatInr(cessRow.paidInCashTotalPaise)}
                </td>
                <td className="px-3 py-2.5 font-mono tabular-nums text-right font-semibold text-indigo-800">
                  {formatInr(cessRow.additionalChallanPmt06Paise)}
                </td>
                <td className="px-5 py-2.5 font-mono tabular-nums text-right text-slate-600">
                  {formatInr(cessRow.closingItcBalancePaise)}
                </td>
              </tr>

              {/* TOTAL Row */}
              <tr className="bg-slate-50/90 font-semibold text-slate-900">
                <td className="px-5 py-3 font-mono">TOTAL</td>
                <td className="px-3 py-3 font-mono tabular-nums text-right">
                  {formatInr(totalRow.outwardTaxPaise)}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-right text-emerald-800">
                  {formatInr(totalRow.paidViaIgstItcPaise)}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-right text-emerald-800">
                  {formatInr(totalRow.paidViaCgstItcPaise)}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-right text-emerald-800">
                  {formatInr(totalRow.paidViaSgstItcPaise)}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-right text-emerald-800">
                  {formatInr(totalRow.paidViaCessItcPaise)}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-right">
                  {formatInr(totalRow.rcmTaxPaise + totalRow.interestLateFeePaise)}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-right">
                  {formatInr(totalRow.paidInCashTotalPaise)}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-right text-indigo-900">
                  {formatInr(totalRow.additionalChallanPmt06Paise)}
                </td>
                <td className="px-5 py-3 font-mono tabular-nums text-right text-slate-700">
                  {formatInr(totalRow.closingItcBalancePaise)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
