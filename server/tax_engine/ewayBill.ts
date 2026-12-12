/**
 * Pure TypeScript E-Way Bill (Rule 138 CGST Rules) Generator, Validator & 3-Way Matching Engine.
 * Links Outward B2B Invoices, NIC E-Way Bills (Part-A & Part-B), and High-Value Transport Logs.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * All monetary arithmetic executes strictly in integer paise.
 */

import { fromPaise, toPaise } from './paise.ts';
import { isValidGstin, normalizeInum } from './validators.ts';

export const DEFAULT_EWB_THRESHOLD_PAISE = 5_000_000; // ₹50,000 per Rule 138(1)
export const REGULAR_KM_PER_DAY = 200; // Rule 138(10) Non-ODC
export const ODC_KM_PER_DAY = 20; // Rule 138(10) Over Dimensional Cargo

export type EwbTransportMode = 'ROAD' | 'RAIL' | 'AIR' | 'SHIP';
export type EwbVehicleType = 'REGULAR' | 'ODC';
export type EwbTransactionType =
  | 'REGULAR'
  | 'BILL_TO_SHIP_TO'
  | 'BILL_FROM_DISPATCH_FROM'
  | 'COMBINATION';

export type EwbRecordStatus = 'ACTIVE' | 'PART_B_PENDING' | 'CANCELLED' | 'EXPIRED';

export type EwbMatchStatus =
  | 'MATCHED'
  | 'EWB_MISSING'
  | 'PART_B_PENDING'
  | 'VALUE_OR_GSTIN_MISMATCH'
  | 'TRANSPORT_MISMATCH'
  | 'EXPIRED';

export type EwbRiskLevel = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';

export interface OutwardEwbCandidateInvoice {
  id: string;
  inum: string;
  idt: string; // YYYY-MM-DD
  docType: string;
  supplierGstin: string;
  recipientGstin: string | null;
  pos: string; // 2-digit state code
  valPaise: number;
  txvalPaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  primaryHsn: string;
  primaryDesc: string;
  qty: string;
  uqc: string;
  rate: string;
  docStatus: string;
}

export interface EwayBillRecord {
  id: string;
  ewbNo: string; // 12-digit NIC EWB number
  ewbDateIso: string; // YYYY-MM-DD
  validUntilIso: string; // YYYY-MM-DD
  validityDays: number;
  status: EwbRecordStatus;
  invoiceId: string | null;
  supplierGstin: string;
  recipientGstin: string;
  docNo: string;
  docDateIso: string; // YYYY-MM-DD
  docType: 'INV' | 'CHL' | 'CRN' | 'DBN';
  fromPincode: string;
  toPincode: string;
  fromStateCode: string;
  toStateCode: string;
  taxableValuePaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  totalValuePaise: number;
  primaryHsn: string;
  primaryDesc: string;
  qty: number;
  uqc: string;
  taxRate: number;
  transactionType: EwbTransactionType;
  transportMode: EwbTransportMode;
  transporterId: string;
  transporterName: string;
  lrNo: string;
  lrDateIso: string;
  vehicleNo: string;
  vehicleType: EwbVehicleType;
  distanceKm: number;
  createdAtIso: string;
}

export interface TransportLogEntry {
  id: string;
  lrNo: string;
  dispatchDateIso: string; // YYYY-MM-DD
  vehicleNo: string;
  transporterName: string;
  transporterId?: string;
  invoiceNo?: string;
  ewbNo?: string;
  originPincode?: string;
  destinationPincode?: string;
  distanceKm: number;
  declaredConsignmentValuePaise: number;
  deliveryStatus: 'IN_TRANSIT' | 'DELIVERED' | 'HELD_CHECKPOST';
  remarks?: string;
}

export interface EwbGenerationInput {
  invoice: OutwardEwbCandidateInvoice;
  fromPincode: string;
  toPincode: string;
  transactionType: EwbTransactionType;
  transportMode: EwbTransportMode;
  transporterId?: string;
  transporterName?: string;
  lrNo?: string;
  lrDateIso?: string;
  vehicleNo?: string;
  vehicleType: EwbVehicleType;
  distanceKm: number;
  ewbDateIso?: string;
  customEwbNo?: string;
  generatePartAOnly?: boolean;
}

