import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rules = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');
const blueprint = JSON.parse(fs.readFileSync(new URL('./firebase-blueprint.json', import.meta.url), 'utf8'));

test('firestore.rules enforces default-deny safety net and verified bootstrap admins', () => {
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /'guiexeyt@gmail\.com'/);
  assert.match(rules, /'guihernandescavalcante@gmail\.com'/);
});

test('firestore.rules covers every collection declared in firebase-blueprint.json', () => {
  const paths = Object.keys(blueprint.firestore);
  assert.deepEqual(paths.sort(), [
    '/admins/{adminId}',
    '/portalCollections/{collectionId}',
    '/portalCollections/{collectionId}/questions/{questionId}',
  ]);
  assert.match(rules, /match \/admins\/\{adminId\}/);
  assert.match(rules, /match \/portalCollections\/\{collectionId\}/);
  assert.match(rules, /match \/questions\/\{questionId\}/);
});

test('firestore.rules synchronizes blueprint maxLength bounds and strict hasOnly checks', () => {
  const colProps = blueprint.entities.PortalCollection.properties;
  const qProps = blueprint.entities.PortalQuestion.properties;
  assert.match(rules, new RegExp(`data\\.name\\.size\\(\\) <= ${colProps.name.maxLength}`));
  assert.match(rules, new RegExp(`data\\.text\\.size\\(\\) <= ${qProps.text.maxLength}`));
  assert.match(rules, new RegExp(`val\\.size\\(\\) <= ${qProps.optionA.maxLength}`));
  assert.match(rules, /isValidMultipleChoicePayload\(data\)/);
  assert.match(rules, /isValidBooleanPayload\(data\)/);
  assert.match(rules, /\('option' \+ data\.correct\) in data/);
  assert.match(rules, /data\.correct in \['V', 'F'\]/);
  assert.match(rules, /data\.keys\(\)\.hasOnly\(\['name', 'visibility', 'createdBy', 'createdAt'\]\)/);
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /exists\(\/databases\/\$\(database\)\/documents\/portalCollections\/\$\(collectionId\)\)/);
});
