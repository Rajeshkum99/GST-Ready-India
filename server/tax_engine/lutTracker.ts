/**
 * Pure TypeScript Letter of Undertaking (FORM GST RFD-11) & Rule 96A Export/SEZ Tracker Engine.
 * Compliant with Section 16 of IGST Act, 2017 and Rule 96A of CGST Rules, 2017.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * All monetary arithmetic executes strictly in integer paise.
 */

import { fromPaise, toPaise } from './paise.ts';
import { isValidGstin } from './validators.ts';

export type ZeroRatedSupplyType =
  | 'EXPORT_GOODS_LUT'
  | 'EXPORT_SERVICES_LUT'
  | 'SEZ_UNIT_LUT'
  | 'SEZ_DEVELOPER_LUT'
  | 'EXPORT_WITH_IGST';

export type LutStatus =
  | 'ACTIVE'
  | 'EXPIRING_SOON'
  | 'EXPIRED_RENEWAL_DUE'
  | 'NOT_FILED';

export type Rule96aComplianceStatus =
  | 'COMPLIANT_REALIZED'
  | 'PENDING_WITHIN_WINDOW'
  | 'RULE_96A_OVERDUE'
  | 'PRE_LUT_SUPPLY'
  | 'TAX_CHARGED_ON_LUT'
  | 'IGST_PAID_WPAY';

export interface LutCertificateRecord {
  id: string;
  gstin: string;
  fy: string; // e.g. '2026-27'
  arn: string;
  filingDateIso: string; // YYYY-MM-DD
  validFromIso: string; // YYYY-04-01
  validToIso: string; // YYYY+1-03-31
  signatoryName: string;
  signatoryDesignation: string;
  witness1Name: string;
  witness2Name: string;
  declarationNoProsecution: boolean;
}

export interface ZeroRatedExportSupply {
  id: string;
  inum: string;
  idt: string; // YYYY-MM-DD
  supplyType: ZeroRatedSupplyType;
  recipientName: string;
  recipientGstin?: string | null; // Required for SEZ supplies
  destinationCountryOrState: string;
  portCode?: string; // 6-char Indian customs port code for goods export (e.g. INNSA1)
  shippingBillNo?: string;
  shippingBillDateIso?: string;
  brcFircNo?: string; // Bank Realization Certificate / FIRC for services
  realizationDateIso?: string; // Actual export or forex realization date
  sezEndorsementRef?: string; // Specified Officer endorsement for SEZ
  taxableValuePaise: number;
  igstChargedPaise: number;
  notionalIgstRatePct: number; // Applicable IGST rate if LUT were not used (e.g. 18%)
}

export interface LutEvaluatedSupplyRow {
  supply: ZeroRatedExportSupply;
  isLutCovered: boolean;
  rule96aDeadlineIso: string | null;
  daysToDeadline: number | null;
  igstSavedPaise: number;
  notionalIgstLiabilityPaise: number;
  overdueInterestSec50Paise: number;
  complianceStatus: Rule96aComplianceStatus;
  riskLevel: 'NONE' | 'MEDIUM' | 'HIGH';
  issues: string[];
}

export interface LutTrackerSummary {
  gstin: string;
  fy: string;
  lutStatus: LutStatus;
  daysUntilExpiry: number;
  renewalDueByIso: string;
  certificate: LutCertificateRecord | null;
  totalSuppliesCount: number;
  lutWopayCount: number;
  igstWpayCount: number;
  totalLutZeroRatedValPaise: number;
  totalIgstWpayValPaise: number;
  totalIgstSavedViaLutPaise: number;
  realizedCompliantCount: number;
  pendingWithinWindowCount: number;
  overdueOrBreachCount: number;
  totalRule96aExposurePaise: number; // Notional IGST + 18% Sec 50 interest on overdue supplies
  rows: LutEvaluatedSupplyRow[];
}

export function getFyBoundsIso(fy: string): { startIso: string; endIso: string } {
  const startYear = Number(fy.slice(0, 4)) || 2026;
  return {
    startIso: `${startYear}-04-01`,
    endIso: `${startYear + 1}-03-31`,
  };
}

