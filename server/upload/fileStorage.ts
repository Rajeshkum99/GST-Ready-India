import fs from 'node:fs/promises';
import path from 'node:path';
import type { DocumentSourceType } from '../../src/db/schema.ts';
import { computeSha256Hex, isValidSha256Hex } from './fileValidator.ts';

const UPLOADS_DIR = path.resolve(process.cwd(), '.uploads');

const EXT_MAP: Record<DocumentSourceType, string> = {
  PDF: 'pdf',
  JPG: 'jpg',
  XLSX: 'xlsx',
  JSON: 'json',
};

function resolveConfinedPath(sha256: string, sourceType: DocumentSourceType): string {
  const normalized = sha256.trim().toLowerCase();
  if (!isValidSha256Hex(normalized)) {
    throw new Error('Invalid SHA-256 identifier for stored file.');
  }
  const ext = EXT_MAP[sourceType];
  if (!ext) {
    throw new Error(`Unsupported source type: ${String(sourceType)}`);
  }
  const targetPath = path.resolve(UPLOADS_DIR, `${normalized}.${ext}`);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('Invalid confined upload path.');
  }
  return targetPath;
}

export async function saveUploadedFileBytes(
  sha256: string,
  sourceType: DocumentSourceType,
  buffer: Buffer,
): Promise<string> {
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  const targetPath = resolveConfinedPath(sha256, sourceType);
  await fs.writeFile(targetPath, buffer);
  return targetPath;
}

export async function readUploadedFileBytes(
  sha256: string,
  sourceType: DocumentSourceType,
): Promise<Buffer | null> {
  const targetPath = resolveConfinedPath(sha256, sourceType);
  try {
    const buffer = await fs.readFile(targetPath);
    const actualSha256 = computeSha256Hex(buffer);
    if (actualSha256 !== sha256.trim().toLowerCase()) {
      throw new Error('Stored file failed SHA-256 integrity verification on read.');
    }
    return buffer;
  } catch (error: unknown) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'ENOENT'
    ) {
      return null;
    }
    throw error;
  }
}
