const { test } = require('node:test');
const assert = require('node:assert/strict');
const compile = require('./compile.cjs');
const { FactSheet } = compile()('facts');
const { dedupeKeyFor } = compile()('dedupe');
const { buildBrief, formatBrief } = compile()('brief');

// All fixtures are synthetic.
const source = (at) => ({ kind: 'user', reference: 'synthetic', at });
const posting = {
  url: 'https://example.test/jobs/9?utm_source=share',
  company: 'Acme',
  title: 'AI Intern',
  location: 'Bengaluru',
  workArrangement: 'hybrid',
  deadline: '2026-12-15',
  requirements: [],
  capturedAt: '2026-12-01T00:00:00Z',
};
const record = (overrides = {}) => ({
  id: 'app-1',
  dedupeKey: dedupeKeyFor(posting),
  posting,
  status: 'discovered',
  checks: [],
  draftIds: [],
  history: [{ at: '2026-12-01T00:00:00Z', event: 'discovered' }],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  ...overrides,
});

test('a fresh ready posting shows readiness, no duplicates, no drafts, and drafting as next step', () => {
  const brief = buildBrief(record(), [record()], [], new FactSheet());
  assert.equal(brief.readiness.ready, true);
  assert.deepEqual(brief.duplicates, []);
  assert.equal(brief.duplicateSightings, 0);
  assert.deepEqual(brief.drafts, []);
  assert.equal(brief.nextStep, 'Ready to draft.');
  const text = formatBrief(brief);
  assert.match(text, /Acme - AI Intern \[discovered\]/);
  assert.match(text, /Location: Bengaluru, hybrid/);
  assert.match(text, /Deadline: 2026-12-15/);
  assert.match(text, /READINESS: READY to draft/);
  assert.match(text, /DUPLICATES: none seen/);
  assert.match(text, /DRAFTS: none/);
  assert.match(text, /NEXT: Ready to draft\./);
});

test('missing and failed requirements carry through with their actions', () => {
  const sheet = new FactSheet();
  sheet.add('grade', '8.5', source('2026-01-03'));
  sheet.add('grade', '8.1', source('2026-01-11'));
  const rec = record({
    posting: {
      ...posting,
      requirements: [
        { key: 'grade', description: 'CGPA on record' },
        { key: 'stipend', description: 'stipend expectation' },
        { key: 'graduation', description: 'graduating 2028', expected: 'may 2028' },
      ],
    },
  });
  sheet.add('graduation', 'June 2030', source('2026-11-01'));
  const brief = buildBrief(rec, [rec], [], sheet);
  assert.equal(brief.readiness.ready, false);
  assert.equal(brief.readiness.failed.length, 1);
  assert.equal(brief.nextStep, 'Blocked by 1 failed requirement(s).');
  const text = formatBrief(brief);
  assert.match(text, /READINESS: NOT ready/);
  assert.match(text, /BLOCKED +graduating 2028/);
  assert.match(text, /MISSING +grade .* resolve the conflicting values/);
  assert.match(text, /MISSING +stipend .* add this fact with a source/);
  assert.match(text, /NEXT: Blocked by 1 failed requirement/);
});

test('missing facts without a failure ask for the facts before drafting', () => {
  const rec = record({ posting: { ...posting, requirements: [{ key: 'stipend', description: 'stipend expectation' }] } });
  const brief = buildBrief(rec, [rec], [], new FactSheet());
  assert.equal(brief.nextStep, 'Add or resolve 1 missing fact(s) before drafting.');
});

test('other live records with the same dedupe key and repeat sightings are listed', () => {
  const rec = record({
    history: [
      { at: '2026-12-01T00:00:00Z', event: 'discovered' },
      { at: '2026-12-01T09:00:00Z', event: 'duplicate_seen', detail: 'https://example.test/jobs/9?ref=alert' },
    ],
  });
  const other = record({ id: 'app-2', status: 'exported' });
  const unrelated = record({ id: 'app-3', dedupeKey: 'different', status: 'discovered' });
  const brief = buildBrief(rec, [rec, other, unrelated], [], new FactSheet());
  assert.deepEqual(brief.duplicates, [{ id: 'app-2', status: 'exported' }]);
  assert.equal(brief.duplicateSightings, 1);
  const text = formatBrief(brief);
  assert.match(text, /DUPLICATE: same posting tracked as app-2 \[exported\]/);
  assert.match(text, /DUPLICATE: this posting was re-registered 1 time\(s\)/);
});

test('an unapproved draft with unverified claims asks for approval first', () => {
  const drafts = [{
    id: 'draft-1', applicationId: 'app-1', kind: 'cover_note', body: 'body',
    factsUsed: [], unresolvedClaims: ['stipend figure'], createdAt: '2026-12-01T10:00:00Z',
  }];
  const brief = buildBrief(record({ status: 'awaiting_approval' }), [record()], drafts, new FactSheet());
  assert.equal(brief.nextStep, 'Draft draft-1 awaits approval; 1 unverified claim(s) to confirm first.');
  const text = formatBrief(brief);
  assert.match(text, /draft-1 \(cover_note, 2026-12-01T10:00:00Z\) - awaiting approval, 1 unverified claim\(s\)/);
});

test('the latest approved draft is ready to export; an exported record is done', () => {
  const drafts = [
    { id: 'draft-1', applicationId: 'app-1', kind: 'cover_note', body: 'a', factsUsed: [], unresolvedClaims: [], createdAt: '2026-12-01T10:00:00Z' },
    { id: 'draft-2', applicationId: 'app-1', kind: 'form_answer', body: 'b', factsUsed: [], unresolvedClaims: [], createdAt: '2026-12-01T11:00:00Z', approvedAt: '2026-12-01T12:00:00Z', approvedBy: 'Sai' },
  ];
  const brief = buildBrief(record(), [record()], drafts, new FactSheet());
  assert.equal(brief.nextStep, 'Draft draft-2 approved by Sai; export when ready.');
  const text = formatBrief(brief);
  assert.match(text, /draft-2 \(form_answer, 2026-12-01T11:00:00Z\) - approved by Sai at 2026-12-01T12:00:00Z/);
  const exported = buildBrief(record({ status: 'exported' }), [record()], drafts, new FactSheet());
  assert.equal(exported.nextStep, 'Exported.');
});

test('withdrawn, skipped and ineligible records need no action', () => {
  for (const [status, expected] of [
    ['withdrawn', 'Withdrawn; nothing to do.'],
    ['skipped_duplicate', 'Skipped as a duplicate; nothing to do.'],
    ['ineligible', 'Ineligible: a requirement failed. Re-check if the posting changes.'],
  ]) {
    assert.equal(buildBrief(record({ status }), [record()], [], new FactSheet()).nextStep, expected);
  }
});
