import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGstinCheckDigit } from './validators.ts';
import { computeGstr3bSummary } from './gstr3bSummary.ts';
import { buildSignedGstr3bSimulation, isValidIndianPan } from './gstr3bFiling.ts';

const COMPANY_GSTIN = `27AAACB2894G1Z${computeGstinCheckDigit('27AAACB2894G1Z')}`;
const BUYER_GSTIN = `07AAACT5678G1Z${computeGstinCheckDigit('07AAACT5678G1Z')}`;

test('buildSignedGstr3bSimulation signs non-nil GSTR-3B via DSC with deterministic ARN and SHA-256 digest', () => {
  const summary = computeGstr3bSummary({
    gstin: COMPANY_GSTIN,
    fp: '042026',
    targetFps: ['042026'],
    filingScheme: 'MONTHLY',
    stateCode: '27',
    outwardInvoices: [
      {
        id: 'out-1',
        header: {
          doc_type: 'TAX_INVOICE',
          direction: 'OUTWARD',
          fy: '2026-27',
          supplier_gstin: COMPANY_GSTIN,
          recipient_gstin: BUYER_GSTIN,
          inum: 'INV-101',
          idt: '2026-04-10',
          pos: '07',
          rchrg: 'N',
          val: '11800.00',
        },
        lines: [
          { hsn: '9027', txval: '10000.00', iamt: '1800.00', camt: '0.00', samt: '0.00' },
        ],
      },
    ],
    inwardInvoices: [],
  });

  const signed = buildSignedGstr3bSimulation({
    summary,
    signingMethod: 'DSC',
    signatoryName: 'Rajesh Kumar',
    signatoryPan: 'AAACB2894G',
    dscSerial: 'DSC9988776655',
    actor: 'rajesh@example.com',
    filedAtIso: '2026-05-18T10:00:00.000Z',
  });

  assert.equal(signed.simulation, true);
  assert.equal(signed.isNilReturn, false);
  assert.equal(signed.signing.method, 'DSC');
  assert.equal(signed.signing.algorithm, 'SHA256withRSA-SIM');
  assert.equal(signed.signing.payloadSha256.length, 64);
  assert.equal(signed.signing.signatureHex.length, 64);
  assert.match(signed.arn, /^AA270426[A-F0-9]{9}$/);
  assert.equal(signed.liabilitySnapshot.netCashPayablePaise, 180000);
});

test('buildSignedGstr3bSimulation requires nil confirmation for zero-activity returns and validates EVC OTP', () => {
  const nilSummary = computeGstr3bSummary({
    gstin: COMPANY_GSTIN,
    fp: '052026',
    targetFps: ['052026'],
    filingScheme: 'MONTHLY',
    stateCode: '27',
    outwardInvoices: [],
    inwardInvoices: [],
  });

  assert.throws(
    () =>
      buildSignedGstr3bSimulation({
        summary: nilSummary,
        signingMethod: 'EVC',
        signatoryName: 'Rajesh Kumar',
        signatoryPan: 'AAACB2894G',
        evcOtp: '482910',
        nilReturnConfirmed: false,
        actor: 'rajesh@example.com',
      }),
    /Confirm Nil GSTR-3B/,
  );

  const nilSigned = buildSignedGstr3bSimulation({
    summary: nilSummary,
    signingMethod: 'EVC',
    signatoryName: 'Rajesh Kumar',
    signatoryPan: 'AAACB2894G',
    evcOtp: '482910',
    nilReturnConfirmed: true,
    actor: 'rajesh@example.com',
  });

  assert.equal(nilSigned.isNilReturn, true);
  assert.equal(nilSigned.signing.method, 'EVC');
  assert.equal(isValidIndianPan('AAACB2894G'), true);
  assert.equal(isValidIndianPan('BADPAN'), false);
});
