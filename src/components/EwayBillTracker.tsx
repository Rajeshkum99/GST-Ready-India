import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileJson,
  FileText,
  Filter,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Truck,
  Upload,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { formatInr, fromPaise } from '../../server/tax_engine/paise.ts';
import {
  buildNicEwayBillJson,
  computeEwayBillValidity,
  createEwayBillFromInvoice,
  DEFAULT_EWB_THRESHOLD_PAISE,
  isValidIndianVehicleNo,
  isValidPincode,
  parseRupeeAmountPaise,
  reconcileOutwardEwayBills,
  type EwayBillRecord,
  type EwbMatchStatus,
  type EwbTransactionType,
  type EwbTransportMode,
  type EwbVehicleType,
  type OutwardEwbCandidateInvoice,
  type TransportLogEntry,
} from '../../server/tax_engine/ewayBill.ts';
import { computeGstinCheckDigit } from '../../server/tax_engine/validators.ts';
import type { GstinProfile } from '../types/gst.ts';

interface EwayBillTrackerProps {
  profile: GstinProfile;
  isSignedIn: boolean;
  defaultFy?: string;
}

type TrackerSubTab = 'matching' | 'transport_logs' | 'ewb_register';
type MatchFilter = 'ALL' | 'ACTION_REQUIRED' | 'MATCHED' | 'EWB_MISSING' | 'MISMATCH';

const FY_OPTIONS = ['2026-27', '2025-26', '2024-25'];

const THRESHOLD_OPTIONS: { label: string; paise: number }[] = [
  { label: '₹50,000 (Standard Rule 138)', paise: DEFAULT_EWB_THRESHOLD_PAISE },
  { label: '₹1,00,000 (Intra-State Limit)', paise: 10_000_000 },
];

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

