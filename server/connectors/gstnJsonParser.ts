import { createHash } from 'node:crypto';
import { fromPaise, toPaise } from '../tax_engine/paise.ts';
import { isValidFp } from '../tax_engine/periodCalendar.ts';
import { isValidGstin } from '../tax_engine/validators.ts';
import type { PortalReturnType } from './portalConnector.ts';

export interface ParsedPortal2bEntry {
  ctin: string;
  inum: string;
  idt: string; // YYYY-MM-DD
  txval: string;
  igst: string;
  cgst: string;
  sgst: string;
}

export interface PortalTotalsSummary {
  txvalPaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  csamtPaise: number;
  recordCount: number;
}

export interface ParsedGstnReturnPayload {
  gstin: string | null;
  fp: string | null;
  returnType: PortalReturnType;
  payloadSha256: string;
  entries2b: ParsedPortal2bEntry[];
  totals: PortalTotalsSummary;
  normalizedJson: Record<string, unknown>;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function asArray(val: unknown): Record<string, unknown>[] {
  return Array.isArray(val)
    ? val.filter((item): item is Record<string, unknown> => Boolean(asRecord(item)))
    : [];
}

function safePaise(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return toPaise(val);
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val.trim());
    if (Number.isFinite(n)) return toPaise(n);
  }
  return 0;
}

