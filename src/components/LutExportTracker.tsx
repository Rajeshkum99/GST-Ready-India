import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Download,
  FileCheck2,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { formatInr, fromPaise } from '../../server/tax_engine/paise.ts';
import { computeGstinCheckDigit, isValidGstin } from '../../server/tax_engine/validators.ts';
import {
  buildGstr1Table6ExportJson,
  buildRfd11RenewalPayload,
  evaluateLutCompliance,
  getFyBoundsIso,
  isValidLutArn,
  parseRupeePaise,
  type LutCertificateRecord,
  type Rule96aComplianceStatus,
  type ZeroRatedExportSupply,
  type ZeroRatedSupplyType,
} from '../../server/tax_engine/lutTracker.ts';
import type { GstinProfile } from '../types/gst.ts';

interface LutExportTrackerProps {
  profile: GstinProfile;
  isSignedIn: boolean;
  defaultFy?: string;
}

interface SupplyProofOverride {
  supplyType?: ZeroRatedSupplyType;
  recipientName?: string;
  recipientGstin?: string | null;
  destinationCountryOrState?: string;
  portCode?: string;
  shippingBillNo?: string;
  shippingBillDateIso?: string;
  brcFircNo?: string;
  realizationDateIso?: string;
  sezEndorsementRef?: string;
  notionalIgstRatePct?: number;
}

