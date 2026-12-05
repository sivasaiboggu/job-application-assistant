const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const compile = require('./compile.cjs');
const { Store } = compile()('store');
const { FactSheet } = compile()('facts');
const { TemplateProvider, buildDraft } = compile()('drafting');
const { approveDraft, assertExportable } = compile()('approval');
const { dedupeKeyFor } = compile()('dedupe');

const dir = mkdtempSync(path.join(tmpdir(), 'jaa-store-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const posting = {
  url: 'https://example.com/careers?utm_source=share',
  company: 'Acme',
  title: 'AI Intern',
  requirements: [],
  capturedAt: '2026-11-19T00:00:00Z',
};

function applicationRecord(id, at) {
  return {
    id,
    dedupeKey: dedupeKeyFor(posting),
    posting,
    status: 'discovered',
    checks: [],
    draftIds: [],
    history: [{ at, event: 'discovered' }],
    createdAt: at,
    updatedAt: at,
  };
}

test('a reposted ad through a fresh link is one application, not two', () => {
  const store = new Store(path.join(dir, 'dedupe.json'));
  const first = store.addApplication(applicationRecord('a1', '2026-11-19T10:00:00Z'));
  assert.equal(first.duplicate, false);
  const second = store.addApplication(applicationRecord('a2', '2026-11-19T11:00:00Z'));
  assert.equal(second.duplicate, true);
  assert.equal(second.record.id, 'a1');
  assert.equal(store.applications().length, 1);
  assert.equal(store.applications()[0].history.at(-1).event, 'duplicate_seen');
});

test('the approval gate blocks export until a person approves the exact draft', () => {
  const store = new Store(path.join(dir, 'gate.json'));
  const sheet = new FactSheet();
  sheet.add('name', 'Aarav Sharma', { kind: 'user', reference: 'chat', at: '2026-11-17' });
  sheet.add('experience', '6 months internship experience', { kind: 'user', reference: 'chat', at: '2026-11-12' });
  const { record } = store.addApplication(applicationRecord('b1', '2026-11-19T10:00:00Z'));
  const draft = buildDraft(new TemplateProvider(), { application: record, kind: 'cover_note', sheet, at: '2026-11-19T10:05:00Z' }, 'd1');
  assert.deepEqual(draft.unresolvedClaims, []);
  store.addDraft(draft);
  assert.throws(() => assertExportable(draft), /not approved/);
  approveDraft(draft, record, 'Reviewer', '2026-11-19T10:06:00Z');
  assert.doesNotThrow(() => assertExportable(draft));
  assert.equal(record.status, 'approved');
});

test('a draft with an unsupported figure cannot be approved', () => {
  const store = new Store(path.join(dir, 'claims.json'));
  const { record } = store.addApplication(applicationRecord('c1', '2026-11-19T10:00:00Z'));
  const sheet = new FactSheet();
  sheet.add('experience', '6 months internship experience', { kind: 'user', reference: 'chat', at: '2026-11-12' });
  const draft = {
    id: 'd2',
    applicationId: record.id,
    kind: 'cover_note',
    body: 'I bring 3 years of experience.',
    factsUsed: [{ key: 'experience', value: '6 months internship experience' }],
    unresolvedClaims: [],
    createdAt: '2026-11-19T10:05:00Z',
  };
  const { verifyDraft } = compile()('drafting');
  const claims = verifyDraft(draft.body, draft.factsUsed);
  assert.equal(claims.length, 1);
  assert.match(claims[0], /unsupported claim "3 years"/);
  draft.unresolvedClaims = claims;
  store.addDraft(draft);
  assert.throws(() => approveDraft(draft, record, 'Reviewer', '2026-11-19T10:06:00Z'), /unverified claims/);
  assert.equal(record.status, 'discovered');
});

test('a withdrawn application does not block a fresh one for the same ad', () => {
  const store = new Store(path.join(dir, 'withdrawn.json'));
  const first = store.addApplication(applicationRecord('w1', '2026-11-19T10:00:00Z')).record;
  first.status = 'withdrawn';
  store.updateApplication(first);
  const again = store.addApplication(applicationRecord('w2', '2026-11-20T10:00:00Z'));
  assert.equal(again.duplicate, false);
  assert.equal(again.record.id, 'w2');
  assert.equal(store.applications().length, 2);
});

test('saved data survives a reload from the same file', () => {
  const file = path.join(dir, 'reload.json');
  const store = new Store(file);
  const { record } = store.addApplication(applicationRecord('r1', '2026-11-19T10:00:00Z'));
  store.addDraft({ id: 'rd1', applicationId: record.id, kind: 'cover_note', body: 'x', factsUsed: [], unresolvedClaims: [], createdAt: '2026-11-19T10:05:00Z' });
  const reopened = new Store(file);
  assert.equal(reopened.getApplication('r1').posting.company, 'Acme');
  assert.deepEqual(reopened.draftsFor('r1').map((d) => d.id), ['rd1']);
  assert.equal(reopened.getDraft('missing'), undefined);
});

test('updating an unknown application or draft fails instead of adding it', () => {
  const store = new Store(path.join(dir, 'unknown.json'));
  assert.throws(() => store.updateApplication(applicationRecord('nope', 't')), /unknown application nope/);
  assert.throws(() => store.updateDraft({ id: 'nope' }), /unknown draft nope/);
  assert.equal(store.applications().length, 0);
});

test('a blank approver is refused and leaves the draft and application untouched', () => {
  const store = new Store(path.join(dir, 'blank.json'));
  const { record } = store.addApplication(applicationRecord('p1', '2026-11-19T10:00:00Z'));
  const draft = { id: 'pd1', applicationId: 'p1', kind: 'cover_note', body: 'x', factsUsed: [], unresolvedClaims: [], createdAt: 't' };
  assert.throws(() => approveDraft(draft, record, '   ', 't2'), /approver name is required/);
  assert.equal(draft.approvedAt, undefined);
  assert.equal(draft.approvedBy, undefined);
  assert.equal(record.status, 'discovered');
  assert.equal(record.history.length, 1);
});

test('approval records who, when and the draft id in the history', () => {
  const store = new Store(path.join(dir, 'history.json'));
  const { record } = store.addApplication(applicationRecord('h1', '2026-11-19T10:00:00Z'));
  const draft = { id: 'hd1', applicationId: 'h1', kind: 'cover_note', body: 'x', factsUsed: [], unresolvedClaims: [], createdAt: 't' };
  approveDraft(draft, record, 'Reviewer', '2026-11-19T10:30:00Z');
  assert.equal(draft.approvedBy, 'Reviewer');
  assert.equal(draft.approvedAt, '2026-11-19T10:30:00Z');
  assert.equal(record.updatedAt, '2026-11-19T10:30:00Z');
  assert.deepEqual(record.history.at(-1), { at: '2026-11-19T10:30:00Z', event: 'approved', detail: 'draft hd1 approved by Reviewer' });
});

test('withdrawing closes an application with its reason and blocks revival', () => {
  const { withdrawApplication, assertNotWithdrawn } = compile()('approval');
  const rec = applicationRecord('w1', '2026-12-05T00:00:00Z');
  withdrawApplication(rec, ' took another offer ', '2026-12-05T01:00:00Z');
  assert.equal(rec.status, 'withdrawn');
  assert.deepEqual(rec.history.at(-1), { at: '2026-12-05T01:00:00Z', event: 'withdrawn', detail: 'took another offer' });
  assert.throws(() => assertNotWithdrawn(rec), /is withdrawn/);
  assert.throws(() => withdrawApplication(rec, '', 't'), /already withdrawn/);
  const done = applicationRecord('w2', '2026-12-05T00:00:00Z');
  done.status = 'exported';
  assert.throws(() => withdrawApplication(done, '', 't'), /already exported/);
  const open = applicationRecord('w3', '2026-12-05T00:00:00Z');
  withdrawApplication(open, '', 't');
  assert.equal(open.history.at(-1).detail, undefined);
});
