import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAndValidateReturnExport,
  formatIsoDateToGstn,
  getQuarterMonthPosition,
  toStrictGstPortalPayload,
  validateGstnExportSchema,
  type ExportCandidateInvoice,
} from './gstr1Export.ts';
import { computeGstinCheckDigit, type GstinProfileInput } from './validators.ts';

const SAMPLE_DELHI_GSTIN = `07AAACN1234F1Z${computeGstinCheckDigit('07AAACN1234F1Z')}`;

const QRMP_PROFILE: GstinProfileInput = {
  gstin: SAMPLE_DELHI_GSTIN,
  legal_name: 'Sample Engineering Pvt. Ltd.',
  state_code: '07',
  filing_scheme: 'QRMP',
  aato_band: 'UPTO_5CR',
};

const MONTHLY_PROFILE: GstinProfileInput = {
  ...QRMP_PROFILE,
  filing_scheme: 'MONTHLY',
};

test('formats ISO dates to GSTN DD-MM-YYYY and identifies quarter month positions', () => {
  assert.equal(formatIsoDateToGstn('2026-04-18'), '18-04-2026');
  assert.equal(getQuarterMonthPosition('042026'), 1);
  assert.equal(getQuarterMonthPosition('052026'), 2);
  assert.equal(getQuarterMonthPosition('062026'), 3);
  assert.equal(getQuarterMonthPosition('012027'), 1);
  assert.equal(getQuarterMonthPosition('032027'), 3);
});

test('builds valid IFF JSON for QRMP M1 excluding B2C and HSN', () => {
  const candidates: ExportCandidateInvoice[] = [
    {
      id: 'inv-b2b-1',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'OUTWARD',
        fy: '2026-27',
        supplier_gstin: SAMPLE_DELHI_GSTIN,
        recipient_gstin: '27AAACB2894G1ZN',
        inum: 'INV/26-27/001',
        idt: '2026-04-12',
        pos: '27',
        rchrg: 'N',
        val: '11800.00',
      },
      lines: [
        {
          hsn: '9027',
          uqc: 'NOS',
          qty: 1,
          rate: 18,
          txval: '10000.00',
          iamt: '1800.00',
          camt: '0.00',
          samt: '0.00',
          csamt: '0.00',
        },
      ],
    },
    {
      id: 'inv-b2c-1',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'OUTWARD',
        fy: '2026-27',
        supplier_gstin: SAMPLE_DELHI_GSTIN,
        recipient_gstin: null,
        inum: 'INV/26-27/002',
        idt: '2026-04-14',
        pos: '07',
        rchrg: 'N',
        val: '1180.00',
      },
      lines: [
        {
          hsn: '9027',
          uqc: 'NOS',
          qty: 1,
          rate: 18,
          txval: '1000.00',
          iamt: '0.00',
          camt: '90.00',
          samt: '90.00',
          csamt: '0.00',
        },
      ],
    },
  ];

  const result = buildAndValidateReturnExport({
    profile: QRMP_PROFILE,
    fp: '042026',
    returnType: 'IFF',
    candidates,
  });

  assert.equal(result.valid, true);
  assert.ok(result.payload);
  assert.equal(result.payload.gstin, SAMPLE_DELHI_GSTIN);
  assert.equal(result.payload.fp, '042026');
  assert.equal(result.payload.b2b?.length, 1);
  assert.equal(result.payload.b2b?.[0].inv[0].inum, 'INV/26-27/001');
  assert.equal(result.payload.b2b?.[0].inv[0].idt, '12-04-2026');
  assert.equal(result.payload.b2cs, undefined);
  assert.equal(result.payload.hsn, undefined);
  assert.deepEqual(result.summary.includedInvoiceIds, ['inv-b2b-1']);
});

test('blocks IFF on M3, Monthly profiles, and > ₹50L B2B threshold', () => {
  const b2bOverCap: ExportCandidateInvoice = {
    id: 'inv-big',
    header: {
      doc_type: 'TAX_INVOICE',
      direction: 'OUTWARD',
      fy: '2026-27',
      supplier_gstin: SAMPLE_DELHI_GSTIN,
      recipient_gstin: '27AAACB2894G1ZN',
      inum: 'BIG-001',
      idt: '2026-04-20',
      pos: '27',
      rchrg: 'N',
      val: '6018000.00',
    },
    lines: [
      {
        hsn: '9027',
        uqc: 'NOS',
        qty: 1,
        rate: 18,
        txval: '5100000.00',
        iamt: '918000.00',
        camt: '0.00',
        samt: '0.00',
      },
    ],
  };

  const m3Attempt = buildAndValidateReturnExport({
    profile: QRMP_PROFILE,
    fp: '062026',
    returnType: 'IFF',
    candidates: [b2bOverCap],
  });
  assert.equal(m3Attempt.valid, false);
  assert.ok(m3Attempt.issues.some((i) => i.code === 'IFF_REQUIRES_QRMP_M1_M2'));

  const monthlyAttempt = buildAndValidateReturnExport({
    profile: MONTHLY_PROFILE,
    fp: '042026',
    returnType: 'IFF',
    candidates: [b2bOverCap],
  });
  assert.equal(monthlyAttempt.valid, false);
  assert.ok(monthlyAttempt.issues.some((i) => i.code === 'IFF_REQUIRES_QRMP_M1_M2'));

  const capAttempt = buildAndValidateReturnExport({
    profile: QRMP_PROFILE,
    fp: '042026',
    returnType: 'IFF',
    candidates: [b2bOverCap],
  });
  assert.equal(capAttempt.valid, false);
  assert.ok(capAttempt.issues.some((i) => i.code === 'IFF_MONTHLY_LIMIT_EXCEEDED'));
});

