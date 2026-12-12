import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNicEwayBillJson,
  computeEwayBillValidity,
  createEwayBillFromInvoice,
  isValidIndianVehicleNo,
  reconcileOutwardEwayBills,
  type OutwardEwbCandidateInvoice,
  type TransportLogEntry,
} from './ewayBill.ts';
import { computeGstinCheckDigit } from './validators.ts';

const VALID_SUPPLIER_GSTIN = `27AAPFU0939F1Z${computeGstinCheckDigit('27AAPFU0939F1Z')}`;
const VALID_RECIPIENT_GSTIN = `07AAACS5678G1Z${computeGstinCheckDigit('07AAACS5678G1Z')}`;
const VALID_TRANSPORTER_ID = `27AAACR5055K1Z${computeGstinCheckDigit('27AAACR5055K1Z')}`;

function makeB2bInvoice(overrides: Partial<OutwardEwbCandidateInvoice> = {}): OutwardEwbCandidateInvoice {
  return {
    id: 'inv-b2b-1',
    inum: 'INV/26-27/001',
    idt: '2026-04-15',
    docType: 'B2B',
    supplierGstin: VALID_SUPPLIER_GSTIN,
    recipientGstin: VALID_RECIPIENT_GSTIN,
    pos: '07',
    valPaise: 11_800_000, // ₹1,18,000 (> ₹50,000)
    txvalPaise: 10_000_000,
    igstPaise: 1_800_000,
    cgstPaise: 0,
    sgstPaise: 0,
    cessPaise: 0,
    primaryHsn: '847130',
    primaryDesc: 'Industrial Automation Controllers',
    qty: '10',
    uqc: 'NOS',
    rate: '18',
    docStatus: 'APPROVED',
    ...overrides,
  };
}

test('computeEwayBillValidity enforces Rule 138(10) 200km/day for Regular and 20km/day for ODC', () => {
  const regShort = computeEwayBillValidity({
    ewbDateIso: '2026-04-15',
    distanceKm: 180,
    vehicleType: 'REGULAR',
  });
  assert.equal(regShort.validityDays, 1);
  assert.equal(regShort.validUntilIso, '2026-04-16');

  const regLong = computeEwayBillValidity({
    ewbDateIso: '2026-04-15',
    distanceKm: 450,
    vehicleType: 'REGULAR',
  });
  assert.equal(regLong.validityDays, 3);
  assert.equal(regLong.validUntilIso, '2026-04-18');

  const odc = computeEwayBillValidity({
    ewbDateIso: '2026-04-15',
    distanceKm: 55,
    vehicleType: 'ODC',
  });
  assert.equal(odc.validityDays, 3);
  assert.equal(odc.validUntilIso, '2026-04-18');

  assert.equal(isValidIndianVehicleNo('MH-12-AB-1234'), true);
  assert.equal(isValidIndianVehicleNo('22BH1234AA'), true);
  assert.equal(isValidIndianVehicleNo('INVALID1'), false);
});

test('createEwayBillFromInvoice generates active EWB and valid NIC JSON schema', () => {
  const inv = makeB2bInvoice();
  const gen = createEwayBillFromInvoice({
    invoice: inv,
    fromPincode: '400001',
    toPincode: '110001',
    transactionType: 'REGULAR',
    transportMode: 'ROAD',
    transporterId: VALID_TRANSPORTER_ID,
    transporterName: 'SafeExpress Cargo',
    lrNo: 'LR-88912',
    vehicleNo: 'MH12AB4567',
    vehicleType: 'REGULAR',
    distanceKm: 1410,
  });

  assert.equal(gen.valid, true);
  assert.ok(gen.record);
  assert.equal(gen.record.status, 'ACTIVE');
  assert.equal(gen.record.ewbNo.length, 12);
  assert.equal(gen.record.validityDays, 8); // ceil(1410 / 200) = 8 days

  const nicJson = buildNicEwayBillJson([gen.record]);
  assert.equal(nicJson.billLists.length, 1);
  assert.equal(nicJson.billLists[0].docNo, 'INV/26-27/001');
  assert.equal(nicJson.billLists[0].totInvValue, 118000);
  assert.equal(nicJson.billLists[0].vehicleNo, 'MH12AB4567');
});

