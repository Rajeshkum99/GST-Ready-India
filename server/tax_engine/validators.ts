/**
 * Pure TypeScript GST deterministic validation engine.
 * Zero LLM calls, zero HTTP calls, zero database side effects.
 */

import { fromPaise, toPaise } from './paise.ts';

export type FilingScheme = 'MONTHLY' | 'QRMP';
export type AatoBand = 'UPTO_5CR' | 'ABOVE_5CR';
export type InvoiceDirection = 'OUTWARD' | 'INWARD';
export type InvoiceDocType =
  | 'TAX_INVOICE'
  | 'BILL_OF_SUPPLY'
  | 'CREDIT_NOTE'
  | 'DEBIT_NOTE';
export type ReverseChargeFlag = 'Y' | 'N';

export interface GstinProfileInput {
  gstin: string;
  legal_name: string;
  state_code: string;
  filing_scheme: FilingScheme;
  aato_band: AatoBand;
}

export interface InvoiceHeaderInput {
  doc_type: InvoiceDocType;
  direction: InvoiceDirection;
  fy: string;
  supplier_gstin: string;
  recipient_gstin?: string | null;
  inum: string;
  idt: string;
  pos: string;
  rchrg: ReverseChargeFlag;
  val: number | string;
}

export interface InvoiceLineInput {
  description?: string;
  hsn: string;
  uqc?: string;
  qty?: number | string;
  rate?: number | string;
  txval: number | string;
  iamt: number | string;
  camt: number | string;
  samt: number | string;
  csamt?: number | string;
}

export type ValidationErrorCode =
  | 'PROFILE_GSTIN_INVALID'
  | 'SUPPLIER_GSTIN_INVALID'
  | 'RECIPIENT_GSTIN_INVALID'
  | 'NO_INVOICE_LINES'
  | 'TOTAL_MISMATCH'
  | 'INVALID_POS'
  | 'POS_TAX_SPLIT_MISMATCH'
  | 'HSN_LENGTH_INVALID';

export interface ValidationIssue {
  code: ValidationErrorCode;
  field: string;
  lineIndex?: number;
  message: string;
}

export interface ValidationSummary {
  normalizedInum: string;
  declaredValPaise: number;
  computedValPaise: number;
  diffPaise: number;
  declaredValFormatted: string;
  computedValFormatted: string;
  taxablePaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  requiredHsnDigits: 4 | 6;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  summary: ValidationSummary;
}

const BASE36_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_STRUCTURE_REGEX =
  /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const POS_REGEX = /^[0-9]{2}$/;

function isValidGstStateCode(code: string): boolean {
  if (!POS_REGEX.test(code)) {
    return false;
  }
  const num = Number(code);
  return (num >= 1 && num <= 38) || num === 97 || num === 99;
}

/**
 * Computes the official GSTN base-36 mod-36 check digit for the first 14 characters of a GSTIN.
 */
export function computeGstinCheckDigit(first14: string): string {
  if (first14.length !== 14) {
    throw new Error('GSTIN prefix must be exactly 14 characters.');
  }

  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const ch = first14[i];
    const codePoint = BASE36_ALPHABET.indexOf(ch);
    if (codePoint === -1) {
      throw new Error(`Invalid base-36 character in GSTIN: ${ch}`);
    }
    const factor = i % 2 === 0 ? 1 : 2;
    const product = codePoint * factor;
    const quotient = Math.floor(product / 36);
    const remainder = product % 36;
    sum += quotient + remainder;
  }

  const checkCodePoint = (36 - (sum % 36)) % 36;
  return BASE36_ALPHABET[checkCodePoint];
}

/**
 * Validates a 15-character Indian GSTIN against structural pattern, valid GST state code,
 * and the official base-36 mod-36 check digit.
 */
export function isValidGstin(gstin: string): boolean {
  if (typeof gstin !== 'string') {
    return false;
  }
  if (!GSTIN_STRUCTURE_REGEX.test(gstin)) {
    return false;
  }
  if (!isValidGstStateCode(gstin.slice(0, 2))) {
    return false;
  }
  const expectedCheckDigit = computeGstinCheckDigit(gstin.slice(0, 14));
  return gstin[14] === expectedCheckDigit;
}

/**
 * Normalizes an invoice number for matching only: uppercase, strip spaces, hyphens,
 * forward slashes, and leading zeros. Never overwrite the printed `inum`.
 */
export function normalizeInum(inum: string): string {
  if (typeof inum !== 'string') {
    return '';
  }
  const stripped = inum
    .trim()
    .toUpperCase()
    .replace(/[\s\-\/]+/g, '');
  return stripped.replace(/^0+(?!$)/, '');
}

export function getRequiredHsnDigits(aatoBand: AatoBand): 4 | 6 {
  return aatoBand === 'ABOVE_5CR' ? 6 : 4;
}

