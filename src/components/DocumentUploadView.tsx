import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FileCheck2,
  FileUp,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type {
  DocumentSourceType,
  GstinProfile,
  InvoiceDirection,
  InvoiceWithLines,
  UploadedDocument,
  ValidationResult,
} from '../types/gst.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';

interface DocumentUploadViewProps {
  profile: GstinProfile;
  isSignedIn: boolean;
  onSignIn: () => Promise<void>;
  onOpenReviewQueue: () => void;
}

interface StagedFileItem {
  localId: string;
  file: File;
  sourceType: DocumentSourceType | null;
  clientSha256: string;
  stageState:
    | 'hashing'
    | 'ready'
    | 'duplicate'
    | 'unsupported'
    | 'uploading'
    | 'uploaded'
    | 'error';
  message: string;
  serverSha256?: string;
  uploadedDocId?: string;
}

interface HashVerifyOutcome {
  fileName: string;
  computedSha256: string;
  targetDocId?: string;
  status: 'matched' | 'mismatch' | 'exists' | 'not_found' | 'error';
  message: string;
  matchedDoc?: UploadedDocument | null;
}

interface ExtractionPreview {
  documentId: string;
  fileName: string;
  invoice: InvoiceWithLines;
  validation: ValidationResult | null;
}

const ACCEPTED_EXTENSIONS = '.pdf,.jpg,.jpeg,.xlsx,.json';