test('reconcileOutwardEwayBills detects MATCHED, EWB_MISSING, TRANSPORT_MISMATCH, and orphan logs', () => {
  const inv1 = makeB2bInvoice({ id: 'inv-1', inum: 'INV-001', valPaise: 11_800_000 });
  const inv2 = makeB2bInvoice({ id: 'inv-2', inum: 'INV-002', valPaise: 7_500_000 });
  const inv3 = makeB2bInvoice({ id: 'inv-3', inum: 'INV-003', valPaise: 9_000_000 });
  const invLow = makeB2bInvoice({ id: 'inv-4', inum: 'INV-004', valPaise: 3_500_000 }); // <= ₹50k

  const ewb1 = createEwayBillFromInvoice({
    invoice: inv1,
    fromPincode: '400001',
    toPincode: '110001',
    transactionType: 'REGULAR',
    transportMode: 'ROAD',
    lrNo: 'LR-101',
    vehicleNo: 'MH12AB1111',
    vehicleType: 'REGULAR',
    distanceKm: 350,
  }).record!;

  const ewb3 = createEwayBillFromInvoice({
    invoice: inv3,
    fromPincode: '400001',
    toPincode: '560001',
    transactionType: 'REGULAR',
    transportMode: 'ROAD',
    lrNo: 'LR-303',
    vehicleNo: 'MH12CD3333',
    vehicleType: 'REGULAR',
    distanceKm: 980,
  }).record!;

  const logs: TransportLogEntry[] = [
    {
      id: 'log-1',
      lrNo: 'LR-101',
      dispatchDateIso: '2026-04-15',
      vehicleNo: 'MH12AB1111',
      transporterName: 'BlueDart',
      invoiceNo: 'INV-001',
      ewbNo: ewb1.ewbNo,
      distanceKm: 350,
      declaredConsignmentValuePaise: 11_800_000,
      deliveryStatus: 'DELIVERED',
    },
    {
      id: 'log-3',
      lrNo: 'LR-303',
      dispatchDateIso: '2026-04-15',
      vehicleNo: 'KA01XY9999', // Mismatched vehicle vs ewb3 MH12CD3333
      transporterName: 'TCI Freight',
      invoiceNo: 'INV-003',
      ewbNo: ewb3.ewbNo,
      distanceKm: 980,
      declaredConsignmentValuePaise: 9_000_000,
      deliveryStatus: 'IN_TRANSIT',
    },
    {
      id: 'log-orphan',
      lrNo: 'LR-999',
      dispatchDateIso: '2026-04-16',
      vehicleNo: 'MH14ZZ7777',
      transporterName: 'VRL Logistics',
      invoiceNo: 'INV-UNBILLED-99',
      distanceKm: 220,
      declaredConsignmentValuePaise: 8_200_000,
      deliveryStatus: 'HELD_CHECKPOST',
    },
  ];

  const recon = reconcileOutwardEwayBills({
    invoices: [inv1, inv2, inv3, invLow],
    ewayBills: [ewb1, ewb3],
    transportLogs: logs,
    referenceDateIso: '2026-04-16',
  });

  assert.equal(recon.summary.totalB2bInvoicesCount, 4);
  assert.equal(recon.summary.mandatoryEwbCount, 3);
  assert.equal(recon.summary.matchedCount, 2); // inv1 (3-way matched) + invLow (below threshold)
  assert.equal(recon.summary.missingEwbCount, 1); // inv2
  assert.equal(recon.summary.transportMismatchCount, 1); // inv3
  assert.equal(recon.summary.orphanTransportLogsCount, 1);

  const row2 = recon.rows.find((r) => r.invoiceId === 'inv-2');
  assert.equal(row2?.status, 'EWB_MISSING');
  assert.equal(row2?.riskLevel, 'HIGH');

  const row3 = recon.rows.find((r) => r.invoiceId === 'inv-3');
  assert.equal(row3?.status, 'TRANSPORT_MISMATCH');
});
