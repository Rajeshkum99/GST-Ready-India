import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeIffFilingWindow,
  computeIffQuarterTracker,
  IFF_MONTHLY_CEILING_PAISE,
  type IffCandidateInput,
} from './iffTracker.ts';

test('computeIffFilingWindow calculates 1st to 13th succeeding month statutory due dates', () => {
  // April 2026 (042026) -> Due date 13-May-2026
  const aprilWindow = computeIffFilingWindow('042026', new Date('2026-05-08T10:00:00Z'));
  assert.equal(aprilWindow.startDate, '2026-05-01');
  assert.equal(aprilWindow.dueDate, '2026-05-13');
  assert.equal(aprilWindow.isWindowOpen, true);
  assert.equal(aprilWindow.isPastDue, false);

  // December 2026 (122026) -> Due date 13-Jan-2027
  const decWindow = computeIffFilingWindow('122026', new Date('2027-01-20T10:00:00Z'));
  assert.equal(decWindow.startDate, '2027-01-01');
  assert.equal(decWindow.dueDate, '2027-01-13');
  assert.equal(decWindow.isWindowOpen, false);
  assert.equal(decWindow.isPastDue, true);
});

test('computeIffQuarterTracker accurately tracks QRMP M1, M2 and M3 statuses and ceiling metrics', () => {
  const gstin = '29AABCC1234D1Z2';
  const fy = '2026-27';

  const invoices: IffCandidateInput[] = [
    // M1 (042026) - 1 locked B2B invoice (₹1,00,000 taxval, ₹18,000 tax)
    {
      id: 'inv-m1-1',
      fp: '042026',
      inum: 'INV-M1-01',
      idt: '2026-04-15',
      recipientGstin: '27AABCT1234D1Z5',
      valPaise: 11800000,
      txvalPaise: 10000000,
      taxPaise: 1800000,
      lockedReturnType: 'IFF',
      lockedFp: '042026',
      lockedAt: '2026-05-05T08:00:00Z',
    },
    // M2 (052026) - 2 pending B2B invoices (₹2,50,000 taxval total)
    {
      id: 'inv-m2-1',
      fp: '052026',
      inum: 'INV-M2-01',
      idt: '2026-05-10',
      recipientGstin: '27AABCT1234D1Z5',
      valPaise: 17700000,
      txvalPaise: 15000000,
      taxPaise: 2700000,
      lockedReturnType: null,
      lockedFp: null,
      lockedAt: null,
    },
    {
      id: 'inv-m2-2',
      fp: '052026',
      inum: 'INV-M2-02',
      idt: '2026-05-20',
      recipientGstin: '29AABCT9999D1Z9',
      valPaise: 11800000,
      txvalPaise: 10000000,
      taxPaise: 1800000,
      lockedReturnType: null,
      lockedFp: null,
      lockedAt: null,
    },
    // M3 (062026) - 1 B2B invoice (₹50,000 taxval)
    {
      id: 'inv-m3-1',
      fp: '062026',
      inum: 'INV-M3-01',
      idt: '2026-06-05',
      recipientGstin: '27AABCT1234D1Z5',
      valPaise: 5900000,
      txvalPaise: 5000000,
      taxPaise: 900000,
      lockedReturnType: null,
      lockedFp: null,
      lockedAt: null,
    },
  ];

  const filedReturns = [
    {
      id: 'filed-1',
      returnType: 'GSTR1' as const,
      exportReturnType: 'IFF' as const,
      fp: '042026',
      arn: 'AA2904260012345',
      createdAt: '2026-05-05T08:30:00Z',
      rawJson: { _exportReturnType: 'IFF', arn: 'AA2904260012345' },
    },
  ];

  const result = computeIffQuarterTracker({
    gstin,
    fy,
    quarter: 'Q1',
    filingScheme: 'QRMP',
    invoices,
    filedReturns,
    referenceDate: new Date('2026-06-02T12:00:00Z'),
  });

  // M1 assertions
  assert.equal(result.m1.fp, '042026');
  assert.equal(result.m1.submissionState, 'FILED_LOCKED');
  assert.equal(result.m1.b2bInvoicesTotal, 1);
  assert.equal(result.m1.b2bInvoicesLocked, 1);
  assert.equal(result.m1.b2bInvoicesPending, 0);
  assert.equal(result.m1.lockedTaxablePaise, 10000000);
  assert.equal(result.m1.arn, 'AA2904260012345');
  assert.equal(result.m1.ceilingLimitPaise, IFF_MONTHLY_CEILING_PAISE);

  // M2 assertions
  assert.equal(result.m2.fp, '052026');
  assert.equal(result.m2.submissionState, 'READY_TO_FILE');
  assert.equal(result.m2.b2bInvoicesTotal, 2);
  assert.equal(result.m2.b2bInvoicesPending, 2);
  assert.equal(result.m2.pendingTaxablePaise, 25000000);
  assert.equal(result.m2.window.startDate, '2026-06-01');
  assert.equal(result.m2.window.dueDate, '2026-06-13');
  assert.equal(result.m2.window.isWindowOpen, true);

  // M3 assertions
  assert.equal(result.m3.fp, '062026');
  assert.equal(result.m3.isIffEligible, false);
  assert.equal(result.m3.submissionState, 'M3_GSTR1_PERIOD');

  // Summary assertions
  assert.equal(result.summary.totalQuarterB2bInvoices, 4);
  assert.equal(result.summary.totalLockedViaIff, 1);
  assert.equal(result.summary.totalPendingQuarterlyGstr1, 3);
  assert.equal(result.summary.totalIffTaxablePaise, 10000000);
  assert.equal(result.summary.doubleReportingPreventionActive, true);
});

test('computeIffQuarterTracker detects when M1 B2B taxable value exceeds ₹50L statutory threshold', () => {
  const gstin = '29AABCC1234D1Z2';
  const fy = '2026-27';

  const invoices: IffCandidateInput[] = [
    {
      id: 'inv-over-1',
      fp: '042026',
      inum: 'INV-OVER-01',
      idt: '2026-04-18',
      recipientGstin: '27AABCT1234D1Z5',
      valPaise: 650000000,
      txvalPaise: 550000000, // ₹55 Lakhs > ₹50 Lakhs
      taxPaise: 99000000,
      lockedReturnType: null,
      lockedFp: null,
      lockedAt: null,
    },
  ];

  const result = computeIffQuarterTracker({
    gstin,
    fy,
    quarter: 'Q1',
    filingScheme: 'QRMP',
    invoices,
    filedReturns: [],
    referenceDate: new Date('2026-05-02T12:00:00Z'),
  });

  assert.equal(result.m1.exceedsCeiling, true);
  assert.equal(result.m1.submissionState, 'OVER_CEILING');
  assert.equal(result.m1.ceilingUtilizedPercent, 100);
});
