/**
 * Pure TypeScript IFF and GSTR-1 JSON Export Builder & GSTN Schema Validator.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 * All money arithmetic executes in integer paise.
 */

import { fromPaise, toPaise } from './paise.ts';
import { isValidFp } from './periodCalendar.ts';
import {
  getRequiredHsnDigits,
  isValidGstin,
  validateInvoice,
  type GstinProfileInput,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
  type ValidationResult,
} from './validators.ts';

export type ExportReturnType = 'IFF' | 'GSTR1';

export interface ExportCandidateInvoice {
  id: string;
  header: InvoiceHeaderInput;
  lines: ReadonlyArray<InvoiceLineInput>;
  lockedReturnType?: ExportReturnType | null;
  lockedFp?: string | null;
}

export interface GstnItemDetail {
  rt: number;
  txval: number;
  iamt?: number;
  camt?: number;
  samt?: number;
  csamt?: number;
}

export interface GstnB2bItem {
  num: number;
  itm_det: GstnItemDetail;
}

export interface GstnB2bInvoice {
  inum: string;
  idt: string; // DD-MM-YYYY
  val: number;
  pos: string;
  rchrg: 'Y' | 'N';
  inv_typ: 'R';
  itms: GstnB2bItem[];
}

export interface GstnB2bSupplierGroup {
  ctin: string;
  inv: GstnB2bInvoice[];
}

export interface GstnB2clGroup {
  pos: string;
  inv: {
    inum: string;
    idt: string;
    val: number;
    itms: GstnB2bItem[];
  }[];
}

export interface GstnB2csEntry {
  sply_ty: 'INTRA' | 'INTER';
  rt: number;
  typ: 'OE';
  pos: string;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
}

export interface GstnCdnrNote {
  ntty: 'C' | 'D';
  nt_num: string;
  nt_dt: string;
  val: number;
  pos: string;
  rchrg: 'Y' | 'N';
  itms: GstnB2bItem[];
}

export interface GstnCdnrGroup {
  ctin: string;
  nt: GstnCdnrNote[];
}

export interface GstnCdnurNote {
  typ: 'B2CL';
  ntty: 'C' | 'D';
  nt_num: string;
  nt_dt: string;
  val: number;
  pos: string;
  itms: GstnB2bItem[];
}

export interface GstnHsnRow {
  num: number;
  hsn_sc: string;
  desc?: string;
  uqc: string;
  qty: number;
  rt: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
}

export interface GstnExportPayload {
  gstin: string;
  fp: string;
  version?: string;
  hash?: string;
  b2b?: GstnB2bSupplierGroup[];
  b2cl?: GstnB2clGroup[];
  b2cs?: GstnB2csEntry[];
  cdnr?: GstnCdnrGroup[];
  cdnur?: GstnCdnurNote[];
  hsn?: {
    data: GstnHsnRow[];
  };
}

const ALLOWED_GSTN_TOP_KEYS = new Set([
  'gstin',
  'fp',
  'version',
  'hash',
  'gt',
  'cur_gt',
  'b2b',
  'b2cl',
  'b2cs',
  'cdnr',
  'cdnur',
  'hsn',
]);

/**
 * Strips any internal metadata keys (e.g. _exportReturnType) and enforces strict
 * GSTN Offline Tool JSON structure ready for upload to gst.gov.in.
 */
export function toStrictGstPortalPayload(
  raw: Record<string, unknown>,
  returnType?: ExportReturnType,
): GstnExportPayload {
  const clean: Record<string, unknown> = {
    gstin: String(raw.gstin ?? '').trim().toUpperCase(),
    fp: String(raw.fp ?? '').trim(),
    version: typeof raw.version === 'string' ? raw.version : 'GST3.1.2',
    hash: typeof raw.hash === 'string' ? raw.hash : 'hash',
  };

  if (Array.isArray(raw.b2b) && raw.b2b.length > 0) clean.b2b = raw.b2b;
  if (returnType !== 'IFF') {
    if (Array.isArray(raw.b2cl) && raw.b2cl.length > 0) clean.b2cl = raw.b2cl;
    if (Array.isArray(raw.b2cs) && raw.b2cs.length > 0) clean.b2cs = raw.b2cs;
  }
  if (Array.isArray(raw.cdnr) && raw.cdnr.length > 0) clean.cdnr = raw.cdnr;
  if (returnType !== 'IFF') {
    if (Array.isArray(raw.cdnur) && raw.cdnur.length > 0) clean.cdnur = raw.cdnur;
    if (raw.hsn && typeof raw.hsn === 'object') clean.hsn = raw.hsn;
  }

  return clean as unknown as GstnExportPayload;
}

