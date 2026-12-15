import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import {
  deleteGstinProfile,
  getOrCreateUser,
  listAuditEvents,
  listGstinProfiles,
  upsertGstinProfile,
  type GstinProfileRecord,
} from './src/db/profiles.ts';
import {
  createDocumentWithAudit,
  findDocumentById,
  findDocumentBySha256,
  listDocuments,
} from './src/db/documents.ts';
import {
  DuplicateInvoiceError,
  getInvoiceWithLinesById,
  listInvoicesWithLines,
  listOutwardB2bInvoicesForEwayBill,
  recordEwayBillAuditEvent,
  saveExtractedInvoiceForDocument,
  updateDocumentStatusForInvoice,
} from './src/db/invoices.ts';
import {
  buildNicEwayBillJson,
  createEwayBillFromInvoice,
  type EwbGenerationInput,
} from './server/tax_engine/ewayBill.ts';
import type { DocumentSourceType } from './src/db/schema.ts';
import {
  computeSha256Hex,
  detectSourceType,
  isValidSha256Hex,
  MAX_UPLOAD_BYTES,
  validateFileMagicBytes,
} from './server/upload/fileValidator.ts';
import {
  readUploadedFileBytes,
  saveUploadedFileBytes,
} from './server/upload/fileStorage.ts';
import {
  extractInvoiceDraftWithGemini,
  GeminiConfigError,
  GeminiExtractionError,
} from './server/ai/invoiceExtractor.ts';
import { autoFetchHsnForDescriptions, auditPosAndPurchaseBills } from './server/ai/hsnPosAuditor.ts';
import { lookupGstinWithPublicSearch } from './server/ai/gstinLookup.ts';
import { GeminiApiError, getConfiguredApiKey, liveAi } from './server/ai/geminiClient.ts';
import { analyzeUploadedDocument, askDocumentQuestion } from './server/ai/documentAnalyzer.ts';
import {
  runMultimodalSemanticSearch,
  STATIC_GST_KNOWLEDGE_CORPUS,
  type SearchableCorpusItem,
} from './server/ai/semanticSearch.ts';
import { searchGstCircularsWithGrounding } from './server/ai/circularSearch.ts';
import { evaluateItcComplianceDecision } from './server/ai/complianceDecisions.ts';
import { attachLiveTranslateWebSocketBridge } from './server/ai/liveTranslateBridge.ts';
import {
  isValidGstin,
  normalizeInum,
  validateInvoice,
  type AatoBand,
  type FilingScheme,
  type GstinProfileInput,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
} from './server/tax_engine/validators.ts';
import {
  getPortalConnector,
  getPortalConnectorStatus,
  GspNotImplementedError,
  type PortalConnectorSource,
  type PortalReturnType,
} from './server/connectors/portalConnector.ts';
import {
  getPortalAllOverSummary,
  importGstnPortalJson,
  recordPortalFetchAudit,
} from './src/db/portalSync.ts';
import {
  getAvailableIndianFys,
  getCurrentIndianFy,
  isValidFp,
  isValidIndianFy,
  resolveFpsForScope,
  type IndianQuarter,
  type PeriodGranularity,
} from './server/tax_engine/periodCalendar.ts';
import {
  buildAndValidateReturnExport,
  type ExportReturnType,
} from './server/tax_engine/gstr1Export.ts';
import {
  DuplicateGstr3bFilingError,
  fileGstr3bReturnSimulation,
  getGstr3bSummaryForPeriod,
  getGstr4CompositionContextForFy,
  getGstr9AnnualSummaryForFy,
  getGstr10LedgerContext,
  getIffTrackerForQuarter,
  getLutLedgerContextForFy,
  getPeriodExportContext,
  lockAndPersistReturnExport,
} from './src/db/periodBuilder.ts';
import type { CompositionCategory } from './server/tax_engine/gstr4Composition.ts';
import type { Gstr3bSigningMethod } from './server/tax_engine/gstr3bFiling.ts';
import {
  getReconciliationSummary,
  runAutomatedReconciliation,
  setManualItcDecision,
  type ReconcileScope,
} from './src/db/reconciler.ts';
import type { ReconcileItcBucket } from './server/tax_engine/reconciler.ts';
import {
  formatAuditEventsCsv,
  formatAuditEventsJson,
} from './server/tax_engine/auditExport.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

app.set('trust proxy', 1);

// Security headers (preserve same-origin-allow-popups for Firebase Google popup sign-in)
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  next();
});

