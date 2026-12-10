const { test } = require('node:test');
const assert = require('node:assert/strict');
const compile = require('./compile.cjs');
const { FactSheet } = compile()('facts');
const { buildOverview, formatOverview, daysUntil, localToday } = compile()('overview');

// All fixtures are synthetic.
const source = { kind: 'user', reference: 'synthetic', at: '2026-12-01' };
const posting = (overrides = {}) => ({
  url: 'https://example.test/jobs/1',
  company: 'Acme',
  title: 'AI Intern',
  requirements: [],
  capturedAt: '2026-12-01T00:00:00Z',
  ...overrides,
});
const record = (id, overrides = {}) => ({
  id,
  dedupeKey: `key-${id}`,
  posting: posting(),
  status: 'discovered',
  checks: [],
  draftIds: [],
  history: [],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  ...overrides,
});
const draft = (id, applicationId, unresolvedClaims = []) => ({
  id,
  applicationId,
  kind: 'cover_note',
  body: 'synthetic',
  factsUsed: [],
  unresolvedClaims,
  createdAt: '2026-12-05T00:00:00Z',
});

const today = '2026-12-10';

test('an empty tracker says how to start rather than showing empty sections', () => {
  const overview = buildOverview({ applications: [], drafts: [], sheet: new FactSheet(), today });
  assert.equal(overview.total, 0);
  const text = formatOverview(overview);
  assert.match(text, /No applications tracked yet/);
  assert.doesNotMatch(text, /AWAITING APPROVAL|DEADLINES/);
});

test('counts cover only the statuses in use, in pipeline order', () => {
  const applications = [
    record('a', { status: 'discovered' }),
    record('b', { status: 'exported' }),
    record('c', { status: 'exported' }),
  ];
  const overview = buildOverview({ applications, drafts: [], sheet: new FactSheet(), today });
  assert.deepEqual(overview.counts, [
    { status: 'discovered', count: 1 },
    { status: 'exported', count: 2 },
  ]);
  assert.match(formatOverview(overview), /Tracked: 3 application\(s\)/);
});

test('deadlines near and past are listed soonest first, and closed records are left out', () => {
  const applications = [
    record('late', { posting: posting({ deadline: '2026-12-08' }) }),
    record('soon', { posting: posting({ deadline: '2026-12-12' }) }),
    record('far', { posting: posting({ deadline: '2027-01-20' }) }),
    record('none', { posting: posting() }),
    record('done', { status: 'exported', posting: posting({ deadline: '2026-12-11' }) }),
  ];
  const overview = buildOverview({ applications, drafts: [], sheet: new FactSheet(), today });
  assert.deepEqual(overview.deadlines.map((entry) => [entry.id, entry.daysLeft]), [['late', -2], ['soon', 2]]);
  const text = formatOverview(overview);
  assert.match(text, /OVERDUE by 2 day\(s\)/);
  assert.match(text, /2 day\(s\) left/);
  // The horizon is a real bound: a deadline weeks away is not "near".
  const wide = buildOverview({ applications, drafts: [], sheet: new FactSheet(), today, horizonDays: 60 });
  assert.deepEqual(wide.deadlines.map((entry) => entry.id), ['late', 'soon', 'far']);
});

test('an approval waiting is listed first and named as the next step', () => {
  const applications = [
    record('waiting', { status: 'awaiting_approval', draftIds: ['d-1'] }),
    record('other', { posting: posting({ deadline: '2026-12-11' }) }),
  ];
  const overview = buildOverview({
    applications,
    drafts: [draft('d-1', 'waiting', ['cut response time by 40%'])],
    sheet: new FactSheet(),
    today,
  });
  assert.deepEqual(overview.awaitingApproval, [
    { id: 'waiting', company: 'Acme', title: 'AI Intern', draftId: 'd-1', unverifiedClaims: 1 },
  ]);
  assert.equal(overview.next.id, 'waiting');
  assert.match(formatOverview(overview), /AWAITING APPROVAL \(1\)[\s\S]*draft d-1, 1 unverified claim\(s\)/);
});

test('a failed requirement and a missing fact are separate sections', () => {
  const applications = [
    record('blocked', {
      posting: posting({ requirements: [{ key: 'graduation', description: 'graduating 2028', expected: 'may 2028' }] }),
    }),
    record('needs-fact', {
      posting: posting({ requirements: [{ key: 'stipend', description: 'stipend expectation' }] }),
    }),
  ];
  const sheet = new FactSheet();
  sheet.add('graduation', 'May 2031', source);
  const overview = buildOverview({ applications, drafts: [], sheet, today });
  assert.deepEqual(overview.blocked.map((entry) => [entry.id, entry.failed]), [['blocked', 1]]);
  assert.deepEqual(overview.waitingOnFacts.map((entry) => [entry.id, entry.facts]), [['needs-fact', ['stipend']]]);
  // Neither is ready to draft.
  assert.deepEqual(overview.readyToDraft, []);
  const text = formatOverview(overview);
  assert.match(text, /BLOCKED BY A REQUIREMENT \(1\)/);
  assert.match(text, /WAITING ON A FACT \(1\)[\s\S]*stipend/);
});

test('a fact added later moves an application from waiting to ready without re-registering', () => {
  const applications = [
    record('needs-fact', { posting: posting({ requirements: [{ key: 'stipend', description: 'stipend expectation' }] }) }),
  ];
  const before = buildOverview({ applications, drafts: [], sheet: new FactSheet(), today });
  assert.deepEqual(before.readyToDraft, []);
  const sheet = new FactSheet();
  sheet.add('stipend', 'yes, 25k per month', source);
  const after = buildOverview({ applications, drafts: [], sheet, today });
  assert.deepEqual(after.waitingOnFacts, []);
  assert.deepEqual(after.readyToDraft.map((entry) => entry.id), ['needs-fact']);
  assert.equal(after.next.id, 'needs-fact');
});

test('an approved draft shows up as ready to export, and an exported one drops out', () => {
  const applications = [record('approved', { status: 'approved', draftIds: ['d-9'] })];
  const overview = buildOverview({ applications, drafts: [draft('d-9', 'approved')], sheet: new FactSheet(), today });
  assert.deepEqual(overview.readyToExport, [{ id: 'approved', company: 'Acme', title: 'AI Intern', draftId: 'd-9' }]);
  assert.equal(overview.next.id, 'approved');
  assert.match(formatOverview(overview), /READY TO EXPORT \(1\)[\s\S]*draft d-9 approved/);

  const exported = buildOverview({
    applications: [record('approved', { status: 'exported', draftIds: ['d-9'] })],
    drafts: [draft('d-9', 'approved')],
    sheet: new FactSheet(),
    today,
  });
  assert.deepEqual(exported.readyToExport, []);
  assert.equal(exported.next, undefined);
  assert.match(formatOverview(exported), /nothing waiting/);
});

test('day distance is calendar-based, and today is the local day not the UTC one', () => {
  assert.equal(daysUntil('2026-12-10', '2026-12-10'), 0);
  assert.equal(daysUntil('2026-12-17', '2026-12-10'), 7);
  assert.equal(daysUntil('2026-12-03', '2026-12-10'), -7);
  // 1am local on the 10th is still the 9th in UTC for IST users.
  assert.equal(localToday(new Date(2026, 11, 10, 1, 0, 0)), '2026-12-10');
  assert.equal(localToday(new Date(2026, 0, 5, 23, 30, 0)), '2026-01-05');
});
