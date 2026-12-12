import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGstr9AnnualSummary } from './gstr9Annual.ts';

test('GSTR-9 Annual Return Consolidation Engine correctly aggregates outward, inward, 2B, and tax paid across FY', () => {
  const summary = computeGstr9AnnualSummary({
    gstin: '29ABCDE1234F1Z5',
    fy: '2026-27',
    invoices: [
      {
        id: 'inv-1',
        direction: 'OUTWARD',
        docType: 'REGULAR',
        supplierGstin: '29ABCDE1234F1Z5',
        recipientGstin: '27XYZAB9999F1Z1',
        inum: 'INV-001',
        idt: '2026-05-10',
        fy: '2026-27',
        pos: '27',
        rchrg: 'N',
        val: 11800,
        lines: [{ txval: 10000, iamt: 1800, camt: 0, samt: 0, csamt: 0 }],
      },
      {
        id: 'inv-2',
        direction: 'INWARD',
        docType: 'REGULAR',
        supplierGstin: '27XYZAB9999F1Z1',
        recipientGstin: '29ABCDE1234F1Z5',
        inum: 'PUR-001',
        idt: '2026-05-12',
        fy: '2026-27',
        pos: '29',
        rchrg: 'N',
        val: 5900,
        itcBucket: 'CLAIM',
        lines: [{ txval: 5000, iamt: 900, camt: 0, samt: 0, csamt: 0 }],
      },
    ],
    portal2bEntries: [
      {
        id: '2b-1',
        fp: '052026',
        ctin: '27XYZAB9999F1Z1',
        txval: 5000,
        igst: 900,
        cgst: 0,
        sgst: 0,
      },
    ],
    filedReturns: [],
  });

  assert.equal(summary.fy, '2026-27');
  assert.equal(summary.partII_Table4.b2bRegistered.txvalPaise, 1000000); // 10000 * 100
  assert.equal(summary.partII_Table4.b2bRegistered.igstPaise, 180000); // 1800 * 100
  assert.equal(summary.partIII_Table6.b2bInwardAvailed.igstPaise, 90000); // 900 * 100
  assert.equal(summary.partIII_Table8.gstr2bItcAvailable.igstPaise, 90000);
  assert.equal(summary.partIII_Table8.itcDifference.igstPaise, 0);
  assert.equal(summary.partIV_Table9.igstPaidPaise, 180000);
});
