import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  filedReturns,
  gstinProfiles,
  invoices,
  portal2bEntries,
  portalSyncRuns,
} from './schema.ts';
import { fromPaise, toPaise } from '../../server/tax_engine/paise.ts';
import {
  formatFpLabel,
  getAllFpsForFy,
  getQuarterForFp,
  type IndianQuarter,
  type PeriodGranularity,
} from '../../server/tax_engine/periodCalendar.ts';
import type { PortalReturnType, PortalSource } from './schema.ts';
import { parseGstnPortalJson } from '../../server/connectors/gstnJsonParser.ts';

export interface PeriodReturnStats {
  synced: boolean;
  syncRunId: string | null;
  source: PortalSource | null;
  fetchedAt: string | null;
  payloadSha256: string | null;
  txval: string;
  taxTotal: string;
  recordCount: number;
}

export interface MonthlyPortalBreakdown {
  fp: string;
  label: string;
  quarter: IndianQuarter;
  gstinCount: number;
  gstr1: PeriodReturnStats;
  gstr2b: PeriodReturnStats;
  gstr3b: PeriodReturnStats;
  ledgerOutwardCount: number;
  ledgerInwardCount: number;
}

export interface QuarterlyPortalBreakdown {
  quarter: IndianQuarter;
  label: string;
  fps: string[];
  gstr1Txval: string;
  gstr1Tax: string;
  gstr2bTxval: string;
  gstr2bItcTax: string;
  gstr3bTax: string;
  syncedReturnsCount: number;
  entries2bCount: number;
}

export interface YearlyPortalRollup {
  fy: string;
  scopeLabel: string;
  totalSyncedRuns: number;
  total2bEntries: number;
  gstr1Txval: string;
  gstr1Tax: string;
  gstr2bTxval: string;
  gstr2bItcTax: string;
  gstr3bTxval: string;
  gstr3bTax: string;
  monthly: MonthlyPortalBreakdown[];
  quarterly: QuarterlyPortalBreakdown[];
  recentRuns: {
    id: string;
    gstin: string;
    return_type: PortalReturnType;
    fp: string;
    source: PortalSource;
    payload_sha256: string;
    fetched_at: string;
    record_count: number;
    txval: string;
    tax_total: string;
  }[];
}

function emptyReturnStats(): PeriodReturnStats {
  return {
    synced: false,
    syncRunId: null,
    source: null,
    fetchedAt: null,
    payloadSha256: null,
    txval: '0.00',
    taxTotal: '0.00',
    recordCount: 0,
  };
}

function extractSummaryFromRawJson(raw: Record<string, unknown>): {
  txvalPaise: number;
  taxPaise: number;
  recordCount: number;
} {
  const comp = raw._computedSummary as
    | {
        txvalPaise?: number;
        igstPaise?: number;
        cgstPaise?: number;
        sgstPaise?: number;
        csamtPaise?: number;
        recordCount?: number;
      }
    | undefined;
  if (comp && typeof comp === 'object') {
    const txvalPaise = Number(comp.txvalPaise ?? 0);
    const taxPaise =
      Number(comp.igstPaise ?? 0) +
      Number(comp.cgstPaise ?? 0) +
      Number(comp.sgstPaise ?? 0) +
      Number(comp.csamtPaise ?? 0);
    return {
      txvalPaise: Number.isFinite(txvalPaise) ? txvalPaise : 0,
      taxPaise: Number.isFinite(taxPaise) ? taxPaise : 0,
      recordCount: Number(comp.recordCount ?? 0),
    };
  }
  return { txvalPaise: 0, taxPaise: 0, recordCount: 0 };
}