export function normalizeGstnDateToIso(rawDate: unknown): string {
  const s = String(rawDate ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const ddmmyyyy = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(s);
  if (ddmmyyyy) {
    return `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`;
  }
  return '1970-01-01';
}

export function detectPortalReturnType(raw: Record<string, unknown>): PortalReturnType | null {
  const rootData = asRecord(raw.data) ?? raw;
  if (asRecord(rootData.docdata) || raw.returnType === 'GSTR2B' || raw.rtn_typ === 'GSTR2B') {
    return 'GSTR2B';
  }
  if (
    asRecord(rootData.sup_details) ||
    asRecord(rootData.itc_elg) ||
    raw.returnType === 'GSTR3B' ||
    raw.rtn_typ === 'GSTR3B'
  ) {
    return 'GSTR3B';
  }
  if (
    Array.isArray(rootData.b2b) ||
    Array.isArray(rootData.b2cl) ||
    Array.isArray(rootData.b2cs) ||
    Array.isArray(rootData.cdnr) ||
    raw.returnType === 'GSTR1' ||
    raw.rtn_typ === 'GSTR1'
  ) {
    return 'GSTR1';
  }
  return null;
}

function parseGstr2b(root: Record<string, unknown>): {
  entries: ParsedPortal2bEntry[];
  totals: PortalTotalsSummary;
} {
  const dataNode = asRecord(root.data) ?? root;
  const docdata = asRecord(dataNode.docdata) ?? dataNode;
  const b2bList = asArray(docdata.b2b);

  const entries: ParsedPortal2bEntry[] = [];
  let txvalPaise = 0;
  let igstPaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let csamtPaise = 0;

  for (const supplier of b2bList) {
    const ctin = String(supplier.ctin ?? '').trim().toUpperCase();
    const invList = asArray(supplier.inv);
    for (const inv of invList) {
      const inum = String(inv.inum ?? '').trim();
      if (!inum) continue;
      const idt = normalizeGstnDateToIso(inv.dt ?? inv.idt);

      let invTx = 0;
      let invIgst = 0;
      let invCgst = 0;
      let invSgst = 0;
      let invCess = 0;

      const items = asArray(inv.items);
      if (items.length > 0) {
        for (const item of items) {
          invTx += safePaise(item.txval);
          invIgst += safePaise(item.igst ?? item.iamt);
          invCgst += safePaise(item.cgst ?? item.camt);
          invSgst += safePaise(item.sgst ?? item.samt);
          invCess += safePaise(item.cess ?? item.csamt);
        }
      } else {
        invTx = safePaise(inv.txval);
        invIgst = safePaise(inv.igst ?? inv.iamt);
        invCgst = safePaise(inv.cgst ?? inv.camt);
        invSgst = safePaise(inv.sgst ?? inv.samt);
        invCess = safePaise(inv.cess ?? inv.csamt);
      }

      txvalPaise += invTx;
      igstPaise += invIgst;
      cgstPaise += invCgst;
      sgstPaise += invSgst;
      csamtPaise += invCess;

      entries.push({
        ctin: ctin || 'UNKNOWN',
        inum,
        idt,
        txval: fromPaise(invTx),
        igst: fromPaise(invIgst),
        cgst: fromPaise(invCgst),
        sgst: fromPaise(invSgst),
      });
    }
  }

  // Also include GSTR-2B flat entries array if uploaded from custom offline export
  const flatEntries = asArray(root.entries);
  if (entries.length === 0 && flatEntries.length > 0) {
    for (const row of flatEntries) {
      const inum = String(row.inum ?? '').trim();
      if (!inum) continue;
      const invTx = safePaise(row.txval);
      const invIgst = safePaise(row.igst);
      const invCgst = safePaise(row.cgst);
      const invSgst = safePaise(row.sgst);
      txvalPaise += invTx;
      igstPaise += invIgst;
      cgstPaise += invCgst;
      sgstPaise += invSgst;
      entries.push({
        ctin: String(row.ctin ?? 'UNKNOWN').trim().toUpperCase(),
        inum,
        idt: normalizeGstnDateToIso(row.idt ?? row.dt),
        txval: fromPaise(invTx),
        igst: fromPaise(invIgst),
        cgst: fromPaise(invCgst),
        sgst: fromPaise(invSgst),
      });
    }
  }

  return {
    entries,
    totals: {
      txvalPaise,
      igstPaise,
      cgstPaise,
      sgstPaise,
      csamtPaise,
      recordCount: entries.length,
    },
  };
}

function parseGstr1Totals(root: Record<string, unknown>): PortalTotalsSummary {
  const dataNode = asRecord(root.data) ?? root;
  let txvalPaise = 0;
  let igstPaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let csamtPaise = 0;
  let recordCount = 0;

  for (const supplier of asArray(dataNode.b2b)) {
    for (const inv of asArray(supplier.inv)) {
      recordCount += 1;
      for (const itemWrapper of asArray(inv.itms)) {
        const det = asRecord(itemWrapper.itm_det) ?? itemWrapper;
        txvalPaise += safePaise(det.txval);
        igstPaise += safePaise(det.iamt);
        cgstPaise += safePaise(det.camt);
        sgstPaise += safePaise(det.samt);
        csamtPaise += safePaise(det.csamt);
      }
    }
  }

  for (const stateGroup of asArray(dataNode.b2cl)) {
    for (const inv of asArray(stateGroup.inv)) {
      recordCount += 1;
      for (const itemWrapper of asArray(inv.itms)) {
        const det = asRecord(itemWrapper.itm_det) ?? itemWrapper;
        txvalPaise += safePaise(det.txval);
        igstPaise += safePaise(det.iamt);
        csamtPaise += safePaise(det.csamt);
      }
    }
  }

  for (const entry of asArray(dataNode.b2cs)) {
    recordCount += 1;
    txvalPaise += safePaise(entry.txval);
    igstPaise += safePaise(entry.iamt);
    cgstPaise += safePaise(entry.camt);
    sgstPaise += safePaise(entry.samt);
    csamtPaise += safePaise(entry.csamt);
  }

  return { txvalPaise, igstPaise, cgstPaise, sgstPaise, csamtPaise, recordCount };
}

function parseGstr3bTotals(root: Record<string, unknown>): PortalTotalsSummary {
  const dataNode = asRecord(root.data) ?? root;
  const supDetails = asRecord(dataNode.sup_details);
  const osupDet = asRecord(supDetails?.osup_det);
  const osupZero = asRecord(supDetails?.osup_zero);
  const isupRev = asRecord(supDetails?.isup_rev);

  const txvalPaise =
    safePaise(osupDet?.txval) + safePaise(osupZero?.txval) + safePaise(isupRev?.txval);
  const igstPaise =
    safePaise(osupDet?.iamt) + safePaise(osupZero?.iamt) + safePaise(isupRev?.iamt);
  const cgstPaise = safePaise(osupDet?.camt) + safePaise(isupRev?.camt);
  const sgstPaise = safePaise(osupDet?.samt) + safePaise(isupRev?.samt);
  const csamtPaise =
    safePaise(osupDet?.csamt) + safePaise(osupZero?.csamt) + safePaise(isupRev?.csamt);

  return {
    txvalPaise,
    igstPaise,
    cgstPaise,
    sgstPaise,
    csamtPaise,
    recordCount: supDetails ? 1 : 0,
  };
}

export function parseGstnPortalJson(params: {
  rawJson: Record<string, unknown>;
  fallbackGstin?: string;
  fallbackFp?: string;
  fallbackReturnType?: PortalReturnType;
}): ParsedGstnReturnPayload {
  const root = params.rawJson;
  const dataNode = asRecord(root.data) ?? root;

  const detectedType = detectPortalReturnType(root) ?? params.fallbackReturnType;
  if (!detectedType) {
    throw new Error('Unable to detect GST return type (GSTR1, GSTR2B, or GSTR3B) from JSON.');
  }

  const rawGstin = String(dataNode.gstin ?? root.gstin ?? params.fallbackGstin ?? '')
    .trim()
    .toUpperCase();
  const gstin = isValidGstin(rawGstin) ? rawGstin : null;

  const rawFp = String(dataNode.rtnprd ?? dataNode.fp ?? root.fp ?? root.ret_period ?? params.fallbackFp ?? '').trim();
  const fp = isValidFp(rawFp) ? rawFp : null;

  const canonicalText = JSON.stringify(root);
  const payloadSha256 = createHash('sha256').update(canonicalText).digest('hex');

  if (detectedType === 'GSTR2B') {
    const parsed2b = parseGstr2b(root);
    return {
      gstin,
      fp,
      returnType: 'GSTR2B',
      payloadSha256,
      entries2b: parsed2b.entries,
      totals: parsed2b.totals,
      normalizedJson: {
        ...root,
        _computedSummary: parsed2b.totals,
      },
    };
  }

  const totals =
    detectedType === 'GSTR1' ? parseGstr1Totals(root) : parseGstr3bTotals(root);

  return {
    gstin,
    fp,
    returnType: detectedType,
    payloadSha256,
    entries2b: [],
    totals,
    normalizedJson: {
      ...root,
      _computedSummary: totals,
    },
  };
}