export interface ExportSchemaIssue {
  code:
    | 'INVALID_FP'
    | 'INVALID_GSTIN'
    | 'IFF_REQUIRES_QRMP_M1_M2'
    | 'IFF_MONTHLY_LIMIT_EXCEEDED'
    | 'NO_ELIGIBLE_INVOICES'
    | 'INVOICE_VALIDATION_FAILED'
    | 'INVOICE_WRONG_DIRECTION'
    | 'INVOICE_SUPPLIER_MISMATCH'
    | 'INVOICE_ALREADY_LOCKED'
    | 'GSTN_SCHEMA_VIOLATION';
  invoiceId?: string;
  inum?: string;
  path?: string;
  message: string;
}

export interface ExportBuildSummary {
  returnType: ExportReturnType;
  fp: string;
  includedInvoiceIds: string[];
  skippedLockedIds: string[];
  b2bCount: number;
  b2clCount: number;
  b2csCount: number;
  cdnrCount: number;
  cdnurCount: number;
  hsnRowCount: number;
  totalTaxablePaise: number;
  totalTaxPaise: number;
  totalInvoiceValPaise: number;
}

export interface ExportBuildResult {
  valid: boolean;
  issues: ExportSchemaIssue[];
  schemaIssues: ExportSchemaIssue[];
  payload: GstnExportPayload | null;
  summary: ExportBuildSummary;
}

const IFF_MAX_B2B_TAXABLE_PAISE = 500000000; // ₹50,00,000.00
const B2CL_THRESHOLD_PAISE = 25000000; // ₹2,50,000.00
const GSTN_DDMMYYYY_REGEX = /^(0[1-9]|[12]\d|3[01])-(0[1-9]|1[0-2])-\d{4}$/;
const GSTN_INUM_REGEX = /^[A-Za-z0-9/\-]{1,16}$/;

function roundPaiseNum(paise: number): number {
  return Number(fromPaise(paise));
}

export function formatIsoDateToGstn(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((isoDate ?? '').trim());
  if (!match) {
    throw new Error(`Invalid ISO invoice date "${isoDate}". Expected YYYY-MM-DD.`);
  }
  return `${match[3]}-${match[2]}-${match[1]}`;
}

export function getQuarterMonthPosition(fp: string): 1 | 2 | 3 {
  if (!isValidFp(fp)) {
    throw new Error(`Invalid fp "${fp}".`);
  }
  const month = Number(fp.slice(0, 2));
  // Indian GST FY starts in April (month 4 => pos 1, 5 => pos 2, 6 => pos 3)
  const mod = ((month - 4 + 12) % 3) + 1;
  return mod as 1 | 2 | 3;
}

