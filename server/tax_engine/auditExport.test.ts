import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeAuditCsvCell,
  formatAuditEventsCsv,
  formatAuditEventsJson,
} from './auditExport.ts';

test('escapeAuditCsvCell quotes commas/newlines and neutralizes formula prefixes without altering timestamps', () => {
  assert.equal(escapeAuditCsvCell('2026-12-11T10:00:00.000Z'), '2026-12-11T10:00:00.000Z');
  assert.equal(escapeAuditCsvCell('-125.50'), '-125.50');
  assert.equal(escapeAuditCsvCell('=CMD("calc")'), '"\'=CMD(""calc"")"');
  assert.equal(escapeAuditCsvCell('+SUM(A1:A2)'), "'+SUM(A1:A2)");
  assert.equal(escapeAuditCsvCell('Updated "Acme, Ltd"'), '"Updated ""Acme, Ltd"""');
  assert.equal(escapeAuditCsvCell(null), '');
});

test('formatAuditEventsCsv emits RFC-4180 header and rows', () => {
  const csv = formatAuditEventsCsv([
    {
      id: 'evt-1',
      at: '2026-12-11T12:00:00.000Z',
      entity_type: 'gstin_profiles',
      entity_id: '27AAACB2894G1ZN',
      field: 'filing_scheme',
      old_val: 'QRMP',
      new_val: 'MONTHLY',
      actor: 'ca@example.com',
    },
  ]);

  const lines = csv.split('\r\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], 'id,timestamp_utc,entity_type,entity_id,field,old_val,new_val,actor');
  assert.equal(
    lines[1],
    'evt-1,2026-12-11T12:00:00.000Z,gstin_profiles,27AAACB2894G1ZN,filing_scheme,QRMP,MONTHLY,ca@example.com',
  );
});

test('formatAuditEventsJson emits structured compliance log bundle', () => {
  const raw = formatAuditEventsJson({
    exportedAt: '2026-12-11T12:30:00.000Z',
    exportedBy: 'ca@example.com',
    entityTypeFilter: null,
    events: [
      {
        id: 'evt-2',
        at: '2026-12-11T12:00:00.000Z',
        entity_type: 'filed_return',
        entity_id: '27AAACB2894G1ZN:GSTR1:042026',
        field: 'locked_return',
        old_val: null,
        new_val: 'Locked 3 invoices',
        actor: 'ca@example.com',
      },
    ],
  });

  const parsed = JSON.parse(raw);
  assert.equal(parsed.schema, 'gst-ledger-audit-log-v1');
  assert.equal(parsed.append_only, true);
  assert.equal(parsed.entity_type_filter, 'ALL');
  assert.equal(parsed.total_events, 1);
  assert.equal(parsed.events[0].id, 'evt-2');
});
