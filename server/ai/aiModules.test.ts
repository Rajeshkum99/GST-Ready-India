import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveSupportedDocumentType,
  validateDocumentSignature,
} from './documentAnalyzer.ts';
import { cosineSimilarity } from './semanticSearch.ts';
import { AUDIT_RISK_RUBRIC } from './complianceDecisions.ts';

test('resolveSupportedDocumentType maps PDF, DOCX, XLSX, and PPTX extensions', () => {
  assert.deepEqual(resolveSupportedDocumentType('GSTR2B.PDF'), {
    ext: '.pdf',
    mimeType: 'application/pdf',
  });
  assert.deepEqual(resolveSupportedDocumentType('BoardNote.docx'), {
    ext: '.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  assert.deepEqual(resolveSupportedDocumentType('Register.xlsx'), {
    ext: '.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  assert.deepEqual(resolveSupportedDocumentType('AuditDeck.pptx'), {
    ext: '.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  assert.throws(() => resolveSupportedDocumentType('archive.exe'), /Unsupported file format/);
});

test('validateDocumentSignature enforces %PDF and PK OOXML ZIP headers', () => {
  assert.doesNotThrow(() =>
    validateDocumentSignature(Buffer.from('%PDF-1.7\n...'), '.pdf'),
  );
  assert.throws(
    () => validateDocumentSignature(Buffer.from('<html>not pdf</html>'), '.pdf'),
    /valid PDF/,
  );

  assert.doesNotThrow(() =>
    validateDocumentSignature(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14]), '.xlsx'),
  );
  assert.doesNotThrow(() =>
    validateDocumentSignature(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14]), '.docx'),
  );
  assert.throws(
    () => validateDocumentSignature(Buffer.from('plain text masquerading as xlsx'), '.xlsx'),
    /valid .XLSX/,
  );
});

test('cosineSimilarity computes exact unit, orthogonal, and zero-vector values', () => {
  assert.equal(Math.round(cosineSimilarity([1, 0, 0], [1, 0, 0]) * 1e6) / 1e6, 1);
  assert.equal(cosineSimilarity([1, 0, 0], [0, 1, 0]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 2]), 0);
  assert.ok(cosineSimilarity([3, 4], [6, 8]) > 0.9999);
});

test('AUDIT_RISK_RUBRIC contains four calibrated risk levels', () => {
  assert.equal(AUDIT_RISK_RUBRIC.length, 4);
  assert.ok(AUDIT_RISK_RUBRIC[0].startsWith('Low Risk:'));
  assert.ok(AUDIT_RISK_RUBRIC[3].startsWith('Critical Audit Risk:'));
});
