import crypto from 'node:crypto';
import path from 'node:path';
import type { DocumentSourceType } from '../../src/db/schema.ts';

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

export function isValidSha256Hex(value: string): boolean {
  return SHA256_HEX_REGEX.test(value.trim().toLowerCase());
}

export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function detectSourceType(
  filename: string,
  mimeType: string,
): DocumentSourceType | null {
  const ext = path.extname(filename).toLowerCase();
  const mime = mimeType.toLowerCase();

  if (ext === '.pdf' || mime === 'application/pdf') {
    return 'PDF';
  }
  if (ext === '.jpg' || ext === '.jpeg' || mime === 'image/jpeg' || mime === 'image/jpg') {
    return 'JPG';
  }
  if (
    ext === '.xlsx' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    return 'XLSX';
  }
  if (ext === '.json' || mime === 'application/json' || mime === 'text/json') {
    return 'JSON';
  }
  return null;
}

function parseJpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 8 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    // SOF0 (0xC0) or SOF2 (0xC2)
    if (marker === 0xc0 || marker === 0xc2) {
      const height = buffer.readUInt16BE(offset + 5);
      const width = buffer.readUInt16BE(offset + 7);
      return { width, height };
    }
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (offset + 3 >= buffer.length) {
      break;
    }
    const segmentLength = buffer.readUInt16BE(offset + 2);
    if (segmentLength < 2) {
      break;
    }
    offset += 2 + segmentLength;
  }
  return null;
}

export function validateFileMagicBytes(
  buffer: Buffer,
  sourceType: DocumentSourceType,
): { valid: boolean; reason?: string; pageMapMeta: Record<string, unknown> } {
  if (buffer.length === 0) {
    return {
      valid: false,
      reason: 'Uploaded file is empty (0 bytes).',
      pageMapMeta: {},
    };
  }

  switch (sourceType) {
    case 'PDF': {
      const header = buffer.subarray(0, 5).toString('ascii');
      if (header !== '%PDF-') {
        return {
          valid: false,
          reason: 'File does not contain a valid %PDF- header signature.',
          pageMapMeta: {},
        };
      }
      const textSample = buffer.toString('latin1');
      const pageMatches = textSample.match(/\/Type\s*\/Page\b(?!s)/g);
      const pageCount = pageMatches && pageMatches.length > 0 ? pageMatches.length : 1;
      return {
        valid: true,
        pageMapMeta: {
          pages: pageCount,
          formatSignature: '%PDF-',
        },
      };
    }

    case 'JPG': {
      if (
        buffer.length < 3 ||
        buffer[0] !== 0xff ||
        buffer[1] !== 0xd8 ||
        buffer[2] !== 0xff
      ) {
        return {
          valid: false,
          reason: 'File does not contain a valid JPEG (FFD8FF) signature.',
          pageMapMeta: {},
        };
      }
      const dims = parseJpegDimensions(buffer);
      return {
        valid: true,
        pageMapMeta: {
          pages: 1,
          ...(dims ? { width: dims.width, height: dims.height } : {}),
        },
      };
    }

    case 'XLSX': {
      const isZip =
        buffer.length >= 4 &&
        buffer[0] === 0x50 &&
        buffer[1] === 0x4b &&
        buffer[2] === 0x03 &&
        buffer[3] === 0x04;
      if (!isZip) {
        return {
          valid: false,
          reason: 'XLSX file does not contain a valid OpenXML ZIP (PK) header.',
          pageMapMeta: {},
        };
      }
      const hasOpenXmlMarker =
        buffer.includes(Buffer.from('[Content_Types].xml')) ||
        buffer.includes(Buffer.from('xl/'));
      if (!hasOpenXmlMarker) {
        return {
          valid: false,
          reason: 'ZIP archive is missing XLSX OpenXML workbook markers.',
          pageMapMeta: {},
        };
      }
      return {
        valid: true,
        pageMapMeta: {
          pages: 1,
          container: 'OOXML',
        },
      };
    }

    case 'JSON': {
      let parsed: unknown;
      try {
        const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
        parsed = JSON.parse(text);
      } catch {
        return {
          valid: false,
          reason: 'JSON file could not be parsed as valid UTF-8 JSON.',
          pageMapMeta: {},
        };
      }
      if (parsed === null || typeof parsed !== 'object') {
        return {
          valid: false,
          reason: 'JSON invoice payload must be a JSON object or array.',
          pageMapMeta: {},
        };
      }
      const topLevelKeys = Array.isArray(parsed)
        ? []
        : Object.keys(parsed as Record<string, unknown>).slice(0, 12);
      const recordCount = Array.isArray(parsed) ? parsed.length : 1;
      return {
        valid: true,
        pageMapMeta: {
          pages: 1,
          jsonRootType: Array.isArray(parsed) ? 'array' : 'object',
          recordCount,
          topLevelKeys,
        },
      };
    }
  }
}