export async function importGstnPortalJson(params: {
  rawJson: Record<string, unknown>;
  gstin: string;
  fp: string;
  returnType?: PortalReturnType;
  source?: PortalSource;
  actor: string;
}) {
  const parsed = parseGstnPortalJson({
    rawJson: params.rawJson,
    fallbackGstin: params.gstin,
    fallbackFp: params.fp,
    fallbackReturnType: params.returnType,
  });

  const targetGstin = parsed.gstin ?? params.gstin;
  const targetFp = parsed.fp ?? params.fp;
  const source: PortalSource = params.source ?? 'OFFLINE';

  const result = await db.transaction(async (tx) => {
    const [run] = await tx
      .insert(portalSyncRuns)
      .values({
        gstin: targetGstin,
        returnType: parsed.returnType,
        fp: targetFp,
        source,
        payloadSha256: parsed.payloadSha256,
        rawJson: parsed.normalizedJson,
      })
      .returning();

    if (parsed.returnType === 'GSTR2B' && parsed.entries2b.length > 0) {
      await tx.insert(portal2bEntries).values(
        parsed.entries2b.map((entry) => ({
          syncRunId: run.id,
          fp: targetFp,
          ctin: entry.ctin,
          inum: entry.inum,
          idt: entry.idt,
          txval: entry.txval,
          igst: entry.igst,
          cgst: entry.cgst,
          sgst: entry.sgst,
          matchedInvoiceId: null,
        })),
      );
    }

    if (parsed.returnType === 'GSTR1' || parsed.returnType === 'GSTR3B') {
      await tx.insert(filedReturns).values({
        gstin: targetGstin,
        returnType: parsed.returnType,
        fp: targetFp,
        rawJson: parsed.normalizedJson,
      });
    }

    await tx.insert(auditEvents).values({
      entityType: 'portal_sync_run',
      entityId: run.id,
      field: `${parsed.returnType}_${targetFp}`,
      oldVal: null,
      newVal: `${source} import (${parsed.totals.recordCount} records · SHA ${parsed.payloadSha256.slice(0, 12)})`,
      actor: params.actor,
    });

    return run;
  });

  return {
    syncRun: {
      id: result.id,
      gstin: result.gstin,
      return_type: result.returnType,
      fp: result.fp,
      source: result.source,
      payload_sha256: result.payloadSha256,
      fetched_at: result.fetchedAt.toISOString(),
    },
    entries2bInserted: parsed.entries2b.length,
    totals: {
      txval: fromPaise(parsed.totals.txvalPaise),
      taxTotal: fromPaise(
        parsed.totals.igstPaise +
          parsed.totals.cgstPaise +
          parsed.totals.sgstPaise +
          parsed.totals.csamtPaise,
      ),
      recordCount: parsed.totals.recordCount,
    },
  };
}

export async function recordPortalFetchAudit(params: {
  gstins: string[];
  granularity: PeriodGranularity;
  fy: string;
  fps: string[];
  returnTypes: PortalReturnType[];
  source: PortalSource;
  actor: string;
}) {
  await db.insert(auditEvents).values({
    entityType: 'portal_fetch_all',
    entityId: `${params.granularity}:${params.fy}:${params.gstins.join(',')}`,
    field: 'sync_scope',
    oldVal: null,
    newVal: `${params.source} · ${params.fps.length} periods (${params.returnTypes.join(', ')})`,
    actor: params.actor,
  });
}

