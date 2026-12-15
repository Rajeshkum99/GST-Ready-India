import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const rulesText = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const blueprint = JSON.parse(fs.readFileSync(path.join(root, 'firebase-blueprint.json'), 'utf8'));

test('firestore.rules covers every blueprint collection with Eight Pillars invariants', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2'/);
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.match(rulesText, /request\.auth\.token\.email_verified\s*==\s*true/);
  assert.match(rulesText, /isValidId\(/);
  assert.match(rulesText, /existing\(\)\.status != 'ARCHIVED'/);

  const paths = Object.keys(blueprint.firestore ?? {});
  assert.ok(paths.includes('/users/{userId}/private/profile'));
  assert.ok(paths.includes('/users/{userId}/docAnalyses/{analysisId}'));
  assert.ok(paths.includes('/users/{userId}/complianceNotes/{noteId}'));

  for (const colPath of paths) {
    assert.ok(rulesText.includes(`match ${colPath}`), `Missing rule match block for ${colPath}`);
  }
  assert.match(rulesText, /allow get:.*resource == null \|\| existing\(\)\.ownerId == request\.auth\.uid/);
});

test('blueprint maxLength limits synchronize with firestore.rules checks', () => {
  const docEntity = blueprint.entities.DocAnalysisNote.properties;
  const noteEntity = blueprint.entities.ComplianceNote.properties;

  assert.ok(rulesText.includes(`fileName.size() <= ${docEntity.fileName.maxLength}`));
  assert.ok(rulesText.includes(`summary.size() <= ${docEntity.summary.maxLength}`));
  assert.ok(rulesText.includes(`title.size() <= ${noteEntity.title.maxLength}`));
  assert.ok(rulesText.includes(`body.size() <= ${noteEntity.body.maxLength}`));
});