test('builds full GSTR-1 JSON with b2b, b2cl, b2cs, cdnr, and HSN while skipping IFF-locked invoices', () => {
  const candidates: ExportCandidateInvoice[] = [
    {
      id: 'locked-in-iff',
      lockedReturnType: 'IFF',
      lockedFp: '042026',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'OUTWARD',
        fy: '2026-27',
        supplier_gstin: SAMPLE_DELHI_GSTIN,
        recipient_gstin: '27AAACB2894G1ZN',
        inum: 'IFF-01',
        idt: '2026-04-10',
        pos: '27',
        rchrg: 'N',
        val: '1180.00',
      },
      lines: [
        { hsn: '9027', uqc: 'NOS', qty: 1, rate: 18, txval: '1000.00', iamt: '180.00', camt: 0, samt: 0 },
      ],
    },
    {
      id: 'inv-b2cl',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'OUTWARD',
        fy: '2026-27',
        supplier_gstin: SAMPLE_DELHI_GSTIN,
        recipient_gstin: null,
        inum: 'B2CL-01',
        idt: '2026-06-05',
        pos: '27',
        rchrg: 'N',
        val: '354000.00',
      },
      lines: [
        { hsn: '9027', uqc: 'NOS', qty: 2, rate: 18, txval: '300000.00', iamt: '54000.00', camt: 0, samt: 0 },
      ],
    },
    {
      id: 'inv-b2cs',
      header: {
        doc_type: 'TAX_INVOICE',
        direction: 'OUTWARD',
        fy: '2026-27',
        supplier_gstin: SAMPLE_DELHI_GSTIN,
        recipient_gstin: null,
        inum: 'B2CS-01',
        idt: '2026-06-08',
        pos: '07',
        rchrg: 'N',
        val: '5900.00',
      },
      lines: [
        { hsn: '9027', uqc: 'NOS', qty: 1, rate: 18, txval: '5000.00', iamt: 0, camt: '450.00', samt: '450.00' },
      ],
    },
  ];

  const result = buildAndValidateReturnExport({
    profile: QRMP_PROFILE,
    fp: '062026',
    returnType: 'GSTR1',
    candidates,
  });

  assert.equal(result.valid, true);
  assert.ok(result.payload);
  assert.deepEqual(result.summary.skippedLockedIds, ['locked-in-iff']);
  assert.deepEqual(result.summary.includedInvoiceIds, ['inv-b2cl', 'inv-b2cs']);
  assert.equal(result.payload.b2b, undefined);
  assert.equal(result.payload.b2cl?.length, 1);
  assert.equal(result.payload.b2cs?.length, 1);
  assert.equal(result.payload.hsn?.data.length, 1);
  assert.equal(result.payload.hsn?.data[0].qty, 3);
  assert.equal(result.payload.hsn?.data[0].txval, 305000);
});

test('validateGstnExportSchema catches invalid invoice length and disallowed IFF sections', () => {
  const issues = validateGstnExportSchema(
    {
      gstin: SAMPLE_DELHI_GSTIN,
      fp: '042026',
      b2b: [
        {
          ctin: '27AAACB2894G1ZN',
          inv: [
            {
              inum: 'TOO-LONG-INVOICE-NUMBER-12345',
              idt: '10-04-2026',
              val: 1180,
              pos: '27',
              rchrg: 'N',
              inv_typ: 'R',
              itms: [{ num: 1, itm_det: { rt: 18, txval: 1000, iamt: 180 } }],
            },
          ],
        },
      ],
      b2cs: [
        {
          sply_ty: 'INTRA',
          rt: 18,
          typ: 'OE',
          pos: '07',
          txval: 1000,
          iamt: 0,
          camt: 90,
          samt: 90,
          csamt: 0,
        },
      ],
    },
    'IFF',
    4,
  );

  assert.ok(issues.some((i) => i.path === 'b2cs'));
  assert.ok(issues.some((i) => i.path?.includes('inum')));
});

test('toStrictGstPortalPayload strips internal keys and keeps strict GST portal schema', () => {
  const strictIff = toStrictGstPortalPayload(
    {
      _exportReturnType: 'IFF',
      gstin: SAMPLE_DELHI_GSTIN,
      fp: '042026',
      b2b: [
        {
          ctin: '27AAACB2894G1ZN',
          inv: [
            {
              inum: 'INV-001',
              idt: '12-04-2026',
              val: 1180,
              pos: '27',
              rchrg: 'N',
              inv_typ: 'R',
              itms: [{ num: 1, itm_det: { rt: 18, txval: 1000, iamt: 180 } }],
            },
          ],
        },
      ],
      b2cs: [{ sply_ty: 'INTRA', rt: 18, typ: 'OE', pos: '07', txval: 100, iamt: 0, camt: 9, samt: 9, csamt: 0 }],
    },
    'IFF',
  );

  assert.equal('_exportReturnType' in strictIff, false);
  assert.equal(strictIff.version, 'GST3.1.2');
  assert.equal(strictIff.hash, 'hash');
  assert.equal(strictIff.b2cs, undefined);
  assert.deepEqual(validateGstnExportSchema(strictIff, 'IFF', 4), []);
});

