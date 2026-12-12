import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGstinCheckDigit } from './validators.ts';
import {
  computeGstr3bSummary,
  toGstr3bJsonPayload,
  type Gstr3bInputInvoice,
} from './gstr3bSummary.ts';

const COMPANY_GSTIN = `07AAACN1234F1Z${computeGstinCheckDigit('07AAACN1234F1Z')}`;
const SUPPLIER_27 = `27AAACB2894G1Z${computeGstinCheckDigit('27AAACB2894G1Z')}`;
const SUPPLIER_07 = `07AAACT5678G1Z${computeGstinCheckDigit('07AAACT5678G1Z')}`;

test('computes Table 3.1 outward taxable, credit note reduction, nil-exempt, and RCM inward liability', () => {
  const outwardInvoices: Gstr3bInputInvoice[] = [
    {
      id: 'out-1',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'OUTWARD',
        fy: '2026-27',
        supplier_gstin: COMPANY_GSTIN,
        recipient_gstin: SUPPLIER_27,
        inum: 'INV/26-27/001',
        idt: '2026-04-10',
        pos: '27',
        rchrg: 'N',
        val: '11800.00',
      },
      lines: [
        { hsn: '9027', rate: '18.00', txval: '10000.00', iamt: '1800.00', camt: '0.00', samt: '0.00', csamt: '0.00' },
      ],
    },
    {
      id: 'out-cn-1',
      header: {
        doc_type: 'CREDIT_NOTE',
        direction: 'OUTWARD',
        fy: '2026-27',
        supplier_gstin: COMPANY_GSTIN,
        recipient_gstin: SUPPLIER_27,
        inum: 'CN/26-27/001',
        idt: '2026-04-15',
        pos: '27',
        rchrg: 'N',
        val: '1180.00',
      },
      lines: [
        { hsn: '9027', rate: '18.00', txval: '1000.00', iamt: '180.00', camt: '0.00', samt: '0.00', csamt: '0.00' },
      ],
    },
    {
      id: 'out-nil-1',
      header: {
        doc_type: 'BILL_OF_SUPPLY',
        direction: 'OUTWARD',
        fy: '2026-27',
        supplier_gstin: COMPANY_GSTIN,
        recipient_gstin: null,
        inum: 'BOS/001',
        idt: '2026-04-20',
        pos: '07',
        rchrg: 'N',
        val: '2500.00',
      },
      lines: [
        { hsn: '4901', rate: '0.00', txval: '2500.00', iamt: '0.00', camt: '0.00', samt: '0.00', csamt: '0.00' },
      ],
    },
  ];

  const inwardInvoices: Gstr3bInputInvoice[] = [
    {
      id: 'in-rcm-1',
      itcBucket: 'RCM',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'INWARD',
        fy: '2026-27',
        supplier_gstin: SUPPLIER_07,
        recipient_gstin: COMPANY_GSTIN,
        inum: 'GTA/001',
        idt: '2026-04-18',
        pos: '07',
        rchrg: 'Y',
        val: '5250.00',
      },
      lines: [
        { hsn: '996511', rate: '5.00', txval: '5000.00', iamt: '0.00', camt: '125.00', samt: '125.00', csamt: '0.00' },
      ],
    },
  ];

  const summary = computeGstr3bSummary({
    gstin: COMPANY_GSTIN,
    fp: '042026',
    targetFps: ['042026'],
    filingScheme: 'MONTHLY',
    stateCode: '07',
    outwardInvoices,
    inwardInvoices,
  });

  // 3.1(a): 10000 - 1000 = 9000 taxable, 1620 IGST
  assert.equal(summary.table31.outwardTaxable.txvalPaise, 900000);
  assert.equal(summary.table31.outwardTaxable.igstPaise, 162000);
  // 3.1(c): 2500 Bill of Supply
  assert.equal(summary.table31.outwardNilExempt.txvalPaise, 250000);
  // 3.1(d): 5000 RCM -> 125 CGST + 125 SGST
  assert.equal(summary.table31.inwardRcm.txvalPaise, 500000);
  assert.equal(summary.table31.inwardRcm.cgstPaise, 12500);
  assert.equal(summary.table31.inwardRcm.sgstPaise, 12500);
  // 4(A)(3): RCM ITC is available, 4(C) = 250.00
  assert.equal(summary.table4.rcmItc.totalTaxPaise, 25000);
  assert.equal(summary.table4.netEligibleItc.totalTaxPaise, 25000);

  // RCM cash must be paid in cash even though ITC is available; CGST (125) and SGST (125) ITC cross-utilize IGST (1620)
  const cgstRow = summary.table6.find((r) => r.head === 'CGST')!;
  const sgstRow = summary.table6.find((r) => r.head === 'SGST')!;
  const igstRow = summary.table6.find((r) => r.head === 'IGST')!;

  assert.equal(cgstRow.netCashPayablePaise, 12500); // RCM paid strictly in cash
  assert.equal(sgstRow.netCashPayablePaise, 12500); // RCM paid strictly in cash
  assert.equal(igstRow.paidViaCgstItcPaise, 12500);
  assert.equal(igstRow.paidViaSgstItcPaise, 12500);
  assert.equal(igstRow.netCashPayablePaise, 162000 - 25000);
});

