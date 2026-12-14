const { test } = require('node:test');
const assert = require('node:assert/strict');
const compile = require('./compile.cjs');
const { FactSheet } = compile()('facts');
const { buildFactReport, formatFactReport } = compile()('fact-report');

// All fixtures are synthetic.
const user = (at, reference = 'synthetic') => ({ kind: 'user', reference, at });

test('an empty sheet says how to add the first fact', () => {
  const sheet = new FactSheet();
  assert.deepEqual(buildFactReport(sheet).groups, []);
  assert.match(formatFactReport(buildFactReport(sheet)), /No facts recorded yet/);
  assert.match(formatFactReport(buildFactReport(sheet, { key: 'stipend' }), { key: 'stipend' }), /No facts recorded for "stipend"/);
});

test('each key lists its live value with the source it came from', () => {
  const sheet = new FactSheet();
  sheet.add('graduation', 'May 2028', user('2026-10-23T10:00:00Z', 'chat'));
  sheet.add('cgpa', '8.5', { kind: 'document', reference: 'transcript.pdf', at: '2026-11-02T00:00:00Z' });
  const report = buildFactReport(sheet);
  assert.deepEqual(report.groups.map((group) => group.key), ['cgpa', 'graduation']);
  const text = formatFactReport(report);
  assert.match(text, /^2 keys, 2 facts, no conflicts$/m);
  assert.match(text, /graduation\n  May 2028 {2}\(user chat, 2026-10-23\)/);
  assert.match(text, /cgpa\n  8\.5 {2}\(document transcript\.pdf, 2026-11-02\)/);
});

test('a key whose live values disagree is marked contested and shows both', () => {
  const sheet = new FactSheet();
  sheet.add('cgpa', '8.5', user('2026-01-03T00:00:00Z', 'chat'));
  sheet.add('cgpa', '8.1', user('2026-01-11T00:00:00Z', 'form'));
  const report = buildFactReport(sheet);
  assert.deepEqual(report.contestedKeys, ['cgpa']);
  const text = formatFactReport(report);
  assert.match(text, /1 contested \(cgpa\)/);
  assert.match(text, /cgpa {2}CONTESTED - 2 live values/);
  // Both values stay visible: the sheet never picks one silently.
  assert.match(text, /8\.5 {2}\(user chat, 2026-01-03\)/);
  assert.match(text, /8\.1 {2}\(user form, 2026-01-11\)/);
  assert.match(text, /Resolve a contested key with supersede-fact/);
});

test('a superseded value is kept but never shown as live', () => {
  const sheet = new FactSheet();
  sheet.add('graduation', 'May 2027', user('2026-09-01T00:00:00Z'));
  sheet.supersede('graduation', 'May 2027', 'May 2028', user('2026-10-23T00:00:00Z'));
  const report = buildFactReport(sheet);
  const group = report.groups[0];
  assert.deepEqual(group.live.map((entry) => entry.value), ['May 2028']);
  assert.deepEqual(group.superseded.map((entry) => entry.value), ['May 2027']);
  assert.equal(group.contested, false);
  const text = formatFactReport(report);
  assert.match(text, /superseded by May 2028: May 2027 {2}\(user synthetic, 2026-09-01\)/);
  assert.match(text, /no conflicts/);
});

test('filtering to one key shows only that key and its own fact count', () => {
  const sheet = new FactSheet();
  sheet.add('graduation', 'May 2028', user('2026-10-23T00:00:00Z'));
  sheet.add('stipend', '25k per month', user('2026-10-24T00:00:00Z'));
  const report = buildFactReport(sheet, { key: 'stipend' });
  assert.deepEqual(report.groups.map((group) => group.key), ['stipend']);
  assert.equal(report.totalFacts, 1);
  const text = formatFactReport(report, { key: 'stipend' });
  assert.match(text, /^1 key, 1 fact, no conflicts$/m);
  assert.doesNotMatch(text, /graduation/);
});

test('a source date without a time is printed as written, not dropped', () => {
  const sheet = new FactSheet();
  sheet.add('notice', '30 days', { kind: 'form', reference: 'offer-letter', at: '2026-11-30' });
  const text = formatFactReport(buildFactReport(sheet));
  assert.match(text, /\(form offer-letter, 2026-11-30\)/);
});