function detectClientSourceType(file: File): DocumentSourceType | null {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.pdf') || file.type === 'application/pdf') return 'PDF';
  if (
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    file.type === 'image/jpeg' ||
    file.type === 'image/jpg'
  ) {
    return 'JPG';
  }
  if (
    lower.endsWith('.xlsx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    return 'XLSX';
  }
  if (
    lower.endsWith('.json') ||
    file.type === 'application/json' ||
    file.type === 'text/json'
  ) {
    return 'JSON';
  }
  return null;
}

async function computeBrowserSha256(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await window.crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function shortHash(hash: string): string {
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 10)}…${hash.slice(-8)}`;
}

export function DocumentUploadView({
  profile,
  isSignedIn,
  onSignIn,
  onOpenReviewQueue,
}: DocumentUploadViewProps) {
  const [direction, setDirection] = useState<InvoiceDirection>('OUTWARD');
  const [isDragging, setIsDragging] = useState(false);
  const [stagedFiles, setStagedFiles] = useState<StagedFileItem[]>([]);
  const [isUploadingBatch, setIsUploadingBatch] = useState(false);

  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [filterDirection, setFilterDirection] = useState<'ALL' | InvoiceDirection>('ALL');
  const [filterType, setFilterType] = useState<'ALL' | DocumentSourceType>('ALL');

  const [verifyTargetId, setVerifyTargetId] = useState<string>('');
  const [manualHashInput, setManualHashInput] = useState<string>('');
  const [verifyOutcome, setVerifyOutcome] = useState<HashVerifyOutcome | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);

  const [extractingDocId, setExtractingDocId] = useState<string | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractionPreview, setExtractionPreview] = useState<ExtractionPreview | null>(null);
  const [showRawExtractedJson, setShowRawExtractedJson] = useState(false);
  const [reattachTargetDoc, setReattachTargetDoc] = useState<UploadedDocument | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const verifyFileInputRef = useRef<HTMLInputElement | null>(null);
  const reattachFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDocuments = async () => {
    if (!isSignedIn) {
      setDocuments([]);
      setDocsError(null);
      return;
    }
    setLoadingDocs(true);
    setDocsError(null);
    try {
      const params = new URLSearchParams({ limit: '50' });
      if (filterDirection !== 'ALL') params.set('direction', filterDirection);
      if (filterType !== 'ALL') params.set('source_type', filterType);

      const res = await authFetch(`/api/documents?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load uploaded documents.');
      }
      setDocuments(data.documents ?? []);
    } catch (err: unknown) {
      setDocsError(err instanceof Error ? err.message : 'Unable to fetch documents.');
    } finally {
      setLoadingDocs(false);
    }
  };

  useEffect(() => {
    void loadDocuments();
  }, [isSignedIn, filterDirection, filterType]);

  const stageSelectedFiles = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const initialItems: StagedFileItem[] = incoming.map((file, idx) => ({
      localId: `${Date.now()}-${idx}-${file.name}`,
      file,
      sourceType: detectClientSourceType(file),
      clientSha256: '',
      stageState: 'hashing',
      message: 'Computing client SHA-256 digest...',
    }));

    setStagedFiles((prev) => [...initialItems, ...prev]);

    for (const item of initialItems) {
      if (!item.sourceType) {
        setStagedFiles((prev) =>
          prev.map((row) =>
            row.localId === item.localId
              ? {
                  ...row,
                  stageState: 'unsupported',
                  message: 'Unsupported extension. Allowed: PDF, JPG, XLSX, JSON.',
                }
              : row,
          ),
        );
        continue;
      }

      if (item.file.size > 15 * 1024 * 1024) {
        setStagedFiles((prev) =>
          prev.map((row) =>
            row.localId === item.localId
              ? {
                  ...row,
                  stageState: 'error',
                  message: 'File exceeds the 15 MB upload limit.',
                }
              : row,
          ),
        );
        continue;
      }

      try {
        const sha256 = await computeBrowserSha256(item.file);

        if (!isSignedIn) {
          setStagedFiles((prev) =>
            prev.map((row) =>
              row.localId === item.localId
                ? {
                    ...row,
                    clientSha256: sha256,
                    stageState: 'ready',
                    message: 'SHA-256 computed locally. Sign in to verify & upload to Cloud SQL.',
                  }
                : row,
            ),
          );
          continue;
        }

        const verifyRes = await authFetch('/api/documents/verify-hash', {
          method: 'POST',
          body: JSON.stringify({ sha256 }),
        });
        const verifyData = await verifyRes.json();

        if (verifyRes.ok && verifyData.exists) {
          setStagedFiles((prev) =>
            prev.map((row) =>
              row.localId === item.localId
                ? {
                    ...row,
                    clientSha256: sha256,
                    stageState: 'duplicate',
                    message: `Duplicate hash already in ledger (${verifyData.document?.direction ?? ''} ${verifyData.document?.source_type ?? ''}).`,
                    uploadedDocId: verifyData.document?.id,
                  }
                : row,
            ),
          );
        } else {
          setStagedFiles((prev) =>
            prev.map((row) =>
              row.localId === item.localId
                ? {
                    ...row,
                    clientSha256: sha256,
                    stageState: 'ready',
                    message: 'Unique SHA-256 verified · Ready to upload.',
                  }
                : row,
            ),
          );
        }
      } catch (err: unknown) {
        setStagedFiles((prev) =>
          prev.map((row) =>
            row.localId === item.localId
              ? {
                  ...row,
                  stageState: 'error',
                  message: err instanceof Error ? err.message : 'Failed to compute SHA-256.',
                }
              : row,
          ),
        );
      }
    }
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      void stageSelectedFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files) {
      void stageSelectedFiles(e.dataTransfer.files);
    }
  };

  const handleUploadReadyFiles = async () => {
    if (!isSignedIn) return;
    const readyItems = stagedFiles.filter((item) => item.stageState === 'ready');
    if (readyItems.length === 0) return;

    setIsUploadingBatch(true);
    for (const item of readyItems) {
      setStagedFiles((prev) =>
        prev.map((row) =>
          row.localId === item.localId
            ? { ...row, stageState: 'uploading', message: 'Uploading & verifying server SHA-256...' }
            : row,
        ),
      );

      try {
        const formData = new FormData();
        formData.append('file', item.file);
        formData.append('direction', direction);
        if (item.sourceType) formData.append('source_type', item.sourceType);
        if (item.clientSha256) formData.append('client_sha256', item.clientSha256);
        if (profile.gstin) formData.append('active_gstin', profile.gstin);

        const res = await authFetch('/api/documents/upload', {
          method: 'POST',
          body: formData,
        });
        const data = await res.json();

        if (res.status === 409) {
          setStagedFiles((prev) =>
            prev.map((row) =>
              row.localId === item.localId
                ? {
                    ...row,
                    stageState: 'duplicate',
                    message: data.error || 'Duplicate SHA-256 blocked by server.',
                    uploadedDocId: data.existingDocument?.id,
                  }
                : row,
            ),
          );
          continue;
        }

        if (!res.ok) {
          throw new Error(data.error || 'Upload failed.');
        }

        setStagedFiles((prev) =>
          prev.map((row) =>
            row.localId === item.localId
              ? {
                  ...row,
                  stageState: 'uploaded',
                  serverSha256: data.verification?.serverSha256,
                  uploadedDocId: data.document?.id,
                  message: 'Uploaded · Server SHA-256 & signature verified.',
                }
              : row,
          ),
        );
      } catch (err: unknown) {
        setStagedFiles((prev) =>
          prev.map((row) =>
            row.localId === item.localId
              ? {
                  ...row,
                  stageState: 'error',
                  message: err instanceof Error ? err.message : 'Upload failed.',
                }
              : row,
          ),
        );
      }
    }
    setIsUploadingBatch(false);
    await loadDocuments();
  };

  const runGeminiExtraction = async (docId: string, fileName: string, attachedFile?: File) => {
    if (!isSignedIn) return;
    setExtractError(null);
    setExtractingDocId(docId);
    try {
      let res: Response;
      if (attachedFile) {
        const formData = new FormData();
        formData.append('file', attachedFile);
        if (profile.gstin) formData.append('active_gstin', profile.gstin);
        res = await authFetch(`/api/documents/${encodeURIComponent(docId)}/extract`, {
          method: 'POST',
          body: formData,
        });
      } else {
        res = await authFetch(`/api/documents/${encodeURIComponent(docId)}/extract`, {
          method: 'POST',
          body: JSON.stringify(profile.gstin ? { active_gstin: profile.gstin } : {}),
        });
      }

      const data = await res.json();
      if (res.status === 404 && data.code === 'FILE_BYTES_NOT_CACHED') {
        const target = documents.find((d) => d.id === docId) ?? null;
        if (target && !attachedFile) {
          setReattachTargetDoc(target);
          setExtractError(
            `Original file bytes for "${fileName}" are not cached in memory on this server restart. Select the matching local file to verify SHA-256 and extract.`,
          );
          reattachFileInputRef.current?.click();
          return;
        }
      }

      if (!res.ok) {
        throw new Error(data.error || 'Gemini AI extraction failed.');
      }

      setExtractionPreview({
        documentId: docId,
        fileName,
        invoice: data.invoice,
        validation: data.validation ?? null,
      });
      setShowRawExtractedJson(false);
      await loadDocuments();
    } catch (err: unknown) {
      setExtractError(err instanceof Error ? err.message : 'Extraction failed.');
    } finally {
      setExtractingDocId(null);
    }
  };

  const handleReattachForExtraction = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const target = reattachTargetDoc;
    setReattachTargetDoc(null);
    if (!file || !target) return;

    const sha = await computeBrowserSha256(file);
    if (sha !== target.file_sha256) {
      setExtractError(
        `SHA-256 mismatch: selected file hash (${shortHash(sha)}) does not match stored record (${shortHash(target.file_sha256)}).`,
      );
      return;
    }
    await runGeminiExtraction(target.id, file.name, file);
  };

  const runHashLookup = async (sha256: string, fileName: string, targetId?: string) => {
    if (!isSignedIn) {
      setVerifyOutcome({
        fileName,
        computedSha256: sha256,
        targetDocId: targetId,
        status: 'not_found',
        message: `Client SHA-256 computed (${sha256}). Sign in to verify against Cloud SQL documents.`,
      });
      return;
    }

    setIsVerifying(true);
    try {
      const res = await authFetch('/api/documents/verify-hash', {
        method: 'POST',
        body: JSON.stringify({
          sha256,
          ...(targetId ? { document_id: targetId } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Hash verification request failed.');
      }

      if (targetId) {
        setVerifyOutcome({
          fileName,
          computedSha256: sha256,
          targetDocId: targetId,
          matchedDoc: data.document ?? null,
          status: data.matchesTarget ? 'matched' : 'mismatch',
          message: data.matchesTarget
            ? 'Integrity Verified: file SHA-256 matches stored Cloud SQL record.'
            : `Hash Mismatch: expected ${shortHash(data.expectedSha256 ?? '')}, got ${shortHash(sha256)}.`,
        });
      } else if (data.exists && data.document) {
        setVerifyOutcome({
          fileName,
          computedSha256: sha256,
          matchedDoc: data.document,
          status: 'exists',
          message: `Match Found: matches ${data.document.source_type} (${data.document.direction}) uploaded ${new Date(data.document.created_at).toLocaleString('en-IN')}.`,
        });
      } else {
        setVerifyOutcome({
          fileName,
          computedSha256: sha256,
          status: 'not_found',
          message: 'No existing document in the ledger has this SHA-256 digest.',
        });
      }
    } catch (err: unknown) {
      setVerifyOutcome({
        fileName,
        computedSha256: sha256,
        status: 'error',
        message: err instanceof Error ? err.message : 'Verification failed.',
      });
    } finally {
      setIsVerifying(false);
    }
  };

  const handleVerifyFileSelection = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const sha256 = await computeBrowserSha256(file);
    setManualHashInput(sha256);
    await runHashLookup(sha256, file.name, verifyTargetId || undefined);
  };

  const triggerRowVerification = (doc: UploadedDocument) => {
    setVerifyTargetId(doc.id);
    verifyFileInputRef.current?.click();
  };

  const readyCount = stagedFiles.filter((f) => f.stageState === 'ready').length;

  return (
    <div className="space-y-6">
      <input
        ref={reattachFileInputRef}
        type="file"
        accept=".pdf,.jpg,.jpeg"
        onChange={(e) => void handleReattachForExtraction(e)}
        className="hidden"
      />

      {!isSignedIn && (
        <div className="bg-white border border-slate-200 rounded-lg px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-slate-900">
              Sign in to upload documents and run Gemini invoice extraction
            </h2>
            <p className="text-xs text-slate-600">
              You can stage files locally to compute client SHA-256 digests now, and sign in with Google to persist uploads, extract PDF/JPG fields, and check ledger duplicates.
            </p>
          </div>
          <GoogleSignInButton onClick={() => void onSignIn()} />
        </div>
      )}

      {/* Upload Dropzone & Staging Queue */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold text-slate-900 tracking-tight text-balance">
              Document Upload, File Hash Verification & AI Extraction
            </h1>
            <p className="text-sm text-slate-600">
              Upload PDF, JPG, XLSX, or JSON invoices for{' '}
              <span className="font-mono text-slate-900">
                {profile.gstin || 'your configured company'}
              </span>
              . Verified via client + server SHA-256 digests; PDF/JPG files can be parsed via server-side Gemini AI into structured invoice drafts.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md shrink-0">
            {(['OUTWARD', 'INWARD'] as InvoiceDirection[]).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setDirection(dir)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  direction === dir
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {dir === 'OUTWARD' ? 'Outward (Sales)' : 'Inward (Purchases)'}
              </button>
            ))}
          </div>
        </div>

        <div className="p-6 space-y-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`border border-dashed rounded-lg px-6 py-10 text-center transition-colors ${
              isDragging
                ? 'border-slate-900 bg-slate-50'
                : 'border-slate-300 bg-slate-50/40 hover:border-slate-400'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_EXTENSIONS}
              onChange={handleFileInput}
              className="hidden"
            />
            <div className="max-w-md mx-auto space-y-3">
              <div className="w-10 h-10 mx-auto rounded-md bg-white border border-slate-200 flex items-center justify-center text-slate-700">
                <FileUp className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-slate-900">
                  Drop PDF, JPG, XLSX, or JSON invoice files here
                </p>
                <p className="text-xs text-slate-500">
                  Direction: <span className="font-mono text-slate-700">{direction}</span> · Max 15 MB per file · SHA-256 deduplicated
                </p>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  Select Invoice Files
                </button>
              </div>
            </div>
          </div>

          {stagedFiles.length > 0 && (
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs font-semibold text-slate-800">
                  Staged Files ({stagedFiles.length})
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setStagedFiles([])}
                    disabled={isUploadingBatch}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    Clear Queue
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleUploadReadyFiles()}
                    disabled={!isSignedIn || readyCount === 0 || isUploadingBatch}
                    className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                  >
                    {isUploadingBatch
                      ? 'Verifying & Uploading...'
                      : `Upload & Verify (${readyCount})`}
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/50 text-xs font-medium text-slate-500">
                      <th className="px-4 py-2">File Name</th>
                      <th className="px-3 py-2">Format</th>
                      <th className="px-3 py-2 text-right">Size</th>
                      <th className="px-3 py-2">Client SHA-256</th>
                      <th className="px-3 py-2">Verification Status</th>
                      <th className="px-4 py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {stagedFiles.map((item) => {
                      const canExtractStaged =
                        isSignedIn &&
                        (item.stageState === 'uploaded' || item.stageState === 'duplicate') &&
                        (item.sourceType === 'PDF' || item.sourceType === 'JPG') &&
                        Boolean(item.uploadedDocId);

                      return (
                        <tr key={item.localId} className="hover:bg-slate-50/40">
                          <td className="px-4 py-2.5 font-medium text-slate-900 max-w-[240px] truncate">
                            {item.file.name}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-700">
                            {item.sourceType ?? 'UNKNOWN'}
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-600 whitespace-nowrap">
                            {formatBytes(item.file.size)}
                          </td>
                          <td
                            className="px-3 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap"
                            title={item.clientSha256}
                          >
                            {item.clientSha256 ? shortHash(item.clientSha256) : '—'}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-1.5">
                              {item.stageState === 'uploaded' || item.stageState === 'ready' ? (
                                <CheckCircle2
                                  className="w-3.5 h-3.5 text-emerald-700 shrink-0"
                                  aria-hidden="true"
                                />
                              ) : item.stageState === 'duplicate' ? (
                                <AlertCircle
                                  className="w-3.5 h-3.5 text-amber-700 shrink-0"
                                  aria-hidden="true"
                                />
                              ) : item.stageState === 'error' || item.stageState === 'unsupported' ? (
                                <AlertCircle
                                  className="w-3.5 h-3.5 text-red-700 shrink-0"
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span
                                className={
                                  item.stageState === 'uploaded' || item.stageState === 'ready'
                                    ? 'text-emerald-800'
                                    : item.stageState === 'duplicate'
                                      ? 'text-amber-800'
                                      : item.stageState === 'error' || item.stageState === 'unsupported'
                                        ? 'text-red-800'
                                        : 'text-slate-600'
                                }
                              >
                                {item.message}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              {canExtractStaged && item.uploadedDocId && (
                                <button
                                  type="button"
                                  disabled={extractingDocId !== null}
                                  onClick={() =>
                                    void runGeminiExtraction(
                                      item.uploadedDocId!,
                                      item.file.name,
                                      item.file,
                                    )
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-slate-900 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                                >
                                  <Sparkles className="w-3 h-3" aria-hidden="true" />
                                  {extractingDocId === item.uploadedDocId
                                    ? 'Extracting...'
                                    : 'Extract Draft Fields'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setStagedFiles((prev) =>
                                    prev.filter((r) => r.localId !== item.localId),
                                  )
                                }
                                aria-label={`Remove ${item.file.name}`}
                                className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Gemini Extraction Feedback & Structured Preview */}
      {extractError && (
        <div className="px-5 py-3.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-900 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{extractError}</span>
        </div>
      )}

      {extractionPreview && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Extracted Draft Invoice: {extractionPreview.invoice.inum}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Parsed from {extractionPreview.fileName} and saved to Cloud SQL with status{' '}
                <span className="font-mono text-slate-800">{extractionPreview.invoice.doc_status}</span>.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowRawExtractedJson((prev) => !prev)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                {showRawExtractedJson ? 'Hide Structured JSON' : 'View Structured JSON'}
              </button>
              <button
                type="button"
                onClick={onOpenReviewQueue}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
              >
                <span>Open in Review Queue</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="px-6 py-4 grid grid-cols-2 md:grid-cols-4 gap-4 border-b border-slate-200 bg-slate-50/40 text-xs">
            <div>
              <div className="text-slate-500">Supplier GSTIN</div>
              <div className="font-mono text-slate-900 mt-0.5">
                {extractionPreview.invoice.supplier_gstin}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Recipient GSTIN</div>
              <div className="font-mono text-slate-900 mt-0.5">
                {extractionPreview.invoice.recipient_gstin ?? 'B2C / Unregistered'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Invoice Date · FY · POS</div>
              <div className="font-mono tabular-nums text-slate-900 mt-0.5">
                {extractionPreview.invoice.idt} · {extractionPreview.invoice.fy} · POS {extractionPreview.invoice.pos}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Declared Total · Tax Engine Gate</div>
              <div className="font-mono tabular-nums text-slate-900 mt-0.5">
                ₹{extractionPreview.invoice.val} ·{' '}
                <span
                  className={
                    extractionPreview.validation?.valid ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'
                  }
                >
                  {extractionPreview.validation?.valid
                    ? 'PASS'
                    : `ISSUES (${extractionPreview.validation?.issues.length ?? 0})`}
                </span>
              </div>
            </div>
          </div>

          {showRawExtractedJson ? (
            <pre className="p-6 bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto max-h-80">
              {JSON.stringify(extractionPreview.invoice, null, 2)}
            </pre>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                    <th className="px-6 py-2">Description</th>
                    <th className="px-3 py-2">HSN</th>
                    <th className="px-3 py-2">UQC</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">Rate %</th>
                    <th className="px-3 py-2 text-right">Taxable</th>
                    <th className="px-3 py-2 text-right">IGST</th>
                    <th className="px-3 py-2 text-right">CGST</th>
                    <th className="px-6 py-2 text-right">SGST</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs font-mono tabular-nums">
                  {extractionPreview.invoice.lines.map((line) => (
                    <tr key={line.id}>
                      <td className="px-6 py-2 font-sans text-slate-900">{line.description}</td>
                      <td className="px-3 py-2 text-slate-700">{line.hsn || '—'}</td>
                      <td className="px-3 py-2 text-slate-600">{line.uqc}</td>
                      <td className="px-3 py-2 text-right text-slate-700">{line.qty}</td>
                      <td className="px-3 py-2 text-right text-slate-700">{line.rate}</td>
                      <td className="px-3 py-2 text-right text-slate-900">{line.txval}</td>
                      <td className="px-3 py-2 text-right text-slate-700">{line.iamt}</td>
                      <td className="px-3 py-2 text-right text-slate-700">{line.camt}</td>
                      <td className="px-6 py-2 text-right text-slate-700">{line.samt}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Independent File Hash Integrity Verifier */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              File Hash Verification Tool
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Select a local file or paste a 64-character SHA-256 digest to confirm byte-for-byte integrity against Cloud SQL records.
            </p>
          </div>
          <input
            ref={verifyFileInputRef}
            type="file"
            accept={ACCEPTED_EXTENSIONS}
            onChange={(e) => void handleVerifyFileSelection(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={isVerifying}
            onClick={() => {
              setVerifyTargetId('');
              verifyFileInputRef.current?.click();
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            Verify File Against Ledger
          </button>
        </div>

        <div className="px-6 py-4 flex flex-col md:flex-row items-stretch md:items-end gap-3">
          <label className="flex-1 space-y-1">
            <span className="block text-xs font-medium text-slate-600">
              SHA-256 Digest Lookup (64 hex chars)
            </span>
            <input
              type="text"
              value={manualHashInput}
              onChange={(e) => setManualHashInput(e.target.value)}
              placeholder="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
            />
          </label>
          <button
            type="button"
            disabled={isVerifying || manualHashInput.trim().length !== 64}
            onClick={() =>
              void runHashLookup(
                manualHashInput.trim().toLowerCase(),
                'Manual SHA-256 Input',
                verifyTargetId || undefined,
              )
            }
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            {isVerifying ? 'Checking...' : 'Check Hash'}
          </button>
        </div>

        {verifyOutcome && (
          <div className="px-6 pb-4">
            <div
              className={`px-4 py-3 border rounded-md text-xs space-y-1 ${
                verifyOutcome.status === 'matched' || verifyOutcome.status === 'exists'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : verifyOutcome.status === 'mismatch' || verifyOutcome.status === 'error'
                    ? 'bg-red-50 border-red-200 text-red-900'
                    : 'bg-slate-50 border-slate-200 text-slate-800'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                {verifyOutcome.status === 'matched' || verifyOutcome.status === 'exists' ? (
                  <FileCheck2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
                <span>{verifyOutcome.message}</span>
              </div>
              <div className="font-mono tabular-nums opacity-90">
                Source: {verifyOutcome.fileName} · SHA-256: {verifyOutcome.computedSha256}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Uploaded Documents Ledger */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Document Intake Ledger
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Immutable SHA-256 indexed records stored in PostgreSQL <span className="font-mono">documents</span>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={filterDirection}
              onChange={(e) => setFilterDirection(e.target.value as 'ALL' | InvoiceDirection)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-800"
            >
              <option value="ALL">All Directions</option>
              <option value="OUTWARD">OUTWARD</option>
              <option value="INWARD">INWARD</option>
            </select>

            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value as 'ALL' | DocumentSourceType)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-800"
            >
              <option value="ALL">All Formats</option>
              <option value="PDF">PDF</option>
              <option value="JPG">JPG</option>
              <option value="XLSX">XLSX</option>
              <option value="JSON">JSON</option>
            </select>

            <button
              type="button"
              onClick={() => void loadDocuments()}
              disabled={!isSignedIn || loadingDocs}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Refresh
            </button>
          </div>
        </div>

        {docsError && (
          <div className="px-6 py-3 text-xs text-red-700 bg-red-50 border-b border-slate-200">
            {docsError}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="px-6 py-2.5">Uploaded At</th>
                <th className="px-4 py-2.5">File Name</th>
                <th className="px-4 py-2.5">Direction</th>
                <th className="px-4 py-2.5">Format</th>
                <th className="px-4 py-2.5">SHA-256 Digest</th>
                <th className="px-4 py-2.5">Inspect</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-6 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {!isSignedIn ? (
                <tr>
                  <td colSpan={8} className="px-6 py-8 text-center text-slate-500">
                    Sign in with Google to view and upload documents in Cloud SQL.
                  </td>
                </tr>
              ) : loadingDocs ? (
                <tr>
                  <td colSpan={8} className="px-6 py-8 text-center text-slate-500">
                    Loading uploaded documents...
                  </td>
                </tr>
              ) : documents.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-8 text-center text-slate-500">
                    No documents uploaded yet. Drop a PDF, JPG, XLSX, or JSON file above to create the first hashed intake record.
                  </td>
                </tr>
              ) : (
                documents.map((doc) => {
                  const meta = doc.page_map ?? {};
                  const fileName =
                    typeof meta.fileName === 'string' ? meta.fileName : `${doc.source_type} Document`;
                  const sizeBytes =
                    typeof meta.fileSizeBytes === 'number' ? formatBytes(meta.fileSizeBytes) : null;
                  const pages = typeof meta.pages === 'number' ? `${meta.pages}p` : null;
                  const supportsExtraction = doc.source_type === 'PDF' || doc.source_type === 'JPG';

                  return (
                    <tr key={doc.id} className="hover:bg-slate-50/50">
                      <td className="px-6 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {new Date(doc.created_at).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-900 max-w-[220px] truncate">
                        {fileName}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                        {doc.direction}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-800 whitespace-nowrap">
                        {doc.source_type}
                      </td>
                      <td
                        className="px-4 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap"
                        title={doc.file_sha256}
                      >
                        {shortHash(doc.file_sha256)}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {[pages, sizeBytes].filter(Boolean).join(' · ') || 'Verified'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-800 whitespace-nowrap">
                        {doc.status}
                      </td>
                      <td className="px-6 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          {supportsExtraction && (
                            <button
                              type="button"
                              disabled={extractingDocId !== null}
                              onClick={() => void runGeminiExtraction(doc.id, fileName)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-900 hover:underline underline-offset-2 disabled:opacity-40 cursor-pointer"
                            >
                              <Sparkles className="w-3 h-3" aria-hidden="true" />
                              {extractingDocId === doc.id ? 'Extracting...' : 'Extract Draft'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => triggerRowVerification(doc)}
                            className="text-xs font-medium text-slate-600 hover:text-slate-900 underline-offset-2 hover:underline cursor-pointer"
                          >
                            Verify File
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