test('enforces Rule 88A order: IGST ITC exhausted first across IGST -> CGST -> SGST, CGST never pays SGST', () => {
  const outwardInvoices: Gstr3bInputInvoice[] = [
    {
      id: 'out-intra',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'OUTWARD',
        fy: '2026-27',
        supplier_gstin: COMPANY_GSTIN,
        recipient_gstin: SUPPLIER_07,
        inum: 'INV-100',
        idt: '2026-05-05',
        pos: '07',
        rchrg: 'N',
        val: '11800.00',
      },
      lines: [
        { hsn: '9027', rate: '18.00', txval: '10000.00', iamt: '0.00', camt: '900.00', samt: '900.00', csamt: '0.00' },
      ],
    },
  ];

  // We have 1500 IGST ITC + 500 CGST ITC + 0 SGST ITC
  // Outward liability: 0 IGST, 900 CGST, 900 SGST.
  // Rule 88A: 1500 IGST ITC pays 900 CGST + 600 SGST -> 0 IGST ITC left.
  // CGST ITC (500) CANNOT pay remaining 300 SGST! So 300 SGST must be paid in cash, and 500 CGST carries forward!
  const inwardInvoices: Gstr3bInputInvoice[] = [
    {
      id: 'in-igst',
      itcBucket: 'CLAIM',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'INWARD',
        fy: '2026-27',
        supplier_gstin: SUPPLIER_27,
        recipient_gstin: COMPANY_GSTIN,
        inum: 'SUP-1',
        idt: '2026-05-03',
        pos: '07',
        rchrg: 'N',
        val: '11500.00',
      },
      lines: [
        { hsn: '9027', rate: '15.00', txval: '10000.00', iamt: '1500.00', camt: '0.00', samt: '0.00', csamt: '0.00' },
      ],
    },
    {
      id: 'in-cgst',
      itcBucket: 'CLAIM',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'INWARD',
        fy: '2026-27',
        supplier_gstin: SUPPLIER_07,
        recipient_gstin: COMPANY_GSTIN,
        inum: 'SUP-2',
        idt: '2026-05-04',
        pos: '07',
        rchrg: 'N',
        val: '5500.00',
      },
      lines: [
        { hsn: '9027', rate: '10.00', txval: '5000.00', iamt: '0.00', camt: '500.00', samt: '0.00', csamt: '0.00' },
      ],
    },
    {
      id: 'in-blocked',
      itcBucket: 'BLOCKED_17_5',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'INWARD',
        fy: '2026-27',
        supplier_gstin: SUPPLIER_07,
        recipient_gstin: COMPANY_GSTIN,
        inum: 'SUP-BLK',
        idt: '2026-05-06',
        pos: '07',
        rchrg: 'N',
        val: '1180.00',
      },
      lines: [
        { hsn: '9963', rate: '18.00', txval: '1000.00', iamt: '0.00', camt: '90.00', samt: '90.00', csamt: '0.00' },
      ],
    },
    {
      id: 'in-hold',
      itcBucket: 'HOLD',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'INWARD',
        fy: '2026-27',
        supplier_gstin: SUPPLIER_07,
        recipient_gstin: COMPANY_GSTIN,
        inum: 'SUP-HOLD',
        idt: '2026-05-07',
        pos: '07',
        rchrg: 'N',
        val: '1180.00',
      },
      lines: [
        { hsn: '9027', rate: '18.00', txval: '1000.00', iamt: '0.00', camt: '90.00', samt: '90.00', csamt: '0.00' },
      ],
    },
  ];

  const summary = computeGstr3bSummary({
    gstin: COMPANY_GSTIN,
    fp: '052026',
    targetFps: ['052026'],
    filingScheme: 'MONTHLY',
    stateCode: '07',
    outwardInvoices,
    inwardInvoices,
    portal2bEntries: [
      { id: '2b-1', ctin: SUPPLIER_27, inum: 'SUP-1', idt: '2026-05-03', txval: '10000.00', igst: '1500.00', cgst: '0.00', sgst: '0.00' },
    ],
  });

  const cgstRow = summary.table6.find((r) => r.head === 'CGST')!;
  const sgstRow = summary.table6.find((r) => r.head === 'SGST')!;
  const totalRow = summary.table6.find((r) => r.head === 'TOTAL')!;

  assert.equal(summary.table4.blocked175Itc.totalTaxPaise, 18000);
  assert.equal(summary.table4.heldItc.totalTaxPaise, 18000);
  assert.equal(summary.table4.allOtherItc.totalTaxPaise, 200000);
  // Ledger 2000 - 2B 1500 = 500
  assert.equal(summary.table4.ledgerVs2bDiffPaise, 50000);

  assert.equal(cgstRow.paidViaIgstItcPaise, 90000);
  assert.equal(cgstRow.netCashPayablePaise, 0);
  assert.equal(cgstRow.closingItcPaise, 50000); // 500 CGST ITC carried forward

  assert.equal(sgstRow.paidViaIgstItcPaise, 60000);
  assert.equal(sgstRow.netCashPayablePaise, 30000); // 300 SGST cash payable
  assert.equal(totalRow.netCashPayablePaise, 30000);

  const jsonPayload = toGstr3bJsonPayload(summary);
  assert.equal(jsonPayload.gstin, COMPANY_GSTIN);
  assert.equal(jsonPayload.ret_period, '052026');
});
