import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileCheck2,
  PackageMinus,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { formatInr, fromPaise } from '../../server/tax_engine/paise.ts';
import { computeGstinCheckDigit } from '../../server/tax_engine/validators.ts';
import {
  buildGstr10OfflineJson,
  evaluateGstr10FinalReturn,
  parseGstr10RupeesPaise,
  type Gstr10CancellationDetails,
  type Gstr10CancellationReason,
  type Gstr10CreditBalancePaise,
  type Gstr10StockCategory,
  type Gstr10StockItem,
  type Gstr10TableSection,
} from '../../server/tax_engine/gstr10FinalReturn.ts';
import type { GstinProfile } from '../types/gst.ts';

interface Gstr10FinalReturnViewProps {
  profile: GstinProfile;
  isSignedIn: boolean;
}

interface EclBalanceText {
  igst: string;
  cgst: string;
  sgst: string;
  cess: string;
}

interface PersistedGstr10Workspace {
  details: Gstr10CancellationDetails;
  stockItems: Gstr10StockItem[];
  closingEclText: EclBalanceText;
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

function makeValidGstin(prefix14: string): string {
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

function sectionBadge(sec: Gstr10TableSection): string {
  switch (sec) {
    case '8A_INPUTS_WITH_INV':
      return '8A · Inputs (w/ Inv)';
    case '8B_CAPITAL_GOODS':
      return '8B · Capital Goods';
    case '8C_WITHOUT_INV':
      return '8C · No Invoice (CA)';
  }
}

function ruleLabel(rule: 'ITC_HIGHER' | 'MARKET_VAL_HIGHER' | 'NO_INV_MARKET_PRICE'): string {
  switch (rule) {
    case 'ITC_HIGHER':
      return 'ITC Basis Higher (Sec 29(5))';
    case 'MARKET_VAL_HIGHER':
      return 'Market Value Tax Higher';
    case 'NO_INV_MARKET_PRICE':
      return 'Market Price (CA Cert.)';
  }
}

export function Gstr10FinalReturnView({
  profile,
  isSignedIn,
}: Gstr10FinalReturnViewProps) {
  const activeGstin = profile.gstin || makeValidGstin('27AAPFU0939F1Z');
  const storageKey = `gst_gstr10_workspace_${activeGstin}`;

  const defaultWorkspace = (): PersistedGstr10Workspace => ({
    details: {
      gstin: activeGstin,
      legalName: profile.legal_name || 'Registered Taxpayer',
      effectiveCancellationDateIso: '2026-06-30',
      cancellationOrderDateIso: '2026-07-15',
      cancellationOrderNo: '',
      reason: 'VOLUNTARY_SURRENDER',
      proposedFilingDateIso: new Date().toISOString().slice(0, 10),
      addressForCorrespondence: '',
      caName: '',
      caMembershipNo: '',
      caCertificateDateIso: '',
      caUdin: '',
    },
    stockItems: [],
    closingEclText: {
      igst: '0.00',
      cgst: '0.00',
      sgst: '0.00',
      cess: '0.00',
    },
  });

  const [workspace, setWorkspace] = useState<PersistedGstr10Workspace>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedGstr10Workspace>;
        const base = defaultWorkspace();
        return {
          details: { ...base.details, ...(parsed.details ?? {}), gstin: activeGstin },
          stockItems: Array.isArray(parsed.stockItems) ? parsed.stockItems : [],
          closingEclText: { ...base.closingEclText, ...(parsed.closingEclText ?? {}) },
        };
      }
    } catch {
      // ignore storage errors
    }
    return defaultWorkspace();
  });

  const [sectionFilter, setSectionFilter] = useState<'ALL' | Gstr10TableSection>('ALL');
  const [ledgerCandidates, setLedgerCandidates] = useState<Gstr10StockItem[]>([]);
  const [showLedgerImport, setShowLedgerImport] = useState(false);
  const [loadingLedger, setLoadingLedger] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Add Stock Item Modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newSection, setNewSection] = useState<Gstr10TableSection>('8A_INPUTS_WITH_INV');
  const [newCategory, setNewCategory] = useState<Gstr10StockCategory>('INPUTS_RAW_MATERIAL');
  const [newDesc, setNewDesc] = useState('');
  const [newHsn, setNewHsn] = useState('84831099');
  const [newUqc, setNewUqc] = useState('NOS');
  const [newQty, setNewQty] = useState('10');
  const [newInvNo, setNewInvNo] = useState('');
  const [newInvDate, setNewInvDate] = useState('2026-04-15');
  const [newSupplierGstin, setNewSupplierGstin] = useState('');
  const [newRatePct, setNewRatePct] = useState('18');
  const [newIsInterState, setNewIsInterState] = useState(false);
  const [newOrigTaxable, setNewOrigTaxable] = useState('100000.00');
  const [newOrigItcTotal, setNewOrigItcTotal] = useState('18000.00');
  const [newMarketVal, setNewMarketVal] = useState('110000.00');

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedGstr10Workspace>;
        const base = defaultWorkspace();
        setWorkspace({
          details: { ...base.details, ...(parsed.details ?? {}), gstin: activeGstin },
          stockItems: Array.isArray(parsed.stockItems) ? parsed.stockItems : [],
          closingEclText: { ...base.closingEclText, ...(parsed.closingEclText ?? {}) },
        });
      } else {
        setWorkspace(defaultWorkspace());
      }
    } catch {
      setWorkspace(defaultWorkspace());
    }
  }, [storageKey]);

  const updateWorkspace = (updater: (prev: PersistedGstr10Workspace) => PersistedGstr10Workspace) => {
    setWorkspace((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const loadInwardCandidates = async () => {
    if (!isSignedIn || !profile.gstin) {
      setLedgerCandidates([]);
      return;
    }
    setLoadingLedger(true);
    try {
      const qs = new URLSearchParams({ gstin: profile.gstin });
      const res = await authFetch(`/api/period/gstr10-context?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load approved inward invoices.');
      }
      setLedgerCandidates(
        Array.isArray(data.inwardPurchaseCandidates)
          ? (data.inwardPurchaseCandidates as Gstr10StockItem[])
          : [],
      );
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load inward purchase ledger.',
      });
    } finally {
      setLoadingLedger(false);
    }
  };

  useEffect(() => {
    void loadInwardCandidates();
  }, [isSignedIn, profile.gstin]);

  const closingEclPaise: Gstr10CreditBalancePaise = useMemo(() => {
    return {
      igstPaise: parseGstr10RupeesPaise(workspace.closingEclText.igst),
      cgstPaise: parseGstr10RupeesPaise(workspace.closingEclText.cgst),
      sgstPaise: parseGstr10RupeesPaise(workspace.closingEclText.sgst),
      cessPaise: parseGstr10RupeesPaise(workspace.closingEclText.cess),
    };
  }, [workspace.closingEclText]);

  const summary = useMemo(() => {
    return evaluateGstr10FinalReturn({
      details: workspace.details,
      stockItems: workspace.stockItems,
      closingEclBalance: closingEclPaise,
    });
  }, [workspace.details, workspace.stockItems, closingEclPaise]);

  const visibleRows = useMemo(() => {
    if (sectionFilter === 'ALL') return summary.rows;
    return summary.rows.filter((r) => r.item.section === sectionFilter);
  }, [summary.rows, sectionFilter]);

  const updateDetail = <K extends keyof Gstr10CancellationDetails>(
    field: K,
    val: Gstr10CancellationDetails[K],
  ) => {
    updateWorkspace((prev) => ({
      ...prev,
      details: { ...prev.details, [field]: val },
    }));
  };

  const handleLoadSampleScenario = () => {
    const supplier1 = makeValidGstin(`${profile.state_code || '27'}AABCS1429B1Z`);
    const supplier2 = makeValidGstin('29AAACW3775E1Z');

    const sampleItems: Gstr10StockItem[] = [
      {
        id: `sample_8a_1_${Date.now()}`,
        section: '8A_INPUTS_WITH_INV',
        category: 'FINISHED_GOODS',
        description: 'Precision Alloy Housings (Closing Finished Goods)',
        hsn: '84834000',
        uqc: 'NOS',
        qty: 240,
        supplierGstin: supplier1,
        invoiceNo: 'INV/26/0881',
        invoiceDateIso: '2026-05-14',
        taxRatePct: 18,
        isInterState: false,
        originalTaxablePaise: 150_000 * 100,
        originalIgstPaise: 0,
        originalCgstPaise: 13_500 * 100,
        originalSgstPaise: 13_500 * 100,
        originalCessPaise: 0,
        marketValuePaise: 180_000 * 100, // Market tax ₹32,400 > ITC ₹27,000
      },
      {
        id: `sample_8b_1_${Date.now()}`,
        section: '8B_CAPITAL_GOODS',
        category: 'CAPITAL_GOODS',
        description: 'Automated CNC Lathe Machine (Rule 44 60-Month Pro-Rata)',
        hsn: '84581100',
        uqc: 'NOS',
        qty: 1,
        supplierGstin: supplier2,
        invoiceNo: 'CAP/24/0042',
        invoiceDateIso: '2024-06-01',
        taxRatePct: 18,
        isInterState: true,
        originalTaxablePaise: 600_000 * 100,
        originalIgstPaise: 108_000 * 100, // 36/60 months remaining = ₹64,800 ITC basis
        originalCgstPaise: 0,
        originalSgstPaise: 0,
        originalCessPaise: 0,
        marketValuePaise: 300_000 * 100, // Market tax ₹54,000 < ₹64,800 ITC basis
      },
      {
        id: `sample_8c_1_${Date.now()}`,
        section: '8C_WITHOUT_INV',
        category: 'INPUTS_RAW_MATERIAL',
        description: 'Loose Industrial Fasteners & Consumables (No Tax Invoice)',
        hsn: '73181500',
        uqc: 'KGS',
        qty: 350,
        taxRatePct: 18,
        isInterState: false,
        originalTaxablePaise: 0,
        originalIgstPaise: 0,
        originalCgstPaise: 0,
        originalSgstPaise: 0,
        originalCessPaise: 0,
        marketValuePaise: 45_000 * 100, // 18% = ₹8,100
      },
    ];

    updateWorkspace(() => ({
      details: {
        gstin: activeGstin,
        legalName: profile.legal_name || 'Apex Precision Components Pvt Ltd',
        effectiveCancellationDateIso: '2026-06-30',
        cancellationOrderDateIso: '2026-07-15',
        cancellationOrderNo: `ZA${activeGstin.slice(0, 2)}0726009812A`,
        reason: 'VOLUNTARY_SURRENDER',
        proposedFilingDateIso: '2026-10-10',
        addressForCorrespondence: 'Plot 14, MIDC Industrial Estate, Chakan, Pune 410501',
        caName: 'CA Vikram Gokhale',
        caMembershipNo: '148920',
        caCertificateDateIso: '2026-07-20',
        caUdin: '26148920AAAAAB1234',
      },
      stockItems: sampleItems,
      closingEclText: {
        igst: '70000.00',
        cgst: '12000.00',
        sgst: '12000.00',
        cess: '0.00',
      },
    }));
    setFeedback({
      type: 'ok',
      text: 'Loaded sample GSTR-10 surrender scenario with 8A finished goods, 8B capital goods (60-month Rule 44), and 8C CA-certified stock.',
    });
  };

  const handleAddStockItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDesc.trim() || !newHsn.trim()) {
      setFeedback({ type: 'err', text: 'Item description and HSN code are required.' });
      return;
    }

    const totalItc = newSection === '8C_WITHOUT_INV' ? 0 : parseGstr10RupeesPaise(newOrigItcTotal);
    const cgstHalf = newIsInterState ? 0 : Math.floor(totalItc / 2);
    const sgstHalf = newIsInterState ? 0 : totalItc - cgstHalf;

    const item: Gstr10StockItem = {
      id: `stk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      section: newSection,
      category: newSection === '8B_CAPITAL_GOODS' ? 'CAPITAL_GOODS' : newCategory,
      description: newDesc.trim(),
      hsn: newHsn.trim(),
      uqc: newUqc.trim().toUpperCase() || 'NOS',
      qty: Math.max(0.01, Number(newQty) || 1),
      supplierGstin: newSupplierGstin.trim().toUpperCase() || null,
      invoiceNo: newSection === '8C_WITHOUT_INV' ? undefined : newInvNo.trim() || undefined,
      invoiceDateIso: newSection === '8C_WITHOUT_INV' ? undefined : newInvDate.trim() || undefined,
      taxRatePct: Math.max(0, Number(newRatePct) || 18),
      isInterState: newIsInterState,
      originalTaxablePaise: newSection === '8C_WITHOUT_INV' ? 0 : parseGstr10RupeesPaise(newOrigTaxable),
      originalIgstPaise: newIsInterState ? totalItc : 0,
      originalCgstPaise: cgstHalf,
      originalSgstPaise: sgstHalf,
      originalCessPaise: 0,
      marketValuePaise: parseGstr10RupeesPaise(newMarketVal),
    };

    updateWorkspace((prev) => ({
      ...prev,
      stockItems: [item, ...prev.stockItems],
    }));
    setAddModalOpen(false);
    setNewDesc('');
    setFeedback({
      type: 'ok',
      text: `Added "${item.description}" to GSTR-10 ${sectionBadge(item.section)}.`,
    });
  };

  const handleImportCandidate = (cand: Gstr10StockItem) => {
    const alreadyAdded = workspace.stockItems.some((s) => s.id === cand.id);
    if (alreadyAdded) return;
    updateWorkspace((prev) => ({
      ...prev,
      stockItems: [cand, ...prev.stockItems],
    }));
    setFeedback({
      type: 'ok',
      text: `Pulled purchase invoice ${cand.invoiceNo} (${cand.description}) into closing stock schedule.`,
    });
  };

  const handleRemoveStockItem = (id: string) => {
    updateWorkspace((prev) => ({
      ...prev,
      stockItems: prev.stockItems.filter((item) => item.id !== id),
    }));
  };

  return (
    <div className="space-y-6">
      {/* Header & Top Actions */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <PackageMinus className="w-5 h-5 text-indigo-600 shrink-0" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-slate-900 tracking-tight">
              GSTR-10 Final Return &amp; Closing Stock Statement
            </h2>
          </div>
          <p className="text-xs text-slate-600">
            Prepare Final Return u/s 45 &amp; Rule 44 closing stock ITC reversal (Table 8A/8B/8C) for canceled or surrendered GSTIN{' '}
            <span className="font-mono text-slate-900">{activeGstin}</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {workspace.stockItems.length === 0 && !workspace.details.cancellationOrderNo && (
            <button
              type="button"
              onClick={handleLoadSampleScenario}
              className="px-3 py-2 text-xs font-medium text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 whitespace-nowrap cursor-pointer"
            >
              Load Sample Surrender Scenario
            </button>
          )}
          {isSignedIn && profile.gstin && (
            <button
              type="button"
              onClick={() => {
                setShowLedgerImport((prev) => !prev);
                void loadInwardCandidates();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingLedger ? 'animate-spin' : ''}`} aria-hidden="true" />
              Pull Inward Purchases ({ledgerCandidates.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setAddModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add Closing Stock Item
          </button>
          <button
            type="button"
            onClick={() => {
              const payload = buildGstr10OfflineJson(workspace.details, summary);
              triggerJsonDownload(`GSTR10_FINAL_${activeGstin}.json`, payload);
              setFeedback({
                type: 'ok',
                text: `Exported FORM GSTR-10 Final Return JSON for ${activeGstin}.`,
              });
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export GSTR-10 JSON
          </button>
          <button
            type="button"
            onClick={() => {
              updateWorkspace(() => defaultWorkspace());
              setFeedback({ type: 'ok', text: 'Cleared GSTR-10 draft workspace.' });
            }}
            className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Reset
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 text-xs rounded-lg border flex items-center justify-between gap-2 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{feedback.text}</span>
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

      {/* Pull from Approved Cloud SQL Purchases Drawer */}
      {showLedgerImport && (
        <div className="glass-panel rounded-xl border border-indigo-200 bg-indigo-50/40 overflow-hidden">
          <div className="px-5 py-3 border-b border-indigo-200 flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-indigo-950">
              Approved Inward Purchase Lines Available for Closing Stock Import ({ledgerCandidates.length})
            </div>
            <button
              type="button"
              onClick={() => setShowLedgerImport(false)}
              className="text-xs text-indigo-700 hover:underline cursor-pointer"
            >
              Close
            </button>
          </div>
          {ledgerCandidates.length === 0 ? (
            <div className="px-5 py-4 text-xs text-slate-600">
              No approved inward purchase invoices found for {activeGstin}. Approve inward bills in Review Queue or add stock items manually.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-60">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-indigo-200 bg-white/60 text-slate-500">
                    <th className="px-4 py-2">Invoice &amp; Date</th>
                    <th className="px-4 py-2">Item &amp; HSN</th>
                    <th className="px-4 py-2 text-right">Taxable</th>
                    <th className="px-4 py-2 text-right">ITC Claimed</th>
                    <th className="px-4 py-2 text-right">Import</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-indigo-100">
                  {ledgerCandidates.map((cand) => {
                    const itcTot =
                      cand.originalIgstPaise + cand.originalCgstPaise + cand.originalSgstPaise;
                    const exists = workspace.stockItems.some((s) => s.id === cand.id);
                    return (
                      <tr key={cand.id} className="bg-white/70">
                        <td className="px-4 py-2 font-mono text-slate-900">
                          {cand.invoiceNo} · {cand.invoiceDateIso}
                        </td>
                        <td className="px-4 py-2 text-slate-800">
                          {cand.description} <span className="font-mono text-slate-500">({cand.hsn})</span>
                        </td>
                        <td className="px-4 py-2 font-mono tabular-nums text-right">
                          {formatInr(cand.originalTaxablePaise)}
                        </td>
                        <td className="px-4 py-2 font-mono tabular-nums text-right">
                          {formatInr(itcTot)}
                        </td>
                        <td className="px-4 py-2 text-right">
                          <button
                            type="button"
                            disabled={exists}
                            onClick={() => handleImportCandidate(cand)}
                            className="px-2.5 py-1 text-xs font-medium bg-indigo-600 text-white rounded hover:bg-indigo-700 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                          >
                            {exists ? 'Imported' : 'Add to Stock'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 5-Column KPI Summary Strip */}
      <div className="glass-panel rounded-xl border border-slate-200 grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 overflow-hidden">
        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Sec 45 Due Date (3 Months)</div>
          <div className="text-sm font-mono font-semibold text-slate-900 mt-1">
            {summary.statutoryDueDateIso}
          </div>
          <div
            className={`text-[11px] font-medium mt-0.5 ${
              summary.isOverdue ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {summary.isOverdue
              ? `Delayed ${summary.delayDays} day(s) · Sec 47 Fee ${formatInr(summary.lateFee.totalPaise)}`
              : `Stock Cut-off: ${summary.stockSnapshotDateIso}`}
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Closing Stock Liability (8A–8C)</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
            {formatInr(summary.table8Totals.totalTaxPayablePaise.totalPaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {summary.rows.length} stock item(s) evaluated
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Set Off via Closing ECL</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-emerald-700 mt-1">
            {formatInr(summary.offset.totalItcUtilizedPaise)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
            IGST {formatInr(summary.offset.paidViaIgstItcPaise)} · C/S {formatInr(summary.offset.paidViaCgstItcPaise + summary.offset.paidViaSgstItcPaise)}
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Net Cash Payable (Tax + Fee)</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-indigo-900 mt-1">
            {formatInr(summary.offset.totalCashIncludingLateFeePaise)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
            Tax {formatInr(summary.offset.netTaxCashPayablePaise)} + Fee {formatInr(summary.lateFee.totalPaise)}
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Lapsed Surplus ITC</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-slate-700 mt-1">
            {formatInr(summary.offset.lapsedClosingItcPaise.totalPaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Remaining credit lapses post-closure
          </div>
        </div>
      </div>

      {/* Validation Status Banner */}
      {summary.validationIssues.length > 0 ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 divide-y divide-amber-200">
          {summary.validationIssues.map((msg, idx) => (
            <div key={idx} className="px-4 py-2.5 text-xs text-amber-950 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span>{msg}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
          <span>
            FORM GSTR-10 order metadata, Rule 44 stock valuation, and CA certification checks passed for {activeGstin}.
          </span>
        </div>
      )}

      {/* Cancellation Order & CA Certificate Details Form */}
      <div className="glass-panel rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="text-xs font-semibold text-slate-800">
          Part A — GSTIN Cancellation Order &amp; Correspondence Particulars (FORM GST REG-19 / REG-20)
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="font-medium text-slate-700">Cancellation Order Reference No.</span>
            <input
              type="text"
              value={workspace.details.cancellationOrderNo}
              onChange={(e) => updateDetail('cancellationOrderNo', e.target.value.toUpperCase())}
              placeholder="ZA270726009812A"
              className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </label>

          <label className="space-y-1">
            <span className="font-medium text-slate-700">Effective Date of Cancellation</span>
            <input
              type="date"
              value={workspace.details.effectiveCancellationDateIso}
              onChange={(e) => updateDetail('effectiveCancellationDateIso', e.target.value)}
              className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </label>

          <label className="space-y-1">
            <span className="font-medium text-slate-700">Date of Cancellation Order</span>
            <input
              type="date"
              value={workspace.details.cancellationOrderDateIso}
              onChange={(e) => updateDetail('cancellationOrderDateIso', e.target.value)}
              className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </label>

          <label className="space-y-1">
            <span className="font-medium text-slate-700">Proposed GSTR-10 Filing Date</span>
            <input
              type="date"
              value={workspace.details.proposedFilingDateIso}
              onChange={(e) => updateDetail('proposedFilingDateIso', e.target.value)}
              className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </label>

          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-slate-700">Reason for Cancellation / Surrender</span>
            <select
              value={workspace.details.reason}
              onChange={(e) =>
                updateDetail('reason', e.target.value as Gstr10CancellationReason)
              }
              className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
            >
              <option value="VOLUNTARY_SURRENDER">Voluntary Surrender / Ceased Liability</option>
              <option value="DISCONTINUANCE_BUSINESS">Discontinuance / Closure of Business</option>
              <option value="TRANSFER_MERGER_DEMERGER">Transfer / Merger / Amalgamation / Demerger</option>
              <option value="TURNOVER_BELOW_THRESHOLD">Aggregate Turnover Below Registration Threshold</option>
              <option value="CONSTITUTION_CHANGE">Change in Constitution Leading to PAN Change</option>
              <option value="SUO_MOTO_DEPARTMENT_ORDER">Suo Moto Cancellation Order by Proper Officer</option>
            </select>
          </label>

          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-slate-700">Address for Future Correspondence</span>
            <input
              type="text"
              value={workspace.details.addressForCorrespondence}
              onChange={(e) => updateDetail('addressForCorrespondence', e.target.value)}
              placeholder="Complete postal address after GSTIN closure"
              className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </label>
        </div>

        {/* CA / CMA Certification Panel (Required if Table 8C has items) */}
        <div className="pt-3 border-t border-slate-200 space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-800 inline-flex items-center gap-1.5">
              <FileCheck2 className="w-4 h-4 text-indigo-600" aria-hidden="true" />
              Practicing CA / Cost Accountant Certificate (Mandatory if Table 8C Stock Without Invoices Present)
            </span>
            {summary.requiresCaCertificate && (
              <span
                className={`font-mono text-[11px] font-semibold ${
                  summary.caCertificateComplete ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {summary.caCertificateComplete ? 'CA Details Complete' : 'Required for Table 8C'}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-medium text-slate-700">CA / CMA Name</span>
              <input
                type="text"
                value={workspace.details.caName ?? ''}
                onChange={(e) => updateDetail('caName', e.target.value)}
                placeholder="CA Firm / Partner Name"
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium text-slate-700">ICAI / ICMAI Membership No.</span>
              <input
                type="text"
                value={workspace.details.caMembershipNo ?? ''}
                onChange={(e) => updateDetail('caMembershipNo', e.target.value)}
                placeholder="6-digit Membership No."
                className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium text-slate-700">Certificate Date</span>
              <input
                type="date"
                value={workspace.details.caCertificateDateIso ?? ''}
                onChange={(e) => updateDetail('caCertificateDateIso', e.target.value)}
                className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium text-slate-700">UDIN (18-char)</span>
              <input
                type="text"
                value={workspace.details.caUdin ?? ''}
                onChange={(e) => updateDetail('caUdin', e.target.value.toUpperCase())}
                placeholder="26148920AAAAAB1234"
                className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Table 8A / 8B / 8C Stock Statement */}
      <div className="glass-panel rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs font-semibold text-slate-800">
            Table 8A / 8B / 8C — Stock Held as on {summary.stockSnapshotDateIso} (Rule 44 Valuation)
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['ALL', 'All Sections'],
                ['8A_INPUTS_WITH_INV', '8A · Inputs'],
                ['8B_CAPITAL_GOODS', '8B · Capital Goods'],
                ['8C_WITHOUT_INV', '8C · No Invoice'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSectionFilter(key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border whitespace-nowrap cursor-pointer ${
                  sectionFilter === key
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="px-5 py-2.5">Section &amp; Item</th>
                <th className="px-4 py-2.5">Invoice / Useful Life</th>
                <th className="px-4 py-2.5 text-right">Market Value</th>
                <th className="px-4 py-2.5 text-right">ITC Basis (Rule 44)</th>
                <th className="px-4 py-2.5 text-right">Tax on Market Val.</th>
                <th className="px-4 py-2.5 text-right">Payable (Higher of 2)</th>
                <th className="px-5 py-2.5 text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-slate-500">
                    No closing stock entries added yet. Add inputs or capital goods held on{' '}
                    <span className="font-mono">{summary.stockSnapshotDateIso}</span>, pull approved inward purchases, or load the sample scenario.
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => {
                  const s = row.item;
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/60 align-top">
                      <td className="px-5 py-3">
                        <div className="font-mono text-[11px] font-semibold text-indigo-800">
                          {sectionBadge(s.section)}
                        </div>
                        <div className="font-medium text-slate-900 mt-0.5">{s.description}</div>
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                          HSN {s.hsn} · {s.qty} {s.uqc} · {s.taxRatePct}% GST
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">
                        {s.invoiceNo ? (
                          <div>
                            {s.invoiceNo}
                            <div className="text-[11px] text-slate-500">{s.invoiceDateIso}</div>
                          </div>
                        ) : (
                          <div className="text-slate-500">No Tax Invoice</div>
                        )}
                        {s.section === '8B_CAPITAL_GOODS' && (
                          <div className="text-[11px] text-indigo-800 mt-0.5">
                            {row.remainingUsefulMonths}/60 mo left ({row.elapsedMonths} mo used)
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-900">
                        {formatInr(s.marketValuePaise)}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-700">
                        {formatInr(row.itcReversalBasisPaise.totalPaise)}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-700">
                        {formatInr(row.marketTaxBasisPaise.totalPaise)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="font-mono tabular-nums font-semibold text-slate-900">
                          {formatInr(row.payablePaise.totalPaise)}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {ruleLabel(row.governingRule)}
                        </div>
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleRemoveStockItem(s.id)}
                          aria-label={`Remove ${s.description}`}
                          className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Table 9/10 — Closing Credit Ledger Offset & Cash Challan Breakdown */}
      <div className="glass-panel rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="text-xs font-semibold text-slate-800">
            Part B — Electronic Credit Ledger Set-Off &amp; Cash Challan Settlement (Sec 29(5))
          </div>
          <div className="text-xs font-mono text-slate-500">
            Enter closing ECL balances before cancellation to compute net cash &amp; lapsed credit
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 font-medium text-slate-500">
                <th className="px-5 py-2.5">Component</th>
                <th className="px-4 py-2.5 text-right">IGST (₹)</th>
                <th className="px-4 py-2.5 text-right">CGST (₹)</th>
                <th className="px-4 py-2.5 text-right">SGST (₹)</th>
                <th className="px-4 py-2.5 text-right">Cess (₹)</th>
                <th className="px-5 py-2.5 text-right">Total (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              <tr>
                <td className="px-5 py-2.5 font-medium text-slate-800">
                  Available Closing Credit Ledger (Editable)
                </td>
                {(['igst', 'cgst', 'sgst', 'cess'] as const).map((h) => (
                  <td key={h} className="px-4 py-1.5 text-right">
                    <input
                      type="text"
                      aria-label={`Closing ECL ${h.toUpperCase()}`}
                      value={workspace.closingEclText[h]}
                      onChange={(e) =>
                        updateWorkspace((prev) => ({
                          ...prev,
                          closingEclText: { ...prev.closingEclText, [h]: e.target.value },
                        }))
                      }
                      className="w-28 px-2 py-1 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900"
                    />
                  </td>
                ))}
                <td className="px-5 py-2.5 font-mono tabular-nums text-right font-semibold text-slate-900">
                  {formatInr(
                    closingEclPaise.igstPaise +
                      closingEclPaise.cgstPaise +
                      closingEclPaise.sgstPaise +
                      closingEclPaise.cessPaise,
                  )}
                </td>
              </tr>
              <tr className="bg-slate-50/40">
                <td className="px-5 py-2.5 font-medium text-slate-900">
                  Total Stock Tax Payable (Table 8A + 8B + 8C)
                </td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                  {formatInr(summary.table8Totals.totalTaxPayablePaise.igstPaise)}
                </td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                  {formatInr(summary.table8Totals.totalTaxPayablePaise.cgstPaise)}
                </td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                  {formatInr(summary.table8Totals.totalTaxPayablePaise.sgstPaise)}
                </td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                  {formatInr(summary.table8Totals.totalTaxPayablePaise.cessPaise)}
                </td>
                <td className="px-5 py-2.5 font-mono tabular-nums text-right font-semibold text-slate-900">
                  {formatInr(summary.table8Totals.totalTaxPayablePaise.totalPaise)}
                </td>
              </tr>
              <tr>
                <td className="px-5 py-2.5 font-medium text-emerald-800">
                  Paid via ITC Debit (Rule 88A Cross-Utilization)
                </td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right text-emerald-700">
                  {formatInr(summary.offset.paidViaIgstItcPaise)}
                </td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right text-emerald-700">
                  {formatInr(summary.offset.paidViaCgstItcPaise)}
                </td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right text-emerald-700">
                  {formatInr(summary.offset.paidViaSgstItcPaise)}
                </td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right text-emerald-700">
                  {formatInr(summary.offset.paidViaCessItcPaise)}
                </td>
                <td className="px-5 py-2.5 font-mono tabular-nums text-right font-semibold text-emerald-800">
                  {formatInr(summary.offset.totalItcUtilizedPaise)}
                </td>
              </tr>
              <tr>
                <td className="px-5 py-2.5 font-medium text-slate-700">
                  Section 47 Late Fee (Cash Only · ₹100/day per Act, max ₹10,000)
                </td>
                <td className="px-4 py-2.5 font-mono text-right text-slate-400">₹0.00</td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                  {formatInr(summary.lateFee.cgstPaise)}
                </td>
                <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                  {formatInr(summary.lateFee.sgstPaise)}
                </td>
                <td className="px-4 py-2.5 font-mono text-right text-slate-400">₹0.00</td>
                <td className="px-5 py-2.5 font-mono tabular-nums text-right font-semibold text-slate-900">
                  {formatInr(summary.lateFee.totalPaise)}
                </td>
              </tr>
              <tr className="bg-slate-50/90 font-semibold text-slate-900">
                <td className="px-5 py-3">Lapsed Unutilized Closing Credit (Post-Filing)</td>
                <td className="px-4 py-3 font-mono tabular-nums text-right">
                  {formatInr(summary.offset.lapsedClosingItcPaise.igstPaise)}
                </td>
                <td className="px-4 py-3 font-mono tabular-nums text-right">
                  {formatInr(summary.offset.lapsedClosingItcPaise.cgstPaise)}
                </td>
                <td className="px-4 py-3 font-mono tabular-nums text-right">
                  {formatInr(summary.offset.lapsedClosingItcPaise.sgstPaise)}
                </td>
                <td className="px-4 py-3 font-mono tabular-nums text-right">
                  {formatInr(summary.offset.lapsedClosingItcPaise.cessPaise)}
                </td>
                <td className="px-5 py-3 font-mono tabular-nums text-right text-indigo-900">
                  {formatInr(summary.offset.lapsedClosingItcPaise.totalPaise)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Stock Item Modal */}
      {addModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 overflow-y-auto"
        >
          <form
            onSubmit={handleAddStockItem}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4 shadow-xl my-auto"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Add Closing Stock Entry (GSTR-10 Table 8)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Stock held as on {summary.stockSnapshotDateIso} prior to GSTIN cancellation.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close stock modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-700">GSTR-10 Section</span>
                <select
                  value={newSection}
                  onChange={(e) => setNewSection(e.target.value as Gstr10TableSection)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  <option value="8A_INPUTS_WITH_INV">8A · Inputs / FG With Invoices</option>
                  <option value="8B_CAPITAL_GOODS">8B · Capital Goods (Rule 44 60-mo)</option>
                  <option value="8C_WITHOUT_INV">8C · Inputs Without Invoices (CA)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Stock Category</span>
                <select
                  value={newSection === '8B_CAPITAL_GOODS' ? 'CAPITAL_GOODS' : newCategory}
                  disabled={newSection === '8B_CAPITAL_GOODS'}
                  onChange={(e) => setNewCategory(e.target.value as Gstr10StockCategory)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900 disabled:bg-slate-50"
                >
                  <option value="INPUTS_RAW_MATERIAL">Inputs / Raw Material</option>
                  <option value="SEMI_FINISHED_WIP">Semi-Finished / WIP</option>
                  <option value="FINISHED_GOODS">Finished Goods</option>
                  <option value="CAPITAL_GOODS">Capital Goods / Machinery</option>
                </select>
              </label>

              <label className="space-y-1 sm:col-span-2">
                <span className="font-medium text-slate-700">Description of Goods</span>
                <input
                  type="text"
                  required
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="e.g., CNC Turned Shafts / Industrial Compressor"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">HSN Code</span>
                <input
                  type="text"
                  required
                  value={newHsn}
                  onChange={(e) => setNewHsn(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Qty</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={newQty}
                    onChange={(e) => setNewQty(e.target.value)}
                    className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">UQC</span>
                  <input
                    type="text"
                    value={newUqc}
                    onChange={(e) => setNewUqc(e.target.value.toUpperCase())}
                    className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                  />
                </label>
              </div>

              {newSection !== '8C_WITHOUT_INV' && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Original Purchase Invoice No.</span>
                    <input
                      type="text"
                      value={newInvNo}
                      onChange={(e) => setNewInvNo(e.target.value)}
                      placeholder="PUR/26/001"
                      className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Invoice Date</span>
                    <input
                      type="date"
                      value={newInvDate}
                      onChange={(e) => setNewInvDate(e.target.value)}
                      className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Supplier GSTIN (Optional)</span>
                    <input
                      type="text"
                      value={newSupplierGstin}
                      onChange={(e) => setNewSupplierGstin(e.target.value.toUpperCase())}
                      className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Original ITC Claimed (₹)</span>
                    <input
                      type="text"
                      value={newOrigItcTotal}
                      onChange={(e) => setNewOrigItcTotal(e.target.value)}
                      className="w-full px-3 py-2 font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900"
                    />
                  </label>
                </>
              )}

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Fair Market / Transaction Value (₹)</span>
                <input
                  type="text"
                  required
                  value={newMarketVal}
                  onChange={(e) => setNewMarketVal(e.target.value)}
                  className="w-full px-3 py-2 font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Applicable GST Rate (%)</span>
                <input
                  type="number"
                  min="0"
                  max="28"
                  step="0.1"
                  value={newRatePct}
                  onChange={(e) => setNewRatePct(e.target.value)}
                  className="w-full px-3 py-2 font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="flex items-center gap-2 sm:col-span-2 text-slate-700 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={newIsInterState}
                  onChange={(e) => setNewIsInterState(e.target.checked)}
                />
                <span>Inter-State Supply / IGST Basis (leave unchecked for CGST + SGST)</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 cursor-pointer"
              >
                Add Stock Entry
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