/**
 * Validates an invoice header and its line items against the active GSTIN profile.
 * Blocks approval if:
 * 1. GSTIN fails format/check-digit validation
 * 2. sum(txval + iamt + camt + samt + csamt) differs from val by > 1 paisa
 * 3. pos !== profile.state_code uses CGST/SGST OR pos === profile.state_code uses IGST
 * 4. Any line HSN has fewer than 4 digits (UPTO_5CR) or 6 digits (ABOVE_5CR)
 */
export function validateInvoice(
  inv: InvoiceHeaderInput,
  lines: ReadonlyArray<InvoiceLineInput>,
  profile: GstinProfileInput,
): ValidationResult {
  const issues: ValidationIssue[] = [];
  const requiredHsnDigits = getRequiredHsnDigits(profile.aato_band);
  const normalizedInum = normalizeInum(inv.inum);

  if (!isValidGstin(profile.gstin)) {
    issues.push({
      code: 'PROFILE_GSTIN_INVALID',
      field: 'profile.gstin',
      message: `Profile GSTIN "${profile.gstin}" failed 15-char format or mod-36 check-digit validation.`,
    });
  }

  if (!isValidGstin(inv.supplier_gstin)) {
    issues.push({
      code: 'SUPPLIER_GSTIN_INVALID',
      field: 'supplier_gstin',
      message: `Supplier GSTIN "${inv.supplier_gstin}" failed 15-char format or mod-36 check-digit validation.`,
    });
  }

  const recipientGstin = (inv.recipient_gstin ?? '').trim();
  if (recipientGstin.length > 0 && !isValidGstin(recipientGstin)) {
    issues.push({
      code: 'RECIPIENT_GSTIN_INVALID',
      field: 'recipient_gstin',
      message: `Recipient GSTIN "${recipientGstin}" failed 15-char format or mod-36 check-digit validation.`,
    });
  }

  if (!isValidGstStateCode(inv.pos)) {
    issues.push({
      code: 'INVALID_POS',
      field: 'pos',
      message: `Place of supply "${inv.pos}" is not a valid 2-digit GST state/UT code.`,
    });
  }

  if (lines.length === 0) {
    issues.push({
      code: 'NO_INVOICE_LINES',
      field: 'lines',
      message: 'Invoice must contain at least one line item before approval.',
    });
  }

  let taxablePaise = 0;
  let igstPaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let cessPaise = 0;

  const isIntraState = inv.pos === profile.state_code;

  lines.forEach((line, idx) => {
    const txvalP = toPaise(line.txval);
    const iamtP = toPaise(line.iamt);
    const camtP = toPaise(line.camt);
    const samtP = toPaise(line.samt);
    const csamtP = toPaise(line.csamt ?? 0);

    taxablePaise += txvalP;
    igstPaise += iamtP;
    cgstPaise += camtP;
    sgstPaise += samtP;
    cessPaise += csamtP;

    if (isValidGstStateCode(inv.pos)) {
      if (!isIntraState && (camtP !== 0 || samtP !== 0)) {
        issues.push({
          code: 'POS_TAX_SPLIT_MISMATCH',
          field: 'camt/samt',
          lineIndex: idx,
          message: `Line ${idx + 1}: Inter-state POS (${inv.pos} != ${profile.state_code}) must use IGST, not CGST/SGST.`,
        });
      }
      if (isIntraState && iamtP !== 0) {
        issues.push({
          code: 'POS_TAX_SPLIT_MISMATCH',
          field: 'iamt',
          lineIndex: idx,
          message: `Line ${idx + 1}: Intra-state POS (${inv.pos} == ${profile.state_code}) must use CGST/SGST, not IGST.`,
        });
      }
    }

    const cleanHsn = (line.hsn ?? '').trim().replace(/\s+/g, '');
    if (!/^\d+$/.test(cleanHsn) || cleanHsn.length < requiredHsnDigits) {
      issues.push({
        code: 'HSN_LENGTH_INVALID',
        field: 'hsn',
        lineIndex: idx,
        message: `Line ${idx + 1}: HSN "${line.hsn ?? ''}" must contain at least ${requiredHsnDigits} numeric digits for AATO band ${profile.aato_band}.`,
      });
    }
  });

  const declaredValPaise = toPaise(inv.val);
  const computedValPaise = taxablePaise + igstPaise + cgstPaise + sgstPaise + cessPaise;
  const diffPaise = Math.abs(computedValPaise - declaredValPaise);

  if (diffPaise > 1) {
    issues.push({
      code: 'TOTAL_MISMATCH',
      field: 'val',
      message: `Computed line total (₹${fromPaise(computedValPaise)}) differs from invoice value (₹${fromPaise(declaredValPaise)}) by ${diffPaise} paise (> 1 paisa tolerance).`,
    });
  }

  return {
    valid: issues.length === 0,
    issues,
    summary: {
      normalizedInum,
      declaredValPaise,
      computedValPaise,
      diffPaise,
      declaredValFormatted: fromPaise(declaredValPaise),
      computedValFormatted: fromPaise(computedValPaise),
      taxablePaise,
      igstPaise,
      cgstPaise,
      sgstPaise,
      cessPaise,
      requiredHsnDigits,
    },
  };
}
