const { test } = require('node:test');
const assert = require('node:assert/strict');
const compile = require('./compile.cjs');
const { FactSheet } = compile()('facts');
const { assessReadiness, formatReadiness } = compile()('readiness');

// All fixtures are synthetic.
const source = (at) => ({ kind: 'user', reference: 'synthetic', at });
const record = (requirements) => ({
  id: 'app-1', dedupeKey: 'k', status: 'discovered', checks: [], draftIds: [], history: [],
  createdAt: 't', updatedAt: 't',
  posting: { url: 'https://example.test/1', company: 'Acme', title: 'Intern', requirements, capturedAt: 't' },
});

test('everything answered and matching is ready', () => {
  const sheet = new FactSheet();
  sheet.add('graduation', 'May 2028', source('2026-11-01'));
  const result = assessReadiness(record([{ key: 'graduation', description: 'graduating 2028', expected: 'may 2028' }]), sheet);
  assert.deepEqual(result, { ready: true, failed: [], missing: [] });
});

test('an absent fact and a contested fact are listed separately with the right action', () => {
  const sheet = new FactSheet();
  sheet.add('grade', '8.5', source('2026-01-03'));
  sheet.add('grade', '8.1', source('2026-01-11'));
  const rec = record([
    { key: 'grade', description: 'CGPA on record' },
    { key: 'stipend', description: 'stipend expectation' },
  ]);
  const result = assessReadiness(rec, sheet);
  assert.equal(result.ready, false);
  assert.deepEqual(result.missing.map((m) => [m.key, m.why]), [['grade', 'contested'], ['stipend', 'absent']]);
  const text = formatReadiness(rec, result);
  assert.match(text, /MISSING +grade .* resolve the conflicting values/);
  assert.match(text, /MISSING +stipend .* add this fact with a source/);
});

test('a failed requirement blocks even when every other fact is present', () => {
  const sheet = new FactSheet();
  sheet.add('graduation', 'June 2030', source('2026-11-01'));
  const rec = record([{ key: 'graduation', description: 'graduating 2028', expected: 'may 2028' }]);
  const result = assessReadiness(rec, sheet);
  assert.equal(result.ready, false);
  assert.equal(result.failed.length, 1);
  assert.match(formatReadiness(rec, result), /BLOCKED +graduating 2028 - mismatch/);
});

test('the same missing key is listed once, and a fact added later clears it', () => {
  const sheet = new FactSheet();
  const rec = record([
    { key: 'skills', description: 'knows React' },
    { key: 'skills', description: 'knows TypeScript' },
  ]);
  assert.equal(assessReadiness(rec, sheet).missing.length, 1);
  sheet.add('skills', 'React, TypeScript', source('2026-11-02'));
  assert.equal(assessReadiness(rec, sheet).ready, true);
});

test('a posting with no requirements is ready', () => {
  assert.equal(assessReadiness(record([]), new FactSheet()).ready, true);
});