function groupLinesByRate(
  lines: ReadonlyArray<InvoiceLineInput>,
  isIntraState: boolean,
): GstnB2bItem[] {
  const rateBuckets = new Map<
    number,
    { txvalP: number; iamtP: number; camtP: number; samtP: number; csamtP: number }
  >();

  for (const line of lines) {
    const rt = Number(line.rate ?? 0);
    const rateKey = Number.isFinite(rt) ? Number(rt.toFixed(2)) : 0;
    const prev = rateBuckets.get(rateKey) ?? {
      txvalP: 0,
      iamtP: 0,
      camtP: 0,
      samtP: 0,
      csamtP: 0,
    };
    prev.txvalP += toPaise(line.txval);
    prev.iamtP += toPaise(line.iamt);
    prev.camtP += toPaise(line.camt);
    prev.samtP += toPaise(line.samt);
    prev.csamtP += toPaise(line.csamt ?? 0);
    rateBuckets.set(rateKey, prev);
  }

  const sortedRates = Array.from(rateBuckets.keys()).sort((a, b) => a - b);
  return sortedRates.map((rt, idx) => {
    const bucket = rateBuckets.get(rt)!;
    const itmDet: GstnItemDetail = isIntraState
      ? {
          rt,
          txval: roundPaiseNum(bucket.txvalP),
          camt: roundPaiseNum(bucket.camtP),
          samt: roundPaiseNum(bucket.samtP),
          csamt: roundPaiseNum(bucket.csamtP),
        }
      : {
          rt,
          txval: roundPaiseNum(bucket.txvalP),
          iamt: roundPaiseNum(bucket.iamtP),
          csamt: roundPaiseNum(bucket.csamtP),
        };
    return {
      num: idx + 1,
      itm_det: itmDet,
    };
  });
}

/**
 * Validates a generated IFF or GSTR-1 JSON payload against official GSTN structural schema rules.
 */
