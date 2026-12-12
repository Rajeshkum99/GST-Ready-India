import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGstinCheckDigit } from './validators.ts';
import {
  reconcilePurchaseRegister,
  type ReconcileBookInvoice,
  type ReconcilePortal2bEntry,
} from './reconciler.ts';

const COMPANY_GSTIN = `07AAACN1234F1Z${computeGstinCheckDigit('07AAACN1234F1Z')}`;
const VENDOR_A = `27AAACB2894G1Z${computeGstinCheckDigit('27AAACB2894G1Z')}`;
const VENDOR_B = `07AAACT5678G1Z${computeGstinCheckDigit('07AAACT5678G1Z')}`;
const VENDOR_C = `29AABCT1332L1Z${computeGstinCheckDigit('29AABCT1332L1Z')}`;

test('matches normalized invoice numbers across books and GSTR-2B and flags mismatches and gaps', () => {
  const purchaseInvoices: ReconcileBookInvoice[] = [
    {
      // Exact match after normalizing spaces, dashes, and leading zeros
      id: 'bk-1',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'INWARD',
        fy: '2026-27',
        supplier_gstin: VENDOR_A,
        recipient_gstin: COMPANY_GSTIN,
        inum: 'INV-0042/26',
        idt: '2026-04-12',
        pos: '07',
        rchrg: 'N',
        val: '11800.00',
      },
      lines: [
        { hsn: '9027', txval: '10000.00', iamt: '1800.00', camt: '0.00', samt: '0.00', csamt: '0.00' },
      ],
    },
    {
      // Value mismatch beyond ₹1.00 tolerance
      id: 'bk-2',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'INWARD',
        fy: '2026-27',
        supplier_gstin: VENDOR_B,
        recipient_gstin: COMPANY_GSTIN,
        inum: 'BILL/009',
        idt: '2026-04-14',
        pos: '07',
        rchrg: 'N',
        val: '5900.00',
      },
      lines: [
        { hsn: '9027', txval: '5000.00', iamt: '0.00', camt: '450.00', samt: '450.00', csamt: '0.00' },
      ],
    },
    {
      // Only in purchase register (vendor has not filed in GSTR-2B)
      id: 'bk-3',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'INWARD',
        fy: '2026-27',
        supplier_gstin: VENDOR_C,
        recipient_gstin: COMPANY_GSTIN,
        inum: 'VEN-777',
        idt: '2026-04-18',
        pos: '07',
        rchrg: 'N',
        val: '2360.00',
      },
      lines: [
        { hsn: '8471', txval: '2000.00', iamt: '360.00', camt: '0.00', samt: '0.00', csamt: '0.00' },
      ],
    },
    {
      // RCM invoice in books only
      id: 'bk-rcm',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'INWARD',
        fy: '2026-27',
        supplier_gstin: VENDOR_B,
        recipient_gstin: COMPANY_GSTIN,
        inum: 'GTA-101',
        idt: '2026-04-19',
        pos: '07',
        rchrg: 'Y',
        val: '1050.00',
      },
      lines: [
        { hsn: '996511', txval: '1000.00', iamt: '0.00', camt: '25.00', samt: '25.00', csamt: '0.00' },
      ],
    },
  ];

  const portal2bEntries: ReconcilePortal2bEntry[] = [
    {
      id: '2b-1',
      fp: '042026',
      ctin: VENDOR_A,
      inum: '0042/26', // wait: normalizeInum('INV-0042/26') vs normalizeInum('0042/26') -> fuzzy suffix match!
      idt: '2026-04-12',
      txval: '10000.00',
      igst: '1800.00',
      cgst: '0.00',
      sgst: '0.00',
    },
    {
      id: '2b-2',
      fp: '042026',
      ctin: VENDOR_B,
      inum: 'BILL-009',
      idt: '2026-04-14',
      txval: '5000.00',
      igst: '0.00',
      cgst: '400.00',
      sgst: '400.00',
    },
    {
      id: '2b-only',
      fp: '042026',
      ctin: VENDOR_A,
      inum: 'ADV-900',
      idt: '2026-04-22',
      txval: '3000.00',
      igst: '540.00',
      cgst: '0.00',
      sgst: '0.00',
    },
  ];

  const result = reconcilePurchaseRegister({
    gstin: COMPANY_GSTIN,
    fp: '042026',
    targetFps: ['042026'],
    purchaseInvoices,
    portal2bEntries,
    tolerancePaise: 100,
  });

  // bk-1 fuzzy suffix matched with 2b-1 -> DATE_OR_HEAD_MISMATCH (fuzzy invoice no.) -> HOLD
  const r1 = result.rows.find((r) => r.bookInvoiceId === 'bk-1')!;
  assert.equal(r1.portal2bId, '2b-1');
  assert.equal(r1.matchConfidence, 'FUZZY_INUM');
  assert.equal(r1.status, 'DATE_OR_HEAD_MISMATCH');
  assert.equal(r1.recommendedBucket, 'HOLD');

  // bk-2 exact key matched with 2b-2 -> VALUE_MISMATCH (900 vs 800 tax) -> HOLD
  const r2 = result.rows.find((r) => r.bookInvoiceId === 'bk-2')!;
  assert.equal(r2.status, 'VALUE_MISMATCH');
  assert.equal(r2.deltaTotalTaxPaise, 10000);
  assert.equal(r2.recommendedBucket, 'HOLD');

  // bk-3 missing in 2B -> ONLY_IN_BOOKS -> HOLD
  const r3 = result.rows.find((r) => r.bookInvoiceId === 'bk-3')!;
  assert.equal(r3.status, 'ONLY_IN_BOOKS');
  assert.equal(r3.recommendedBucket, 'HOLD');

  // bk-rcm -> ONLY_IN_BOOKS -> RCM
  const rRcm = result.rows.find((r) => r.bookInvoiceId === 'bk-rcm')!;
  assert.equal(rRcm.recommendedBucket, 'RCM');

  // 2b-only -> ONLY_IN_2B
  const r2bOnly = result.rows.find((r) => r.portal2bId === '2b-only')!;
  assert.equal(r2bOnly.status, 'ONLY_IN_2B');
});