export async function getPortalAllOverSummary(params: {
  gstin?: string;
  allCompanies?: boolean;
  fy: string;
}): Promise<YearlyPortalRollup> {
  const allFps = getAllFpsForFy(params.fy);
  const profiles = await db.select().from(gstinProfiles);
  const targetGstins = params.allCompanies
    ? profiles.map((p) => p.gstin)
    : params.gstin
      ? [params.gstin]
      : profiles[0]
        ? [profiles[0].gstin]
        : [];

  if (targetGstins.length === 0) {
    return {
      fy: params.fy,
      scopeLabel: 'No GSTIN configured',
      totalSyncedRuns: 0,
      total2bEntries: 0,
      gstr1Txval: '0.00',
      gstr1Tax: '0.00',
      gstr2bTxval: '0.00',
      gstr2bItcTax: '0.00',
      gstr3bTxval: '0.00',
      gstr3bTax: '0.00',
      monthly: [],
      quarterly: [],
      recentRuns: [],
    };
  }

  const runs = await db
    .select()
    .from(portalSyncRuns)
    .where(and(inArray(portalSyncRuns.gstin, targetGstins), inArray(portalSyncRuns.fp, allFps)))
    .orderBy(desc(portalSyncRuns.fetchedAt));

  const runIds = runs.map((r) => r.id);
  const entries2b =
    runIds.length > 0
      ? await db
          .select()
          .from(portal2bEntries)
          .where(inArray(portal2bEntries.syncRunId, runIds))
      : [];

  const fyInvoices = await db
    .select()
    .from(invoices)
    .where(eq(invoices.fy, params.fy));

  // Build latest run per (gstin, fp, returnType) so re-imports replace older stats cleanly
  const latestRunMap = new Map<string, typeof runs[number]>();
  for (const run of runs) {
    const key = `${run.gstin}:${run.fp}:${run.returnType}`;
    if (!latestRunMap.has(key)) {
      latestRunMap.set(key, run);
    }
  }

  const entriesByRunId = new Map<string, typeof entries2b>();
  for (const entry of entries2b) {
    const list = entriesByRunId.get(entry.syncRunId) ?? [];
    list.push(entry);
    entriesByRunId.set(entry.syncRunId, list);
  }

  const monthly: MonthlyPortalBreakdown[] = [];
  let yr1Tx = 0;
  let yr1Tax = 0;
  let yr2bTx = 0;
  let yr2bTax = 0;
  let yr3bTx = 0;
  let yr3bTax = 0;
  let total2bEntries = 0;

  for (const fp of allFps) {
    const fpMonth = fp.slice(0, 2);
    const fpYear = fp.slice(2, 6);

    const buildReturnStats = (returnType: PortalReturnType): PeriodReturnStats => {
      let tx = 0;
      let tax = 0;
      let count = 0;
      let latestRun: typeof runs[number] | null = null;

      for (const gstin of targetGstins) {
        const run = latestRunMap.get(`${gstin}:${fp}:${returnType}`);
        if (!run) continue;
        if (!latestRun || run.fetchedAt > latestRun.fetchedAt) {
          latestRun = run;
        }
        if (returnType === 'GSTR2B') {
          const runEntries = entriesByRunId.get(run.id) ?? [];
          if (runEntries.length > 0) {
            for (const e of runEntries) {
              tx += toPaise(e.txval);
              tax += toPaise(e.igst) + toPaise(e.cgst) + toPaise(e.sgst);
              count += 1;
            }
          } else {
            const summary = extractSummaryFromRawJson(run.rawJson);
            tx += summary.txvalPaise;
            tax += summary.taxPaise;
            count += summary.recordCount;
          }
        } else {
          const summary = extractSummaryFromRawJson(run.rawJson);
          tx += summary.txvalPaise;
          tax += summary.taxPaise;
          count += summary.recordCount;
        }
      }

      if (!latestRun) return emptyReturnStats();
      return {
        synced: true,
        syncRunId: latestRun.id,
        source: latestRun.source,
        fetchedAt: latestRun.fetchedAt.toISOString(),
        payloadSha256: latestRun.payloadSha256,
        txval: fromPaise(tx),
        taxTotal: fromPaise(tax),
        recordCount: count,
      };
    };

    const gstr1 = buildReturnStats('GSTR1');
    const gstr2b = buildReturnStats('GSTR2B');
    const gstr3b = buildReturnStats('GSTR3B');

    yr1Tx += toPaise(gstr1.txval);
    yr1Tax += toPaise(gstr1.taxTotal);
    yr2bTx += toPaise(gstr2b.txval);
    yr2bTax += toPaise(gstr2b.taxTotal);
    yr3bTx += toPaise(gstr3b.txval);
    yr3bTax += toPaise(gstr3b.taxTotal);
    total2bEntries += gstr2b.recordCount;

    const matchingMonthInvoices = fyInvoices.filter((inv) => {
      const [y, m] = inv.idt.split('-');
      const belongsToCompany =
        targetGstins.includes(inv.supplierGstin) ||
        (inv.recipientGstin ? targetGstins.includes(inv.recipientGstin) : false);
      return belongsToCompany && y === fpYear && m === fpMonth;
    });

    monthly.push({
      fp,
      label: formatFpLabel(fp),
      quarter: getQuarterForFp(fp),
      gstinCount: targetGstins.length,
      gstr1,
      gstr2b,
      gstr3b,
      ledgerOutwardCount: matchingMonthInvoices.filter((i) => i.direction === 'OUTWARD').length,
      ledgerInwardCount: matchingMonthInvoices.filter((i) => i.direction === 'INWARD').length,
    });
  }

  const quarterLabels: Record<IndianQuarter, string> = {
    Q1: 'Q1 (Apr – Jun)',
    Q2: 'Q2 (Jul – Sep)',
    Q3: 'Q3 (Oct – Dec)',
    Q4: 'Q4 (Jan – Mar)',
  };

  const quarterly: QuarterlyPortalBreakdown[] = (['Q1', 'Q2', 'Q3', 'Q4'] as IndianQuarter[]).map(
    (q) => {
      const rows = monthly.filter((m) => m.quarter === q);
      let q1Tx = 0;
      let q1Tax = 0;
      let q2bTx = 0;
      let q2bTax = 0;
      let q3bTax = 0;
      let syncedCount = 0;
      let entriesCount = 0;

      for (const m of rows) {
        q1Tx += toPaise(m.gstr1.txval);
        q1Tax += toPaise(m.gstr1.taxTotal);
        q2bTx += toPaise(m.gstr2b.txval);
        q2bTax += toPaise(m.gstr2b.taxTotal);
        q3bTax += toPaise(m.gstr3b.taxTotal);
        if (m.gstr1.synced) syncedCount += 1;
        if (m.gstr2b.synced) syncedCount += 1;
        if (m.gstr3b.synced) syncedCount += 1;
        entriesCount += m.gstr2b.recordCount;
      }

      return {
        quarter: q,
        label: quarterLabels[q],
        fps: rows.map((r) => r.fp),
        gstr1Txval: fromPaise(q1Tx),
        gstr1Tax: fromPaise(q1Tax),
        gstr2bTxval: fromPaise(q2bTx),
        gstr2bItcTax: fromPaise(q2bTax),
        gstr3bTax: fromPaise(q3bTax),
        syncedReturnsCount: syncedCount,
        entries2bCount: entriesCount,
      };
    },
  );

  const recentRuns = runs.slice(0, 40).map((run) => {
    const summary = extractSummaryFromRawJson(run.rawJson);
    return {
      id: run.id,
      gstin: run.gstin,
      return_type: run.returnType,
      fp: run.fp,
      source: run.source,
      payload_sha256: run.payloadSha256,
      fetched_at: run.fetchedAt.toISOString(),
      record_count: summary.recordCount,
      txval: fromPaise(summary.txvalPaise),
      tax_total: fromPaise(summary.taxPaise),
    };
  });

  return {
    fy: params.fy,
    scopeLabel: params.allCompanies
      ? `All Companies (${targetGstins.length} GSTINs)`
      : targetGstins[0],
    totalSyncedRuns: runs.length,
    total2bEntries,
    gstr1Txval: fromPaise(yr1Tx),
    gstr1Tax: fromPaise(yr1Tax),
    gstr2bTxval: fromPaise(yr2bTx),
    gstr2bItcTax: fromPaise(yr2bTax),
    gstr3bTxval: fromPaise(yr3bTx),
    gstr3bTax: fromPaise(yr3bTax),
    monthly,
    quarterly,
    recentRuns,
  };
}