// Lightweight in-memory sliding-window rate limiter for upload/AI endpoints
const rateWindowMap = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.ip ?? 'unknown'}:${req.path}`;
    const now = Date.now();
    const entry = rateWindowMap.get(key);
    if (!entry || now > entry.resetAt) {
      rateWindowMap.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (entry.count >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
      return;
    }
    entry.count += 1;
    next();
  };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
  },
});

const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB for PDF/DOCX/XLSX/PPTX (uses Files API above 15 MB)
    files: 1,
  },
});

app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

function isFilingScheme(val: unknown): val is FilingScheme {
  return val === 'MONTHLY' || val === 'QRMP';
}

function isAatoBand(val: unknown): val is AatoBand {
  return val === 'UPTO_5CR' || val === 'ABOVE_5CR';
}

function validateProfilePayload(
  raw: Record<string, unknown>,
  gstinOverride?: string,
): { ok: true; data: GstinProfileRecord } | { ok: false; error: string } {
  const gstin = (gstinOverride ?? String(raw.gstin ?? '')).trim().toUpperCase();
  const legalName = String(raw.legal_name ?? '').trim();
  const stateCode = String(raw.state_code ?? '').trim();
  const filingScheme = raw.filing_scheme;
  const aatoBand = raw.aato_band;

  if (!isValidGstin(gstin)) {
    return { ok: false, error: 'GSTIN must be a valid 15-character GSTIN with a valid mod-36 check digit.' };
  }
  if (!legalName || legalName.length > 200) {
    return { ok: false, error: 'Legal name is required and must be 200 characters or fewer.' };
  }
  if (!/^\d{2}$/.test(stateCode)) {
    return { ok: false, error: 'State code must be a 2-digit GST state/UT code.' };
  }
  if (gstin.slice(0, 2) !== stateCode) {
    return { ok: false, error: `State code (${stateCode}) must match the first two digits of GSTIN (${gstin.slice(0, 2)}).` };
  }
  if (!isFilingScheme(filingScheme)) {
    return { ok: false, error: 'Filing scheme must be MONTHLY or QRMP.' };
  }
  if (!isAatoBand(aatoBand)) {
    return { ok: false, error: 'AATO band must be UPTO_5CR or ABOVE_5CR.' };
  }

  return {
    ok: true,
    data: {
      gstin,
      legal_name: legalName,
      state_code: stateCode,
      filing_scheme: filingScheme,
      aato_band: aatoBand,
    },
  };
}

// Protected GSTIN Profiles routes
app.get('/api/profiles', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);
    const profiles = await listGstinProfiles();
    res.json({ profiles });
  } catch (error: unknown) {
    console.error('Failed to list profiles:', error);
    const message = error instanceof Error ? error.message : 'Failed to load GSTIN profiles.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/profiles', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const parsed = validateProfilePayload((req.body ?? {}) as Record<string, unknown>);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const result = await upsertGstinProfile(parsed.data, email);
    res.status(result.created ? 201 : 200).json(result);
  } catch (error: unknown) {
    console.error('Failed to save profile:', error);
    const message = error instanceof Error ? error.message : 'Failed to save GSTIN profile.';
    res.status(500).json({ error: message });
  }
});

app.put('/api/profiles/:gstin', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const paramGstin = String(req.params.gstin ?? '').trim().toUpperCase();
    const parsed = validateProfilePayload((req.body ?? {}) as Record<string, unknown>, paramGstin);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const result = await upsertGstinProfile(parsed.data, email);
    res.json(result);
  } catch (error: unknown) {
    console.error('Failed to update profile:', error);
    const message = error instanceof Error ? error.message : 'Failed to update GSTIN profile.';
    res.status(500).json({ error: message });
  }
});

app.delete('/api/profiles/:gstin', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const paramGstin = String(req.params.gstin ?? '').trim().toUpperCase();
    if (!isValidGstin(paramGstin)) {
      res.status(400).json({ error: 'Invalid GSTIN parameter.' });
      return;
    }

    const deleted = await deleteGstinProfile(paramGstin, email);
    if (!deleted) {
      res.status(404).json({ error: `GSTIN profile ${paramGstin} not found.` });
      return;
    }

    res.json({ ok: true, deletedGstin: paramGstin });
  } catch (error: unknown) {
    console.error('Failed to delete profile:', error);
    const message = error instanceof Error ? error.message : 'Failed to delete GSTIN profile.';
    res.status(500).json({ error: message });
  }
});

// Append-only audit events (GET only; no UPDATE/DELETE routes)
const AUDIT_ENTITY_TYPE_RE = /^[a-z0-9_]{1,50}$/;

app.get('/api/audit-events', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 200) : 50;
    const rawEntityType = String(req.query.entity_type ?? '').trim();
    if (rawEntityType && rawEntityType !== 'ALL' && !AUDIT_ENTITY_TYPE_RE.test(rawEntityType)) {
      res.status(400).json({ error: 'Invalid entity_type filter.' });
      return;
    }
    const entityType = rawEntityType && rawEntityType !== 'ALL' ? rawEntityType : undefined;
    const events = await listAuditEvents(limit, entityType);
    res.json({ events });
  } catch (error: unknown) {
    console.error('Failed to load audit events:', error);
    const message = error instanceof Error ? error.message : 'Failed to load audit events.';
    res.status(500).json({ error: message });
  }
});

app.get('/api/audit-events/export', requireAuth, async (req: AuthRequest, res) => {
  try {
    const format = String(req.query.format ?? 'csv').trim().toLowerCase();
    if (format !== 'csv' && format !== 'json') {
      res.status(400).json({ error: 'format must be csv or json.' });
      return;
    }

    const rawEntityType = String(req.query.entity_type ?? '').trim();
    if (rawEntityType && rawEntityType !== 'ALL' && !AUDIT_ENTITY_TYPE_RE.test(rawEntityType)) {
      res.status(400).json({ error: 'Invalid entity_type filter.' });
      return;
    }
    const entityType = rawEntityType && rawEntityType !== 'ALL' ? rawEntityType : undefined;

    const rawLimit = Number(req.query.limit ?? 5000);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), 5000)
      : 5000;

    const events = await listAuditEvents(limit, entityType);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const suffix = entityType ? `_${entityType}` : '';
    const filename = `gst_ledger_audit_log${suffix}_${dateStamp}.${format}`;

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(
        formatAuditEventsJson({
          exportedAt: new Date().toISOString(),
          exportedBy: req.user?.email ?? req.user?.uid ?? 'operator',
          entityTypeFilter: entityType ?? null,
          events,
        }),
      );
      return;
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send(formatAuditEventsCsv(events));
  } catch (error: unknown) {
    console.error('Failed to export audit events:', error);
    const message = error instanceof Error ? error.message : 'Failed to export audit events.';
    res.status(500).json({ error: message });
  }
});

// Portal connector status & test route (OFFLINE active, GSP stubbed)
app.get('/api/connector/status', requireAuth, (_req: AuthRequest, res) => {
  res.json(getPortalConnectorStatus());
});

app.post('/api/connector/probe', requireAuth, async (req: AuthRequest, res) => {
  const source = req.body?.source as PortalConnectorSource;
  const gstin = String(req.body?.gstin ?? '').trim().toUpperCase();
  const fp = String(req.body?.fp ?? '042026').trim();

  if (!isValidGstin(gstin)) {
    res.status(400).json({ error: 'Active company GSTIN is required to test connector.' });
    return;
  }

  if (source !== 'OFFLINE' && source !== 'GSP') {
    res.status(400).json({ error: 'Connector source must be OFFLINE or GSP.' });
    return;
  }

  try {
    const connector = getPortalConnector(source);
    const payload = await connector.fetchReturnJson(gstin, fp, 'GSTR2B');
    res.json({ ok: true, payload });
  } catch (error: unknown) {
    if (error instanceof GspNotImplementedError) {
      res.status(501).json({ ok: false, code: error.code, error: error.message });
      return;
    }
    console.error('Connector probe error:', error);
    res.status(500).json({ ok: false, error: 'Failed to probe portal connector.' });
  }
});

// Pure tax engine validation endpoint for interactive tester
app.post('/api/tax-engine/validate', requireAuth, (req: AuthRequest, res) => {
  try {
    const body = (req.body ?? {}) as {
      invoice?: InvoiceHeaderInput;
      lines?: InvoiceLineInput[];
      profile?: GstinProfileInput;
    };
    if (!body.invoice || !Array.isArray(body.lines) || !body.profile) {
      res.status(400).json({ error: 'Request must include invoice, lines array, and profile.' });
      return;
    }
    const result = validateInvoice(body.invoice, body.lines, body.profile);
    res.json({
      ...result,
      gstinCheck: {
        profileValid: isValidGstin(body.profile.gstin),
        supplierValid: isValidGstin(body.invoice.supplier_gstin),
        recipientValid: body.invoice.recipient_gstin
          ? isValidGstin(body.invoice.recipient_gstin)
          : null,
      },
      normalizedInum: normalizeInum(body.invoice.inum),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Validation failed.';
    res.status(400).json({ error: message });
  }
});

// Document intake & SHA-256 file hash verification routes
function isInvoiceDirection(val: unknown): val is 'OUTWARD' | 'INWARD' {
  return val === 'OUTWARD' || val === 'INWARD';
}

function isDocumentSourceType(val: unknown): val is DocumentSourceType {
  return val === 'PDF' || val === 'JPG' || val === 'XLSX' || val === 'JSON';
}

app.get('/api/documents', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 50;
    const direction = isInvoiceDirection(req.query.direction) ? req.query.direction : undefined;
    const sourceType = isDocumentSourceType(req.query.source_type) ? req.query.source_type : undefined;

    const docs = await listDocuments(limit, { direction, source_type: sourceType });
    res.json({ documents: docs });
  } catch (error: unknown) {
    console.error('Failed to list documents:', error);
    const message = error instanceof Error ? error.message : 'Failed to load uploaded documents.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/documents/verify-hash', requireAuth, async (req: AuthRequest, res) => {
  try {
    const sha256 = String(req.body?.sha256 ?? '').trim().toLowerCase();
    const targetDocId = req.body?.document_id ? String(req.body.document_id).trim() : undefined;

    if (!isValidSha256Hex(sha256)) {
      res.status(400).json({ error: 'sha256 must be a valid 64-character hexadecimal digest.' });
      return;
    }

    const existing = await findDocumentBySha256(sha256);
    if (targetDocId) {
      const targetDoc = await findDocumentById(targetDocId);
      if (!targetDoc) {
        res.status(404).json({ error: 'Target document record not found.' });
        return;
      }
      res.json({
        exists: Boolean(existing),
        matchesTarget: targetDoc.file_sha256.toLowerCase() === sha256,
        expectedSha256: targetDoc.file_sha256,
        document: existing,
      });
      return;
    }

    res.json({
      exists: Boolean(existing),
      document: existing,
    });
  } catch (error: unknown) {
    console.error('Hash verification failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to verify file hash.';
    res.status(500).json({ error: message });
  }
});

app.post(
  '/api/documents/upload',
  requireAuth,
  rateLimit(30, 60_000),
  upload.single('file'),
  async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? uid;
      await getOrCreateUser(uid, email);

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No invoice file attached.' });
        return;
      }

      const direction = req.body?.direction;
      if (!isInvoiceDirection(direction)) {
        res.status(400).json({ error: 'Direction must be OUTWARD or INWARD.' });
        return;
      }

      const detectedType = detectSourceType(file.originalname, file.mimetype);
      const requestedType = req.body?.source_type;
      const sourceType = isDocumentSourceType(requestedType) ? requestedType : detectedType;

      if (!sourceType) {
        res.status(400).json({
          error: 'Unsupported file format. Upload PDF, JPG, XLSX, or JSON files only.',
        });
        return;
      }

      if (detectedType && requestedType && detectedType !== requestedType) {
        res.status(400).json({
          error: `File extension/MIME (${detectedType}) does not match selected source type (${requestedType}).`,
        });
        return;
      }

      const serverSha256 = computeSha256Hex(file.buffer);
      const clientSha256Raw = String(req.body?.client_sha256 ?? '').trim().toLowerCase();
      if (clientSha256Raw) {
        if (!isValidSha256Hex(clientSha256Raw)) {
          res.status(400).json({ error: 'Invalid client_sha256 digest format.' });
          return;
        }
        if (clientSha256Raw !== serverSha256) {
          res.status(400).json({
            error: 'File integrity verification failed: server SHA-256 does not match client SHA-256.',
            code: 'HASH_MISMATCH',
            clientSha256: clientSha256Raw,
            serverSha256,
          });
          return;
        }
      }

      const magicCheck = validateFileMagicBytes(file.buffer, sourceType);
      if (!magicCheck.valid) {
        res.status(400).json({
          error: magicCheck.reason ?? `Invalid ${sourceType} file payload.`,
          code: 'INVALID_FILE_SIGNATURE',
        });
        return;
      }

      const existing = await findDocumentBySha256(serverSha256);
      if (existing) {
        res.status(409).json({
          error: `Duplicate file blocked: this ${existing.source_type} (${existing.direction}) was already uploaded.`,
          code: 'DUPLICATE_FILE_HASH',
          existingDocument: existing,
        });
        return;
      }

      const activeGstin = String(req.body?.active_gstin ?? '').trim().toUpperCase();
      const safeFileName = path.basename(file.originalname).slice(0, 180);

      await saveUploadedFileBytes(serverSha256, sourceType, file.buffer);

      const created = await createDocumentWithAudit(
        {
          direction,
          source_type: sourceType,
          file_sha256: serverSha256,
          status: 'DRAFT',
          fileName: safeFileName,
          page_map: {
            fileName: safeFileName,
            fileSizeBytes: file.size,
            mimeType: file.mimetype,
            clientSha256: clientSha256Raw || null,
            serverSha256,
            hashVerified: true,
            activeGstin: activeGstin || null,
            uploadedBy: email,
            ...magicCheck.pageMapMeta,
          },
        },
        email,
      );

      res.status(201).json({
        document: created,
        verification: {
          clientSha256: clientSha256Raw || null,
          serverSha256,
          hashMatched: clientSha256Raw ? clientSha256Raw === serverSha256 : true,
          signatureValid: true,
        },
      });
    } catch (error: unknown) {
      console.error('Document upload error:', error);
      const message = error instanceof Error ? error.message : 'Failed to process document upload.';
      res.status(500).json({ error: message });
    }
  },
);

// Server-side Gemini extraction for uploaded PDF and JPG invoices
app.post(
  '/api/documents/:id/extract',
  requireAuth,
  rateLimit(20, 60_000),
  upload.single('file'),
  async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? uid;
      await getOrCreateUser(uid, email);

      const docId = String(req.params.id ?? '').trim();
      const doc = await findDocumentById(docId);
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      if (doc.source_type !== 'PDF' && doc.source_type !== 'JPG') {
        res.status(400).json({
          error: `AI extraction supports PDF and JPG invoices only (received ${doc.source_type}).`,
        });
        return;
      }

      let fileBuffer = await readUploadedFileBytes(doc.file_sha256, doc.source_type);
      if (!fileBuffer && req.file) {
        const attachedSha256 = computeSha256Hex(req.file.buffer);
        if (attachedSha256 !== doc.file_sha256) {
          res.status(400).json({
            error: 'Attached file SHA-256 does not match the stored document hash.',
          });
          return;
        }
        await saveUploadedFileBytes(doc.file_sha256, doc.source_type, req.file.buffer);
        fileBuffer = req.file.buffer;
      }

      if (!fileBuffer) {
        res.status(404).json({
          error: 'Original file bytes are not cached on this server instance. Re-upload or attach the matching file to extract.',
          code: 'FILE_BYTES_NOT_CACHED',
        });
        return;
      }

      const activeGstinParam = String(req.body?.active_gstin ?? req.query.gstin ?? '')
        .trim()
        .toUpperCase();
      const profiles = await listGstinProfiles();
      const activeProfile =
        profiles.find((p) => p.gstin === activeGstinParam) ?? profiles[0];

      const draft = await extractInvoiceDraftWithGemini({
        fileBuffer,
        sourceType: doc.source_type,
        direction: doc.direction,
        activeGstin: activeProfile?.gstin ?? null,
      });

      const savedInvoice = await saveExtractedInvoiceForDocument(doc.id, draft, email);
      const validation = activeProfile
        ? validateInvoice(savedInvoice, savedInvoice.lines, activeProfile)
        : null;

      res.json({
        document_id: doc.id,
        invoice: savedInvoice,
        validation,
      });
    } catch (error: unknown) {
      if (
        error instanceof GeminiConfigError ||
        error instanceof GeminiExtractionError ||
        error instanceof DuplicateInvoiceError
      ) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error('Document extraction error:', error);
      const message = error instanceof Error ? error.message : 'Failed to extract invoice fields.';
      res.status(500).json({ error: message });
    }
  },
);

// Review Queue: list extracted invoices with deterministic tax engine validation
app.get('/api/invoices', requireAuth, async (req: AuthRequest, res) => {
  try {
    const activeGstinParam = String(req.query.gstin ?? '').trim().toUpperCase();
    const profiles = await listGstinProfiles();
    const activeProfile =
      profiles.find((p) => p.gstin === activeGstinParam) ?? profiles[0];

    const rows = await listInvoicesWithLines(50);
    const enriched = rows.map((inv) => ({
      ...inv,
      validation: activeProfile ? validateInvoice(inv, inv.lines, activeProfile) : null,
    }));

    res.json({ invoices: enriched });
  } catch (error: unknown) {
    console.error('Failed to list invoices:', error);
    const message = error instanceof Error ? error.message : 'Failed to load extracted invoices.';
    res.status(500).json({ error: message });
  }
});

// Review Queue: approve (only if pure tax engine passes) or reject
app.post('/api/invoices/:id/status', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const invoiceId = String(req.params.id ?? '').trim();
    const nextStatus = req.body?.status;
    if (nextStatus !== 'APPROVED' && nextStatus !== 'REJECTED') {
      res.status(400).json({ error: 'Status must be APPROVED or REJECTED.' });
      return;
    }

    const inv = await getInvoiceWithLinesById(invoiceId);
    if (!inv) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }

    if (nextStatus === 'APPROVED') {
      const activeGstinParam = String(req.body?.active_gstin ?? '').trim().toUpperCase();
      const profiles = await listGstinProfiles();
      const activeProfile =
        profiles.find((p) => p.gstin === activeGstinParam) ?? profiles[0];
      if (!activeProfile) {
        res.status(400).json({ error: 'No active GSTIN profile configured for validation.' });
        return;
      }

      const validation = validateInvoice(inv, inv.lines, activeProfile);
      if (!validation.valid) {
        res.status(422).json({
          error: 'Approval blocked: invoice failed deterministic GST validation rules.',
          validation,
        });
        return;
      }
    }

    await updateDocumentStatusForInvoice(invoiceId, nextStatus, email);
    res.json({ ok: true, invoice_id: invoiceId, status: nextStatus });
  } catch (error: unknown) {
    console.error('Failed to update invoice review status:', error);
    const message = error instanceof Error ? error.message : 'Failed to update review status.';
    res.status(500).json({ error: message });
  }
});

// In-built GSTIN structural decoder + public GSTIN company lookup
app.post('/api/gstin/lookup', requireAuth, rateLimit(30, 60_000), async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.body?.gstin ?? '').trim().toUpperCase();
    if (!isValidGstin(gstin)) {
      res.status(400).json({
        error: 'GSTIN failed 15-character format or mod-36 check-digit validation.',
      });
      return;
    }

    const profiles = await listGstinProfiles();
    const result = await lookupGstinWithPublicSearch(gstin, profiles);
    res.json(result);
  } catch (error: unknown) {
    console.error('GSTIN lookup failed:', error);
    const message = error instanceof Error ? error.message : 'GSTIN lookup failed.';
    res.status(500).json({ error: message });
  }
});

// AI Auto-Fetch HSN/SAC codes
app.post('/api/ai/auto-hsn', requireAuth, rateLimit(20, 60_000), async (req: AuthRequest, res) => {
  try {
    const descriptions = Array.isArray(req.body?.descriptions) ? req.body.descriptions : [];
    if (descriptions.length === 0) {
      return res.status(400).json({ error: 'descriptions array is required.' });
    }
    const results = await autoFetchHsnForDescriptions(descriptions);
    res.json({ results });
  } catch (error: unknown) {
    console.error('Auto HSN fetch failed:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Auto HSN fetch failed.' });
  }
});

// Audit Wrong POS and Purchase Bills
app.post('/api/ai/audit-bills', requireAuth, rateLimit(20, 60_000), async (req: AuthRequest, res) => {
  try {
    const invoices = Array.isArray(req.body?.invoices) ? req.body.invoices : [];
    const findings = await auditPosAndPurchaseBills(invoices);
    res.json({ findings });
  } catch (error: unknown) {
    console.error('Bill POS audit failed:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Bill POS audit failed.' });
  }
});

// Session audit & security metadata endpoint
app.post('/api/auth/session-event', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const eventType = req.body?.event === 'logout' ? 'logout' : 'login';
    const { db } = await import('./src/db/index.ts');
    const { auditEvents } = await import('./src/db/schema.ts');
    await db.insert(auditEvents).values({
      entityType: 'auth_session',
      entityId: uid,
      field: eventType,
      oldVal: null,
      newVal: `Verified Firebase session (${email})`,
      actor: email,
    });

    res.json({
      ok: true,
      session: {
        uid,
        email,
        authTime: req.user!.auth_time ?? null,
        expiresAt: req.user!.exp ?? null,
      },
    });
  } catch (error: unknown) {
    console.error('Failed to record session event:', error);
    res.status(500).json({ error: 'Failed to record session event.' });
  }
});

// Local PC & Google Drive backup export / restore endpoints
app.get('/api/backup/export', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const [profiles, docs, invs, events] = await Promise.all([
      listGstinProfiles(),
      listDocuments(200),
      listInvoicesWithLines(200),
      listAuditEvents(200),
    ]);

    res.json({
      exportedBy: email,
      data: {
        gstin_profiles: profiles,
        documents: docs,
        invoices: invs,
        audit_events: events,
      },
    });
  } catch (error: unknown) {
    console.error('Failed to export backup snapshot:', error);
    res.status(500).json({ error: 'Failed to export backup snapshot.' });
  }
});

app.post('/api/backup/restore-profiles', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const rawProfiles = req.body?.gstin_profiles;
    if (!Array.isArray(rawProfiles) || rawProfiles.length === 0) {
      res.status(400).json({ error: 'Backup contains no gstin_profiles to restore.' });
      return;
    }

    let restoredCount = 0;
    for (const raw of rawProfiles.slice(0, 50)) {
      const parsed = validateProfilePayload((raw ?? {}) as Record<string, unknown>);
      if (!parsed.ok) {
        res.status(400).json({ error: `Invalid profile in backup: ${parsed.error}` });
        return;
      }
      await upsertGstinProfile(parsed.data, `${email} (backup restore)`);
      restoredCount += 1;
    }

    res.json({ ok: true, restoredCount });
  } catch (error: unknown) {
    console.error('Failed to restore profiles from backup:', error);
    res.status(500).json({ error: 'Failed to restore companies from backup.' });
  }
});

// GST Portal Monthly / Quarterly / Yearly Sync & Consolidated Rollup routes
app.get('/api/portal/summary', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    const allCompanies = req.query.all_companies === 'true';
    const rawFy = String(req.query.fy ?? getCurrentIndianFy()).trim();

    if (!isValidIndianFy(rawFy)) {
      res.status(400).json({ error: 'Financial year must match YYYY-YY (e.g. 2026-27).' });
      return;
    }
    if (!allCompanies && gstin && !isValidGstin(gstin)) {
      res.status(400).json({ error: 'Invalid GSTIN parameter.' });
      return;
    }

    const summary = await getPortalAllOverSummary({
      gstin: gstin || undefined,
      allCompanies,
      fy: rawFy,
    });

    res.json({
      summary,
      availableFys: getAvailableIndianFys(),
    });
  } catch (error: unknown) {
    console.error('Failed to load portal summary:', error);
    const message = error instanceof Error ? error.message : 'Failed to load GST portal summary.';
    res.status(500).json({ error: message });
  }
});

app.post(
  '/api/portal/import-json',
  requireAuth,
  rateLimit(30, 60_000),
  upload.single('file'),
  async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? uid;
      await getOrCreateUser(uid, email);

      const fallbackGstin = String(req.body?.gstin ?? '').trim().toUpperCase();
      const fallbackFp = String(req.body?.fp ?? '').trim();
      const rawReturnType = String(req.body?.return_type ?? '').trim().toUpperCase();
      const fallbackReturnType =
        rawReturnType === 'GSTR1' || rawReturnType === 'GSTR2B' || rawReturnType === 'GSTR3B'
          ? (rawReturnType as PortalReturnType)
          : undefined;

      if (fallbackGstin && !isValidGstin(fallbackGstin)) {
        res.status(400).json({ error: 'Selected GSTIN is not valid.' });
        return;
      }
      if (fallbackFp && !isValidFp(fallbackFp)) {
        res.status(400).json({ error: 'Filing period (fp) must be MMYYYY.' });
        return;
      }

      let rawJson: Record<string, unknown> | null = null;
      if (req.file) {
        try {
          const parsed = JSON.parse(req.file.buffer.toString('utf8'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            rawJson = parsed as Record<string, unknown>;
          }
        } catch {
          res.status(400).json({ error: 'Uploaded portal file is not valid UTF-8 JSON.' });
          return;
        }
      } else if (req.body?.rawJson && typeof req.body.rawJson === 'object' && !Array.isArray(req.body.rawJson)) {
        rawJson = req.body.rawJson as Record<string, unknown>;
      }

      if (!rawJson) {
        res.status(400).json({ error: 'Attach a GSTN portal JSON file (GSTR-1, GSTR-2B, or GSTR-3B).' });
        return;
      }

      const imported = await importGstnPortalJson({
        rawJson,
        gstin: fallbackGstin,
        fp: fallbackFp || '042026',
        returnType: fallbackReturnType,
        source: 'OFFLINE',
        actor: email,
      });

      res.status(201).json({ ok: true, imported });
    } catch (error: unknown) {
      console.error('Failed to import GSTN portal JSON:', error);
      const message = error instanceof Error ? error.message : 'Failed to parse GSTN portal JSON.';
      res.status(400).json({ error: message });
    }
  },
);

app.post('/api/portal/fetch-all', requireAuth, rateLimit(20, 60_000), async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const source = (req.body?.source === 'GSP' ? 'GSP' : 'OFFLINE') as PortalConnectorSource;
    const granularity = String(req.body?.granularity ?? 'YEARLY').toUpperCase() as PeriodGranularity;
    const fy = String(req.body?.fy ?? getCurrentIndianFy()).trim();
    const quarter = String(req.body?.quarter ?? 'Q1').toUpperCase() as IndianQuarter;
    const fp = String(req.body?.fp ?? '').trim();
    const allCompanies = Boolean(req.body?.all_companies);
    const gstin = String(req.body?.gstin ?? '').trim().toUpperCase();

    if (granularity !== 'MONTHLY' && granularity !== 'QUARTERLY' && granularity !== 'YEARLY') {
      res.status(400).json({ error: 'Granularity must be MONTHLY, QUARTERLY, or YEARLY.' });
      return;
    }
    if (!isValidIndianFy(fy)) {
      res.status(400).json({ error: 'Invalid Indian Financial Year (expected YYYY-YY).' });
      return;
    }
    if (!allCompanies && (!gstin || !isValidGstin(gstin))) {
      res.status(400).json({ error: 'Valid GSTIN is required when not fetching all companies.' });
      return;
    }

    const rawReturnTypes = Array.isArray(req.body?.return_types)
      ? req.body.return_types
      : ['GSTR1', 'GSTR2B', 'GSTR3B'];
    const returnTypes = rawReturnTypes.filter(
      (rt: unknown): rt is PortalReturnType =>
        rt === 'GSTR1' || rt === 'GSTR2B' || rt === 'GSTR3B',
    );
    if (returnTypes.length === 0) {
      res.status(400).json({ error: 'Select at least one return type (GSTR1, GSTR2B, GSTR3B).' });
      return;
    }

    const targetFps = resolveFpsForScope({
      granularity,
      fy,
      quarter,
      fp,
    });

    const profiles = await listGstinProfiles();
    const targetGstins = allCompanies
      ? profiles.map((p) => p.gstin)
      : [gstin];

    // If GSP is requested, delegate directly to GspPortalConnector (honestly returns 501 until GSP credentials exist)
    const connector = getPortalConnector(source);
    if (source === 'GSP') {
      await connector.fetchReturnJson(targetGstins[0], targetFps[0], returnTypes[0]);
    }

    // OFFLINE mode aggregates all persisted portal_sync_runs / portal_2b_entries / filed_returns
    await recordPortalFetchAudit({
      gstins: targetGstins,
      granularity,
      fy,
      fps: targetFps,
      returnTypes,
      source,
      actor: email,
    });

    const summary = await getPortalAllOverSummary({
      gstin: allCompanies ? undefined : gstin,
      allCompanies,
      fy,
    });

    res.json({
      ok: true,
      granularity,
      fy,
      resolvedFps: targetFps,
      targetGstins,
      summary,
    });
  } catch (error: unknown) {
    if (error instanceof GspNotImplementedError) {
      res.status(501).json({
        ok: false,
        code: error.code,
        error: error.message,
      });
      return;
    }
    console.error('Portal fetch-all failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to fetch portal data.';
    res.status(400).json({ error: message });
  }
});

// Period Builder: IFF and GSTR-1 Export Preview & Return Lock routes
function isExportReturnType(val: unknown): val is ExportReturnType {
  return val === 'IFF' || val === 'GSTR1';
}

app.get('/api/period/candidates', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    const fp = String(req.query.fp ?? '').trim();
    const rawType = String(req.query.return_type ?? 'GSTR1').trim().toUpperCase();

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidFp(fp)) {
      res.status(400).json({ error: 'Valid 6-digit MMYYYY filing period (fp) is required.' });
      return;
    }
    if (!isExportReturnType(rawType)) {
      res.status(400).json({ error: 'return_type must be IFF or GSTR1.' });
      return;
    }

    const [ctx, gstr3bSummary] = await Promise.all([
      getPeriodExportContext({ gstin, fp, returnType: rawType }),
      getGstr3bSummaryForPeriod({ gstin, fp }),
    ]);
    const previewBuild = buildAndValidateReturnExport({
      profile: ctx.profile,
      fp,
      returnType: rawType,
      candidates: ctx.candidates,
    });

    res.json({
      profile: ctx.profile,
      targetFps: ctx.targetFps,
      candidates: ctx.candidateViews,
      filedHistory: ctx.filedHistory,
      previewBuild,
      gstr3bSummary,
    });
  } catch (error: unknown) {
    console.error('Failed to load period export candidates:', error);
    const message = error instanceof Error ? error.message : 'Failed to load period candidates.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/period/gstr3b-summary', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    const fp = String(req.query.fp ?? '').trim();

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidFp(fp)) {
      res.status(400).json({ error: 'Valid 6-digit MMYYYY filing period (fp) is required.' });
      return;
    }

    const summary = await getGstr3bSummaryForPeriod({ gstin, fp });
    res.json({ summary });
  } catch (error: unknown) {
    console.error('Failed to compute GSTR-3B summary:', error);
    const message = error instanceof Error ? error.message : 'Failed to compute GSTR-3B summary.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/period/gstr9-summary', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    const fy = String(req.query.fy ?? '').trim();

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidIndianFy(fy)) {
      res.status(400).json({ error: 'Valid Indian Financial Year (e.g. 2026-27) is required.' });
      return;
    }

    const summary = await getGstr9AnnualSummaryForFy({ gstin, fy });
    res.json({ summary });
  } catch (error: unknown) {
    console.error('Failed to compute GSTR-9 annual summary:', error);
    const message = error instanceof Error ? error.message : 'Failed to compute GSTR-9 annual summary.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/period/gstr4-summary', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    const fy = String(req.query.fy ?? '').trim();
    const rawCat = String(req.query.category ?? 'TRADER').trim().toUpperCase();
    const category: CompositionCategory =
      rawCat === 'MANUFACTURER' || rawCat === 'RESTAURANT' || rawCat === 'SERVICE_10_2A'
        ? rawCat
        : 'TRADER';

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidIndianFy(fy)) {
      res.status(400).json({ error: 'Valid Indian Financial Year (e.g. 2026-27) is required.' });
      return;
    }

    const context = await getGstr4CompositionContextForFy({ gstin, fy, category });
    res.json(context);
  } catch (error: unknown) {
    console.error('Failed to load GSTR-4 composition context:', error);
    const message = error instanceof Error ? error.message : 'Failed to compute GSTR-4 composition summary.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/period/lut-summary', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    const fy = String(req.query.fy ?? '').trim();

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidIndianFy(fy)) {
      res.status(400).json({ error: 'Valid Indian Financial Year (e.g. 2026-27) is required.' });
      return;
    }

    const context = await getLutLedgerContextForFy({ gstin, fy });
    res.json(context);
  } catch (error: unknown) {
    console.error('Failed to load LUT zero-rated context:', error);
    const message = error instanceof Error ? error.message : 'Failed to load LUT export ledger.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/period/gstr10-context', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    const context = await getGstr10LedgerContext({ gstin });
    res.json(context);
  } catch (error: unknown) {
    console.error('Failed to load GSTR-10 stock context:', error);
    const message = error instanceof Error ? error.message : 'Failed to load GSTR-10 purchase candidates.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/period/iff-tracker', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    const fy = String(req.query.fy ?? '').trim();
    const quarter = String(req.query.quarter ?? 'Q1').trim().toUpperCase() as IndianQuarter;

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidIndianFy(fy)) {
      res.status(400).json({ error: 'Valid Indian Financial Year (e.g. 2026-27) is required.' });
      return;
    }
    if (!['Q1', 'Q2', 'Q3', 'Q4'].includes(quarter)) {
      res.status(400).json({ error: 'Valid Quarter (Q1, Q2, Q3, Q4) is required.' });
      return;
    }

    const tracker = await getIffTrackerForQuarter({ gstin, fy, quarter });
    res.json({ tracker });
  } catch (error: unknown) {
    console.error('Failed to compute IFF tracker:', error);
    const message = error instanceof Error ? error.message : 'Failed to compute IFF tracker.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/period/preview-export', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.body?.gstin ?? '').trim().toUpperCase();
    const fp = String(req.body?.fp ?? '').trim();
    const rawType = String(req.body?.return_type ?? 'GSTR1').trim().toUpperCase();

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidFp(fp)) {
      res.status(400).json({ error: 'Valid 6-digit MMYYYY filing period (fp) is required.' });
      return;
    }
    if (!isExportReturnType(rawType)) {
      res.status(400).json({ error: 'return_type must be IFF or GSTR1.' });
      return;
    }

    const ctx = await getPeriodExportContext({ gstin, fp, returnType: rawType });
    const build = buildAndValidateReturnExport({
      profile: ctx.profile,
      fp,
      returnType: rawType,
      candidates: ctx.candidates,
    });

    res.json({ build });
  } catch (error: unknown) {
    console.error('Export preview failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to build export preview.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/period/lock-export', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const gstin = String(req.body?.gstin ?? '').trim().toUpperCase();
    const fp = String(req.body?.fp ?? '').trim();
    const rawType = String(req.body?.return_type ?? 'GSTR1').trim().toUpperCase();

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidFp(fp)) {
      res.status(400).json({ error: 'Valid 6-digit MMYYYY filing period (fp) is required.' });
      return;
    }
    if (!isExportReturnType(rawType)) {
      res.status(400).json({ error: 'return_type must be IFF or GSTR1.' });
      return;
    }

    const result = await lockAndPersistReturnExport({
      gstin,
      fp,
      returnType: rawType,
      actor: email,
    });

    if (!result.ok) {
      res.status(422).json({
        error: result.build.issues[0]?.message ?? 'Export failed GSTN schema or validation rules.',
        build: result.build,
      });
      return;
    }

    res.status(201).json({
      ok: true,
      filedReturnId: result.filedReturnId,
      build: result.build,
    });
  } catch (error: unknown) {
    console.error('Period lock export failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to lock and export return.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/period/file-gstr3b', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const gstin = String(req.body?.gstin ?? '').trim().toUpperCase();
    const fp = String(req.body?.fp ?? '').trim();
    const rawMethod = String(req.body?.signing_method ?? '').trim().toUpperCase();
    const signatoryName = String(req.body?.signatory_name ?? '').trim();
    const signatoryPan = String(req.body?.signatory_pan ?? '').trim().toUpperCase();
    const dscSerial = req.body?.dsc_serial !== undefined ? String(req.body.dsc_serial) : undefined;
    const evcOtp = req.body?.evc_otp !== undefined ? String(req.body.evc_otp) : undefined;
    const nilReturnConfirmed = Boolean(req.body?.nil_return_confirmed);

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidFp(fp)) {
      res.status(400).json({ error: 'Valid 6-digit MMYYYY filing period (fp) is required.' });
      return;
    }
    if (rawMethod !== 'DSC' && rawMethod !== 'EVC') {
      res.status(400).json({ error: 'signing_method must be DSC or EVC.' });
      return;
    }

    const result = await fileGstr3bReturnSimulation({
      gstin,
      fp,
      signingMethod: rawMethod as Gstr3bSigningMethod,
      signatoryName,
      signatoryPan,
      dscSerial,
      evcOtp,
      nilReturnConfirmed,
      actor: email,
    });

    res.status(201).json({
      ok: true,
      filedReturn: result.filedReturn,
      envelope: result.envelope,
    });
  } catch (error: unknown) {
    if (error instanceof DuplicateGstr3bFilingError) {
      res.status(409).json({
        error: error.message,
        arn: error.arn,
      });
      return;
    }
    console.error('GSTR-3B filing simulation failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to file GSTR-3B return.';
    res.status(400).json({ error: message });
  }
});

// GSTR-2B vs Purchase Register Automated Reconciliation routes
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isReconcileScope(val: unknown): val is ReconcileScope {
  return val === 'MONTHLY' || val === 'QUARTERLY';
}

function isItcBucket(val: unknown): val is ReconcileItcBucket {
  return val === 'CLAIM' || val === 'HOLD' || val === 'BLOCKED_17_5' || val === 'RCM';
}

function parseTolerancePaise(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return 100;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0 || num > 100000) return null;
  return num;
}

app.get('/api/reconcile/summary', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    const fp = String(req.query.fp ?? '').trim();
    const rawScope = String(req.query.scope ?? 'MONTHLY').trim().toUpperCase();
    const tolerancePaise = parseTolerancePaise(req.query.tolerance_paise);

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidFp(fp)) {
      res.status(400).json({ error: 'Valid 6-digit MMYYYY filing period (fp) is required.' });
      return;
    }
    if (!isReconcileScope(rawScope)) {
      res.status(400).json({ error: 'scope must be MONTHLY or QUARTERLY.' });
      return;
    }
    if (tolerancePaise === null) {
      res.status(400).json({ error: 'tolerance_paise must be an integer between 0 and 100000.' });
      return;
    }

    const result = await getReconciliationSummary({
      gstin,
      fp,
      scope: rawScope,
      tolerancePaise,
    });

    res.json({ result });
  } catch (error: unknown) {
    console.error('Failed to load reconciliation summary:', error);
    const message = error instanceof Error ? error.message : 'Failed to compute reconciliation summary.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/reconcile/run', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const gstin = String(req.body?.gstin ?? '').trim().toUpperCase();
    const fp = String(req.body?.fp ?? '').trim();
    const rawScope = String(req.body?.scope ?? 'MONTHLY').trim().toUpperCase();
    const tolerancePaise = parseTolerancePaise(req.body?.tolerance_paise);

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!isValidFp(fp)) {
      res.status(400).json({ error: 'Valid 6-digit MMYYYY filing period (fp) is required.' });
      return;
    }
    if (!isReconcileScope(rawScope)) {
      res.status(400).json({ error: 'scope must be MONTHLY or QUARTERLY.' });
      return;
    }
    if (tolerancePaise === null) {
      res.status(400).json({ error: 'tolerance_paise must be an integer between 0 and 100000.' });
      return;
    }

    const result = await runAutomatedReconciliation({
      gstin,
      fp,
      scope: rawScope,
      tolerancePaise,
      actor: email,
    });

    res.json({ ok: true, result });
  } catch (error: unknown) {
    console.error('Automated reconciliation run failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to run automated reconciliation.';
    res.status(400).json({ error: message });
  }
});

app.put('/api/reconcile/decision', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const gstin = String(req.body?.gstin ?? '').trim().toUpperCase();
    const invoiceId = String(req.body?.invoice_id ?? '').trim();
    const fp = String(req.body?.fp ?? '').trim();
    const rawBucket = String(req.body?.bucket ?? '').trim().toUpperCase();
    const reason = String(req.body?.reason ?? '').trim();

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (!UUID_RE.test(invoiceId)) {
      res.status(400).json({ error: 'Valid invoice_id UUID is required.' });
      return;
    }
    if (!isValidFp(fp)) {
      res.status(400).json({ error: 'Valid 6-digit MMYYYY filing period (fp) is required.' });
      return;
    }
    if (!isItcBucket(rawBucket)) {
      res.status(400).json({ error: 'bucket must be CLAIM, HOLD, BLOCKED_17_5, or RCM.' });
      return;
    }
    if (!reason || reason.length > 300) {
      res.status(400).json({ error: 'reason must be a non-empty string up to 300 characters.' });
      return;
    }

    await setManualItcDecision({
      gstin,
      invoiceId,
      fp,
      bucket: rawBucket,
      reason,
      actor: email,
    });

    res.json({ ok: true });
  } catch (error: unknown) {
    console.error('Manual ITC decision update failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to update ITC decision.';
    res.status(400).json({ error: message });
  }
});

// E-Way Bill Outward B2B Invoices & Rule 138 Generation Routes
app.get('/api/eway-bill/outward-b2b', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gstin = String(req.query.gstin ?? '').trim().toUpperCase();
    const rawFy = String(req.query.fy ?? '').trim();

    if (!isValidGstin(gstin)) {
      res.status(400).json({ error: 'Valid 15-character GSTIN is required.' });
      return;
    }
    if (rawFy && !isValidIndianFy(rawFy)) {
      res.status(400).json({ error: 'Financial year must match YYYY-YY.' });
      return;
    }

    const invoicesList = await listOutwardB2bInvoicesForEwayBill({
      gstin,
      fy: rawFy || undefined,
    });

    res.json({ invoices: invoicesList });
  } catch (error: unknown) {
    console.error('Failed to load outward B2B invoices for E-Way Bill:', error);
    const message = error instanceof Error ? error.message : 'Failed to load outward B2B invoices.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/eway-bill/generate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? uid;
    await getOrCreateUser(uid, email);

    const payload = (req.body ?? {}) as EwbGenerationInput;
    if (!payload.invoice || !payload.invoice.id) {
      res.status(400).json({ error: 'Outward B2B invoice details are required.' });
      return;
    }

    const result = createEwayBillFromInvoice(payload);
    if (!result.valid || !result.record) {
      res.status(422).json({
        ok: false,
        errors: result.errors,
        warnings: result.warnings,
        error: result.errors[0] ?? 'E-Way Bill validation failed.',
      });
      return;
    }

    // Record immutable audit event for real UUID database invoices
    if (UUID_RE.test(payload.invoice.id)) {
      await recordEwayBillAuditEvent({
        invoiceId: payload.invoice.id,
        ewbNo: result.record.ewbNo,
        docNo: result.record.docNo,
        vehicleNo: result.record.vehicleNo,
        validUntilIso: result.record.validUntilIso,
        actor: email,
      });
    }

    res.status(201).json({
      ok: true,
      record: result.record,
      warnings: result.warnings,
      nicJson: buildNicEwayBillJson([result.record]),
    });
  } catch (error: unknown) {
    console.error('E-Way Bill generation failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to generate E-Way Bill.';
    res.status(400).json({ error: message });
  }
});

app.post(
  '/api/ai/docs/analyze',
  requireAuth,
  rateLimit(20, 60_000),
  docUpload.single('file'),
  async (req: AuthRequest, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please attach a .pdf, .docx, .xlsx, or .pptx file.' });
        return;
      }
      const gstinContext =
        typeof req.body?.gstin === 'string' ? req.body.gstin.trim().toUpperCase() : undefined;
      const focusPrompt =
        typeof req.body?.focusPrompt === 'string' ? req.body.focusPrompt.trim() : undefined;

      const analysis = await analyzeUploadedDocument({
        buffer: req.file.buffer,
        fileName: req.file.originalname,
        declaredMime: req.file.mimetype,
        gstinContext,
        focusPrompt,
      });
      res.json({ ok: true, analysis });
    } catch (error: unknown) {
      if (error instanceof GeminiApiError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error('Document analysis route error:', error);
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Document analysis failed.',
      });
    }
  },
);

app.post(
  '/api/ai/docs/ask',
  requireAuth,
  rateLimit(30, 60_000),
  docUpload.single('file'),
  async (req: AuthRequest, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please attach the file to ask a grounded question.' });
        return;
      }
      const question = typeof req.body?.question === 'string' ? req.body.question : '';
      const result = await askDocumentQuestion({
        buffer: req.file.buffer,
        fileName: req.file.originalname,
        declaredMime: req.file.mimetype,
        question,
      });
      res.json({ ok: true, answer: result.answer });
    } catch (error: unknown) {
      if (error instanceof GeminiApiError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error('Document Q&A route error:', error);
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Document Q&A failed.',
      });
    }
  },
);

app.post(
  '/api/ai/search/semantic',
  requireAuth,
  rateLimit(30, 60_000),
  upload.single('media'),
  async (req: AuthRequest, res) => {
    try {
      const queryText = typeof req.body?.query === 'string' ? req.body.query : '';
      const gstin = typeof req.body?.gstin === 'string' ? req.body.gstin.trim().toUpperCase() : '';
      const scope = typeof req.body?.scope === 'string' ? req.body.scope : 'ALL';

      const corpus: SearchableCorpusItem[] = [];

      if (scope === 'ALL' || scope === 'INVOICES') {
        const allInvoices = await listInvoicesWithLines(100);
        const validFilterGstin = gstin && isValidGstin(gstin) ? gstin : '';
        const invoices = validFilterGstin
          ? allInvoices.filter(
              (inv) =>
                inv.supplier_gstin === validFilterGstin ||
                inv.recipient_gstin === validFilterGstin,
            )
          : allInvoices;
        for (const inv of invoices.slice(0, 20)) {
          const lineDesc = inv.lines.map((l) => `${l.description} (HSN ${l.hsn})`).join('; ');
          corpus.push({
            id: `inv-${inv.id}`,
            kind: 'INVOICE',
            title: `${inv.inum} · ${inv.direction} ${inv.doc_type}`,
            subtitle: `Supplier ${inv.supplier_gstin} · Date ${inv.idt} · ₹${inv.val}`,
            text: `${inv.direction} ${inv.doc_type} ${inv.inum} on ${inv.idt}, Supplier ${inv.supplier_gstin}, Recipient ${inv.recipient_gstin ?? 'B2C'}, POS ${inv.pos}, Total ₹${inv.val}. Items: ${lineDesc}`,
            metadata: {
              gstin: inv.supplier_gstin,
              inum: inv.inum,
              idt: inv.idt,
              val: inv.val,
            },
          });
        }
      }

      if (scope === 'ALL' || scope === 'KNOWLEDGE') {
        corpus.push(...STATIC_GST_KNOWLEDGE_CORPUS);
      }

      const result = await runMultimodalSemanticSearch({
        queryText,
        mediaBuffer: req.file?.buffer,
        mediaMimeType: req.file?.mimetype,
        corpus,
        topK: 8,
      });

      res.json({ ok: true, ...result, corpusSize: corpus.length });
    } catch (error: unknown) {
      if (error instanceof GeminiApiError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error('Semantic search route error:', error);
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Semantic search failed.',
      });
    }
  },
);

app.post('/api/ai/search/circulars', requireAuth, rateLimit(25, 60_000), async (req: AuthRequest, res) => {
  try {
    const query = typeof req.body?.query === 'string' ? req.body.query : '';
    const gstinContext =
      typeof req.body?.gstin === 'string' ? req.body.gstin.trim().toUpperCase() : undefined;
    const result = await searchGstCircularsWithGrounding({ query, gstinContext });
    res.json({ ok: true, ...result });
  } catch (error: unknown) {
    if (error instanceof GeminiApiError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    console.error('Circular search route error:', error);
    res.status(502).json({
      error: error instanceof Error ? error.message : 'Circular search failed.',
    });
  }
});

app.post(
  '/api/ai/decisions/evaluate',
  requireAuth,
  rateLimit(30, 60_000),
  upload.single('attachment'),
  async (req: AuthRequest, res) => {
    try {
      const description = typeof req.body?.description === 'string' ? req.body.description : '';
      const vendorName = typeof req.body?.vendorName === 'string' ? req.body.vendorName : undefined;
      const hsnOrSac = typeof req.body?.hsnOrSac === 'string' ? req.body.hsnOrSac : undefined;
      const amountInr = typeof req.body?.amountInr === 'string' ? req.body.amountInr : undefined;
      const gstinContext = typeof req.body?.gstin === 'string' ? req.body.gstin : undefined;

      const evaluation = await evaluateItcComplianceDecision({
        description,
        vendorName,
        hsnOrSac,
        amountInr,
        gstinContext,
        attachmentBuffer: req.file?.buffer,
        attachmentMimeType: req.file?.mimetype,
      });

      res.json({ ok: true, evaluation });
    } catch (error: unknown) {
      if (error instanceof GeminiApiError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error('Decision evaluation route error:', error);
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Decision evaluation failed.',
      });
    }
  },
);

app.get('/api/ai/live-translate/voices', requireAuth, async (_req: AuthRequest, res) => {
  try {
    getConfiguredApiKey();
    const { voices = [] } = await liveAi.voices.list({
      type: ['prebuilt'],
      page_size: 40,
    });
    res.json({
      ok: true,
      voices: voices.map((v) => ({
        id: v.id ?? '',
        displayName: v.display_name || v.id || '',
        gender: v.gender || '',
        languageCode: v.language_code || '',
      })),
    });
  } catch (error: unknown) {
    if (error instanceof GeminiApiError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    res.status(502).json({
      error: error instanceof Error ? error.message : 'Unable to fetch preset voices.',
    });
  }
});

app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'File exceeds the upload size limit.' });
      return;
    }
    res.status(400).json({ error: `Upload error: ${err.message}` });
    return;
  }
  next(err);
});

async function startServer() {
  const httpServer = http.createServer(app);
  httpServer.on('error', (err) => {
    console.error('HTTP server error:', err);
  });
  attachLiveTranslateWebSocketBridge(httpServer);

  if (process.env.NODE_ENV !== 'production') {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: ['.run.app', 'localhost', '127.0.0.1'],
        ws: { server: httpServer },
        hmr: hmrDisabled ? false : true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
