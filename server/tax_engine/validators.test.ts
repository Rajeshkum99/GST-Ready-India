import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGstinCheckDigit,
  isValidGstin,
  normalizeInum,
  validateInvoice,
  type GstinProfileInput,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
} from './validators.ts';
import { fromPaise, toPaise } from './paise.ts';

const SAMPLE_DELHI_GSTIN = `07AAACN1234F1Z${computeGstinCheckDigit('07AAACN1234F1Z')}`;

const delhiProfileUpto5Cr: GstinProfileInput = {
  gstin: SAMPLE_DELHI_GSTIN,
  legal_name: 'Sample Engineering Co.',
  state_code: '07',
  filing_scheme: 'QRMP',
  aato_band: 'UPTO_5CR',
};

const delhiProfileAbove5Cr: GstinProfileInput = {
  ...delhiProfileUpto5Cr,
  aato_band: 'ABOVE_5CR',
};

function makeValidCounterpartyGstin(prefix14 = '27AAACN1234F1Z'): string {
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

test('isValidGstin accepts valid computed GSTINs', () => {
  assert.equal(isValidGstin(SAMPLE_DELHI_GSTIN), true);
  assert.equal(isValidGstin(makeValidCounterpartyGstin('27AAACN1234F1Z')), true);
  assert.equal(isValidGstin(makeValidCounterpartyGstin('29AABCT1332L1Z')), true);
});

test('isValidGstin rejects malformed GSTINs, invalid state code, and bad check digits', () => {
  // Tampered check digit
  const badCheckChar = SAMPLE_DELHI_GSTIN[14] === '9' ? '8' : '9';
  assert.equal(isValidGstin(`${SAMPLE_DELHI_GSTIN.slice(0, 14)}${badCheckChar}`), false);
  // Lowercase fails strict format
  assert.equal(isValidGstin(SAMPLE_DELHI_GSTIN.toLowerCase()), false);
  // Invalid state code 00
  assert.equal(isValidGstin(`00AAACN1234F1Z${computeGstinCheckDigit('00AAACN1234F1Z')}`), false);
  // Wrong length
  assert.equal(isValidGstin(SAMPLE_DELHI_GSTIN.slice(0, 14)), false);
  assert.equal(isValidGstin(`${SAMPLE_DELHI_GSTIN}0`), false);
  // 14th character must be 'Z'
  assert.equal(isValidGstin(`07AAACN1234F1A${computeGstinCheckDigit('07AAACN1234F1A')}`), false);
});

test('normalizeInum strips spaces, hyphens, slashes, uppercases, and trims leading zeros', () => {
  const original = ' inv-0042/a ';
  assert.equal(normalizeInum(original), 'INV0042A');
  assert.equal(original, ' inv-0042/a ');
  assert.equal(normalizeInum('000123'), '123');
  assert.equal(normalizeInum('00/0078-9'), '789');
  assert.equal(normalizeInum('0000'), '0');
});

test('paise math avoids floating point drift and enforces 1 paisa tolerance', () => {
  assert.equal(toPaise(0.1) + toPaise(0.2), 30);
  assert.equal(fromPaise(30), '0.30');

  const validBuyer = makeValidCounterpartyGstin('07AAACT5678G1Z');
  const header: InvoiceHeaderInput = {
    doc_type: 'TAX_INVOICE',
    direction: 'OUTWARD',
    fy: '2026-27',
    supplier_gstin: SAMPLE_DELHI_GSTIN,
    recipient_gstin: validBuyer,
    inum: 'INV/26-27/001',
    idt: '2026-04-15',
    pos: '07',
    rchrg: 'N',
    val: '1180.01', // 1 paisa rounding delta vs 1180.00
  };
  const lines: InvoiceLineInput[] = [
    {
      description: 'Precision calibration weights',
      hsn: '9016',
      txval: '1000.00',
      iamt: '0.00',
      camt: '90.00',
      samt: '90.00',
      csamt: '0.00',
    },
  ];

  // 1 paisa difference is allowed
  const withinTolerance = validateInvoice(header, lines, delhiProfileUpto5Cr);
  assert.equal(withinTolerance.valid, true);
  assert.equal(withinTolerance.summary.diffPaise, 1);

  // 2 paise difference must block approval
  const beyondTolerance = validateInvoice(
    { ...header, val: '1180.02' },
    lines,
    delhiProfileUpto5Cr,
  );
  assert.equal(beyondTolerance.valid, false);
  assert.ok(beyondTolerance.issues.some((i) => i.code === 'TOTAL_MISMATCH'));
});

test('POS tax split enforces IGST for inter-state and CGST+SGST for intra-state', () => {
  const interStateBuyer = makeValidCounterpartyGstin('27AAACN1234F1Z');

  // Inter-state POS (27 != 07) erroneously using CGST/SGST must block
  const badInterState = validateInvoice(
    {
      doc_type: 'TAX_INVOICE',
      direction: 'OUTWARD',
      fy: '2026-27',
      supplier_gstin: SAMPLE_DELHI_GSTIN,
      recipient_gstin: interStateBuyer,
      inum: 'INV/002',
      idt: '2026-04-16',
      pos: '27',
      rchrg: 'N',
      val: '1180.00',
    },
    [
      {
        hsn: '9016',
        txval: '1000.00',
        iamt: '0.00',
        camt: '90.00',
        samt: '90.00',
        csamt: '0.00',
      },
    ],
    delhiProfileUpto5Cr,
  );
  assert.equal(badInterState.valid, false);
  assert.ok(badInterState.issues.some((i) => i.code === 'POS_TAX_SPLIT_MISMATCH'));

  // Inter-state POS (27 != 07) using IGST passes
  const goodInterState = validateInvoice(
    {
      doc_type: 'TAX_INVOICE',
      direction: 'OUTWARD',
      fy: '2026-27',
      supplier_gstin: SAMPLE_DELHI_GSTIN,
      recipient_gstin: interStateBuyer,
      inum: 'INV/002',
      idt: '2026-04-16',
      pos: '27',
      rchrg: 'N',
      val: '1180.00',
    },
    [
      {
        hsn: '9016',
        txval: '1000.00',
        iamt: '180.00',
        camt: '0.00',
        samt: '0.00',
        csamt: '0.00',
      },
    ],
    delhiProfileUpto5Cr,
  );
  assert.equal(goodInterState.valid, true);

  // Intra-state POS (07 == 07) erroneously using IGST must block
  const badIntraState = validateInvoice(
    {
      doc_type: 'TAX_INVOICE',
      direction: 'OUTWARD',
      fy: '2026-27',
      supplier_gstin: SAMPLE_DELHI_GSTIN,
      recipient_gstin: makeValidCounterpartyGstin('07AAACT5678G1Z'),
      inum: 'INV/003',
      idt: '2026-04-17',
      pos: '07',
      rchrg: 'N',
      val: '1180.00',
    },
    [
      {
        hsn: '9016',
        txval: '1000.00',
        iamt: '180.00',
        camt: '0.00',
        samt: '0.00',
        csamt: '0.00',
      },
    ],
    delhiProfileUpto5Cr,
  );
  assert.equal(badIntraState.valid, false);
  assert.ok(badIntraState.issues.some((i) => i.code === 'POS_TAX_SPLIT_MISMATCH'));
});

test('HSN length enforces >= 4 digits for UPTO_5CR and >= 6 digits for ABOVE_5CR', () => {
  const header: InvoiceHeaderInput = {
    doc_type: 'TAX_INVOICE',
    direction: 'OUTWARD',
    fy: '2026-27',
    supplier_gstin: SAMPLE_DELHI_GSTIN,
    recipient_gstin: makeValidCounterpartyGstin('07AAACT5678G1Z'),
    inum: 'INV/004',
    idt: '2026-04-18',
    pos: '07',
    rchrg: 'N',
    val: '1180.00',
  };

  const line3Digit: InvoiceLineInput = {
    hsn: '901',
    txval: '1000.00',
    iamt: '0.00',
    camt: '90.00',
    samt: '90.00',
  };
  const line4Digit: InvoiceLineInput = { ...line3Digit, hsn: '9016' };
  const line6Digit: InvoiceLineInput = { ...line3Digit, hsn: '901600' };

  assert.equal(validateInvoice(header, [line3Digit], delhiProfileUpto5Cr).valid, false);
  assert.equal(validateInvoice(header, [line4Digit], delhiProfileUpto5Cr).valid, true);

  const blocked4ForAbove5Cr = validateInvoice(header, [line4Digit], delhiProfileAbove5Cr);
  assert.equal(blocked4ForAbove5Cr.valid, false);
  assert.ok(blocked4ForAbove5Cr.issues.some((i) => i.code === 'HSN_LENGTH_INVALID'));

  assert.equal(validateInvoice(header, [line6Digit], delhiProfileAbove5Cr).valid, true);
});
