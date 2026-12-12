import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSha256Hex,
  detectSourceType,
  isValidSha256Hex,
  validateFileMagicBytes,
} from './fileValidator.ts';

test('computeSha256Hex produces deterministic 64-char hex digest', () => {
  const buf = Buffer.from('{"inum":"NST/001","val":1180}');
  const hash = computeSha256Hex(buf);
  assert.equal(hash.length, 64);
  assert.equal(isValidSha256Hex(hash), true);
  assert.equal(hash, computeSha256Hex(buf));
  assert.equal(isValidSha256Hex('not-a-hash'), false);
});

test('detectSourceType recognizes PDF, JPG, XLSX, and JSON', () => {
  assert.equal(detectSourceType('invoice.pdf', 'application/pdf'), 'PDF');
  assert.equal(detectSourceType('scan.jpeg', 'image/jpeg'), 'JPG');
  assert.equal(detectSourceType('register.xlsx', 'application/octet-stream'), 'XLSX');
  assert.equal(detectSourceType('gstr.json', 'application/json'), 'JSON');
  assert.equal(detectSourceType('script.exe', 'application/octet-stream'), null);
});

test('validateFileMagicBytes validates PDF, JPG, XLSX, and JSON signatures and blocks spoofed payloads', () => {
  const pdfOk = validateFileMagicBytes(
    Buffer.from('%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Type /Page >> endobj'),
    'PDF',
  );
  assert.equal(pdfOk.valid, true);
  assert.equal(pdfOk.pageMapMeta.pages, 2);

  const pdfFake = validateFileMagicBytes(Buffer.from('<html>not pdf</html>'), 'PDF');
  assert.equal(pdfFake.valid, false);

  const jpgOk = validateFileMagicBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), 'JPG');
  assert.equal(jpgOk.valid, true);

  const jpgFake = validateFileMagicBytes(Buffer.from('PNG_DATA'), 'JPG');
  assert.equal(jpgFake.valid, false);

  const xlsxOk = validateFileMagicBytes(
    Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('xl/workbook.xml')]),
    'XLSX',
  );
  assert.equal(xlsxOk.valid, true);

  const xlsxFake = validateFileMagicBytes(Buffer.from('plain csv text'), 'XLSX');
  assert.equal(xlsxFake.valid, false);

  const jsonOk = validateFileMagicBytes(Buffer.from('{"b2b":[{"inum":"INV01"}]}'), 'JSON');
  assert.equal(jsonOk.valid, true);
  assert.equal(jsonOk.pageMapMeta.jsonRootType, 'object');

  const jsonBad = validateFileMagicBytes(Buffer.from('{invalid json'), 'JSON');
  assert.equal(jsonBad.valid, false);
});