interface PersistedLutWorkspace {
  certificate: LutCertificateRecord | null;
  manualSupplies: ZeroRatedExportSupply[];
  proofOverrides: Record<string, SupplyProofOverride>;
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

function makeValidGstin(prefix14: string): string {
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

function supplyTypeLabel(type: ZeroRatedSupplyType): string {
  switch (type) {
    case 'EXPORT_GOODS_LUT':
      return 'Export Goods (LUT · WOPAY)';
    case 'EXPORT_SERVICES_LUT':
      return 'Export Services (LUT · WOPAY)';
    case 'SEZ_UNIT_LUT':
      return 'SEZ Unit (LUT · SEWOP)';
    case 'SEZ_DEVELOPER_LUT':
      return 'SEZ Developer (LUT · SEWOP)';
    case 'EXPORT_WITH_IGST':
      return 'Export with IGST (WPAY)';
  }
}

function statusMeta(status: Rule96aComplianceStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'COMPLIANT_REALIZED':
      return {
        label: 'Realized & Verified',
        className: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      };
    case 'PENDING_WITHIN_WINDOW':
      return {
        label: 'Pending Proof (Within Window)',
        className: 'text-indigo-800 bg-indigo-50 border-indigo-200',
      };
    case 'RULE_96A_OVERDUE':
      return {
        label: 'Rule 96A Overdue',
        className: 'text-red-800 bg-red-50 border-red-200',
      };
    case 'PRE_LUT_SUPPLY':
      return {
        label: 'Pre-LUT / No Active LUT',
        className: 'text-red-800 bg-red-50 border-red-200',
      };
    case 'TAX_CHARGED_ON_LUT':
      return {
        label: 'IGST Charged on LUT',
        className: 'text-amber-800 bg-amber-50 border-amber-200',
      };
    case 'IGST_PAID_WPAY':
      return {
        label: 'IGST Paid (WPAY)',
        className: 'text-slate-700 bg-slate-100 border-slate-200',
      };
  }
}

export function LutExportTracker({
  profile,
  isSignedIn,
  defaultFy = '2026-27',
}: LutExportTrackerProps) {
  const [fy, setFy] = useState(defaultFy);
  const [referenceDateIso, setReferenceDateIso] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [filterMode, setFilterMode] = useState<'ALL' | 'GOODS' | 'SERVICES' | 'SEZ' | 'AT_RISK'>(
    'ALL',
  );

  const activeGstin = profile.gstin || makeValidGstin('27AAPFU0939F1Z');
  const storageKey = `gst_lut_workspace_${activeGstin}_${fy}`;

  const emptyWorkspace = (): PersistedLutWorkspace => ({
    certificate: null,
    manualSupplies: [],
    proofOverrides: {},
  });

  const [workspace, setWorkspace] = useState<PersistedLutWorkspace>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        return { ...emptyWorkspace(), ...(JSON.parse(raw) as Partial<PersistedLutWorkspace>) };
      }
    } catch {
      // ignore storage errors
    }
    return emptyWorkspace();
  });

  const [ledgerSupplies, setLedgerSupplies] = useState<ZeroRatedExportSupply[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // RFD-11 Certificate Filing / Renewal Modal
  const [certModalOpen, setCertModalOpen] = useState(false);
  const [arnInput, setArnInput] = useState('');
  const [filingDateInput, setFilingDateInput] = useState('');
  const [signatoryNameInput, setSignatoryNameInput] = useState('');
  const [signatoryDesigInput, setSignatoryDesigInput] = useState('Director / Authorized Signatory');
  const [witness1Input, setWitness1Input] = useState('');
  const [witness2Input, setWitness2Input] = useState('');
  const [declarationChecked, setDeclarationChecked] = useState(true);

  // Log New Export / SEZ Supply Modal
  const [addSupplyModalOpen, setAddSupplyModalOpen] = useState(false);
  const [newInum, setNewInum] = useState('');
  const [newIdt, setNewIdt] = useState('');
  const [newType, setNewType] = useState<ZeroRatedSupplyType>('EXPORT_GOODS_LUT');
  const [newRecipient, setNewRecipient] = useState('');
  const [newRecipientGstin, setNewRecipientGstin] = useState('');
  const [newDestination, setNewDestination] = useState('United States');
  const [newPortCode, setNewPortCode] = useState('INNSA1');
  const [newTaxableRupees, setNewTaxableRupees] = useState('500000.00');
  const [newIgstRatePct, setNewIgstRatePct] = useState('18');
  const [newIgstChargedRupees, setNewIgstChargedRupees] = useState('0.00');

  // Proof / Realization Update Modal
  const [editingSupply, setEditingSupply] = useState<ZeroRatedExportSupply | null>(null);
  const [proofPortCode, setProofPortCode] = useState('');
  const [proofShippingBillNo, setProofShippingBillNo] = useState('');
  const [proofShippingBillDate, setProofShippingBillDate] = useState('');
  const [proofBrcFircNo, setProofBrcFircNo] = useState('');
  const [proofSezEndorsement, setProofSezEndorsement] = useState('');
  const [proofRealizationDate, setProofRealizationDate] = useState('');

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        setWorkspace({ ...emptyWorkspace(), ...(JSON.parse(raw) as Partial<PersistedLutWorkspace>) });
      } else {
        setWorkspace(emptyWorkspace());
      }
    } catch {
      setWorkspace(emptyWorkspace());
    }
  }, [storageKey]);

  const updateWorkspace = (updater: (prev: PersistedLutWorkspace) => PersistedLutWorkspace) => {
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

  const loadLedgerSupplies = async () => {
    if (!isSignedIn || !profile.gstin) {
      setLedgerSupplies([]);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams({ gstin: profile.gstin, fy });
      const res = await authFetch(`/api/period/lut-summary?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load LUT zero-rated export ledger.');
      }
      setLedgerSupplies(
        Array.isArray(data.supplies) ? (data.supplies as ZeroRatedExportSupply[]) : [],
      );
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load LUT export supplies.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadLedgerSupplies();
  }, [isSignedIn, profile.gstin, fy]);

  const mergedSupplies = useMemo<ZeroRatedExportSupply[]>(() => {
    const byId = new Map<string, ZeroRatedExportSupply>();
    for (const s of ledgerSupplies) {
      byId.set(s.id, s);
    }
    for (const s of workspace.manualSupplies) {
      byId.set(s.id, s);
    }
    return Array.from(byId.values())
      .map((s) => {
        const ov = workspace.proofOverrides[s.id];
        return ov ? { ...s, ...ov } : s;
      })
      .sort((a, b) => b.idt.localeCompare(a.idt));
  }, [ledgerSupplies, workspace.manualSupplies, workspace.proofOverrides]);

  const summary = useMemo(() => {
    return evaluateLutCompliance({
      gstin: activeGstin,
      fy,
      certificate: workspace.certificate,
      supplies: mergedSupplies,
      referenceDateIso,
    });
  }, [activeGstin, fy, workspace.certificate, mergedSupplies, referenceDateIso]);

  const visibleRows = useMemo(() => {
    return summary.rows.filter((row) => {
      const t = row.supply.supplyType;
      if (filterMode === 'GOODS') return t === 'EXPORT_GOODS_LUT' || t === 'EXPORT_WITH_IGST';
      if (filterMode === 'SERVICES') return t === 'EXPORT_SERVICES_LUT';
      if (filterMode === 'SEZ') return t === 'SEZ_UNIT_LUT' || t === 'SEZ_DEVELOPER_LUT';
      if (filterMode === 'AT_RISK') {
        return (
          row.complianceStatus === 'RULE_96A_OVERDUE' ||
          row.complianceStatus === 'PRE_LUT_SUPPLY' ||
          row.complianceStatus === 'TAX_CHARGED_ON_LUT' ||
          row.riskLevel !== 'NONE'
        );
      }
      return true;
    });
  }, [summary.rows, filterMode]);

  const openCertModal = () => {
    const bounds = getFyBoundsIso(fy);
    const existing = workspace.certificate;
    setArnInput(existing?.arn ?? `AA${activeGstin.slice(0, 2)}03${fy.slice(2, 4)}004518K`);
    setFilingDateInput(existing?.filingDateIso ?? bounds.startIso);
    setSignatoryNameInput(existing?.signatoryName ?? profile.legal_name ?? '');
    setSignatoryDesigInput(existing?.signatoryDesignation ?? 'Director / Authorized Signatory');
    setWitness1Input(existing?.witness1Name ?? '');
    setWitness2Input(existing?.witness2Name ?? '');
    setDeclarationChecked(existing?.declarationNoProsecution ?? true);
    setCertModalOpen(true);
  };

  const handleSaveCertificate = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanArn = arnInput.trim().toUpperCase();
    if (!isValidLutArn(cleanArn)) {
      setFeedback({
        type: 'err',
        text: 'Enter a valid 12–18 character alphanumeric GSTN FORM RFD-11 ARN (e.g. AA270326004518K).',
      });
      return;
    }
    if (!signatoryNameInput.trim() || !witness1Input.trim() || !witness2Input.trim()) {
      setFeedback({
        type: 'err',
        text: 'Authorized signatory name and two independent witness names are mandatory for FORM GST RFD-11.',
      });
      return;
    }
    if (!declarationChecked) {
      setFeedback({
        type: 'err',
        text: 'Rule 96A self-declaration confirming no prosecution above ₹250 Lakhs is required.',
      });
      return;
    }

    const bounds = getFyBoundsIso(fy);
    const cert: LutCertificateRecord = {
      id: workspace.certificate?.id ?? `lut_${fy}_${Date.now()}`,
      gstin: activeGstin,
      fy,
      arn: cleanArn,
      filingDateIso: filingDateInput || bounds.startIso,
      validFromIso: bounds.startIso,
      validToIso: bounds.endIso,
      signatoryName: signatoryNameInput.trim(),
      signatoryDesignation: signatoryDesigInput.trim() || 'Authorized Signatory',
      witness1Name: witness1Input.trim(),
      witness2Name: witness2Input.trim(),
      declarationNoProsecution: declarationChecked,
    };

    updateWorkspace((prev) => ({
      ...prev,
      certificate: cert,
    }));
    setCertModalOpen(false);
    setFeedback({
      type: 'ok',
      text: `Saved FORM GST RFD-11 LUT (${cert.arn}) valid for FY ${fy} (${bounds.startIso} to ${bounds.endIso}).`,
    });
  };

  const openAddSupplyModal = () => {
    const bounds = getFyBoundsIso(fy);
    setNewInum(`EXP/${fy.slice(2, 4)}/${String(mergedSupplies.length + 1).padStart(3, '0')}`);
    setNewIdt(bounds.startIso);
    setNewType('EXPORT_GOODS_LUT');
    setNewRecipient('');
    setNewRecipientGstin('');
    setNewDestination('United States');
    setNewPortCode('INNSA1');
    setNewTaxableRupees('500000.00');
    setNewIgstRatePct('18');
    setNewIgstChargedRupees('0.00');
    setAddSupplyModalOpen(true);
  };

  const handleAddManualSupply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newInum.trim() || !newIdt.trim() || !newRecipient.trim()) {
      setFeedback({
        type: 'err',
        text: 'Invoice number, date, and overseas/SEZ recipient name are required.',
      });
      return;
    }
    const isSez = newType === 'SEZ_UNIT_LUT' || newType === 'SEZ_DEVELOPER_LUT';
    const cleanRecGstin = newRecipientGstin.trim().toUpperCase();
    if (isSez && !isValidGstin(cleanRecGstin)) {
      setFeedback({
        type: 'err',
        text: 'SEZ Unit / Developer supplies require a valid 15-character SEZ Recipient GSTIN.',
      });
      return;
    }

    const taxablePaise = parseRupeePaise(newTaxableRupees);
    if (taxablePaise <= 0) {
      setFeedback({
        type: 'err',
        text: 'Taxable export / SEZ invoice value must be greater than ₹0.00.',
      });
      return;
    }

    const igstChargedPaise =
      newType === 'EXPORT_WITH_IGST'
        ? Math.max(parseRupeePaise(newIgstChargedRupees), Math.round((taxablePaise * Number(newIgstRatePct || 18)) / 100))
        : parseRupeePaise(newIgstChargedRupees);

    const newEntry: ZeroRatedExportSupply = {
      id: `manual_lut_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      inum: newInum.trim().toUpperCase(),
      idt: newIdt.trim(),
      supplyType: newType,
      recipientName: newRecipient.trim(),
      recipientGstin: isSez ? cleanRecGstin : null,
      destinationCountryOrState: newDestination.trim() || (isSez ? 'SEZ India' : 'Outside India'),
      portCode: newType === 'EXPORT_GOODS_LUT' || newType === 'EXPORT_WITH_IGST' ? newPortCode.trim().toUpperCase() : undefined,
      taxableValuePaise: taxablePaise,
      igstChargedPaise,
      notionalIgstRatePct: Math.max(0, Number(newIgstRatePct) || 18),
    };

    updateWorkspace((prev) => ({
      ...prev,
      manualSupplies: [newEntry, ...prev.manualSupplies],
    }));
    setAddSupplyModalOpen(false);
    setFeedback({
      type: 'ok',
      text: `Logged zero-rated supply ${newEntry.inum} into FY ${fy} Rule 96A tracker.`,
    });
  };

  const openProofModal = (supply: ZeroRatedExportSupply) => {
    setEditingSupply(supply);
    setProofPortCode(supply.portCode ?? 'INNSA1');
    setProofShippingBillNo(supply.shippingBillNo ?? '');
    setProofShippingBillDate(supply.shippingBillDateIso ?? '');
    setProofBrcFircNo(supply.brcFircNo ?? '');
    setProofSezEndorsement(supply.sezEndorsementRef ?? '');
    setProofRealizationDate(supply.realizationDateIso ?? '');
  };

  const handleSaveProof = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSupply) return;

    const override: SupplyProofOverride = {
      portCode: proofPortCode.trim().toUpperCase() || undefined,
      shippingBillNo: proofShippingBillNo.trim() || undefined,
      shippingBillDateIso: proofShippingBillDate.trim() || undefined,
      brcFircNo: proofBrcFircNo.trim() || undefined,
      sezEndorsementRef: proofSezEndorsement.trim() || undefined,
      realizationDateIso: proofRealizationDate.trim() || undefined,
    };

    updateWorkspace((prev) => ({
      ...prev,
      proofOverrides: {
        ...prev.proofOverrides,
        [editingSupply.id]: {
          ...prev.proofOverrides[editingSupply.id],
          ...override,
        },
      },
    }));
    setFeedback({
      type: 'ok',
      text: `Updated export / realization proof for invoice ${editingSupply.inum}.`,
    });
    setEditingSupply(null);
  };

  const handleLoadSampleScenario = () => {
    const startYear = Number(fy.slice(0, 4)) || 2026;
    const sezGstin = makeValidGstin(`${profile.state_code || '27'}AABCS1429B1Z`);

    const sampleCert: LutCertificateRecord = {
      id: `sample_lut_${fy}`,
      gstin: activeGstin,
      fy,
      arn: `AA${activeGstin.slice(0, 2)}04${String(startYear).slice(-2)}019842L`,
      filingDateIso: `${startYear}-04-05`,
      validFromIso: `${startYear}-04-01`,
      validToIso: `${startYear + 1}-03-31`,
      signatoryName: profile.legal_name ? `${profile.legal_name} (Director)` : 'Aarav Mehta',
      signatoryDesignation: 'Managing Director',
      witness1Name: 'Rohan Kulkarni',
      witness2Name: 'Priya Deshmukh',
      declarationNoProsecution: true,
    };

    const sampleSupplies: ZeroRatedExportSupply[] = [
      {
        id: `sample_exp_1_${fy}`,
        inum: `EXP/${String(startYear).slice(-2)}/001`,
        idt: `${startYear}-04-02`,
        supplyType: 'EXPORT_SERVICES_LUT',
        recipientName: 'Northstar Cloud Inc.',
        destinationCountryOrState: 'United States',
        taxableValuePaise: 12000000, // ₹1,20,000 (Pre-LUT before Apr 5 filing)
        igstChargedPaise: 0,
        notionalIgstRatePct: 18,
      },
      {
        id: `sample_exp_2_${fy}`,
        inum: `EXP/${String(startYear).slice(-2)}/008`,
        idt: `${startYear}-04-18`,
        supplyType: 'EXPORT_GOODS_LUT',
        recipientName: 'EuroMach GmbH',
        destinationCountryOrState: 'Germany',
        portCode: 'INNSA1',
        shippingBillNo: 'SB9042188',
        shippingBillDateIso: `${startYear}-04-22`,
        realizationDateIso: `${startYear}-04-25`,
        taxableValuePaise: 185000000, // ₹18,50,000 (Compliant Realized)
        igstChargedPaise: 0,
        notionalIgstRatePct: 18,
      },
      {
        id: `sample_exp_3_${fy}`,
        inum: `EXP/${String(startYear).slice(-2)}/014`,
        idt: `${startYear}-05-10`,
        supplyType: 'EXPORT_GOODS_LUT',
        recipientName: 'Pacific Components Pte Ltd',
        destinationCountryOrState: 'Singapore',
        portCode: 'INMAA1',
        taxableValuePaise: 94000000, // ₹9,40,000 (Overdue past 90d if refDate > Aug 8)
        igstChargedPaise: 0,
        notionalIgstRatePct: 18,
      },
      {
        id: `sample_exp_4_${fy}`,
        inum: `SEZ/${String(startYear).slice(-2)}/003`,
        idt: `${startYear}-11-12`,
        supplyType: 'SEZ_UNIT_LUT',
        recipientName: 'Helios Pharma SEZ Unit',
        recipientGstin: sezGstin,
        destinationCountryOrState: 'SEEPZ SEZ, Maharashtra',
        sezEndorsementRef: 'SEZ/SO/2026/8841',
        realizationDateIso: `${startYear}-11-18`,
        taxableValuePaise: 65000000, // ₹6,50,000
        igstChargedPaise: 0,
        notionalIgstRatePct: 12,
      },
      {
        id: `sample_exp_5_${fy}`,
        inum: `EXP/${String(startYear).slice(-2)}/029`,
        idt: `${startYear + 1}-02-15`,
        supplyType: 'EXPORT_SERVICES_LUT',
        recipientName: 'Apex FinTech UK Ltd',
        destinationCountryOrState: 'United Kingdom',
        taxableValuePaise: 78000000, // ₹7,80,000 (Pending forex within 1-yr window)
        igstChargedPaise: 0,
        notionalIgstRatePct: 18,
      },
    ];

    setReferenceDateIso(`${startYear + 1}-03-10`);
    updateWorkspace(() => ({
      certificate: sampleCert,
      manualSupplies: sampleSupplies,
      proofOverrides: {},
    }));
    setFeedback({
      type: 'ok',
      text: `Loaded sample Export & SEZ scenario for FY ${fy} (with Mar 10 renewal countdown & Rule 96A checks).`,
    });
  };

  const handleResetWorkspace = () => {
    setReferenceDateIso(new Date().toISOString().slice(0, 10));
    updateWorkspace(() => emptyWorkspace());
    setFeedback({
      type: 'ok',
      text: `Cleared saved RFD-11 certificate and manual export entries for FY ${fy}.`,
    });
  };

  const lutBannerTone =
    summary.lutStatus === 'ACTIVE'
      ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
      : summary.lutStatus === 'EXPIRING_SOON'
        ? 'bg-amber-50/80 border-amber-200 text-amber-950'
        : 'bg-red-50/80 border-red-200 text-red-950';

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Globe className="w-5 h-5 text-indigo-600 shrink-0" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-slate-900 tracking-tight">
              Letter of Undertaking (FORM GST RFD-11) &amp; Export Tracker
            </h2>
          </div>
          <p className="text-xs text-slate-600">
            Track FY LUT validity &amp; annual renewal, Section 16 zero-rated SEZ/export supplies without IGST (WOPAY), and Rule 96A export/forex realization deadlines.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={fy}
            onChange={(e) => setFy(e.target.value)}
            aria-label="Select Financial Year for LUT"
            className="px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
          >
            {FY_OPTIONS.map((item) => (
              <option key={item} value={item}>
                FY {item}
              </option>
            ))}
          </select>

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-xs text-slate-600">
            <span>As-of</span>
            <input
              type="date"
              value={referenceDateIso}
              onChange={(e) => setReferenceDateIso(e.target.value)}
              aria-label="Compliance evaluation reference date"
              className="font-mono text-xs text-slate-900 bg-transparent focus:outline-none"
            />
          </label>

          <button
            type="button"
            onClick={openCertModal}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 whitespace-nowrap cursor-pointer"
          >
            <Award className="w-3.5 h-3.5" aria-hidden="true" />
            {summary.certificate ? 'Renew / Edit LUT (RFD-11)' : 'File LUT (RFD-11)'}
          </button>

          <button
            type="button"
            onClick={openAddSupplyModal}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Log Export / SEZ Supply
          </button>

          <button
            type="button"
            onClick={() => {
              const payload = buildGstr1Table6ExportJson(summary);
              triggerJsonDownload(`GSTR1_TABLE6_LUT_${activeGstin}_${fy}.json`, payload);
              setFeedback({
                type: 'ok',
                text: `Exported GSTR-1 Table 6A (Exports) & Table 6B (SEZ) JSON for FY ${fy}.`,
              });
            }}
            disabled={summary.totalSuppliesCount === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export Table 6A/6B JSON
          </button>

          {isSignedIn && profile.gstin && (
            <button
              type="button"
              onClick={() => void loadLedgerSupplies()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Sync Ledger
            </button>
          )}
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

      {/* Active LUT Certificate & Renewal Status Banner */}
      <div className={`rounded-xl border p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 ${lutBannerTone}`}>
        <div className="flex items-start gap-3">
          {summary.lutStatus === 'ACTIVE' ? (
            <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
          ) : summary.lutStatus === 'EXPIRING_SOON' ? (
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          )}

          <div className="space-y-1 text-xs">
            {summary.certificate ? (
              <>
                <div className="font-semibold text-sm flex flex-wrap items-center gap-2">
                  <span>
                    FORM GST RFD-11 Active · ARN{' '}
                    <span className="font-mono">{summary.certificate.arn}</span>
                  </span>
                  <span className="font-mono font-normal opacity-80">
                    ({summary.certificate.validFromIso} → {summary.certificate.validToIso})
                  </span>
                </div>
                <div className="opacity-90">
                  Filed on <span className="font-mono font-medium">{summary.certificate.filingDateIso}</span> · Signatory:{' '}
                  <span className="font-medium">{summary.certificate.signatoryName}</span> ({summary.certificate.signatoryDesignation}) · Witnesses:{' '}
                  <span>{summary.certificate.witness1Name}</span>, <span>{summary.certificate.witness2Name}</span>
                </div>
                <div className="font-medium">
                  {summary.lutStatus === 'EXPIRED_RENEWAL_DUE'
                    ? `Expired ${Math.abs(summary.daysUntilExpiry)} day(s) ago after ${summary.renewalDueByIso}. File fresh RFD-11 before making zero-rated supplies without IGST.`
                    : summary.lutStatus === 'EXPIRING_SOON'
                      ? `Renewal window open: ${summary.daysUntilExpiry} day(s) until ${summary.renewalDueByIso}. Submit next-FY LUT prior to April 1.`
                      : `${summary.daysUntilExpiry} day(s) remaining in FY ${fy} validity (renews prior to April 1).`}
                </div>
              </>
            ) : (
              <>
                <div className="font-semibold text-sm">
                  No FORM GST RFD-11 LUT Recorded for FY {fy} ({activeGstin})
                </div>
                <div>
                  Zero-rated export or SEZ supplies without IGST (WOPAY) require an active LUT furnished prior to supply under Rule 96A. File an RFD-11 certificate or load a sample scenario to inspect Rule 96A tracking.
                </div>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {summary.certificate && (
            <button
              type="button"
              onClick={() => {
                if (!summary.certificate) return;
                triggerJsonDownload(
                  `RFD11_LUT_${activeGstin}_${fy}.json`,
                  buildRfd11RenewalPayload(summary.certificate),
                );
                setFeedback({
                  type: 'ok',
                  text: `Downloaded FORM GST RFD-11 payload JSON for ARN ${summary.certificate.arn}.`,
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white/90 border border-slate-300 rounded-md text-slate-900 hover:bg-white whitespace-nowrap cursor-pointer"
            >
              <FileCheck2 className="w-3.5 h-3.5" aria-hidden="true" />
              Export RFD-11 JSON
            </button>
          )}

          {summary.totalSuppliesCount === 0 && !summary.certificate && (
            <button
              type="button"
              onClick={handleLoadSampleScenario}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-900 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              Load Sample Export &amp; SEZ Scenario
            </button>
          )}

          {(summary.certificate || workspace.manualSupplies.length > 0) && (
            <button
              type="button"
              onClick={handleResetWorkspace}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white/80 border border-slate-300 rounded-md text-slate-700 hover:bg-white whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Reset
            </button>
          )}
        </div>
      </div>

      {/* 5-Column KPI Strip */}
      <div className="glass-panel rounded-xl border border-slate-200 grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 overflow-hidden">
        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">LUT Validity (FY {fy})</div>
          <div className="text-sm font-mono font-semibold text-slate-900 mt-1">
            {summary.lutStatus === 'ACTIVE'
              ? 'ACTIVE'
              : summary.lutStatus === 'EXPIRING_SOON'
                ? 'EXPIRING SOON'
                : summary.lutStatus === 'EXPIRED_RENEWAL_DUE'
                  ? 'EXPIRED'
                  : 'NOT FILED'}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
            {summary.daysUntilExpiry >= 0
              ? `${summary.daysUntilExpiry}d to ${summary.renewalDueByIso}`
              : `Expired ${Math.abs(summary.daysUntilExpiry)}d ago`}
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">LUT Zero-Rated Supplies</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
            {formatInr(summary.totalLutZeroRatedValPaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {summary.lutWopayCount} WOPAY · {summary.igstWpayCount} WPAY
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">IGST Working Capital Saved</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-emerald-700 mt-1">
            {formatInr(summary.totalIgstSavedViaLutPaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Upfront IGST avoided under Sec 16
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Rule 96A Realization</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 mt-1">
            {summary.realizedCompliantCount} Verified · {summary.pendingWithinWindowCount} Open
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            90d Goods/SEZ · 365d Services
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs text-slate-500">Rule 96A / Pre-LUT Exposure</div>
          <div
            className={`text-sm font-mono tabular-nums font-semibold mt-1 ${
              summary.totalRule96aExposurePaise > 0 ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {formatInr(summary.totalRule96aExposurePaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {summary.overdueOrBreachCount} flagged supply(s)
          </div>
        </div>
      </div>

      {/* Filter Bar & Zero-Rated Supplies Table */}
      <div className="glass-panel rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs font-semibold text-slate-800">
            Zero-Rated Export &amp; SEZ Supplies Ledger ({visibleRows.length})
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['ALL', 'All Supplies'],
                ['GOODS', 'Goods Export'],
                ['SERVICES', 'Services Export'],
                ['SEZ', 'SEZ Supplies'],
                ['AT_RISK', 'Overdue / Flagged'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterMode(key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border whitespace-nowrap cursor-pointer ${
                  filterMode === key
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
                <th className="px-5 py-2.5">Invoice &amp; Date</th>
                <th className="px-4 py-2.5">Category &amp; Destination</th>
                <th className="px-4 py-2.5 text-right">Taxable Value</th>
                <th className="px-4 py-2.5 text-right">IGST Saved</th>
                <th className="px-4 py-2.5">Rule 96A Deadline &amp; Proof</th>
                <th className="px-4 py-2.5">Compliance Status</th>
                <th className="px-5 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-slate-500">
                    No zero-rated export or SEZ supplies found for FY {fy}. Upload &amp; approve outward POS-96 / SEZ invoices, log an export supply above, or load the sample scenario.
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => {
                  const s = row.supply;
                  const meta = statusMeta(row.complianceStatus);
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/60 align-top">
                      <td className="px-5 py-3">
                        <div className="font-mono font-semibold text-slate-900">{s.inum}</div>
                        <div className="font-mono tabular-nums text-slate-500 mt-0.5">{s.idt}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">
                          {supplyTypeLabel(s.supplyType)}
                        </div>
                        <div className="text-slate-600 mt-0.5">
                          {s.recipientName} · {s.destinationCountryOrState}
                          {s.portCode ? ` (${s.portCode})` : ''}
                        </div>
                        {s.recipientGstin && (
                          <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                            SEZ GSTIN: {s.recipientGstin}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatInr(s.taxableValuePaise)}
                        {s.igstChargedPaise > 0 && (
                          <div className="text-[11px] text-slate-500">
                            IGST: {formatInr(s.igstChargedPaise)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-emerald-700">
                        {formatInr(row.igstSavedPaise)}
                        {row.overdueInterestSec50Paise > 0 && (
                          <div className="text-[11px] text-red-700">
                            +{formatInr(row.overdueInterestSec50Paise)} int
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {row.rule96aDeadlineIso ? (
                          <div className="font-mono tabular-nums text-slate-800">
                            Due {row.rule96aDeadlineIso}
                            {row.daysToDeadline !== null && row.complianceStatus !== 'COMPLIANT_REALIZED' && (
                              <span
                                className={`ml-1.5 ${
                                  row.daysToDeadline < 0 ? 'text-red-700 font-semibold' : 'text-slate-500'
                                }`}
                              >
                                ({row.daysToDeadline >= 0 ? `${row.daysToDeadline}d left` : `${Math.abs(row.daysToDeadline)}d late`})
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="text-slate-500">N/A (WPAY)</div>
                        )}
                        <div className="text-[11px] text-slate-600 mt-0.5 font-mono">
                          {s.shippingBillNo
                            ? `SB: ${s.shippingBillNo} (${s.realizationDateIso ?? 'pending'})`
                            : s.brcFircNo
                              ? `BRC/FIRC: ${s.brcFircNo} (${s.realizationDateIso ?? 'pending'})`
                              : s.sezEndorsementRef
                                ? `SEZ Ref: ${s.sezEndorsementRef}`
                                : 'Proof pending'}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border whitespace-nowrap ${meta.className}`}
                        >
                          {row.complianceStatus === 'COMPLIANT_REALIZED' && (
                            <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />
                          )}
                          {meta.label}
                        </span>
                        {row.issues.length > 0 && (
                          <div className="text-[11px] text-red-700 mt-1 max-w-xs leading-snug">
                            {row.issues[0]}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openProofModal(s)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" aria-hidden="true" />
                          Update Proof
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

      {/* Modal 1: File / Renew FORM GST RFD-11 Certificate */}
      {certModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleSaveCertificate}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  FORM GST RFD-11 — LUT Filing &amp; Renewal (FY {fy})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Rule 96A undertaking for exports &amp; SEZ supplies without payment of IGST ({activeGstin}).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCertModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close RFD-11 modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-700">GSTN RFD-11 ARN</span>
                <input
                  type="text"
                  required
                  value={arnInput}
                  onChange={(e) => setArnInput(e.target.value)}
                  placeholder="AA270326004518K"
                  className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">LUT Filing Date</span>
                <input
                  type="date"
                  required
                  value={filingDateInput}
                  onChange={(e) => setFilingDateInput(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Authorized Signatory Name</span>
                <input
                  type="text"
                  required
                  value={signatoryNameInput}
                  onChange={(e) => setSignatoryNameInput(e.target.value)}
                  placeholder="Full legal name"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Signatory Designation</span>
                <input
                  type="text"
                  required
                  value={signatoryDesigInput}
                  onChange={(e) => setSignatoryDesigInput(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Independent Witness 1</span>
                <input
                  type="text"
                  required
                  value={witness1Input}
                  onChange={(e) => setWitness1Input(e.target.value)}
                  placeholder="Witness full name"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Independent Witness 2</span>
                <input
                  type="text"
                  required
                  value={witness2Input}
                  onChange={(e) => setWitness2Input(e.target.value)}
                  placeholder="Witness full name"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-700 bg-slate-50 p-3 rounded-md border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={declarationChecked}
                onChange={(e) => setDeclarationChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Declaration under Notification No. 37/2017-CT: Tax evaded prosecution exceeding ₹250 Lakhs has not been initiated against the taxpayer, and taxpayer undertakes to pay due IGST + 18% p.a. interest on Rule 96A default.
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCertModalOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 cursor-pointer"
              >
                Save LUT Certificate
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Log Export / SEZ Supply */}
      {addSupplyModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleAddManualSupply}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Log Zero-Rated Export / SEZ Supply (FY {fy})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Track outward export or SEZ invoice under Section 16 &amp; Rule 96A deadlines.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddSupplyModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close supply modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Invoice Number</span>
                <input
                  type="text"
                  required
                  value={newInum}
                  onChange={(e) => setNewInum(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Invoice Date</span>
                <input
                  type="date"
                  required
                  value={newIdt}
                  onChange={(e) => setNewIdt(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1 sm:col-span-2">
                <span className="font-medium text-slate-700">Zero-Rated Supply Classification</span>
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value as ZeroRatedSupplyType)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
                >
                  <option value="EXPORT_GOODS_LUT">Export of Goods under LUT (WOPAY · 90d Rule 96A)</option>
                  <option value="EXPORT_SERVICES_LUT">Export of Services under LUT (WOPAY · 365d Forex)</option>
                  <option value="SEZ_UNIT_LUT">Supply to SEZ Unit under LUT (SEWOP)</option>
                  <option value="SEZ_DEVELOPER_LUT">Supply to SEZ Developer under LUT (SEWOP)</option>
                  <option value="EXPORT_WITH_IGST">Export with Payment of IGST (WPAY)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Recipient Name</span>
                <input
                  type="text"
                  required
                  value={newRecipient}
                  onChange={(e) => setNewRecipient(e.target.value)}
                  placeholder="Buyer / SEZ Entity"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Destination Country / SEZ</span>
                <input
                  type="text"
                  value={newDestination}
                  onChange={(e) => setNewDestination(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              {(newType === 'SEZ_UNIT_LUT' || newType === 'SEZ_DEVELOPER_LUT') && (
                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-slate-700">SEZ Recipient GSTIN (Required for Table 6B)</span>
                  <input
                    type="text"
                    required
                    value={newRecipientGstin}
                    onChange={(e) => setNewRecipientGstin(e.target.value.toUpperCase())}
                    placeholder="15-character SEZ GSTIN"
                    className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                  />
                </label>
              )}

              {(newType === 'EXPORT_GOODS_LUT' || newType === 'EXPORT_WITH_IGST') && (
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">ICEGATE Port Code</span>
                  <input
                    type="text"
                    value={newPortCode}
                    onChange={(e) => setNewPortCode(e.target.value.toUpperCase())}
                    placeholder="INNSA1"
                    className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                  />
                </label>
              )}

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Taxable Value (₹)</span>
                <input
                  type="text"
                  required
                  value={newTaxableRupees}
                  onChange={(e) => setNewTaxableRupees(e.target.value)}
                  className="w-full px-3 py-2 font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">Notional IGST Rate (%)</span>
                <input
                  type="number"
                  min="0"
                  max="28"
                  step="0.1"
                  value={newIgstRatePct}
                  onChange={(e) => setNewIgstRatePct(e.target.value)}
                  className="w-full px-3 py-2 font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-700">IGST Charged on Invoice (₹)</span>
                <input
                  type="text"
                  value={newIgstChargedRupees}
                  onChange={(e) => setNewIgstChargedRupees(e.target.value)}
                  className="w-full px-3 py-2 font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAddSupplyModalOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
              >
                Add Supply to LUT Tracker
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 3: Update Shipping Bill / FIRC / SEZ Endorsement Proof */}
      {editingSupply && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleSaveProof}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Update Rule 96A Proof — {editingSupply.inum}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {supplyTypeLabel(editingSupply.supplyType)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSupply(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close proof modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {(editingSupply.supplyType === 'EXPORT_GOODS_LUT' ||
                editingSupply.supplyType === 'EXPORT_WITH_IGST') && (
                <>
                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700">Port Code (6 chars)</span>
                    <input
                      type="text"
                      value={proofPortCode}
                      onChange={(e) => setProofPortCode(e.target.value.toUpperCase())}
                      placeholder="INNSA1"
                      className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700">Shipping Bill / Bill of Export No.</span>
                    <input
                      type="text"
                      value={proofShippingBillNo}
                      onChange={(e) => setProofShippingBillNo(e.target.value)}
                      placeholder="SB9042188"
                      className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700">Shipping Bill Date</span>
                    <input
                      type="date"
                      value={proofShippingBillDate}
                      onChange={(e) => setProofShippingBillDate(e.target.value)}
                      className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                    />
                  </label>
                </>
              )}

              {editingSupply.supplyType === 'EXPORT_SERVICES_LUT' && (
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">e-BRC / FIRC Reference No.</span>
                  <input
                    type="text"
                    value={proofBrcFircNo}
                    onChange={(e) => setProofBrcFircNo(e.target.value)}
                    placeholder="FIRC-HDFC-2026-8812"
                    className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                  />
                </label>
              )}

              {(editingSupply.supplyType === 'SEZ_UNIT_LUT' ||
                editingSupply.supplyType === 'SEZ_DEVELOPER_LUT') && (
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">SEZ Specified Officer Endorsement Ref.</span>
                  <input
                    type="text"
                    value={proofSezEndorsement}
                    onChange={(e) => setProofSezEndorsement(e.target.value)}
                    placeholder="SEZ/SO/2026/8841"
                    className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                  />
                </label>
              )}

              <label className="block space-y-1">
                <span className="font-medium text-slate-700">
                  Actual Export / Forex Realization / Endorsement Date
                </span>
                <input
                  type="date"
                  value={proofRealizationDate}
                  onChange={(e) => setProofRealizationDate(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md text-slate-900"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingSupply(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
              >
                Save Proof
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
