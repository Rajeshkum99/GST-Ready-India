import type { LocalBackupBundle } from './localBackup.ts';

export interface DriveBackupFile {
  id: string;
  name: string;
  size?: string;
  modifiedTime: string;
}

const FOLDER_NAME = 'GST Ledger Backups';

async function driveJsonFetch<T>(url: string, accessToken: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errMsg =
      (data as { error?: { message?: string } } | null)?.error?.message ||
      `Google Drive API request failed (${res.status}).`;
    throw new Error(errMsg);
  }
  return data as T;
}

async function ensureBackupFolderId(accessToken: string): Promise<string> {
  const query = encodeURIComponent(
    `mimeType = 'application/vnd.google-apps.folder' and name = '${FOLDER_NAME}' and trashed = false`,
  );
  const existing = await driveJsonFetch<{ files?: { id: string; name: string }[] }>(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name)&spaces=drive`,
    accessToken,
  );
  if (existing.files && existing.files.length > 0) {
    return existing.files[0].id;
  }

  const created = await driveJsonFetch<{ id: string }>(
    'https://www.googleapis.com/drive/v3/files',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    },
  );
  return created.id;
}

export async function listDriveBackups(accessToken: string): Promise<DriveBackupFile[]> {
  const query = encodeURIComponent(
    "trashed = false and mimeType = 'application/json' and name contains 'gst-ledger-backup'",
  );
  const res = await driveJsonFetch<{ files?: DriveBackupFile[] }>(
    `https://www.googleapis.com/drive/v3/files?q=${query}&orderBy=modifiedTime desc&fields=files(id,name,size,modifiedTime)&pageSize=20`,
    accessToken,
  );
  return res.files ?? [];
}

export async function uploadBackupToDrive(
  accessToken: string,
  bundle: LocalBackupBundle,
): Promise<DriveBackupFile> {
  const folderId = await ensureBackupFolderId(accessToken);
  const stamp = bundle.exportedAt.replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `gst-ledger-backup-${stamp}.json`;

  const metadata = {
    name: fileName,
    mimeType: 'application/json',
    parents: [folderId],
    description: `GST Ledger verified backup (${bundle.activeGstin}) SHA-256: ${bundle.payloadSha256}`,
  };

  const boundary = `gst_ledger_${Date.now()}`;
  const multipartBody = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json',
    '',
    JSON.stringify(bundle, null, 2),
    `--${boundary}--`,
  ].join('\r\n');

  return driveJsonFetch<DriveBackupFile>(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,modifiedTime',
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    },
  );
}

export async function downloadDriveBackup(
  accessToken: string,
  fileId: string,
): Promise<unknown> {
  return driveJsonFetch<unknown>(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    accessToken,
  );
}

export async function deleteDriveBackup(
  accessToken: string,
  fileId: string,
): Promise<void> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to delete backup from Google Drive (${res.status}).`);
  }
}