function matchStatusMeta(status: EwbMatchStatus): {
  label: string;
  classes: string;
} {
  switch (status) {
    case 'MATCHED':
      return {
        label: 'Matched',
        classes: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'EWB_MISSING':
      return {
        label: 'EWB Missing',
        classes: 'bg-rose-50 text-rose-800 border-rose-200',
      };
    case 'PART_B_PENDING':
      return {
        label: 'Part-B Pending',
        classes: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'VALUE_OR_GSTIN_MISMATCH':
      return {
        label: 'Value / GSTIN Diff',
        classes: 'bg-rose-50 text-rose-800 border-rose-200',
      };
    case 'TRANSPORT_MISMATCH':
      return {
        label: 'Transport Mismatch',
        classes: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'EXPIRED':
      return {
        label: 'EWB Expired',
        classes: 'bg-rose-50 text-rose-800 border-rose-200',
      };
  }
}

export function EwayBillTracker({
  profile,
  isSignedIn,
  defaultFy = '2026-27',
}: EwayBillTrackerProps) {
  const gstinKey = profile.gstin || 'DEMO_27AAPFU0939F1Z2';
  const ewbStorageKey = `gst_eway_bills_${gstinKey}`;
  const logStorageKey = `gst_transport_logs_${gstinKey}`;

  const [fy, setFy] = useState(defaultFy);
  const [thresholdPaise, setThresholdPaise] = useState<number>(DEFAULT_EWB_THRESHOLD_PAISE);
  const [subTab, setSubTab] = useState<TrackerSubTab>('matching');
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [outwardInvoices, setOutwardInvoices] = useState<OutwardEwbCandidateInvoice[]>([]);
  const [sandboxInvoices, setSandboxInvoices] = useState<OutwardEwbCandidateInvoice[]>([]);
  const [usingSandbox, setUsingSandbox] = useState(false);

  const [ewayBills, setEwayBills] = useState<EwayBillRecord[]>(() => {
    try {
      const saved = localStorage.getItem(ewbStorageKey);
      return saved ? (JSON.parse(saved) as EwayBillRecord[]) : [];
    } catch {
      return [];
    }
  });

  const [transportLogs, setTransportLogs] = useState<TransportLogEntry[]>(() => {
    try {
      const saved = localStorage.getItem(logStorageKey);
      return saved ? (JSON.parse(saved) as TransportLogEntry[]) : [];
    } catch {
      return [];
    }
  });

  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Generation / Update Part-B Modal state
  const [modalInvoice, setModalInvoice] = useState<OutwardEwbCandidateInvoice | null>(null);
  const [editingEwbId, setEditingEwbId] = useState<string | null>(null);
  const [fromPincode, setFromPincode] = useState('400001');
  const [toPincode, setToPincode] = useState('110001');
  const [transactionType, setTransactionType] = useState<EwbTransactionType>('REGULAR');
  const [transportMode, setTransportMode] = useState<EwbTransportMode>('ROAD');
  const [vehicleType, setVehicleType] = useState<EwbVehicleType>('REGULAR');
  const [distanceKm, setDistanceKm] = useState('450');
  const [vehicleNo, setVehicleNo] = useState('');
  const [transporterId, setTransporterId] = useState('');
  const [transporterName, setTransporterName] = useState('');
  const [lrNo, setLrNo] = useState('');
  const [lrDateIso, setLrDateIso] = useState('');
  const [ewbDateIso, setEwbDateIso] = useState('');
  const [customEwbNo, setCustomEwbNo] = useState('');
  const [generatePartAOnly, setGeneratePartAOnly] = useState(false);
  const [submittingEwb, setSubmittingEwb] = useState(false);
  const [modalErrors, setModalErrors] = useState<string[]>([]);

  // Transport Log Modal state
  const [showAddLogModal, setShowAddLogModal] = useState(false);
  const [newLogLrNo, setNewLogLrNo] = useState('');
  const [newLogDate, setNewLogDate] = useState(new Date().toISOString().slice(0, 10));
  const [newLogVehicle, setNewLogVehicle] = useState('');
  const [newLogTransporter, setNewLogTransporter] = useState('');
  const [newLogInvoiceNo, setNewLogInvoiceNo] = useState('');
  const [newLogEwbNo, setNewLogEwbNo] = useState('');
  const [newLogDistance, setNewLogDistance] = useState('320');
  const [newLogValRupees, setNewLogValRupees] = useState('');
  const [newLogStatus, setNewLogStatus] = useState<TransportLogEntry['deliveryStatus']>('IN_TRANSIT');
  const [newLogRemarks, setNewLogRemarks] = useState('');

  // Reload persisted EWBs and transport logs when active GSTIN changes
  useEffect(() => {
    try {
      const savedEwbs = localStorage.getItem(ewbStorageKey);
      setEwayBills(savedEwbs ? (JSON.parse(savedEwbs) as EwayBillRecord[]) : []);
      const savedLogs = localStorage.getItem(logStorageKey);
      setTransportLogs(savedLogs ? (JSON.parse(savedLogs) as TransportLogEntry[]) : []);
    } catch {
      setEwayBills([]);
      setTransportLogs([]);
    }
  }, [ewbStorageKey, logStorageKey]);

  const persistEwbs = (next: EwayBillRecord[]) => {
    setEwayBills(next);
    try {
      localStorage.setItem(ewbStorageKey, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const persistLogs = (next: TransportLogEntry[]) => {
    setTransportLogs(next);
    try {
      localStorage.setItem(logStorageKey, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const loadOutwardInvoices = async () => {
    if (!isSignedIn || !profile.gstin) {
      setOutwardInvoices([]);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams({ gstin: profile.gstin, fy });
      const res = await authFetch(`/api/eway-bill/outward-b2b?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load outward B2B invoices.');
      }
      const list = Array.isArray(data.invoices) ? (data.invoices as OutwardEwbCandidateInvoice[]) : [];
      setOutwardInvoices(list);
      if (list.length > 0) {
        setUsingSandbox(false);
      }
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load outward B2B invoices.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOutwardInvoices();
  }, [isSignedIn, profile.gstin, fy]);

  const effectiveInvoices = usingSandbox ? sandboxInvoices : outwardInvoices;

  const reconciliation = useMemo(() => {
    return reconcileOutwardEwayBills({
      invoices: effectiveInvoices,
      ewayBills,
      transportLogs,
      thresholdPaise,
    });
  }, [effectiveInvoices, ewayBills, transportLogs, thresholdPaise]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    return reconciliation.rows.filter((row) => {
      if (matchFilter === 'ACTION_REQUIRED' && row.status === 'MATCHED') return false;
      if (matchFilter === 'MATCHED' && row.status !== 'MATCHED') return false;
      if (matchFilter === 'EWB_MISSING' && row.status !== 'EWB_MISSING') return false;
      if (
        matchFilter === 'MISMATCH' &&
        row.status !== 'VALUE_OR_GSTIN_MISMATCH' &&
        row.status !== 'TRANSPORT_MISMATCH' &&
        row.status !== 'PART_B_PENDING' &&
        row.status !== 'EXPIRED'
      ) {
        return false;
      }

      if (q) {
        const hay = [
          row.inum,
          row.recipientGstin ?? '',
          row.ewb?.ewbNo ?? '',
          row.ewb?.vehicleNo ?? '',
          row.transportLog?.lrNo ?? '',
          row.transportLog?.vehicleNo ?? '',
        ]
          .join(' ')
          .toUpperCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [reconciliation.rows, matchFilter, searchQuery]);

  const openEwbModalForInvoice = (
    inv: OutwardEwbCandidateInvoice,
    existingEwb?: EwayBillRecord | null,
    linkedLog?: TransportLogEntry | null,
  ) => {
    setModalInvoice(inv);
    setEditingEwbId(existingEwb?.id ?? null);
    setFromPincode(existingEwb?.fromPincode ?? '400001');
    setToPincode(existingEwb?.toPincode ?? '110001');
    setTransactionType(existingEwb?.transactionType ?? 'REGULAR');
    setTransportMode(existingEwb?.transportMode ?? 'ROAD');
    setVehicleType(existingEwb?.vehicleType ?? 'REGULAR');
    setDistanceKm(
      String(existingEwb?.distanceKm ?? linkedLog?.distanceKm ?? 450),
    );
    setVehicleNo(existingEwb?.vehicleNo || linkedLog?.vehicleNo || '');
    setTransporterId(existingEwb?.transporterId || linkedLog?.transporterId || '');
    setTransporterName(existingEwb?.transporterName || linkedLog?.transporterName || '');
    setLrNo(existingEwb?.lrNo || linkedLog?.lrNo || '');
    setLrDateIso(existingEwb?.lrDateIso || linkedLog?.dispatchDateIso || inv.idt);
    setEwbDateIso(existingEwb?.ewbDateIso || inv.idt);
    setCustomEwbNo(existingEwb?.ewbNo || '');
    setGeneratePartAOnly(false);
    setModalErrors([]);
  };

  const validityPreview = useMemo(() => {
    const km = Math.max(1, Math.trunc(Number(distanceKm) || 1));
    return computeEwayBillValidity({
      ewbDateIso: ewbDateIso || new Date().toISOString().slice(0, 10),
      distanceKm: km,
      vehicleType,
    });
  }, [ewbDateIso, distanceKm, vehicleType]);

  const handleSubmitEwb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalInvoice) return;

    setModalErrors([]);
    setSubmittingEwb(true);

    const payload = {
      invoice: modalInvoice,
      fromPincode,
      toPincode,
      transactionType,
      transportMode,
      transporterId,
      transporterName,
      lrNo,
      lrDateIso,
      vehicleNo,
      vehicleType,
      distanceKm: Number(distanceKm) || 0,
      ewbDateIso,
      customEwbNo: customEwbNo.trim() || undefined,
      generatePartAOnly,
    };

    try {
      let generatedRecord: EwayBillRecord | null = null;
      let warnings: string[] = [];

      if (isSignedIn && !usingSandbox) {
        const res = await authFetch('/api/eway-bill/generate', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          setModalErrors(Array.isArray(data.errors) ? data.errors : [data.error || 'Validation failed.']);
          setSubmittingEwb(false);
          return;
        }
        generatedRecord = data.record as EwayBillRecord;
        warnings = Array.isArray(data.warnings) ? data.warnings : [];
      } else {
        const localRes = createEwayBillFromInvoice(payload);
        if (!localRes.valid || !localRes.record) {
          setModalErrors(localRes.errors);
          setSubmittingEwb(false);
          return;
        }
        generatedRecord = localRes.record;
        warnings = localRes.warnings;
      }

      if (generatedRecord) {
        const filtered = ewayBills.filter(
          (item) => item.id !== editingEwbId && item.invoiceId !== modalInvoice.id,
        );
        persistEwbs([generatedRecord, ...filtered]);
        setFeedback({
          type: 'ok',
          text: `Generated E-Way Bill ${generatedRecord.ewbNo} for ${generatedRecord.docNo} (${generatedRecord.status === 'PART_B_PENDING' ? 'Part-A saved, awaiting Part-B Vehicle' : `Vehicle ${generatedRecord.vehicleNo || generatedRecord.lrNo}, valid till ${generatedRecord.validUntilIso}`}).${warnings.length > 0 ? ` Note: ${warnings[0]}` : ''}`,
        });
        setModalInvoice(null);
      }
    } catch (err: unknown) {
      setModalErrors([err instanceof Error ? err.message : 'Failed to generate E-Way Bill.']);
    } finally {
      setSubmittingEwb(false);
    }
  };

  const handleCancelEwb = (id: string) => {
    const next = ewayBills.map((item) =>
      item.id === id ? { ...item, status: 'CANCELLED' as const } : item,
    );
    persistEwbs(next);
    setFeedback({ type: 'ok', text: 'Marked E-Way Bill as Cancelled in local register.' });
  };

  const handleAddTransportLog = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLogLrNo.trim() || !newLogVehicle.trim()) {
      setFeedback({ type: 'err', text: 'LR / Consignment Note No. and Vehicle No. are required.' });
      return;
    }

    const entry: TransportLogEntry = {
      id: `tlog_${Date.now()}`,
      lrNo: newLogLrNo.trim().toUpperCase(),
      dispatchDateIso: newLogDate,
      vehicleNo: newLogVehicle.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''),
      transporterName: newLogTransporter.trim() || 'Road Carrier',
      invoiceNo: newLogInvoiceNo.trim() || undefined,
      ewbNo: newLogEwbNo.trim() || undefined,
      distanceKm: Math.max(1, Math.trunc(Number(newLogDistance) || 100)),
      declaredConsignmentValuePaise: parseRupeeAmountPaise(newLogValRupees),
      deliveryStatus: newLogStatus,
      remarks: newLogRemarks.trim() || undefined,
    };

    persistLogs([entry, ...transportLogs]);
    setShowAddLogModal(false);
    setNewLogLrNo('');
    setNewLogVehicle('');
    setNewLogTransporter('');
    setNewLogInvoiceNo('');
    setNewLogEwbNo('');
    setNewLogValRupees('');
    setNewLogRemarks('');
    setFeedback({
      type: 'ok',
      text: `Logged transport dispatch ${entry.lrNo} (${entry.vehicleNo}) and re-ran 3-way EWB matching.`,
    });
  };

  const handleImportTransportCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length < 2) {
        setFeedback({ type: 'err', text: 'CSV must include a header row and at least one dispatch row.' });
        return;
      }

      const imported: TransportLogEntry[] = [];
      for (let i = 1; i < lines.length; i += 1) {
        const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
        if (cols.length < 4) continue;
        const [lr, dt, veh, transporter, invNo, ewb, dist, valInr, statusRaw] = cols;
        if (!lr || !veh) continue;
        const status: TransportLogEntry['deliveryStatus'] =
          statusRaw === 'DELIVERED' || statusRaw === 'HELD_CHECKPOST' ? statusRaw : 'IN_TRANSIT';
        imported.push({
          id: `tlog_csv_${Date.now()}_${i}`,
          lrNo: lr.toUpperCase(),
          dispatchDateIso: /^\d{4}-\d{2}-\d{2}$/.test(dt) ? dt : new Date().toISOString().slice(0, 10),
          vehicleNo: veh.toUpperCase().replace(/[^A-Z0-9]/g, ''),
          transporterName: transporter || 'Carrier',
          invoiceNo: invNo || undefined,
          ewbNo: ewb || undefined,
          distanceKm: Math.max(1, Math.trunc(Number(dist) || 200)),
          declaredConsignmentValuePaise: parseRupeeAmountPaise(valInr || '0'),
          deliveryStatus: status,
        });
      }

      if (imported.length === 0) {
        setFeedback({ type: 'err', text: 'No valid transport log rows parsed from CSV.' });
        return;
      }
      persistLogs([...imported, ...transportLogs]);
      setFeedback({ type: 'ok', text: `Imported ${imported.length} transport dispatch log(s) and updated 3-way matching.` });
    } catch {
      setFeedback({ type: 'err', text: 'Failed to read CSV file.' });
    }
  };

  const handleLoadInteractiveSimulation = () => {
    const validGstin = (prefix14: string) => `${prefix14}${computeGstinCheckDigit(prefix14)}`;
    const sup = profile.gstin || validGstin('27AAPFU0939F1Z');
    const simInvoices: OutwardEwbCandidateInvoice[] = [
      {
        id: 'sim-b2b-01',
        inum: 'INV/26-27/101',
        idt: '2026-04-14',
        docType: 'B2B',
        supplierGstin: sup,
        recipientGstin: validGstin('07AAACS5678G1Z'),
        pos: '07',
        valPaise: 17_700_000, // ₹1,77,000
        txvalPaise: 15_000_000,
        igstPaise: 2_700_000,
        cgstPaise: 0,
        sgstPaise: 0,
        cessPaise: 0,
        primaryHsn: '847130',
        primaryDesc: 'Industrial PLC Control Panels',
        qty: '15',
        uqc: 'NOS',
        rate: '18',
        docStatus: 'APPROVED',
      },
      {
        id: 'sim-b2b-02',
        inum: 'INV/26-27/102',
        idt: '2026-04-16',
        docType: 'B2B',
        supplierGstin: sup,
        recipientGstin: validGstin('29AABCS9999K1Z'),
        pos: '29',
        valPaise: 9_440_000, // ₹94,400 (> ₹50k, missing EWB!)
        txvalPaise: 8_000_000,
        igstPaise: 1_440_000,
        cgstPaise: 0,
        sgstPaise: 0,
        cessPaise: 0,
        primaryHsn: '853710',
        primaryDesc: 'Switchgear Assemblies',
        qty: '8',
        uqc: 'NOS',
        rate: '18',
        docStatus: 'APPROVED',
      },
      {
        id: 'sim-b2b-03',
        inum: 'INV/26-27/103',
        idt: '2026-04-18',
        docType: 'B2B',
        supplierGstin: sup,
        recipientGstin: validGstin('27AABCT1234F1Z'),
        pos: '27',
        valPaise: 14_160_000, // ₹1,41,600 (Vehicle mismatch in transport log)
        txvalPaise: 12_000_000,
        igstPaise: 0,
        cgstPaise: 1_080_000,
        sgstPaise: 1_080_000,
        cessPaise: 0,
        primaryHsn: '730890',
        primaryDesc: 'Fabricated Steel Racks',
        qty: '24',
        uqc: 'NOS',
        rate: '18',
        docStatus: 'APPROVED',
      },
      {
        id: 'sim-b2b-04',
        inum: 'INV/26-27/104',
        idt: '2026-04-19',
        docType: 'B2B',
        supplierGstin: sup,
        recipientGstin: validGstin('24AAACA4321L1Z'),
        pos: '24',
        valPaise: 3_540_000, // ₹35,400 (below threshold)
        txvalPaise: 3_000_000,
        igstPaise: 540_000,
        cgstPaise: 0,
        sgstPaise: 0,
        cessPaise: 0,
        primaryHsn: '854449',
        primaryDesc: 'Shielded Control Cables',
        qty: '300',
        uqc: 'MTR',
        rate: '18',
        docStatus: 'APPROVED',
      },
    ];

    const ewb1 = createEwayBillFromInvoice({
      invoice: simInvoices[0],
      fromPincode: '400001',
      toPincode: '110001',
      transactionType: 'REGULAR',
      transportMode: 'ROAD',
      transporterId: validGstin('27AAACR5055K1Z'),
      transporterName: 'SafeExpress Cargo',
      lrNo: 'LR-4401',
      lrDateIso: '2026-04-14',
      vehicleNo: 'MH12AB4567',
      vehicleType: 'REGULAR',
      distanceKm: 1380,
      ewbDateIso: '2026-04-14',
    }).record!;

    const ewb3 = createEwayBillFromInvoice({
      invoice: simInvoices[2],
      fromPincode: '400001',
      toPincode: '411001',
      transactionType: 'REGULAR',
      transportMode: 'ROAD',
      transporterName: 'Sahyadri Freight',
      lrNo: 'LR-4403',
      lrDateIso: '2026-04-18',
      vehicleNo: 'MH14CD8899',
      vehicleType: 'REGULAR',
      distanceKm: 165,
      ewbDateIso: '2026-04-18',
    }).record!;

    const simLogs: TransportLogEntry[] = [
      {
        id: 'sim-log-1',
        lrNo: 'LR-4401',
        dispatchDateIso: '2026-04-14',
        vehicleNo: 'MH12AB4567',
        transporterName: 'SafeExpress Cargo',
        invoiceNo: 'INV/26-27/101',
        ewbNo: ewb1.ewbNo,
        distanceKm: 1380,
        declaredConsignmentValuePaise: 17_700_000,
        deliveryStatus: 'DELIVERED',
        remarks: 'POD signed at Delhi Okhla hub',
      },
      {
        id: 'sim-log-2',
        lrNo: 'LR-4402',
        dispatchDateIso: '2026-04-16',
        vehicleNo: 'KA01EF2211',
        transporterName: 'TCI Freight',
        invoiceNo: 'INV/26-27/102',
        distanceKm: 980,
        declaredConsignmentValuePaise: 9_440_000,
        deliveryStatus: 'IN_TRANSIT',
        remarks: 'Dispatched without EWB Part-A/B',
      },
      {
        id: 'sim-log-3',
        lrNo: 'LR-4403',
        dispatchDateIso: '2026-04-18',
        vehicleNo: 'MH04XY1122', // Differs from EWB MH14CD8899
        transporterName: 'Sahyadri Freight',
        invoiceNo: 'INV/26-27/103',
        ewbNo: ewb3.ewbNo,
        distanceKm: 165,
        declaredConsignmentValuePaise: 14_160_000,
        deliveryStatus: 'IN_TRANSIT',
        remarks: 'Transshipped onto alternate vehicle at Khalapur toll',
      },
      {
        id: 'sim-log-orphan',
        lrNo: 'LR-4499',
        dispatchDateIso: '2026-04-20',
        vehicleNo: 'GJ05ZZ9090',
        transporterName: 'VRL Logistics',
        invoiceNo: 'CHALLAN-UNBILLED-09',
        distanceKm: 510,
        declaredConsignmentValuePaise: 6_850_000,
        deliveryStatus: 'HELD_CHECKPOST',
        remarks: 'High-value movement without matching outward B2B invoice',
      },
    ];

    setSandboxInvoices(simInvoices);
    setUsingSandbox(true);
    persistEwbs([ewb1, ewb3]);
    persistLogs(simLogs);
    setFeedback({
      type: 'ok',
      text: 'Loaded Rule 138 simulation dataset with 4 outward B2B invoices, 2 EWBs, and 4 high-value transport logs.',
    });
  };

  const activeEwbs = ewayBills.filter((e) => e.status !== 'CANCELLED');

  return (
    <div className="space-y-5">
      {/* Header & Controls */}
      <div className="glass-panel-elevated rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-medium text-indigo-700">
              Rule 138 CGST Compliance · NIC Portal JSON &amp; Dispatch Audit
            </div>
            <h2 className="text-xl font-bold tracking-tight text-slate-900">
              E-Way Bill Generation &amp; 3-Way Matching Tracker
            </h2>
            <p className="text-xs text-slate-600 max-w-3xl">
              Generate Part-A &amp; Part-B E-Way Bills directly from outward B2B invoices for{' '}
              <span className="font-mono font-semibold text-slate-900">
                {profile.gstin || 'Active GSTIN'}
              </span>
              , calculate statutory validity (200 km/day Regular · 20 km/day ODC), and reconcile against high-value transport logs.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadOutwardInvoices()}
              disabled={!isSignedIn || !profile.gstin || loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Sync Outward B2B
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeEwbs.length === 0) return;
                const payload = buildNicEwayBillJson(activeEwbs);
                triggerJsonDownload(`NIC_EWB_BULK_${gstinKey}_${fy}.json`, payload);
                setFeedback({
                  type: 'ok',
                  text: `Exported NIC E-Way Bill Bulk JSON for ${activeEwbs.length} active EWB(s).`,
                });
              }}
              disabled={activeEwbs.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <FileJson className="w-3.5 h-3.5" />
              Export NIC EWB JSON ({activeEwbs.length})
            </button>
          </div>
        </div>

        {/* Filters & Threshold Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-4 border-t border-slate-200/70">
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
            <span className="block text-xs font-medium text-slate-600">Rule 138 Threshold</span>
            <select
              value={thresholdPaise}
              onChange={(e) => setThresholdPaise(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
            >
              {THRESHOLD_OPTIONS.map((opt) => (
                <option key={opt.paise} value={opt.paise}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-xs font-medium text-slate-600">Search Invoice / Vehicle / EWB</span>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="INV-101, MH12AB..., GSTIN"
                className="w-full pl-8 pr-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
              />
            </div>
          </label>

          <div className="flex items-end justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowAddLogModal(true)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Log High-Value Dispatch
            </button>
          </div>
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

      {/* 5-Column Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="glass-panel rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">Mandatory B2B (&gt; Limit)</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
            {reconciliation.summary.mandatoryEwbCount} / {reconciliation.summary.totalB2bInvoicesCount}
          </div>
          <div className="text-xs font-mono tabular-nums text-slate-600">
            {formatInr(reconciliation.summary.mandatoryConsignmentValuePaise)}
          </div>
        </div>

        <div className="glass-panel rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">3-Way Matched</div>
          <div className="text-xl font-bold font-mono tabular-nums text-emerald-700">
            {reconciliation.summary.matchedCount}
          </div>
          <div className="text-xs text-slate-500">Compliant dispatches</div>
        </div>

        <div className="glass-panel rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">Missing EWB Risk</div>
          <div className="text-xl font-bold font-mono tabular-nums text-rose-700">
            {reconciliation.summary.missingEwbCount}
          </div>
          <div className="text-xs font-mono tabular-nums text-rose-700">
            {formatInr(reconciliation.summary.uncoveredRiskValuePaise)} exposed
          </div>
        </div>

        <div className="glass-panel rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">Part-B / Mismatches</div>
          <div className="text-xl font-bold font-mono tabular-nums text-amber-700">
            {reconciliation.summary.partBPendingCount +
              reconciliation.summary.valueOrGstinMismatchCount +
              reconciliation.summary.transportMismatchCount +
              reconciliation.summary.expiredCount}
          </div>
          <div className="text-xs text-slate-500">
            {reconciliation.summary.transportMismatchCount} transport · {reconciliation.summary.partBPendingCount} Part-B
          </div>
        </div>

        <div className="glass-panel rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">Unbilled Dispatch Logs</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
            {reconciliation.summary.orphanTransportLogsCount}
          </div>
          <div className="text-xs text-slate-500">High-value orphan LRs</div>
        </div>
      </div>

      {/* Sub-view Switcher */}
      <div className="glass-panel-elevated rounded-xl overflow-hidden">
        <div className="px-6 py-3 bg-slate-50/80 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/60 rounded-lg w-fit">
            <button
              type="button"
              onClick={() => setSubTab('matching')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'matching'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Outward B2B &amp; EWB Matching ({reconciliation.rows.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('transport_logs')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'transport_logs'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              High-Value Transport Logs ({transportLogs.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('ewb_register')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'ewb_register'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Generated EWB Register ({ewayBills.length})
            </button>
          </div>

          {subTab === 'matching' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-slate-400 mr-1" />
              {(
                [
                  ['ALL', 'All'],
                  ['ACTION_REQUIRED', 'Action Required'],
                  ['EWB_MISSING', 'Missing EWB'],
                  ['MISMATCH', 'Mismatch / Part-B'],
                  ['MATCHED', 'Matched'],
                ] as [MatchFilter, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMatchFilter(id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    matchFilter === id
                      ? 'bg-slate-900 text-white'
                      : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {subTab === 'transport_logs' && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap">
                <Upload className="w-3.5 h-3.5" />
                <span>Import Dispatch CSV</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => void handleImportTransportCsv(e)}
                  className="hidden"
                />
              </label>
            </div>
          )}
        </div>

        {/* SUB-TAB 1: 3-WAY MATCHING */}
        {subTab === 'matching' && (
          <div className="overflow-x-auto">
            {effectiveInvoices.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-4">
                <Truck className="w-9 h-9 text-slate-300 mx-auto" />
                <div className="space-y-1 max-w-md mx-auto">
                  <h3 className="text-sm font-semibold text-slate-900">
                    No Outward B2B Invoices Loaded for {fy}
                  </h3>
                  <p className="text-xs text-slate-600">
                    Upload outward B2B invoices in the Upload workspace or test Rule 138 generation and 3-way transport log matching with a realistic dataset.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleLoadInteractiveSimulation}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Load Interactive E-Way Bill Simulation
                  </button>
                </div>
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                    <th className="px-5 py-3">Outward B2B Invoice</th>
                    <th className="px-4 py-3 text-right">Invoice Value (₹)</th>
                    <th className="px-4 py-3">Linked E-Way Bill</th>
                    <th className="px-4 py-3">Transport Log</th>
                    <th className="px-4 py-3">Status &amp; Diagnostics</th>
                    <th className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredRows.map((row) => {
                    const inv = effectiveInvoices.find((i) => i.id === row.invoiceId)!;
                    const badge = matchStatusMeta(row.status);
                    return (
                      <tr key={row.invoiceId} className="hover:bg-slate-50/60 align-top">
                        <td className="px-5 py-3.5">
                          <div className="font-mono font-semibold text-slate-900">{row.inum}</div>
                          <div className="font-mono text-slate-500 mt-0.5">
                            {row.idt} · POS {row.pos}
                          </div>
                          <div className="font-mono text-slate-700 mt-0.5">
                            To: {row.recipientGstin}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {row.requiresEwb ? 'Mandatory (> ₹50k)' : 'Below Rule 138 limit'}
                          </div>
                        </td>

                        <td className="px-4 py-3.5 text-right font-mono tabular-nums">
                          <div className="font-semibold text-slate-900">
                            {formatInr(row.invoiceValPaise)}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Taxable {formatInr(row.taxableValPaise)}
                          </div>
                        </td>

                        <td className="px-4 py-3.5 font-mono">
                          {row.ewb ? (
                            <div className="space-y-0.5">
                              <div className="font-semibold text-slate-900">{row.ewb.ewbNo}</div>
                              <div className="text-[11px] text-slate-600">
                                {row.ewb.fromPincode} → {row.ewb.toPincode} ({row.ewb.distanceKm} km)
                              </div>
                              <div className="text-[11px] text-slate-500">
                                Valid till {row.ewb.validUntilIso} · {row.ewb.vehicleNo || 'No Vehicle'}
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-400">Not generated</span>
                          )}
                        </td>

                        <td className="px-4 py-3.5 font-mono">
                          {row.transportLog ? (
                            <div className="space-y-0.5">
                              <div className="font-semibold text-slate-900">
                                {row.transportLog.vehicleNo}
                              </div>
                              <div className="text-[11px] text-slate-600">
                                LR {row.transportLog.lrNo} · {row.transportLog.transporterName}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {row.transportLog.deliveryStatus.replace('_', ' ')} · {row.transportLog.dispatchDateIso}
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-400">No dispatch log</span>
                          )}
                        </td>

                        <td className="px-4 py-3.5 max-w-xs">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded ${badge.classes}`}
                          >
                            {row.status === 'MATCHED' ? (
                              <CheckCircle2 className="w-3 h-3" />
                            ) : row.riskLevel === 'HIGH' ? (
                              <ShieldAlert className="w-3 h-3" />
                            ) : (
                              <Clock className="w-3 h-3" />
                            )}
                            {badge.label}
                          </span>
                          <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
                            {row.discrepancies[0] ?? row.recommendedAction}
                          </p>
                        </td>

                        <td className="px-5 py-3.5 text-right whitespace-nowrap space-x-2">
                          {!row.ewb ? (
                            <button
                              type="button"
                              onClick={() => openEwbModalForInvoice(inv, null, row.transportLog)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded hover:bg-slate-800 cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                              Generate EWB
                            </button>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEwbModalForInvoice(inv, row.ewb, row.transportLog)}
                                className="px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                              >
                                {row.status === 'PART_B_PENDING' || row.status === 'TRANSPORT_MISMATCH'
                                  ? 'Update Part-B'
                                  : 'Edit EWB'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!row.ewb) return;
                                  triggerJsonDownload(
                                    `EWB_${row.ewb.ewbNo}_${row.inum.replace(/[^A-Z0-9]/gi, '_')}.json`,
                                    buildNicEwayBillJson([row.ewb]),
                                  );
                                }}
                                title="Download NIC EWB JSON"
                                className="p-1.5 text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {/* Orphan Transport Logs Alert */}
            {reconciliation.orphanTransportLogs.length > 0 && (
              <div className="border-t border-rose-200 bg-rose-50/60 px-6 py-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-rose-900">
                  <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
                  <span>
                    {reconciliation.orphanTransportLogs.length} High-Value Transport Log(s) Have No Matching Outward B2B Invoice
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {reconciliation.orphanTransportLogs.map((log) => (
                    <div
                      key={log.id}
                      className="bg-white/90 border border-rose-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="font-mono">
                        <span className="font-semibold text-slate-900">
                          LR {log.lrNo} · {log.vehicleNo}
                        </span>
                        <div className="text-[11px] text-slate-600 mt-0.5">
                          Ref: {log.invoiceNo || 'Unspecified'} · {log.transporterName} ({log.deliveryStatus})
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums font-semibold text-rose-800">
                        {formatInr(log.declaredConsignmentValuePaise)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* SUB-TAB 2: HIGH-VALUE TRANSPORT LOGS */}
        {subTab === 'transport_logs' && (
          <div className="overflow-x-auto">
            {transportLogs.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-3">
                <Truck className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="text-xs text-slate-600 max-w-md mx-auto">
                  No transport dispatch logs recorded yet. Log road/rail/air dispatches manually or import your logistics register CSV (`lrNo,dispatchDate,vehicleNo,transporterName,invoiceNo,ewbNo,distanceKm,valueInr,status`).
                </p>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddLogModal(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Transport Log
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadInteractiveSimulation}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                  >
                    Load Simulation Logs
                  </button>
                </div>
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                    <th className="px-5 py-3">LR / Consignment No.</th>
                    <th className="px-4 py-3">Dispatch Date</th>
                    <th className="px-4 py-3">Vehicle No.</th>
                    <th className="px-4 py-3">Carrier</th>
                    <th className="px-4 py-3">Invoice / EWB Ref</th>
                    <th className="px-4 py-3 text-right">Distance</th>
                    <th className="px-4 py-3 text-right">Consignment (₹)</th>
                    <th className="px-4 py-3">Transit State</th>
                    <th className="px-5 py-3 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 font-mono">
                  {transportLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/60">
                      <td className="px-5 py-3 font-semibold text-slate-900">{log.lrNo}</td>
                      <td className="px-4 py-3 tabular-nums text-slate-700">{log.dispatchDateIso}</td>
                      <td className="px-4 py-3 font-semibold text-slate-900">{log.vehicleNo}</td>
                      <td className="px-4 py-3 font-sans text-slate-700">{log.transporterName}</td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>{log.invoiceNo || '—'}</div>
                        {log.ewbNo && <div className="text-[11px] text-slate-500">EWB {log.ewbNo}</div>}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-right text-slate-700">
                        {log.distanceKm} km
                      </td>
                      <td className="px-4 py-3 tabular-nums text-right font-semibold text-slate-900">
                        {formatInr(log.declaredConsignmentValuePaise)}
                      </td>
                      <td className="px-4 py-3 font-sans">
                        <span
                          className={`inline-block px-2 py-0.5 text-[11px] font-medium border rounded ${
                            log.deliveryStatus === 'DELIVERED'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : log.deliveryStatus === 'HELD_CHECKPOST'
                                ? 'bg-rose-50 text-rose-800 border-rose-200'
                                : 'bg-sky-50 text-sky-800 border-sky-200'
                          }`}
                        >
                          {log.deliveryStatus.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => persistLogs(transportLogs.filter((item) => item.id !== log.id))}
                          className="p-1.5 text-slate-400 hover:text-rose-700 cursor-pointer"
                          aria-label={`Delete log ${log.lrNo}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* SUB-TAB 3: GENERATED EWB REGISTER */}
        {subTab === 'ewb_register' && (
          <div className="overflow-x-auto">
            {ewayBills.length === 0 ? (
              <div className="px-6 py-12 text-center text-xs text-slate-500">
                No E-Way Bills generated yet. Click "Generate EWB" next to any Outward B2B invoice in the Matching tab.
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                    <th className="px-5 py-3">12-Digit EWB No.</th>
                    <th className="px-4 py-3">Invoice · Recipient</th>
                    <th className="px-4 py-3">Route &amp; Mode</th>
                    <th className="px-4 py-3">Part-B Vehicle / LR</th>
                    <th className="px-4 py-3">Validity (Rule 138)</th>
                    <th className="px-4 py-3 text-right">Consignment Value</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 font-mono">
                  {ewayBills.map((ewb) => (
                    <tr
                      key={ewb.id}
                      className={ewb.status === 'CANCELLED' ? 'opacity-55 bg-slate-50/40' : 'hover:bg-slate-50/60'}
                    >
                      <td className="px-5 py-3">
                        <div className="font-semibold text-slate-900">{ewb.ewbNo}</div>
                        <div className="text-[11px] font-sans text-slate-600 mt-0.5">
                          {ewb.status.replace('_', ' ')}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{ewb.docNo}</div>
                        <div className="text-[11px] text-slate-600">{ewb.recipientGstin}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>
                          {ewb.fromPincode} → {ewb.toPincode}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {ewb.transportMode} · {ewb.vehicleType} · {ewb.distanceKm} km
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <div className="font-semibold text-slate-900">
                          {ewb.vehicleNo || 'PART-B PENDING'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {ewb.lrNo ? `LR ${ewb.lrNo}` : ewb.transporterName}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>Gen: {ewb.ewbDateIso}</div>
                        <div className="text-[11px] text-slate-600">
                          Exp: {ewb.validUntilIso} ({ewb.validityDays}d)
                        </div>
                      </td>
                      <td className="px-4 py-3 tabular-nums text-right font-semibold text-slate-900">
                        {formatInr(ewb.totalValuePaise)}
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap space-x-2 font-sans">
                        {ewb.status !== 'CANCELLED' && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                triggerJsonDownload(
                                  `EWB_${ewb.ewbNo}_${ewb.docNo.replace(/[^A-Z0-9]/gi, '_')}.json`,
                                  buildNicEwayBillJson([ewb]),
                                )
                              }
                              className="px-2.5 py-1 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                            >
                              NIC JSON
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancelEwb(ewb.id)}
                              className="px-2.5 py-1 text-xs font-medium text-rose-700 bg-white border border-rose-200 rounded hover:bg-rose-50 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      {/* GENERATE / UPDATE PART-B E-WAY BILL MODAL */}
      {modalInvoice && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
        >
          <form
            onSubmit={(e) => void handleSubmitEwb(e)}
            className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full shadow-xl overflow-hidden my-auto"
          >
            <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {editingEwbId ? 'Update Part-B / E-Way Bill' : 'Generate E-Way Bill (Part-A & Part-B)'}
                </h3>
                <p className="text-xs font-mono text-slate-600 mt-0.5">
                  Invoice {modalInvoice.inum} ({modalInvoice.idt}) · {formatInr(modalInvoice.valPaise)} · HSN {modalInvoice.primaryHsn}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalInvoice(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded cursor-pointer"
                aria-label="Close E-Way Bill modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto text-xs">
              {modalErrors.length > 0 && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-900 space-y-1">
                  {modalErrors.map((err, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-700 shrink-0" />
                      <span>{err}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Part-A Summary Banner */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-lg font-mono">
                <div>
                  <div className="text-[11px] font-sans text-slate-500">Supplier GSTIN</div>
                  <div className="font-semibold text-slate-900 truncate">{modalInvoice.supplierGstin}</div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500">Recipient GSTIN</div>
                  <div className="font-semibold text-slate-900 truncate">
                    {modalInvoice.recipientGstin ?? 'Unregistered'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500">Taxable · Tax</div>
                  <div className="text-slate-900 tabular-nums">
                    ₹{fromPaise(modalInvoice.txvalPaise)} · ₹{fromPaise(modalInvoice.valPaise - modalInvoice.txvalPaise)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500">Consignment Total</div>
                  <div className="font-bold text-slate-900 tabular-nums">
                    {formatInr(modalInvoice.valPaise)}
                  </div>
                </div>
              </div>

              {/* Part-A Routing & PINs */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Dispatch From PIN</span>
                  <input
                    type="text"
                    maxLength={6}
                    value={fromPincode}
                    onChange={(e) => setFromPincode(e.target.value)}
                    className={`w-full px-3 py-2 font-mono bg-white border rounded-md ${
                      fromPincode && !isValidPincode(fromPincode)
                        ? 'border-rose-400'
                        : 'border-slate-200'
                    }`}
                    required
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Ship To PIN</span>
                  <input
                    type="text"
                    maxLength={6}
                    value={toPincode}
                    onChange={(e) => setToPincode(e.target.value)}
                    className={`w-full px-3 py-2 font-mono bg-white border rounded-md ${
                      toPincode && !isValidPincode(toPincode)
                        ? 'border-rose-400'
                        : 'border-slate-200'
                    }`}
                    required
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Transaction Type</span>
                  <select
                    value={transactionType}
                    onChange={(e) => setTransactionType(e.target.value as EwbTransactionType)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md"
                  >
                    <option value="REGULAR">Regular</option>
                    <option value="BILL_TO_SHIP_TO">Bill To - Ship To</option>
                    <option value="BILL_FROM_DISPATCH_FROM">Bill From - Dispatch From</option>
                    <option value="COMBINATION">Combination (4-Party)</option>
                  </select>
                </label>
              </div>

              {/* Part-B Transport Details */}
              <div className="space-y-3 pt-2 border-t border-slate-200">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">Part-B Logistics &amp; Validity</span>
                  <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={generatePartAOnly}
                      onChange={(e) => setGeneratePartAOnly(e.target.checked)}
                    />
                    <span>Part-A Only (Update Vehicle later)</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Mode</span>
                    <select
                      value={transportMode}
                      onChange={(e) => setTransportMode(e.target.value as EwbTransportMode)}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md"
                    >
                      <option value="ROAD">Road</option>
                      <option value="RAIL">Rail</option>
                      <option value="AIR">Air</option>
                      <option value="SHIP">Ship</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Vehicle Type</span>
                    <select
                      value={vehicleType}
                      onChange={(e) => setVehicleType(e.target.value as EwbVehicleType)}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md"
                    >
                      <option value="REGULAR">Regular (200 km/day)</option>
                      <option value="ODC">ODC (20 km/day)</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Approx Distance (km)</span>
                    <input
                      type="number"
                      min={1}
                      max={4000}
                      value={distanceKm}
                      onChange={(e) => setDistanceKm(e.target.value)}
                      className="w-full px-3 py-2 font-mono tabular-nums bg-white border border-slate-200 rounded-md"
                      required
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">EWB Date</span>
                    <input
                      type="date"
                      value={ewbDateIso}
                      onChange={(e) => setEwbDateIso(e.target.value)}
                      className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md"
                      required
                    />
                  </label>
                </div>

                {!generatePartAOnly && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="font-medium text-slate-700">Vehicle No. (RTO Format)</span>
                      <input
                        type="text"
                        value={vehicleNo}
                        onChange={(e) => setVehicleNo(e.target.value.toUpperCase())}
                        placeholder="MH12AB1234"
                        className={`w-full px-3 py-2 font-mono bg-white border rounded-md ${
                          vehicleNo && !isValidIndianVehicleNo(vehicleNo)
                            ? 'border-amber-400'
                            : 'border-slate-200'
                        }`}
                      />
                    </label>

                    <label className="space-y-1">
                      <span className="font-medium text-slate-700">Transporter Name</span>
                      <input
                        type="text"
                        value={transporterName}
                        onChange={(e) => setTransporterName(e.target.value)}
                        placeholder="e.g. SafeExpress Cargo"
                        className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md"
                      />
                    </label>

                    <label className="space-y-1">
                      <span className="font-medium text-slate-700">Transporter ID (GSTIN / TRANSIN)</span>
                      <input
                        type="text"
                        maxLength={15}
                        value={transporterId}
                        onChange={(e) => setTransporterId(e.target.value.toUpperCase())}
                        placeholder="Optional 15-char ID"
                        className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md"
                      />
                    </label>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">LR / RR / AWB No.</span>
                        <input
                          type="text"
                          value={lrNo}
                          onChange={(e) => setLrNo(e.target.value)}
                          placeholder="LR-88912"
                          className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">LR Date</span>
                        <input
                          type="date"
                          value={lrDateIso}
                          onChange={(e) => setLrDateIso(e.target.value)}
                          className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md"
                        />
                      </label>
                    </div>
                  </div>
                )}

                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">
                    Existing 12-Digit NIC EWB No. (leave blank to auto-assign)
                  </span>
                  <input
                    type="text"
                    maxLength={12}
                    value={customEwbNo}
                    onChange={(e) => setCustomEwbNo(e.target.value.replace(/\D/g, ''))}
                    placeholder="Auto-generated 12-digit EWB No. if empty"
                    className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-md"
                  />
                </label>

                <div className="px-4 py-2.5 bg-indigo-50/70 border border-indigo-200 rounded-lg flex items-center justify-between text-indigo-950">
                  <span>Rule 138(10) Statutory Validity</span>
                  <span className="font-mono font-semibold">
                    {validityPreview.validityDays} day(s) · Valid till {validityPreview.validUntilIso}
                  </span>
                </div>
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalInvoice(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingEwb}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                {submittingEwb ? 'Generating...' : editingEwbId ? 'Update E-Way Bill' : 'Generate E-Way Bill'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADD TRANSPORT LOG MODAL */}
      {showAddLogModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleAddTransportLog}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full shadow-xl overflow-hidden"
          >
            <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Log High-Value Transport Dispatch</h3>
              <button
                type="button"
                onClick={() => setShowAddLogModal(false)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                aria-label="Close dispatch log modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">LR / Consignment No.</span>
                  <input
                    type="text"
                    required
                    value={newLogLrNo}
                    onChange={(e) => setNewLogLrNo(e.target.value)}
                    placeholder="LR-4510"
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Dispatch Date</span>
                  <input
                    type="date"
                    required
                    value={newLogDate}
                    onChange={(e) => setNewLogDate(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Vehicle Number</span>
                  <input
                    type="text"
                    required
                    value={newLogVehicle}
                    onChange={(e) => setNewLogVehicle(e.target.value.toUpperCase())}
                    placeholder="MH12AB4567"
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Carrier / Transporter</span>
                  <input
                    type="text"
                    value={newLogTransporter}
                    onChange={(e) => setNewLogTransporter(e.target.value)}
                    placeholder="SafeExpress / VRL"
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Linked Invoice No.</span>
                  <input
                    type="text"
                    value={newLogInvoiceNo}
                    onChange={(e) => setNewLogInvoiceNo(e.target.value)}
                    placeholder="INV/26-27/101"
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">12-Digit EWB No. (if any)</span>
                  <input
                    type="text"
                    maxLength={12}
                    value={newLogEwbNo}
                    onChange={(e) => setNewLogEwbNo(e.target.value.replace(/\D/g, ''))}
                    placeholder="Optional"
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Consignment Value (₹)</span>
                  <input
                    type="text"
                    required
                    value={newLogValRupees}
                    onChange={(e) => setNewLogValRupees(e.target.value)}
                    placeholder="118000"
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Distance (km)</span>
                  <input
                    type="number"
                    min={1}
                    value={newLogDistance}
                    onChange={(e) => setNewLogDistance(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-200 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Transit Status</span>
                  <select
                    value={newLogStatus}
                    onChange={(e) =>
                      setNewLogStatus(e.target.value as TransportLogEntry['deliveryStatus'])
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  >
                    <option value="IN_TRANSIT">In Transit</option>
                    <option value="DELIVERED">Delivered</option>
                    <option value="HELD_CHECKPOST">Held at Checkpost</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700">Remarks / POD Reference</span>
                <input
                  type="text"
                  value={newLogRemarks}
                  onChange={(e) => setNewLogRemarks(e.target.value)}
                  placeholder="Optional checkpoint or POD note"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </label>
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddLogModal(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
              >
                Save Dispatch Log
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