function addCalendarDaysIso(baseIso: string, days: number): string {
  const ms = Date.parse(`${baseIso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return baseIso;
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

function diffDaysIso(laterIso: string, earlierIso: string): number {
  const a = Date.parse(`${laterIso}T00:00:00Z`);
  const b = Date.parse(`${earlierIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((a - b) / 86_400_000);
}

export function isValidLutArn(arn: string): boolean {
  const clean = arn.trim().toUpperCase();
  // Typical GSTN RFD-11 ARN: 15 alphanumeric chars e.g. AA270326001234A
  return /^[A-Z0-9]{12,18}$/.test(clean);
}

export function getRule96aDeadlineIso(
  idtIso: string,
  supplyType: ZeroRatedSupplyType,
): string | null {
  if (supplyType === 'EXPORT_GOODS_LUT') {
    // Rule 96A(1)(a): 3 months (~90 days) from date of issue of invoice for export of goods
    return addCalendarDaysIso(idtIso, 90);
  }
  if (supplyType === 'EXPORT_SERVICES_LUT') {
    // Rule 96A(1)(b): 1 year (365 days) from date of issue of invoice for receipt of payment in forex
    return addCalendarDaysIso(idtIso, 365);
  }
  if (supplyType === 'SEZ_UNIT_LUT' || supplyType === 'SEZ_DEVELOPER_LUT') {
    // Rule 96A / SEZ endorsement window tracked at 90 days operational benchmark
    return addCalendarDaysIso(idtIso, 90);
  }
  return null;
}

export function evaluateLutCompliance(params: {
  gstin: string;
  fy: string;
  certificate: LutCertificateRecord | null;
  supplies: ReadonlyArray<ZeroRatedExportSupply>;
  referenceDateIso?: string;
}): LutTrackerSummary {
  const refDateIso = params.referenceDateIso ?? new Date().toISOString().slice(0, 10);
  const { endIso } = getFyBoundsIso(params.fy);

  let lutStatus: LutStatus = 'NOT_FILED';
  const daysUntilExpiry = diffDaysIso(endIso, refDateIso);

  if (params.certificate) {
    if (refDateIso > params.certificate.validToIso) {
      lutStatus = 'EXPIRED_RENEWAL_DUE';
    } else if (diffDaysIso(params.certificate.validToIso, refDateIso) <= 30) {
      lutStatus = 'EXPIRING_SOON';
    } else {
      lutStatus = 'ACTIVE';
    }
  }

  let lutWopayCount = 0;
  let igstWpayCount = 0;
  let totalLutZeroRatedValPaise = 0;
  let totalIgstWpayValPaise = 0;
  let totalIgstSavedViaLutPaise = 0;
  let realizedCompliantCount = 0;
  let pendingWithinWindowCount = 0;
  let overdueOrBreachCount = 0;
  let totalRule96aExposurePaise = 0;

  const rows: LutEvaluatedSupplyRow[] = params.supplies.map((s) => {
    const isLutType = s.supplyType !== 'EXPORT_WITH_IGST';
    const rate = Number.isFinite(s.notionalIgstRatePct) && s.notionalIgstRatePct >= 0
      ? s.notionalIgstRatePct
      : 18;
    const notionalIgstLiabilityPaise = Math.round((s.taxableValuePaise * rate) / 100);
    const deadlineIso = getRule96aDeadlineIso(s.idt, s.supplyType);
    const daysToDeadline = deadlineIso ? diffDaysIso(deadlineIso, refDateIso) : null;
    const issues: string[] = [];

    if (!isLutType) {
      igstWpayCount += 1;
      totalIgstWpayValValAdd();
      return {
        supply: s,
        isLutCovered: false,
        rule96aDeadlineIso: null,
        daysToDeadline: null,
        igstSavedPaise: 0,
        notionalIgstLiabilityPaise,
        overdueInterestSec50Paise: 0,
        complianceStatus: 'IGST_PAID_WPAY',
        riskLevel: 'NONE',
        issues: [],
      };
    }

    function totalIgstWpayValValAdd() {
      totalIgstWpayValPaise += s.taxableValuePaise;
    }

    lutWopayCount += 1;
    totalLutZeroRatedValPaise += s.taxableValuePaise;

    // Check 1: Mistakenly charged tax on an LUT WOPAY invoice
    if (s.igstChargedPaise > 0) {
      overdueOrBreachCount += 1;
      issues.push(
        `Invoice charged ₹${fromPaise(s.igstChargedPaise)} IGST despite LUT (WOPAY) classification.`,
      );
      return {
        supply: s,
        isLutCovered: false,
        rule96aDeadlineIso: deadlineIso,
        daysToDeadline,
        igstSavedPaise: 0,
        notionalIgstLiabilityPaise,
        overdueInterestSec50Paise: 0,
        complianceStatus: 'TAX_CHARGED_ON_LUT',
        riskLevel: 'HIGH',
        issues,
      };
    }

    // Check 2: Supply made without active LUT or prior to LUT filing date
    if (!params.certificate || !params.certificate.declarationNoProsecution) {
      overdueOrBreachCount += 1;
      totalRule96aExposurePaise += notionalIgstLiabilityPaise;
      issues.push(
        `No valid RFD-11 LUT filed for FY ${params.fy}; IGST ₹${fromPaise(notionalIgstLiabilityPaise)} payable unless Bond/LUT is furnished.`,
      );
      return {
        supply: s,
        isLutCovered: false,
        rule96aDeadlineIso: deadlineIso,
        daysToDeadline,
        igstSavedPaise: 0,
        notionalIgstLiabilityPaise,
        overdueInterestSec50Paise: 0,
        complianceStatus: 'PRE_LUT_SUPPLY',
        riskLevel: 'HIGH',
        issues,
      };
    }

    if (s.idt < params.certificate.filingDateIso) {
      overdueOrBreachCount += 1;
      totalRule96aExposurePaise += notionalIgstLiabilityPaise;
      issues.push(
        `Supply date (${s.idt}) precedes LUT filing date (${params.certificate.filingDateIso}).`,
      );
      return {
        supply: s,
        isLutCovered: false,
        rule96aDeadlineIso: deadlineIso,
        daysToDeadline,
        igstSavedPaise: 0,
        notionalIgstLiabilityPaise,
        overdueInterestSec50Paise: 0,
        complianceStatus: 'PRE_LUT_SUPPLY',
        riskLevel: 'HIGH',
        issues,
      };
    }

    // Check SEZ recipient GSTIN requirement
    if (
      (s.supplyType === 'SEZ_UNIT_LUT' || s.supplyType === 'SEZ_DEVELOPER_LUT') &&
      (!s.recipientGstin || !isValidGstin(s.recipientGstin))
    ) {
      issues.push('SEZ supply requires a valid 15-character SEZ Recipient GSTIN for Table 6B reporting.');
    }

    totalIgstSavedViaLutPaise += notionalIgstLiabilityPaise;

    // Check 3: Proof of export / realization / SEZ endorsement
    const hasProof =
      s.supplyType === 'EXPORT_GOODS_LUT'
        ? Boolean(s.shippingBillNo && s.realizationDateIso)
        : s.supplyType === 'EXPORT_SERVICES_LUT'
          ? Boolean(s.brcFircNo && s.realizationDateIso)
          : Boolean(s.sezEndorsementRef && s.realizationDateIso);

    if (hasProof) {
      realizedCompliantCount += 1;
      return {
        supply: s,
        isLutCovered: true,
        rule96aDeadlineIso: deadlineIso,
        daysToDeadline,
        igstSavedPaise: notionalIgstLiabilityPaise,
        notionalIgstLiabilityPaise,
        overdueInterestSec50Paise: 0,
        complianceStatus: 'COMPLIANT_REALIZED',
        riskLevel: issues.length > 0 ? 'MEDIUM' : 'NONE',
        issues,
      };
    }

    // Not yet realized — check Rule 96A deadline against reference date
    if (deadlineIso && refDateIso > deadlineIso) {
      const overdueDays = Math.max(1, diffDaysIso(refDateIso, s.idt));
      // Rule 96A(1): IGST + 18% p.a. u/s 50(1) from date of invoice till date of payment
      const interestPaise = Math.round(
        (notionalIgstLiabilityPaise * 18 * overdueDays) / (100 * 365),
      );
      overdueOrBreachCount += 1;
      totalRule96aExposurePaise += notionalIgstLiabilityPaise + interestPaise;

      const proofLabel =
        s.supplyType === 'EXPORT_GOODS_LUT'
          ? 'Goods export shipping proof (3-month Rule 96A(1)(a) limit)'
          : s.supplyType === 'EXPORT_SERVICES_LUT'
            ? 'Forex BRC/FIRC realization (1-year Rule 96A(1)(b) limit)'
            : 'SEZ Authorized Officer endorsement';
      issues.push(
        `${proofLabel} overdue past ${deadlineIso}. Deemed IGST ₹${fromPaise(notionalIgstLiabilityPaise)} + 18% interest ₹${fromPaise(interestPaise)}.`,
      );

      return {
        supply: s,
        isLutCovered: true,
        rule96aDeadlineIso: deadlineIso,
        daysToDeadline,
        igstSavedPaise: notionalIgstLiabilityPaise,
        notionalIgstLiabilityPaise,
        overdueInterestSec50Paise: interestPaise,
        complianceStatus: 'RULE_96A_OVERDUE',
        riskLevel: 'HIGH',
        issues,
      };
    }

    pendingWithinWindowCount += 1;
    return {
      supply: s,
      isLutCovered: true,
      rule96aDeadlineIso: deadlineIso,
      daysToDeadline,
      igstSavedPaise: notionalIgstLiabilityPaise,
      notionalIgstLiabilityPaise,
      overdueInterestSec50Paise: 0,
      complianceStatus: 'PENDING_WITHIN_WINDOW',
      riskLevel: issues.length > 0 ? 'MEDIUM' : 'NONE',
      issues,
    };
  });

  return {
    gstin: params.gstin,
    fy: params.fy,
    lutStatus,
    daysUntilExpiry,
    renewalDueByIso: endIso,
    certificate: params.certificate,
    totalSuppliesCount: params.supplies.length,
    lutWopayCount,
    igstWpayCount,
    totalLutZeroRatedValPaise,
    totalIgstWpayValPaise,
    totalIgstSavedViaLutPaise,
    realizedCompliantCount,
    pendingWithinWindowCount,
    overdueOrBreachCount,
    totalRule96aExposurePaise,
    rows,
  };
}

function isoToDdmmyyyy(iso: string): string {
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

export function buildGstr1Table6ExportJson(summary: LutTrackerSummary): {
  gstin: string;
  fy: string;
  lutArn: string | null;
  exp: Record<string, unknown>[];
  sez: Record<string, unknown>[];
} {
  const expInvoices: Record<string, unknown>[] = [];
  const sezByCtin = new Map<string, Record<string, unknown>[]>();

  for (const row of summary.rows) {
    const s = row.supply;
    const isSez = s.supplyType === 'SEZ_UNIT_LUT' || s.supplyType === 'SEZ_DEVELOPER_LUT';
    const invVal = Number(fromPaise(s.taxableValuePaise + s.igstChargedPaise));
    const txVal = Number(fromPaise(s.taxableValuePaise));
    const iamt = Number(fromPaise(s.igstChargedPaise));

    if (isSez) {
      const ctin = s.recipientGstin || 'SEZ_UNSPECIFIED';
      const arr = sezByCtin.get(ctin) ?? [];
      arr.push({
        inum: s.inum,
        idt: isoToDdmmyyyy(s.idt),
        val: invVal,
        inv_typ: s.igstChargedPaise > 0 ? 'SEWP' : 'SEWOP',
        itms: [
          {
            num: 1,
            itm_det: {
              rt: s.igstChargedPaise > 0 ? s.notionalIgstRatePct : 0,
              txval: txVal,
              iamt,
              csamt: 0,
            },
          },
        ],
      });
      sezByCtin.set(ctin, arr);
    } else {
      expInvoices.push({
        exp_typ: s.supplyType === 'EXPORT_WITH_IGST' || s.igstChargedPaise > 0 ? 'WPAY' : 'WOPAY',
        inv: [
          {
            inum: s.inum,
            idt: isoToDdmmyyyy(s.idt),
            val: invVal,
            sbpcode: s.portCode || undefined,
            sbnum: s.shippingBillNo || undefined,
            sbdt: s.shippingBillDateIso ? isoToDdmmyyyy(s.shippingBillDateIso) : undefined,
            itms: [
              {
                rt: s.igstChargedPaise > 0 ? s.notionalIgstRatePct : 0,
                txval: txVal,
                iamt,
                csamt: 0,
              },
            ],
          },
        ],
      });
    }
  }

  return {
    gstin: summary.gstin,
    fy: summary.fy,
    lutArn: summary.certificate?.arn ?? null,
    exp: expInvoices,
    sez: Array.from(sezByCtin.entries()).map(([ctin, inv]) => ({ ctin, inv })),
  };
}

export function buildRfd11RenewalPayload(cert: LutCertificateRecord): Record<string, unknown> {
  return {
    form: 'FORM GST RFD-11',
    ruleReference: 'Rule 96A of CGST Rules, 2017',
    gstin: cert.gstin,
    financialYear: cert.fy,
    arn: cert.arn,
    filingDate: cert.filingDateIso,
    validityPeriod: {
      from: cert.validFromIso,
      to: cert.validToIso,
    },
    declarations: {
      undertakesExportWithinTimeLimits: true,
      noProsecutionAbove250Lakhs: cert.declarationNoProsecution,
      agreesToPayIgstWith18PctInterestOnDefault: true,
    },
    authorizedSignatory: {
      name: cert.signatoryName,
      designation: cert.signatoryDesignation,
    },
    witnesses: [
      { index: 1, name: cert.witness1Name },
      { index: 2, name: cert.witness2Name },
    ],
  };
}

export function parseRupeePaise(raw: string | number): number {
  if (typeof raw === 'number') return Math.round(raw * 100);
  const cleaned = String(raw).replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return 0;
  try {
    return Math.max(0, toPaise(cleaned));
  } catch {
    return 0;
  }
}
