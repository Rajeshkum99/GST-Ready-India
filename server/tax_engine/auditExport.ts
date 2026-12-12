export interface AuditEventExportRow {
  id: string;
  entity_type: string;
  entity_id: string;
  field: string;
  old_val: string | null;
  new_val: string | null;
  actor: string;
  at: string;
}

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel DDE/formula triggers)
 * while leaving normal negative numbers and ISO timestamps untouched,
 * and applies RFC-4180 CSV quoting.
 */
export function escapeAuditCsvCell(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+@\t\r]/.test(text) || /^-[^0-9.]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

export function formatAuditEventsCsv(events: ReadonlyArray<AuditEventExportRow>): string {
  const headers = [
    'id',
    'timestamp_utc',
    'entity_type',
    'entity_id',
    'field',
    'old_val',
    'new_val',
    'actor',
  ];
  const lines = [headers.join(',')];
  for (const ev of events) {
    lines.push(
      [
        ev.id,
        ev.at,
        ev.entity_type,
        ev.entity_id,
        ev.field,
        ev.old_val ?? '',
        ev.new_val ?? '',
        ev.actor,
      ]
        .map(escapeAuditCsvCell)
        .join(','),
    );
  }
  return lines.join('\r\n');
}

export function formatAuditEventsJson(params: {
  exportedAt: string;
  exportedBy: string;
  entityTypeFilter: string | null;
  events: ReadonlyArray<AuditEventExportRow>;
}): string {
  return JSON.stringify(
    {
      schema: 'gst-ledger-audit-log-v1',
      append_only: true,
      exported_at: params.exportedAt,
      exported_by: params.exportedBy,
      entity_type_filter: params.entityTypeFilter ?? 'ALL',
      total_events: params.events.length,
      events: params.events,
    },
    null,
    2,
  );
}