export function validateGstnExportSchema(
  payload: GstnExportPayload,
  returnType: ExportReturnType,
  requiredHsnDigits: 4 | 6,
): ExportSchemaIssue[] {
  const issues: ExportSchemaIssue[] = [];

  for (const key of Object.keys(payload)) {
    if (!ALLOWED_GSTN_TOP_KEYS.has(key)) {
      issues.push({
        code: 'GSTN_SCHEMA_VIOLATION',
        path: key,
        message: `Unexpected key "${key}" is not allowed in strict GST portal JSON.`,
      });
    }
  }

  if (!isValidGstin(payload.gstin)) {
    issues.push({
      code: 'GSTN_SCHEMA_VIOLATION',
      path: 'gstin',
      message: `Export gstin "${payload.gstin}" is not a valid 15-character GSTIN.`,
    });
  }

  if (!isValidFp(payload.fp)) {
    issues.push({
      code: 'GSTN_SCHEMA_VIOLATION',
      path: 'fp',
      message: `Export fp "${payload.fp}" must be MMYYYY.`,
    });
  }

  if (returnType === 'IFF') {
    if (payload.b2cl && payload.b2cl.length > 0) {
      issues.push({
        code: 'GSTN_SCHEMA_VIOLATION',
        path: 'b2cl',
        message: 'IFF schema prohibits b2cl sections; report B2CL in quarterly GSTR-1.',
      });
    }
    if (payload.b2cs && payload.b2cs.length > 0) {
      issues.push({
        code: 'GSTN_SCHEMA_VIOLATION',
        path: 'b2cs',
        message: 'IFF schema prohibits b2cs sections; report B2CS in quarterly GSTR-1.',
      });
    }
    if (payload.hsn) {
      issues.push({
        code: 'GSTN_SCHEMA_VIOLATION',
        path: 'hsn',
        message: 'IFF schema prohibits hsn summary; report HSN in quarterly GSTR-1.',
      });
    }
  }

  let hasAtLeastOneEntry = false;

  if (payload.b2b) {
    for (const group of payload.b2b) {
      if (!isValidGstin(group.ctin)) {
        issues.push({
          code: 'GSTN_SCHEMA_VIOLATION',
          path: `b2b[ctin=${group.ctin}]`,
          message: `B2B supplier/recipient ctin "${group.ctin}" is invalid.`,
        });
      }
      for (const inv of group.inv) {
        hasAtLeastOneEntry = true;
        if (!GSTN_INUM_REGEX.test(inv.inum)) {
          issues.push({
            code: 'GSTN_SCHEMA_VIOLATION',
            inum: inv.inum,
            path: `b2b.inv[${inv.inum}].inum`,
            message: `Invoice number "${inv.inum}" violates GSTN max 16 alphanumeric/-// rule.`,
          });
        }
        if (!GSTN_DDMMYYYY_REGEX.test(inv.idt)) {
          issues.push({
            code: 'GSTN_SCHEMA_VIOLATION',
            inum: inv.inum,
            path: `b2b.inv[${inv.inum}].idt`,
            message: `Invoice date "${inv.idt}" must be DD-MM-YYYY.`,
          });
        }
        if (!/^\d{2}$/.test(inv.pos)) {
          issues.push({
            code: 'GSTN_SCHEMA_VIOLATION',
            inum: inv.inum,
            path: `b2b.inv[${inv.inum}].pos`,
            message: `POS "${inv.pos}" must be a 2-digit state code.`,
          });
        }
        if (!Array.isArray(inv.itms) || inv.itms.length === 0) {
          issues.push({
            code: 'GSTN_SCHEMA_VIOLATION',
            inum: inv.inum,
            path: `b2b.inv[${inv.inum}].itms`,
            message: `Invoice "${inv.inum}" must have at least one item rate bucket.`,
          });
        }
      }
    }
  }

  if (payload.b2cl) {
    for (const grp of payload.b2cl) {
      for (const inv of grp.inv) {
        hasAtLeastOneEntry = true;
        if (!GSTN_INUM_REGEX.test(inv.inum) || !GSTN_DDMMYYYY_REGEX.test(inv.idt)) {
          issues.push({
            code: 'GSTN_SCHEMA_VIOLATION',
            inum: inv.inum,
            path: `b2cl.inv[${inv.inum}]`,
            message: `B2CL invoice "${inv.inum}" has invalid inum or idt format.`,
          });
        }
        if (toPaise(inv.val) <= B2CL_THRESHOLD_PAISE) {
          issues.push({
            code: 'GSTN_SCHEMA_VIOLATION',
            inum: inv.inum,
            path: `b2cl.inv[${inv.inum}].val`,
            message: `B2CL invoice "${inv.inum}" value must exceed ₹2,50,000.`,
          });
        }
      }
    }
  }

  if (payload.b2cs) {
    for (const row of payload.b2cs) {
      hasAtLeastOneEntry = true;
      if (row.sply_ty !== 'INTRA' && row.sply_ty !== 'INTER') {
        issues.push({
          code: 'GSTN_SCHEMA_VIOLATION',
          path: 'b2cs.sply_ty',
          message: `Invalid B2CS supply type "${String(row.sply_ty)}".`,
        });
      }
      if (row.sply_ty === 'INTRA' && toPaise(row.iamt) !== 0) {
        issues.push({
          code: 'GSTN_SCHEMA_VIOLATION',
          path: 'b2cs.iamt',
          message: `B2CS INTRA POS ${row.pos} cannot carry IGST.`,
        });
      }
      if (row.sply_ty === 'INTER' && (toPaise(row.camt) !== 0 || toPaise(row.samt) !== 0)) {
        issues.push({
          code: 'GSTN_SCHEMA_VIOLATION',
          path: 'b2cs.camt/samt',
          message: `B2CS INTER POS ${row.pos} cannot carry CGST/SGST.`,
        });
      }
    }
  }

  if (payload.cdnr) {
    for (const grp of payload.cdnr) {
      if (!isValidGstin(grp.ctin)) {
        issues.push({
          code: 'GSTN_SCHEMA_VIOLATION',
          path: `cdnr[ctin=${grp.ctin}]`,
          message: `CDNR recipient ctin "${grp.ctin}" is invalid.`,
        });
      }
      for (const nt of grp.nt) {
        hasAtLeastOneEntry = true;
        if (!GSTN_INUM_REGEX.test(nt.nt_num) || !GSTN_DDMMYYYY_REGEX.test(nt.nt_dt)) {
          issues.push({
            code: 'GSTN_SCHEMA_VIOLATION',
            inum: nt.nt_num,
            path: `cdnr.nt[${nt.nt_num}]`,
            message: `Credit/Debit note "${nt.nt_num}" has invalid number or DD-MM-YYYY date.`,
          });
        }
      }
    }
  }

  if (payload.cdnur && payload.cdnur.length > 0) {
    for (const nt of payload.cdnur) {
      hasAtLeastOneEntry = true;
      if (!GSTN_INUM_REGEX.test(nt.nt_num) || !GSTN_DDMMYYYY_REGEX.test(nt.nt_dt)) {
        issues.push({
          code: 'GSTN_SCHEMA_VIOLATION',
          inum: nt.nt_num,
          path: `cdnur[${nt.nt_num}]`,
          message: `CDNUR note "${nt.nt_num}" has invalid number or DD-MM-YYYY date.`,
        });
      }
    }
  }

  if (returnType === 'GSTR1' && hasAtLeastOneEntry) {
    if (!payload.hsn || !Array.isArray(payload.hsn.data) || payload.hsn.data.length === 0) {
      issues.push({
        code: 'GSTN_SCHEMA_VIOLATION',
        path: 'hsn.data',
        message: 'GSTR-1 schema requires non-empty HSN summary table when invoices are present.',
      });
    } else {
      for (const hsnRow of payload.hsn.data) {
        if (!/^\d+$/.test(hsnRow.hsn_sc) || hsnRow.hsn_sc.length < requiredHsnDigits) {
          issues.push({
            code: 'GSTN_SCHEMA_VIOLATION',
            path: `hsn.data[${hsnRow.num}].hsn_sc`,
            message: `HSN "${hsnRow.hsn_sc}" in GSTR-1 HSN table must be at least ${requiredHsnDigits} digits.`,
          });
        }
      }
    }
  }

  return issues;
}