export interface EwbGenerationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  record: EwayBillRecord | null;
}

export interface EwbReconciliationRow {
  invoiceId: string;
  inum: string;
  idt: string;
  recipientGstin: string | null;
  pos: string;
  invoiceValPaise: number;
  taxableValPaise: number;
  requiresEwb: boolean;
  status: EwbMatchStatus;
  riskLevel: EwbRiskLevel;
  ewb: EwayBillRecord | null;
  transportLog: TransportLogEntry | null;
  valueDeltaPaise: number;
  discrepancies: string[];
  recommendedAction: string;
}

export interface EwbReconciliationSummary {
  thresholdPaise: number;
  totalB2bInvoicesCount: number;
  mandatoryEwbCount: number;
  matchedCount: number;
  missingEwbCount: number;
  partBPendingCount: number;
  valueOrGstinMismatchCount: number;
  transportMismatchCount: number;
  expiredCount: number;
  orphanTransportLogsCount: number;
  mandatoryConsignmentValuePaise: number;
  uncoveredRiskValuePaise: number;
}

export interface EwbReconciliationResult {
  summary: EwbReconciliationSummary;
  rows: EwbReconciliationRow[];
  orphanTransportLogs: TransportLogEntry[];
}

export function isValidPincode(pin: string): boolean {
  return /^[1-9][0-9]{5}$/.test(pin.trim());
}

