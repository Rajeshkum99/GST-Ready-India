import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFpLabel,
  getAllFpsForFy,
  getFpsForQuarter,
  getFyForFp,
  getQuarterForFp,
  isValidIndianFy,
  resolveFpsForScope,
} from './periodCalendar.ts';

test('validates Indian financial year labels', () => {
  assert.equal(isValidIndianFy('2026-27'), true);
  assert.equal(isValidIndianFy('2025-26'), true);
  assert.equal(isValidIndianFy('2026-28'), false);
  assert.equal(isValidIndianFy('2026'), false);
});

test('resolves all 12 months in chronological FY order (Apr to Mar)', () => {
  const fps = getAllFpsForFy('2026-27');
  assert.equal(fps.length, 12);
  assert.equal(fps[0], '042026');
  assert.equal(fps[8], '122026');
  assert.equal(fps[9], '012027');
  assert.equal(fps[11], '032027');
});

test('resolves Q1..Q4 and derives FY & Quarter from fp', () => {
  assert.deepEqual(getFpsForQuarter('2026-27', 'Q1'), ['042026', '052026', '062026']);
  assert.deepEqual(getFpsForQuarter('2026-27', 'Q4'), ['012027', '022027', '032027']);
  assert.equal(getFyForFp('022027'), '2026-27');
  assert.equal(getQuarterForFp('022027'), 'Q4');
  assert.equal(getQuarterForFp('082026'), 'Q2');
  assert.equal(formatFpLabel('042026'), 'Apr 2026');
});

test('resolveFpsForScope handles MONTHLY, QUARTERLY, and YEARLY', () => {
  assert.deepEqual(
    resolveFpsForScope({ granularity: 'MONTHLY', fy: '2026-27', fp: '112026' }),
    ['112026'],
  );
  assert.equal(
    resolveFpsForScope({ granularity: 'QUARTERLY', fy: '2026-27', quarter: 'Q3' }).length,
    3,
  );
  assert.equal(
    resolveFpsForScope({ granularity: 'YEARLY', fy: '2026-27' }).length,
    12,
  );
});