/**
 * Deterministically builds an IFF or GSTR-1 JSON payload from outward invoices
 * and validates both every input invoice and the resulting GSTN schema.
 */
export function buildAndValidateReturnExport(params: {
  profile: GstinProfileInput;
  fp: string;
  returnType: ExportReturnType;
  candidates: ReadonlyArray<ExportCandidateInvoice>;
}): ExportBuildResult {
  const { profile, fp, returnType, candidates } = params;
  const issues: ExportSchemaIssue[] = [];

  if (!isValidGstin(profile.gstin)) {
    issues.push({
      code: 'INVALID_GSTIN',
      message: `Profile GSTIN "${profile.gstin}" is invalid.`,
    });
  }

  if (!isValidFp(fp)) {
    issues.push({
      code: 'INVALID_FP',
      message: `Filing period "${fp}" must be a valid 6-digit MMYYYY period.`,
    });
  } else if (returnType === 'IFF') {
    const posInQuarter = getQuarterMonthPosition(fp);
    if (profile.filing_scheme !== 'QRMP') {
      issues.push({
        code: 'IFF_REQUIRES_QRMP_M1_M2',
        message: `IFF export is only permitted for QRMP profiles (current scheme: ${profile.filing_scheme}).`,
      });
    } else if (posInQuarter === 3) {
      issues.push({
        code: 'IFF_REQUIRES_QRMP_M1_M2',
        message: `Filing period ${fp} is Quarter Month 3 (M3); export full GSTR-1 instead of IFF.`,
      });
    }
  }

  const includedInvoiceIds: string[] = [];
  const skippedLockedIds: string[] = [];

  const b2bByCtin = new Map<string, GstnB2bInvoice[]>();
  const b2clByPos = new Map<string, GstnB2clGroup['inv']>();
  const b2csAgg = new Map<
    string,
    {
      sply_ty: 'INTRA' | 'INTER';
      pos: string;
      rt: number;
      txvalP: number;
      iamtP: number;
      camtP: number;
      samtP: number;
      csamtP: number;
    }
  >();
  const cdnrByCtin = new Map<string, GstnCdnrNote[]>();
  const cdnurList: GstnCdnurNote[] = [];
  const hsnAgg = new Map<
    string,
    {
      hsn_sc: string;
      uqc: string;
      rt: number;
      qty: number;
      txvalP: number;
      iamtP: number;
      camtP: number;
      samtP: number;
      csamtP: number;
    }
  >();

  let totalTaxablePaise = 0;
  let totalTaxPaise = 0;
  let totalInvoiceValPaise = 0;
  let iffB2bTaxablePaise = 0;

  let b2bCount = 0;
  let b2clCount = 0;
  let cdnrCount = 0;

  for (const candidate of candidates) {
    // Skip invoices already locked in IFF when building Quarterly GSTR-1
    if (candidate.lockedReturnType) {
      if (returnType === 'GSTR1' && candidate.lockedReturnType === 'IFF') {
        skippedLockedIds.push(candidate.id);
        continue;
      }
      issues.push({
        code: 'INVOICE_ALREADY_LOCKED',
        invoiceId: candidate.id,
        inum: candidate.header.inum,
        message: `Invoice "${candidate.header.inum}" is already locked in ${candidate.lockedReturnType} (${candidate.lockedFp ?? ''}).`,
      });
      continue;
    }

    if (candidate.header.direction !== 'OUTWARD') {
      issues.push({
        code: 'INVOICE_WRONG_DIRECTION',
        invoiceId: candidate.id,
        inum: candidate.header.inum,
        message: `Invoice "${candidate.header.inum}" is ${candidate.header.direction}; only OUTWARD invoices belong in IFF/GSTR-1.`,
      });
      continue;
    }

    if (candidate.header.supplier_gstin !== profile.gstin) {
      issues.push({
        code: 'INVOICE_SUPPLIER_MISMATCH',
        invoiceId: candidate.id,
        inum: candidate.header.inum,
        message: `Invoice "${candidate.header.inum}" supplier GSTIN (${candidate.header.supplier_gstin}) does not match active profile ${profile.gstin}.`,
      });
      continue;
    }

    const validation: ValidationResult = validateInvoice(
      candidate.header,
      candidate.lines,
      profile,
    );
    if (!validation.valid) {
      issues.push({
        code: 'INVOICE_VALIDATION_FAILED',
        invoiceId: candidate.id,
        inum: candidate.header.inum,
        message: `Invoice "${candidate.header.inum}" failed deterministic validation: ${validation.issues[0]?.message ?? 'Invalid invoice'}`,
      });
      continue;
    }

    const recipient = (candidate.header.recipient_gstin ?? '').trim().toUpperCase();
    const isRegisteredB2b = recipient.length === 15 && isValidGstin(recipient);
    const isIntraState = candidate.header.pos === profile.state_code;
    const isNote =
      candidate.header.doc_type === 'CREDIT_NOTE' || candidate.header.doc_type === 'DEBIT_NOTE';
    const noteType: 'C' | 'D' = candidate.header.doc_type === 'CREDIT_NOTE' ? 'C' : 'D';
    const valPaise = toPaise(candidate.header.val);
    const gstnDate = formatIsoDateToGstn(candidate.header.idt);
    const itms = groupLinesByRate(candidate.lines, isIntraState);

    if (returnType === 'IFF' && !isRegisteredB2b) {
      // IFF only transmits B2B / CDNR registered invoices; B2C waits for quarterly GSTR-1
      continue;
    }

    includedInvoiceIds.push(candidate.id);
    totalTaxablePaise += validation.summary.taxablePaise;
    totalTaxPaise +=
      validation.summary.igstPaise +
      validation.summary.cgstPaise +
      validation.summary.sgstPaise +
      validation.summary.cessPaise;
    totalInvoiceValPaise += valPaise;

    if (isRegisteredB2b) {
      iffB2bTaxablePaise += validation.summary.taxablePaise;
      if (isNote) {
        const group = cdnrByCtin.get(recipient) ?? [];
        group.push({
          ntty: noteType,
          nt_num: candidate.header.inum,
          nt_dt: gstnDate,
          val: roundPaiseNum(valPaise),
          pos: candidate.header.pos,
          rchrg: candidate.header.rchrg,
          itms,
        });
        cdnrByCtin.set(recipient, group);
        cdnrCount += 1;
      } else {
        const group = b2bByCtin.get(recipient) ?? [];
        group.push({
          inum: candidate.header.inum,
          idt: gstnDate,
          val: roundPaiseNum(valPaise),
          pos: candidate.header.pos,
          rchrg: candidate.header.rchrg,
          inv_typ: 'R',
          itms,
        });
        b2bByCtin.set(recipient, group);
        b2bCount += 1;
      }
    } else if (isNote) {
      if (!isIntraState && valPaise > B2CL_THRESHOLD_PAISE) {
        cdnurList.push({
          typ: 'B2CL',
          ntty: noteType,
          nt_num: candidate.header.inum,
          nt_dt: gstnDate,
          val: roundPaiseNum(valPaise),
          pos: candidate.header.pos,
          itms,
        });
      } else {
        // Small unregistered credit/debit notes net into B2CS
        const sign = noteType === 'C' ? -1 : 1;
        for (const line of candidate.lines) {
          const rt = Number(Number(line.rate ?? 0).toFixed(2));
          const splyTy: 'INTRA' | 'INTER' = isIntraState ? 'INTRA' : 'INTER';
          const key = `${splyTy}:${candidate.header.pos}:${rt}`;
          const prev = b2csAgg.get(key) ?? {
            sply_ty: splyTy,
            pos: candidate.header.pos,
            rt,
            txvalP: 0,
            iamtP: 0,
            camtP: 0,
            samtP: 0,
            csamtP: 0,
          };
          prev.txvalP += sign * toPaise(line.txval);
          prev.iamtP += sign * toPaise(line.iamt);
          prev.camtP += sign * toPaise(line.camt);
          prev.samtP += sign * toPaise(line.samt);
          prev.csamtP += sign * toPaise(line.csamt ?? 0);
          b2csAgg.set(key, prev);
        }
      }
    } else if (!isIntraState && valPaise > B2CL_THRESHOLD_PAISE) {
      const grp = b2clByPos.get(candidate.header.pos) ?? [];
      grp.push({
        inum: candidate.header.inum,
        idt: gstnDate,
        val: roundPaiseNum(valPaise),
        itms,
      });
      b2clByPos.set(candidate.header.pos, grp);
      b2clCount += 1;
    } else {
      for (const line of candidate.lines) {
        const rt = Number(Number(line.rate ?? 0).toFixed(2));
        const splyTy: 'INTRA' | 'INTER' = isIntraState ? 'INTRA' : 'INTER';
        const key = `${splyTy}:${candidate.header.pos}:${rt}`;
        const prev = b2csAgg.get(key) ?? {
          sply_ty: splyTy,
          pos: candidate.header.pos,
          rt,
          txvalP: 0,
          iamtP: 0,
          camtP: 0,
          samtP: 0,
          csamtP: 0,
        };
        prev.txvalP += toPaise(line.txval);
        prev.iamtP += toPaise(line.iamt);
        prev.camtP += toPaise(line.camt);
        prev.samtP += toPaise(line.samt);
        prev.csamtP += toPaise(line.csamt ?? 0);
        b2csAgg.set(key, prev);
      }
    }

    // Aggregate HSN table for GSTR-1
    if (returnType === 'GSTR1') {
      for (const line of candidate.lines) {
        const cleanHsn = (line.hsn ?? '').trim().replace(/\s+/g, '');
        const uqc = (line.uqc ?? 'NOS').trim().toUpperCase() || 'NOS';
        const rt = Number(Number(line.rate ?? 0).toFixed(2));
        const qtyNum = Number(line.qty ?? 1);
        const sign = isNote && noteType === 'C' ? -1 : 1;
        const key = `${cleanHsn}:${uqc}:${rt}`;
        const prev = hsnAgg.get(key) ?? {
          hsn_sc: cleanHsn,
          uqc,
          rt,
          qty: 0,
          txvalP: 0,
          iamtP: 0,
          camtP: 0,
          samtP: 0,
          csamtP: 0,
        };
        prev.qty += sign * (Number.isFinite(qtyNum) ? qtyNum : 0);
        prev.txvalP += sign * toPaise(line.txval);
        prev.iamtP += sign * toPaise(line.iamt);
        prev.camtP += sign * toPaise(line.camt);
        prev.samtP += sign * toPaise(line.samt);
        prev.csamtP += sign * toPaise(line.csamt ?? 0);
        hsnAgg.set(key, prev);
      }
    }
  }

  if (returnType === 'IFF' && iffB2bTaxablePaise > IFF_MAX_B2B_TAXABLE_PAISE) {
    issues.push({
      code: 'IFF_MONTHLY_LIMIT_EXCEEDED',
      message: `IFF cumulative B2B taxable value (₹${fromPaise(iffB2bTaxablePaise)}) exceeds the statutory ₹50,00,000 monthly IFF cap.`,
    });
  }

  if (includedInvoiceIds.length === 0 && issues.length === 0) {
    issues.push({
      code: 'NO_ELIGIBLE_INVOICES',
      message:
        returnType === 'IFF'
          ? `No eligible unlocked B2B outward invoices found for IFF period ${fp}.`
          : `No eligible unlocked outward invoices found for GSTR-1 period ${fp}.`,
    });
  }

  const b2b: GstnB2bSupplierGroup[] = Array.from(b2bByCtin.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ctin, inv]) => ({ ctin, inv }));

  const b2cl: GstnB2clGroup[] = Array.from(b2clByPos.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pos, inv]) => ({ pos, inv }));

  const b2cs: GstnB2csEntry[] = Array.from(b2csAgg.values())
    .sort((a, b) => a.pos.localeCompare(b.pos) || a.rt - b.rt)
    .map((row) => ({
      sply_ty: row.sply_ty,
      rt: row.rt,
      typ: 'OE',
      pos: row.pos,
      txval: roundPaiseNum(row.txvalP),
      iamt: roundPaiseNum(row.iamtP),
      camt: roundPaiseNum(row.camtP),
      samt: roundPaiseNum(row.samtP),
      csamt: roundPaiseNum(row.csamtP),
    }));

  const cdnr: GstnCdnrGroup[] = Array.from(cdnrByCtin.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ctin, nt]) => ({ ctin, nt }));

  const hsnRows: GstnHsnRow[] = Array.from(hsnAgg.values())
    .sort((a, b) => a.hsn_sc.localeCompare(b.hsn_sc) || a.rt - b.rt)
    .map((row, idx) => ({
      num: idx + 1,
      hsn_sc: row.hsn_sc,
      uqc: row.uqc,
      qty: Number(row.qty.toFixed(3)),
      rt: row.rt,
      txval: roundPaiseNum(row.txvalP),
      iamt: roundPaiseNum(row.iamtP),
      camt: roundPaiseNum(row.camtP),
      samt: roundPaiseNum(row.samtP),
      csamt: roundPaiseNum(row.csamtP),
    }));

  const payload: GstnExportPayload = {
    gstin: profile.gstin,
    fp,
    version: 'GST3.1.2',
    hash: 'hash',
    ...(b2b.length > 0 ? { b2b } : {}),
    ...(returnType === 'GSTR1' && b2cl.length > 0 ? { b2cl } : {}),
    ...(returnType === 'GSTR1' && b2cs.length > 0 ? { b2cs } : {}),
    ...(cdnr.length > 0 ? { cdnr } : {}),
    ...(returnType === 'GSTR1' && cdnurList.length > 0 ? { cdnur: cdnurList } : {}),
    ...(returnType === 'GSTR1' && hsnRows.length > 0 ? { hsn: { data: hsnRows } } : {}),
  };

  const schemaIssues = validateGstnExportSchema(
    payload,
    returnType,
    getRequiredHsnDigits(profile.aato_band),
  );

  const allIssues = [...issues, ...schemaIssues];

  return {
    valid: allIssues.length === 0,
    issues: allIssues,
    schemaIssues,
    payload: issues.length === 0 ? payload : null,
    summary: {
      returnType,
      fp,
      includedInvoiceIds,
      skippedLockedIds,
      b2bCount,
      b2clCount,
      b2csCount: b2cs.length,
      cdnrCount,
      cdnurCount: cdnurList.length,
      hsnRowCount: hsnRows.length,
      totalTaxablePaise,
      totalTaxPaise,
      totalInvoiceValPaise,
    },
  };
}
