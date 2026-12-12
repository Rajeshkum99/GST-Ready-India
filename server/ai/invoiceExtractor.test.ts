import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGstinCheckDigit } from '../tax_engine/validators.ts';
import { deriveIndianFy, sanitizeExtractedDraft } from './invoiceExtractor.ts';

const SAMPLE_DELHI_GSTIN = `07AAACN1234F1Z${computeGstinCheckDigit('07AAACN1234F1Z')}`;

test('deriveIndianFy maps April-March dates to YYYY-YY financial years', () => {
  assert.equal(deriveIndianFy('2026-04-01'), '2026-27');
  assert.equal(deriveIndianFy('2027-03-31'), '2026-27');
  assert.equal(deriveIndianFy('2026-01-15'), '2025-26');
});

test('sanitizeExtractedDraft preserves printed inum verbatim and formats monetary fields in paise precision', () => {
  const draft = sanitizeExtractedDraft(
    {
      doc_type: 'TAX_INVOICE',
      supplier_gstin: ` ${SAMPLE_DELHI_GSTIN.toLowerCase()} `,
      recipient_gstin: '',
      inum: 'INV/26-27/0009',
      idt: '15/04/2026',
      pos: '7',
      rchrg: 'n',
      val: '₹11,800.50',
      lines: [
        {
          description: 'Lab Balance',
          hsn: '9016 00',
          uqc: 'nos',
          qty: 2,
          rate: 18,
          txval: 10000.42,
          iamt: 0,
          camt: 900.04,
          samt: 900.04,
        },
      ],
    },
    'OUTWARD',
  );

  assert.equal(draft.direction, 'OUTWARD');
  assert.equal(draft.supplier_gstin, SAMPLE_DELHI_GSTIN);
  assert.equal(draft.recipient_gstin, null);
  assert.equal(draft.inum, 'INV/26-27/0009');
  assert.equal(draft.idt, '2026-04-15');
  assert.equal(draft.fy, '2026-27');
  assert.equal(draft.pos, '07');
  assert.equal(draft.rchrg, 'N');
  assert.equal(draft.val, '11800.50');
  assert.equal(draft.lines.length, 1);
  assert.equal(draft.lines[0].hsn, '901600');
  assert.equal(draft.lines[0].uqc, 'NOS');
  assert.equal(draft.lines[0].qty, '2.000');
  assert.equal(draft.lines[0].rate, '18.00');
  assert.equal(draft.lines[0].txval, '10000.42');
  assert.equal(draft.lines[0].csamt, '0.00');
});
