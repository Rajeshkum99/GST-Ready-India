import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGstr1Table6ExportJson,
  buildRfd11RenewalPayload,
  evaluateLutCompliance,
  getFyBoundsIso,
  type LutCertificateRecord,
  type ZeroRatedExportSupply,
} from './lutTracker.ts';
import { computeGstinCheckDigit } from './validators.ts';

const SUPPLIER_GSTIN = `27AAPFU0939F1Z${computeGstinCheckDigit('27AAPFU0939F1Z')}`;
const SEZ_GSTIN = `24AABCS8888K1Z${computeGstinCheckDigit('24AABCS8888K1Z')}`;

function makeCert(overrides: Partial<LutCertificateRecord> = {}): LutCertificateRecord {
  const { startIso, endIso } = getFyBoundsIso('2026-27');
  return {
    id: 'lut-2026-27',
    gstin: SUPPLIER_GSTIN,
    fy: '2026-27',
    arn: 'AA270326009812B',
    filingDateIso: '2026-03-28',
    validFromIso: startIso,
    validToIso: endIso,
    signatoryName: 'Rajesh Kumar',
    signatoryDesignation: 'Managing Director',
    witness1Name: 'A. Sharma',
    witness2Name: 'V. Deshmukh',
    declarationNoProsecution: true,
    ...overrides,
  };
}

test('evaluateLutCompliance computes ACTIVE, EXPIRING_SOON, and EXPIRED_RENEWAL_DUE statuses', () => {
  const cert = makeCert();

  const active = evaluateLutCompliance({
    gstin: SUPPLIER_GSTIN,
    fy: '2026-27',
    certificate: cert,
    supplies: [],
    referenceDateIso: '2026-09-15',
  });
  assert.equal(active.lutStatus, 'ACTIVE');

  const expiring = evaluateLutCompliance({
    gstin: SUPPLIER_GSTIN,
    fy: '2026-27',
    certificate: cert,
    supplies: [],
    referenceDateIso: '2027-03-10', // 21 days left until 2027-03-31
  });
  assert.equal(expiring.lutStatus, 'EXPIRING_SOON');
  assert.equal(expiring.daysUntilExpiry, 21);

  const expired = evaluateLutCompliance({
    gstin: SUPPLIER_GSTIN,
    fy: '2026-27',
    certificate: cert,
    supplies: [],
    referenceDateIso: '2027-04-02',
  });
  assert.equal(expired.lutStatus, 'EXPIRED_RENEWAL_DUE');
});

test('evaluateLutCompliance enforces Rule 96A 3-month goods & 1-year services limits and flags breaches', () => {
  const cert = makeCert({ filingDateIso: '2026-04-05' });

  const supplies: ZeroRatedExportSupply[] = [
    {
      id: 'exp-1',
      inum: 'EXP/26-27/001',
      idt: '2026-04-10',
      supplyType: 'EXPORT_GOODS_LUT',
      recipientName: 'Nordic Robotics GmbH',
      destinationCountryOrState: 'Germany',
      portCode: 'INNSA1',
      shippingBillNo: 'SB9901234',
      shippingBillDateIso: '2026-04-18',
      realizationDateIso: '2026-04-20',
      taxableValuePaise: 50_000_000, // ₹5,00,000
      igstChargedPaise: 0,
      notionalIgstRatePct: 18,
    },
    {
      id: 'exp-2',
      inum: 'EXP/26-27/002',
      idt: '2026-04-15',
      supplyType: 'EXPORT_GOODS_LUT', // 90-day deadline = 2026-07-14
      recipientName: 'Acme Corp USA',
      destinationCountryOrState: 'United States',
      taxableValuePaise: 100_000_000, // ₹10,00,000 (notional 18% IGST = ₹1,80,000)
      igstChargedPaise: 0,
      notionalIgstRatePct: 18, // Overdue as of 2026-08-15 (122 days)
    },
    {
      id: 'exp-pre',
      inum: 'EXP/26-27/000',
      idt: '2026-04-02', // Before 2026-04-05 filing date!
      supplyType: 'EXPORT_SERVICES_LUT',
      recipientName: 'UK FinTech Ltd',
      destinationCountryOrState: 'United Kingdom',
      taxableValuePaise: 20_000_000,
      igstChargedPaise: 0,
      notionalIgstRatePct: 18,
    },
    {
      id: 'sez-1',
      inum: 'SEZ/26-27/010',
      idt: '2026-08-01',
      supplyType: 'SEZ_UNIT_LUT',
      recipientName: 'Reliance SEZ Jamnagar',
      recipientGstin: SEZ_GSTIN,
      destinationCountryOrState: 'Gujarat SEZ',
      sezEndorsementRef: 'SEZ-END-2026-88',
      realizationDateIso: '2026-08-05',
      taxableValuePaise: 40_000_000,
      igstChargedPaise: 0,
      notionalIgstRatePct: 18,
    },
  ];

  const res = evaluateLutCompliance({
    gstin: SUPPLIER_GSTIN,
    fy: '2026-27',
    certificate: cert,
    supplies,
    referenceDateIso: '2026-08-15',
  });

  assert.equal(res.lutWopayCount, 4);
  assert.equal(res.realizedCompliantCount, 2); // exp-1 & sez-1
  assert.equal(res.overdueOrBreachCount, 2); // exp-2 (Rule 96A overdue) + exp-pre (pre-LUT supply)

  const overdueRow = res.rows.find((r) => r.supply.id === 'exp-2')!;
  assert.equal(overdueRow.complianceStatus, 'RULE_96A_OVERDUE');
  assert.ok(overdueRow.overdueInterestSec50Paise > 0);

  const preRow = res.rows.find((r) => r.supply.id === 'exp-pre')!;
  assert.equal(preRow.complianceStatus, 'PRE_LUT_SUPPLY');

  const gstr1Table6 = buildGstr1Table6ExportJson(res);
  assert.equal(gstr1Table6.exp.length, 3);
  assert.equal(gstr1Table6.sez.length, 1);

  const rfd11 = buildRfd11RenewalPayload(cert);
  assert.equal(rfd11.form, 'FORM GST RFD-11');
  assert.equal(rfd11.arn, 'AA270326009812B');
});