export function normalizeVehicleNo(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidIndianVehicleNo(raw: string): boolean {
  const norm = normalizeVehicleNo(raw);
  if (!norm) return false;
  // Standard Indian RTO format (e.g. MH12AB1234, DL01C1234) or Bharat Series (22BH1234AA)
  return /^([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$/.test(norm);
}

export function isValidTransporterId(raw: string): boolean {
  const clean = raw.trim().toUpperCase();
  if (!clean) return false;
  if (isValidGstin(clean)) return true;
  // 15-character TRANSIN format issued to unregistered transporters on EWB portal
  return /^[0-9]{2}[A-Z0-9]{13}$/.test(clean);
}

export function isValidEwbNumber(raw: string): boolean {
  return /^[0-9]{12}$/.test(raw.trim());
}

export function computeEwayBillValidity(params: {
  ewbDateIso: string;
  distanceKm: number;
  vehicleType: EwbVehicleType;
}): { validityDays: number; validUntilIso: string } {
  const km = Math.max(1, Math.trunc(params.distanceKm));
  const divisor = params.vehicleType === 'ODC' ? ODC_KM_PER_DAY : REGULAR_KM_PER_DAY;
  const validityDays = Math.max(1, Math.ceil(km / divisor));

  const baseMs = Date.parse(`${params.ewbDateIso}T00:00:00Z`);
  if (!Number.isFinite(baseMs)) {
    return { validityDays, validUntilIso: params.ewbDateIso };
  }
  const expiryDate = new Date(baseMs + validityDays * 86_400_000);
  return {
    validityDays,
    validUntilIso: expiryDate.toISOString().slice(0, 10),
  };
}

function deterministicTwelveDigitEwbNo(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const partA = String(100000 + (Math.abs(h1) % 899999));
  const partB = String(100000 + (Math.abs(h2) % 899999));
  // Prefix with '34' (standard NIC outward EWB range pattern) + 10 digits = 12 digits
  return `34${partA.slice(0, 5)}${partB.slice(0, 5)}`;
}

function isoToDdmmyyyy(iso: string): string {
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function createEwayBillFromInvoice(input: EwbGenerationInput): EwbGenerationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const inv = input.invoice;
  const recipient = (inv.recipientGstin ?? '').trim().toUpperCase();
  if (!isValidGstin(inv.supplierGstin)) {
    errors.push(`Invalid Supplier GSTIN "${inv.supplierGstin}".`);
  }
  if (!recipient || !isValidGstin(recipient)) {
    errors.push('Outward B2B E-Way Bill requires a valid 15-character Recipient GSTIN.');
  }

  const fromPin = input.fromPincode.trim();
  const toPin = input.toPincode.trim();
  if (!isValidPincode(fromPin)) {
    errors.push('Dispatch From Pincode must be a valid 6-digit Indian PIN code.');
  }
  if (!isValidPincode(toPin)) {
    errors.push('Ship To Pincode must be a valid 6-digit Indian PIN code.');
  }

  const distanceKm = Math.trunc(Number(input.distanceKm));
  if (!Number.isFinite(distanceKm) || distanceKm < 1 || distanceKm > 4000) {
    errors.push('Approximate transport distance must be between 1 and 4,000 km.');
  }

  const transporterId = (input.transporterId ?? '').trim().toUpperCase();
  if (transporterId && !isValidTransporterId(transporterId)) {
    errors.push('Transporter ID must be a valid 15-character GSTIN or TRANSIN.');
  }

  const vehicleNorm = normalizeVehicleNo(input.vehicleNo ?? '');
  const lrNo = (input.lrNo ?? '').trim();
  const partAOnly = Boolean(input.generatePartAOnly);

  if (!partAOnly) {
    if (input.transportMode === 'ROAD') {
      if (!vehicleNorm && !transporterId) {
        errors.push('For Road transport Part-B, enter a valid Vehicle Number or Transporter ID.');
      }
      if (vehicleNorm && !isValidIndianVehicleNo(vehicleNorm)) {
        errors.push(`Vehicle number "${input.vehicleNo}" does not match Indian RTO format (e.g. MH12AB1234).`);
      }
    } else if (!lrNo) {
      errors.push(`For ${input.transportMode} transport, Transporter Document (RR/AWB/BL) number is required.`);
    }
  }

  const customEwbNo = (input.customEwbNo ?? '').trim();
  if (customEwbNo && !isValidEwbNumber(customEwbNo)) {
    errors.push('NIC E-Way Bill Number must be exactly 12 numeric digits.');
  }

  if (inv.valPaise <= DEFAULT_EWB_THRESHOLD_PAISE) {
    warnings.push(
      `Consignment value is ₹${fromPaise(inv.valPaise)} (≤ ₹50,000 Rule 138 mandatory threshold). Generation is optional unless state notification requires it.`,
    );
  }

  if (errors.length > 0) {
    return { valid: false, errors, warnings, record: null };
  }

  const ewbDateIso = (input.ewbDateIso && /^\d{4}-\d{2}-\d{2}$/.test(input.ewbDateIso))
    ? input.ewbDateIso
    : inv.idt;

  const { validityDays, validUntilIso } = computeEwayBillValidity({
    ewbDateIso,
    distanceKm,
    vehicleType: input.vehicleType,
  });

  const ewbNo =
    customEwbNo ||
    deterministicTwelveDigitEwbNo(`${inv.supplierGstin}|${normalizeInum(inv.inum)}|${ewbDateIso}|${inv.valPaise}`);

  const docTypeMapped: EwayBillRecord['docType'] =
    inv.docType === 'CREDIT_NOTE'
      ? 'CRN'
      : inv.docType === 'DEBIT_NOTE'
        ? 'DBN'
        : 'INV';

  const status: EwbRecordStatus =
    partAOnly || (input.transportMode === 'ROAD' && !vehicleNorm)
      ? 'PART_B_PENDING'
      : 'ACTIVE';

  const record: EwayBillRecord = {
    id: `ewb_${ewbNo}_${inv.id.slice(0, 8)}`,
    ewbNo,
    ewbDateIso,
    validUntilIso,
    validityDays,
    status,
    invoiceId: inv.id,
    supplierGstin: inv.supplierGstin,
    recipientGstin: recipient,
    docNo: inv.inum,
    docDateIso: inv.idt,
    docType: docTypeMapped,
    fromPincode: fromPin,
    toPincode: toPin,
    fromStateCode: inv.supplierGstin.slice(0, 2),
    toStateCode: inv.pos || recipient.slice(0, 2),
    taxableValuePaise: inv.txvalPaise,
    igstPaise: inv.igstPaise,
    cgstPaise: inv.cgstPaise,
    sgstPaise: inv.sgstPaise,
    cessPaise: inv.cessPaise,
    totalValuePaise: inv.valPaise,
    primaryHsn: inv.primaryHsn || '9999',
    primaryDesc: inv.primaryDesc || 'Taxable Goods',
    qty: Number(inv.qty) || 1,
    uqc: inv.uqc || 'NOS',
    taxRate: Number(inv.rate) || 18,
    transactionType: input.transactionType,
    transportMode: input.transportMode,
    transporterId,
    transporterName: (input.transporterName ?? '').trim() || 'Self / Direct Dispatch',
    lrNo,
    lrDateIso: input.lrDateIso || ewbDateIso,
    vehicleNo: vehicleNorm,
    vehicleType: input.vehicleType,
    distanceKm,
    createdAtIso: new Date().toISOString(),
  };

  return {
    valid: true,
    errors: [],
    warnings,
    record,
  };
}

export function reconcileOutwardEwayBills(params: {
  invoices: ReadonlyArray<OutwardEwbCandidateInvoice>;
  ewayBills: ReadonlyArray<EwayBillRecord>;
  transportLogs: ReadonlyArray<TransportLogEntry>;
  thresholdPaise?: number;
  referenceDateIso?: string;
  tolerancePaise?: number;
}): EwbReconciliationResult {
  const thresholdPaise = params.thresholdPaise ?? DEFAULT_EWB_THRESHOLD_PAISE;
  const tolerancePaise = params.tolerancePaise ?? 100; // ₹1 rounding tolerance
  const refDateIso = params.referenceDateIso ?? new Date().toISOString().slice(0, 10);

  // Focus on B2B / registered outward invoices (and any credit/debit/invoice with recipient GSTIN)
  const b2bInvoices = params.invoices.filter((inv) => Boolean(inv.recipientGstin && inv.recipientGstin.trim()));

  const ewbByInvoiceId = new Map<string, EwayBillRecord>();
  const ewbByNormInum = new Map<string, EwayBillRecord>();
  for (const ewb of params.ewayBills) {
    if (ewb.status === 'CANCELLED') continue;
    if (ewb.invoiceId) {
      ewbByInvoiceId.set(ewb.invoiceId, ewb);
    }
    ewbByNormInum.set(normalizeInum(ewb.docNo), ewb);
  }

  const matchedLogIds = new Set<string>();
  const logByEwbNo = new Map<string, TransportLogEntry>();
  const logByNormInum = new Map<string, TransportLogEntry>();
  for (const log of params.transportLogs) {
    if (log.ewbNo) {
      logByEwbNo.set(log.ewbNo.trim(), log);
    }
    if (log.invoiceNo) {
      logByNormInum.set(normalizeInum(log.invoiceNo), log);
    }
  }

  let mandatoryEwbCount = 0;
  let matchedCount = 0;
  let missingEwbCount = 0;
  let partBPendingCount = 0;
  let valueOrGstinMismatchCount = 0;
  let transportMismatchCount = 0;
  let expiredCount = 0;
  let mandatoryConsignmentValuePaise = 0;
  let uncoveredRiskValuePaise = 0;

  const rows: EwbReconciliationRow[] = b2bInvoices.map((inv) => {
    const requiresEwb = inv.valPaise > thresholdPaise;
    if (requiresEwb) {
      mandatoryEwbCount += 1;
      mandatoryConsignmentValuePaise += inv.valPaise;
    }

    const normInum = normalizeInum(inv.inum);
    const ewb = ewbByInvoiceId.get(inv.id) ?? ewbByNormInum.get(normInum) ?? null;

    let transportLog: TransportLogEntry | null = null;
    if (ewb) {
      transportLog = logByEwbNo.get(ewb.ewbNo) ?? logByNormInum.get(normInum) ?? null;
    } else {
      transportLog = logByNormInum.get(normInum) ?? null;
    }

    if (transportLog) {
      matchedLogIds.add(transportLog.id);
    }

    const discrepancies: string[] = [];

    if (!ewb) {
      if (requiresEwb) {
        missingEwbCount += 1;
        uncoveredRiskValuePaise += inv.valPaise;
        discrepancies.push(
          `Invoice value ₹${fromPaise(inv.valPaise)} exceeds ₹${fromPaise(thresholdPaise)} Rule 138 threshold with no active E-Way Bill.`,
        );
        if (transportLog) {
          discrepancies.push(
            `High-value dispatch logged on Vehicle ${transportLog.vehicleNo || 'N/A'} (LR ${transportLog.lrNo}) without an E-Way Bill.`,
          );
        }
        return {
          invoiceId: inv.id,
          inum: inv.inum,
          idt: inv.idt,
          recipientGstin: inv.recipientGstin,
          pos: inv.pos,
          invoiceValPaise: inv.valPaise,
          taxableValPaise: inv.txvalPaise,
          requiresEwb,
          status: 'EWB_MISSING',
          riskLevel: 'HIGH',
          ewb: null,
          transportLog,
          valueDeltaPaise: inv.valPaise,
          discrepancies,
          recommendedAction: 'Generate Part-A & Part-B E-Way Bill immediately before goods movement.',
        };
      }

      // Below ₹50,000 threshold and no EWB needed
      matchedCount += 1;
      return {
        invoiceId: inv.id,
        inum: inv.inum,
        idt: inv.idt,
        recipientGstin: inv.recipientGstin,
        pos: inv.pos,
        invoiceValPaise: inv.valPaise,
        taxableValPaise: inv.txvalPaise,
        requiresEwb,
        status: 'MATCHED',
        riskLevel: 'NONE',
        ewb: null,
        transportLog,
        valueDeltaPaise: 0,
        discrepancies: [],
        recommendedAction: 'Below ₹50,000 Rule 138 threshold — compliant without E-Way Bill.',
      };
    }

    // EWB exists — validate value, GSTIN, dates, Part-B, and transport log
    const valueDeltaPaise = ewb.totalValuePaise - inv.valPaise;
    const recipientMatch =
      (inv.recipientGstin ?? '').trim().toUpperCase() === ewb.recipientGstin.trim().toUpperCase();

    if (!recipientMatch) {
      discrepancies.push(
        `Recipient GSTIN mismatch: Invoice has ${inv.recipientGstin}, EWB has ${ewb.recipientGstin}.`,
      );
    }
    if (Math.abs(valueDeltaPaise) > tolerancePaise) {
      discrepancies.push(
        `Invoice value mismatch: Invoice ₹${fromPaise(inv.valPaise)} vs EWB ₹${fromPaise(ewb.totalValuePaise)}.`,
      );
    }
    if (ewb.ewbDateIso < inv.idt) {
      discrepancies.push(`E-Way Bill date (${ewb.ewbDateIso}) predates Invoice date (${inv.idt}).`);
    }

    if (discrepancies.length > 0) {
      valueOrGstinMismatchCount += 1;
      if (requiresEwb) uncoveredRiskValuePaise += inv.valPaise;
      return {
        invoiceId: inv.id,
        inum: inv.inum,
        idt: inv.idt,
        recipientGstin: inv.recipientGstin,
        pos: inv.pos,
        invoiceValPaise: inv.valPaise,
        taxableValPaise: inv.txvalPaise,
        requiresEwb,
        status: 'VALUE_OR_GSTIN_MISMATCH',
        riskLevel: 'HIGH',
        ewb,
        transportLog,
        valueDeltaPaise,
        discrepancies,
        recommendedAction: 'Cancel erroneous E-Way Bill (within 24 hrs) or issue corrected consignment.',
      };
    }

    // Check Part-B completeness
    if (ewb.status === 'PART_B_PENDING' || (ewb.transportMode === 'ROAD' && !ewb.vehicleNo)) {
      partBPendingCount += 1;
      if (requiresEwb) uncoveredRiskValuePaise += inv.valPaise;
      discrepancies.push('Part-A generated, awaiting Part-B Vehicle Number / LR update before transit.');
      return {
        invoiceId: inv.id,
        inum: inv.inum,
        idt: inv.idt,
        recipientGstin: inv.recipientGstin,
        pos: inv.pos,
        invoiceValPaise: inv.valPaise,
        taxableValPaise: inv.txvalPaise,
        requiresEwb,
        status: 'PART_B_PENDING',
        riskLevel: 'MEDIUM',
        ewb,
        transportLog,
        valueDeltaPaise,
        discrepancies,
        recommendedAction: 'Update Part-B Vehicle No. or Transporter Doc before vehicle leaves premises.',
      };
    }

    // Check transport log cross-match (vehicle / LR / expiry)
    if (transportLog) {
      const logVehicle = normalizeVehicleNo(transportLog.vehicleNo);
      const ewbVehicle = normalizeVehicleNo(ewb.vehicleNo);
      if (logVehicle && ewbVehicle && logVehicle !== ewbVehicle) {
        transportMismatchCount += 1;
        discrepancies.push(
          `Vehicle mismatch: EWB Part-B lists ${ewbVehicle}, Transport Log lists ${logVehicle}.`,
        );
      }
      if (
        transportLog.lrNo &&
        ewb.lrNo &&
        transportLog.lrNo.trim().toUpperCase() !== ewb.lrNo.trim().toUpperCase()
      ) {
        transportMismatchCount += 1;
        discrepancies.push(
          `LR / Dispatch Doc mismatch: EWB has "${ewb.lrNo}", Transport Log has "${transportLog.lrNo}".`,
        );
      }
      if (
        Math.abs(transportLog.declaredConsignmentValuePaise - inv.valPaise) > tolerancePaise &&
        transportLog.declaredConsignmentValuePaise > 0
      ) {
        transportMismatchCount += 1;
        discrepancies.push(
          `Transport log declared value ₹${fromPaise(transportLog.declaredConsignmentValuePaise)} differs from Invoice ₹${fromPaise(inv.valPaise)}.`,
        );
      }
      if (discrepancies.length > 0) {
        return {
          invoiceId: inv.id,
          inum: inv.inum,
          idt: inv.idt,
          recipientGstin: inv.recipientGstin,
          pos: inv.pos,
          invoiceValPaise: inv.valPaise,
          taxableValPaise: inv.txvalPaise,
          requiresEwb,
          status: 'TRANSPORT_MISMATCH',
          riskLevel: 'MEDIUM',
          ewb,
          transportLog,
          valueDeltaPaise,
          discrepancies,
          recommendedAction: 'Update Part-B Vehicle/LR details immediately for transshipment compliance.',
        };
      }
    }

    // Check expiry against dispatch / reference date if still in transit
    const isInTransit = transportLog ? transportLog.deliveryStatus !== 'DELIVERED' : false;
    if (ewb.status === 'EXPIRED' || (isInTransit && ewb.validUntilIso < refDateIso)) {
      expiredCount += 1;
      discrepancies.push(
        `E-Way Bill ${ewb.ewbNo} expired on ${ewb.validUntilIso} while consignment is ${transportLog?.deliveryStatus ?? 'open'}.`,
      );
      return {
        invoiceId: inv.id,
        inum: inv.inum,
        idt: inv.idt,
        recipientGstin: inv.recipientGstin,
        pos: inv.pos,
        invoiceValPaise: inv.valPaise,
        taxableValPaise: inv.txvalPaise,
        requiresEwb,
        status: 'EXPIRED',
        riskLevel: 'HIGH',
        ewb,
        transportLog,
        valueDeltaPaise,
        discrepancies,
        recommendedAction: 'Extend E-Way Bill validity within 8 hours of expiry before further transit.',
      };
    }

    matchedCount += 1;
    return {
      invoiceId: inv.id,
      inum: inv.inum,
      idt: inv.idt,
      recipientGstin: inv.recipientGstin,
      pos: inv.pos,
      invoiceValPaise: inv.valPaise,
      taxableValPaise: inv.txvalPaise,
      requiresEwb,
      status: 'MATCHED',
      riskLevel: 'NONE',
      ewb,
      transportLog,
      valueDeltaPaise,
      discrepancies: [],
      recommendedAction: transportLog
        ? `3-way verified (Invoice ↔ EWB ${ewb.ewbNo} ↔ Vehicle ${ewb.vehicleNo || transportLog.vehicleNo}).`
        : `EWB ${ewb.ewbNo} active & matched (valid till ${ewb.validUntilIso}).`,
    };
  });

  const orphanTransportLogs = params.transportLogs.filter((log) => !matchedLogIds.has(log.id));

  return {
    summary: {
      thresholdPaise,
      totalB2bInvoicesCount: b2bInvoices.length,
      mandatoryEwbCount,
      matchedCount,
      missingEwbCount,
      partBPendingCount,
      valueOrGstinMismatchCount,
      transportMismatchCount,
      expiredCount,
      orphanTransportLogsCount: orphanTransportLogs.length,
      mandatoryConsignmentValuePaise,
      uncoveredRiskValuePaise,
    },
    rows,
    orphanTransportLogs,
  };
}

export function buildNicEwayBillJson(records: ReadonlyArray<EwayBillRecord>): {
  version: string;
  billLists: Record<string, unknown>[];
} {
  const modeCode: Record<EwbTransportMode, string> = {
    ROAD: '1',
    RAIL: '2',
    AIR: '3',
    SHIP: '4',
  };
  const txnTypeCode: Record<EwbTransactionType, number> = {
    REGULAR: 1,
    BILL_TO_SHIP_TO: 2,
    BILL_FROM_DISPATCH_FROM: 3,
    COMBINATION: 4,
  };

  return {
    version: '1.0.042026',
    billLists: records
      .filter((r) => r.status !== 'CANCELLED')
      .map((r) => ({
        userGstin: r.supplierGstin,
        supplyType: 'O',
        subSupplyType: 1,
        docType: r.docType,
        docNo: r.docNo,
        docDate: isoToDdmmyyyy(r.docDateIso),
        transactionType: txnTypeCode[r.transactionType],
        fromGstin: r.supplierGstin,
        fromPincode: Number(r.fromPincode),
        fromStateCode: Number(r.fromStateCode),
        actualFromStateCode: Number(r.fromStateCode),
        toGstin: r.recipientGstin,
        toPincode: Number(r.toPincode),
        toStateCode: Number(r.toStateCode),
        actualToStateCode: Number(r.toStateCode),
        totalValue: Number(fromPaise(r.taxableValuePaise)),
        cgstValue: Number(fromPaise(r.cgstPaise)),
        sgstValue: Number(fromPaise(r.sgstPaise)),
        igstValue: Number(fromPaise(r.igstPaise)),
        cessValue: Number(fromPaise(r.cessPaise)),
        totInvValue: Number(fromPaise(r.totalValuePaise)),
        transMode: modeCode[r.transportMode],
        transDistance: r.distanceKm,
        transporterId: r.transporterId || undefined,
        transporterName: r.transporterName || undefined,
        transDocNo: r.lrNo || undefined,
        transDocDate: r.lrNo ? isoToDdmmyyyy(r.lrDateIso) : undefined,
        vehicleNo: r.vehicleNo || undefined,
        vehicleType: r.vehicleType === 'ODC' ? 'O' : 'R',
        mainHsnCode: Number(r.primaryHsn) || 9999,
        itemList: [
          {
            itemNo: 1,
            productName: r.primaryDesc.slice(0, 100),
            productDesc: r.primaryDesc.slice(0, 100),
            hsnCode: Number(r.primaryHsn) || 9999,
            quantity: r.qty,
            qtyUnit: r.uqc,
            taxableAmount: Number(fromPaise(r.taxableValuePaise)),
            sgstRate: r.sgstPaise > 0 ? r.taxRate / 2 : 0,
            cgstRate: r.cgstPaise > 0 ? r.taxRate / 2 : 0,
            igstRate: r.igstPaise > 0 ? r.taxRate : 0,
            cessRate: 0,
          },
        ],
      })),
  };
}

export function parseRupeeAmountPaise(raw: string | number): number {
  if (typeof raw === 'number') return Math.round(raw * 100);
  const cleaned = String(raw).replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return 0;
  try {
    return toPaise(cleaned);
  } catch {
    return 0;
  }
}
