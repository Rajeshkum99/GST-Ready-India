import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGstinCheckDigit } from '../tax_engine/validators.ts';
import { normalizeGstnDateToIso, parseGstnPortalJson } from './gstnJsonParser.ts';

const SAMPLE_DELHI_GSTIN = `07AAACN1234F1Z${computeGstinCheckDigit('07AAACN1234F1Z')}`;

test('normalizes GSTN DD-MM-YYYY dates to ISO YYYY-MM-DD', () => {
  assert.equal(normalizeGstnDateToIso('14-05-2026'), '2026-05-14');
  assert.equal(normalizeGstnDateToIso('2026-05-14'), '2026-05-14');
});

test('parses GSTR-2B JSON with B2B supplier invoices and integer paise totals', () => {
  const sample2b = {
    data: {
      gstin: SAMPLE_DELHI_GSTIN,
      rtnprd: '042026',
      docdata: {
        b2b: [
          {
            ctin: '27AAACB2894G1ZN',
            inv: [
              {
                inum: 'INV-2026-101',
                dt: '12-04-2026',
                items: [
                  { txval: 10000, igst: 1800, cgst: 0, sgst: 0, cess: 0 },
                ],
              },
            ],
          },
        ],
      },
    },
  };

  const parsed = parseGstnPortalJson({ rawJson: sample2b });
  assert.equal(parsed.returnType, 'GSTR2B');
  assert.equal(parsed.gstin, SAMPLE_DELHI_GSTIN);
  assert.equal(parsed.fp, '042026');
  assert.equal(parsed.entries2b.length, 1);
  assert.equal(parsed.entries2b[0].idt, '2026-04-12');
  assert.equal(parsed.totals.txvalPaise, 1000000);
  assert.equal(parsed.totals.igstPaise, 180000);
});

test('parses GSTR-1 JSON B2B and B2CS totals accurately', () => {
  const sample1 = {
    gstin: SAMPLE_DELHI_GSTIN,
    fp: '062026',
    b2b: [
      {
        ctin: '07AAACH7409R1ZZ',
        inv: [
          {
            inum: 'INV/26-27/001',
            idt: '15-06-2026',
            itms: [
              { num: 1801, itm_det: { rt: 18, txval: 5000, iamt: 0, camt: 450, samt: 450, csamt: 0 } },
            ],
          },
        ],
      },
    ],
  };

  const parsed = parseGstnPortalJson({ rawJson: sample1 });
  assert.equal(parsed.returnType, 'GSTR1');
  assert.equal(parsed.totals.recordCount, 1);
  assert.equal(parsed.totals.txvalPaise, 500000);
  assert.equal(parsed.totals.cgstPaise, 45000);
  assert.equal(parsed.totals.sgstPaise, 45000);
});
