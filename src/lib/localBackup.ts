import type {
  AuditEvent,
  GstinProfile,
  InvoiceWithLines,
  UploadedDocument,
} from '../types/gst.ts';

export interface LocalBackupBundle {
  schemaVersion: 1;
  exportedAt: string;
  exportedBy: string;
  activeGstin: string;
  payloadSha256: string;
  data: {
    gstin_profiles: GstinProfile[];
    documents: UploadedDocument[];
    invoices: InvoiceWithLines[];
    audit_events: AuditEvent[];
  };
}

const DB_NAME = 'gst_ledger_local_pc_store';
const DB_VERSION = 1;
const STORE_NAME = 'snapshots';
const LATEST_KEY = 'latest_snapshot';

async function computePayloadSha256(data: LocalBackupBundle['data']): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(data));
  const digest = await window.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function createVerifiedBackupBundle(params: {
  exportedBy: string;
  activeGstin: string;
  data: LocalBackupBundle['data'];
}): Promise<LocalBackupBundle> {
  const payloadSha256 = await computePayloadSha256(params.data);
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    exportedBy: params.exportedBy,
    activeGstin: params.activeGstin,
    payloadSha256,
    data: params.data,
  };
}

export async function verifyBackupBundle(
  bundle: unknown,
): Promise<{ valid: true; bundle: LocalBackupBundle } | { valid: false; error: string }> {
  if (!bundle || typeof bundle !== 'object') {
    return { valid: false, error: 'Backup file is not a valid JSON object.' };
  }
  const obj = bundle as Partial<LocalBackupBundle>;
  if (obj.schemaVersion !== 1 || !obj.data || typeof obj.payloadSha256 !== 'string') {
    return { valid: false, error: 'Unsupported or incomplete backup bundle format.' };
  }
  if (
    !Array.isArray(obj.data.gstin_profiles) ||
    !Array.isArray(obj.data.documents) ||
    !Array.isArray(obj.data.invoices) ||
    !Array.isArray(obj.data.audit_events)
  ) {
    return { valid: false, error: 'Backup bundle is missing required GST ledger tables.' };
  }
  const recomputed = await computePayloadSha256(obj.data);
  if (recomputed !== obj.payloadSha256) {
    return {
      valid: false,
      error: 'Backup integrity check failed: SHA-256 digest does not match payload.',
    };
  }
  return { valid: true, bundle: obj as LocalBackupBundle };
}

function openLocalDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to open local IndexedDB.'));
  });
}

export async function saveSnapshotToLocalBrowserDb(bundle: LocalBackupBundle): Promise<void> {
  const db = await openLocalDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(bundle, LATEST_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to write local snapshot.'));
    });
  } finally {
    db.close();
  }
}

export async function loadSnapshotFromLocalBrowserDb(): Promise<LocalBackupBundle | null> {
  const db = await openLocalDb();
  try {
    return await new Promise<LocalBackupBundle | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(LATEST_KEY);
      req.onsuccess = () => resolve((req.result as LocalBackupBundle | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('Failed to read local snapshot.'));
    });
  } finally {
    db.close();
  }
}

export async function saveBundleToPcFile(bundle: LocalBackupBundle): Promise<string> {
  const fileName = `gst-ledger-backup-${bundle.exportedAt.slice(0, 10)}.json`;
  const jsonText = JSON.stringify(bundle, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json' });

  const picker = (window as unknown as {
    showSaveFilePicker?: (opts: unknown) => Promise<{
      name: string;
      createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>;
    }>;
  }).showSaveFilePicker;

  if (typeof picker === 'function') {
    try {
      const handle = await picker({
        suggestedName: fileName,
        types: [
          {
            description: 'GST Ledger JSON Backup',
            accept: { 'application/json': ['.json'] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return handle.name;
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Save to PC cancelled.');
      }
      // Fall through to standard anchor download if showSaveFilePicker is blocked inside iframe
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return fileName;
}