test('marks normalized exact key match within ₹1 rounding tolerance as EXACT_MATCH and CLAIM', () => {
  const result = reconcilePurchaseRegister({
    gstin: COMPANY_GSTIN,
    fp: '052026',
    targetFps: ['052026'],
    purchaseInvoices: [
      {
        id: 'bk-exact',
        header: {
          doc_type: 'TAX_INVOICE',
          direction: 'INWARD',
          fy: '2026-27',
          supplier_gstin: VENDOR_A,
          recipient_gstin: COMPANY_GSTIN,
          inum: '0042/INV/A',
          idt: '2026-05-10',
          pos: '07',
          rchrg: 'N',
          val: '11800.40',
        },
        lines: [
          { hsn: '9027', txval: '10000.00', iamt: '1800.40', camt: '0.00', samt: '0.00' },
        ],
      },
    ],
    portal2bEntries: [
      {
        id: '2b-exact',
        fp: '052026',
        ctin: VENDOR_A,
        inum: '42-inv-a',
        idt: '2026-05-10',
        txval: '10000.00',
        igst: '1800.00',
        cgst: '0.00',
        sgst: '0.00',
      },
    ],
    tolerancePaise: 100,
  });

  assert.equal(result.summary.exactMatchCount, 1);
  assert.equal(result.rows[0].status, 'EXACT_MATCH');
  assert.equal(result.rows[0].matchConfidence, 'EXACT_KEY');
  assert.equal(result.rows[0].recommendedBucket, 'CLAIM');
  assert.equal(result.summary.claimableItcPaise, 180040);
});
