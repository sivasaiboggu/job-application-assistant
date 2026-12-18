const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const dir = mkdtempSync(path.join(tmpdir(), 'jaa-cli-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

// Compile once, then drive the compiled CLI exactly as a user would.
const compile = require('./compile.cjs');
const tsc = require.resolve('typescript/bin/tsc');
const out = mkdtempSync(path.join(tmpdir(), 'jaa-cli-build-'));
process.on('exit', () => rmSync(out, { recursive: true, force: true }));
compile();
execFileSync(process.execPath, [tsc, '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck',
  '--outDir', out, ...['model', 'facts', 'dedupe', 'eligibility', 'store', 'drafting', 'approval', 'intake', 'fact-intake', 'tracker', 'tracker-import', 'overview', 'fact-report', 'readiness', 'brief', 'cli']
    .map((name) => path.join(__dirname, '..', 'src', `${name}.ts`))]);
const cli = path.join(out, 'cli.js');

const storeFile = path.join(dir, 'data.json');
const factsFile = path.join(dir, 'facts.json');
const postingFile = path.join(dir, 'posting.json');
writeFileSync(factsFile, JSON.stringify([
  { key: 'name', value: 'Aarav Sharma', source: { kind: 'user', reference: 'chat', at: '2026-11-17' } },
  { key: 'graduation', value: 'May 2028', source: { kind: 'user', reference: 'chat', at: '2026-10-23' } },
]));
writeFileSync(postingFile, JSON.stringify({
  url: 'https://example.com/jobs/9?utm_source=share',
  company: 'Acme',
  title: 'AI Intern',
  requirements: [{ key: 'graduation', description: 'graduating 2028', expected: 'may 2028' }],
  capturedAt: '2026-11-19T00:00:00Z',
}));

function run(...args) {
  return execFileSync(process.execPath, [cli, ...args], {
    env: { ...process.env, JAA_STORE: storeFile, JAA_FACTS: factsFile },
    encoding: 'utf8',
  });
}

function runFailed(...args) {
  try {
    run(...args);
    return null;
  } catch (error) {
    return error;
  }
}

// Drives the CLI against a different store file (import scenarios start from
// an empty tracker) and returns the full result instead of throwing.
function runOn(store, ...args) {
  return spawnSync(process.execPath, [cli, ...args], {
    env: { ...process.env, JAA_STORE: store, JAA_FACTS: factsFile },
    encoding: 'utf8',
  });
}

test('end to end: register, check, draft, gate blocks export, approve, export', () => {
  const added = run('add-posting', postingFile);
  const appId = /registered (\S+)/.exec(added)[1];

  const again = run('add-posting', postingFile);
  assert.match(again, new RegExp(`duplicate of ${appId}`));

  const checked = run('check', appId);
  assert.match(checked, /PASS +graduating 2028/);
  assert.match(checked, /status: checked/);

  const drafted = run('draft', appId);
  const draftId = /draft (\S+) awaiting approval/.exec(drafted)[1];
  assert.match(drafted, /May 2028/);

  const blocked = runFailed('export', draftId);
  assert.ok(blocked, 'export before approval must fail');
  assert.match(String(blocked.stderr), /not approved/);

  run('approve', draftId, '--by', 'Reviewer');
  const exported = run('export', draftId);
  assert.match(exported, /Application: AI Intern at Acme/);

  const listed = run('list');
  assert.match(listed, new RegExp(`${appId} +exported`));
});

test('add-posting-text registers a labelled text posting and refuses an incomplete one', () => {
  const good = path.join(dir, 'posting.txt');
  writeFileSync(good, 'Company: Textco\nTitle: Backend Intern\nURL: https://textco.test/jobs/1\nRequires: graduation | graduating 2028 | may 2028\n');
  assert.match(run('add-posting-text', good), /registered \S+/);

  const bad = path.join(dir, 'bad.txt');
  writeFileSync(bad, 'Company: Textco\n');
  const failure = runFailed('add-posting-text', bad);
  assert.ok(failure, 'incomplete posting must exit non-zero');
  assert.match(String(failure.stderr), /cannot register: missing title/);
  assert.match(String(failure.stderr), /cannot register: missing url/);
});

test('history shows the application events and list orders by deadline', () => {
  const lines = run('list').trim().split('\n');
  assert.match(lines.at(-1), / exported /, 'closed applications are listed last');
  const appId = lines.at(-1).split(' ')[0];
  assert.match(run('history', appId), /discovered[\s\S]*exported/);
  assert.ok(runFailed('history', 'app-missing'), 'unknown application must fail');
});

test('export-tracker writes csv and md files and refuses a bad format', () => {
  const { readFileSync } = require('node:fs');
  const csvFile = path.join(dir, 'tracker.csv');
  const mdFile = path.join(dir, 'tracker.md');
  assert.match(run('export-tracker', 'csv', csvFile), /wrote \d+ applications/);
  run('export-tracker', 'md', mdFile);
  assert.match(readFileSync(csvFile, 'utf8'), /^id,status,deadline,/);
  assert.match(readFileSync(mdFile, 'utf8'), /^\| id \| status/);
  assert.ok(runFailed('export-tracker', 'xlsx', csvFile));
});

test('import-tracker round-trips an export and skips what is already tracked', () => {
  const csvFile = path.join(dir, 'roundtrip.csv');
  run('export-tracker', 'csv', csvFile);
  // Every exported row is already in this store, so nothing new comes back.
  assert.match(run('import-tracker', csvFile), /imported 0 new, [1-9]\d* already tracked/);

  // A fresh row joins in, and a re-import sees it as a duplicate.
  const extra = path.join(dir, 'extra.csv');
  writeFileSync(extra, 'id,status,deadline,company,title,location,url,updated\n,discovered,,Newco,Platform Intern,Bengaluru,https://newco.test/jobs/1,\n');
  assert.match(run('import-tracker', extra), /imported 1 new, 0 already tracked/);
  assert.match(run('import-tracker', extra), /imported 0 new, 1 already tracked/);
  assert.match(run('list'), /Newco - Platform Intern/);
});

test('import-tracker strips the spreadsheet apostrophe guard back off', () => {
  const storeA = path.join(dir, 'guard-a.json');
  const posting = path.join(dir, 'guard.json');
  writeFileSync(posting, JSON.stringify({
    url: 'https://guard.test/jobs/1',
    company: '=HYPERLINK Co',
    title: 'Intern',
    requirements: [],
    capturedAt: '2026-12-07T00:00:00Z',
  }));
  assert.equal(runOn(storeA, 'add-posting', posting).status, 0);
  const csvFile = path.join(dir, 'guard.csv');
  assert.equal(runOn(storeA, 'export-tracker', 'csv', csvFile).status, 0);
  assert.match(readFileSync(csvFile, 'utf8'), /'=HYPERLINK Co/);

  const storeB = path.join(dir, 'guard-b.json');
  const imported = runOn(storeB, 'import-tracker', csvFile);
  assert.equal(imported.status, 0, imported.stderr);
  assert.match(imported.stdout, /imported 1 new, 0 already tracked/);
  assert.match(runOn(storeB, 'list').stdout, /=HYPERLINK Co - Intern/);
});

test('import-tracker rejects a malformed file without importing anything', () => {
  const bad = path.join(dir, 'bad.csv');
  writeFileSync(bad, 'id,status,deadline,company,title,location,url,updated\n,discovered,,NoUrl,Intern,,,\n,discovered,2026-13-99,Bad Date,Intern,,https://x.test/j,\nShort,Row,Here\n');
  const storeC = path.join(dir, 'bad.json');
  const failed = runOn(storeC, 'import-tracker', bad);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /row 1: missing url/);
  assert.match(failed.stderr, /row 2: deadline must be a real date as YYYY-MM-DD: 2026-13-99/);
  assert.match(failed.stderr, /row 3: expected 8 columns, got 3/);
  assert.equal(runOn(storeC, 'list').stdout.trim(), '', 'a rejected file must leave the store empty');

  const wrongHeader = path.join(dir, 'wrong-header.csv');
  writeFileSync(wrongHeader, 'company,title,url\nAcme,Intern,https://acme.test/j\n');
  const refused = runOn(storeC, 'import-tracker', wrongHeader);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /header must be id,status,deadline,company,title,location,url,updated/);
});

test('missing lists the facts still needed, and draft refuses a failed requirement', () => {
  const gap = path.join(dir, 'gap.txt');
  writeFileSync(gap, 'Company: Gapco\nTitle: Data Intern\nURL: https://gapco.test/jobs/1\nRequires: stipend | stipend expectation\nRequires: graduation | graduating 2028 | may 2028\n');
  const appId = /registered (\S+)/.exec(run('add-posting-text', gap))[1];
  const notReady = runFailed('missing', appId);
  assert.ok(notReady, 'missing exits non-zero while a fact is absent');
  assert.match(String(notReady.stdout), /NOT ready/);
  assert.match(String(notReady.stdout), /MISSING +stipend/);

  // Unknown does not block a draft, but the gap is shown first.
  assert.match(run('draft', appId), /MISSING +stipend[\s\S]*awaiting approval/);

  const wrong = path.join(dir, 'wrong.txt');
  writeFileSync(wrong, 'Company: Wrongco\nTitle: Intern\nURL: https://wrongco.test/jobs/1\nRequires: graduation | graduating 2031 | may 2031\n');
  const wrongId = /registered (\S+)/.exec(run('add-posting-text', wrong))[1];
  const refused = runFailed('draft', wrongId);
  assert.ok(refused, 'draft must refuse a posting whose requirement fails');
  assert.match(String(refused.stderr), /cannot draft: .* fails 1 requirement/);
  assert.match(run('history', wrongId), /discovered/);
  assert.doesNotMatch(run('history', wrongId), /drafted/);
});

test('fact commands persist sources and a supersession survives the next run', () => {
  const factsOnly = path.join(dir, 'facts-persist.json');
  const runFacts = (...args) => execFileSync(process.execPath, [cli, ...args], {
    env: { ...process.env, JAA_STORE: storeFile, JAA_FACTS: factsOnly }, encoding: 'utf8',
  });
  runFacts('add-fact', 'grade', '8.5', '--source', 'chat');
  assert.match(runFacts('add-fact', 'grade', '8.1', '--source', 'transcript', '--kind', 'document'), /CONTESTED: grade/);
  assert.match(runFacts('supersede-fact', 'grade', '8.1', '8.5', '--source', 'confirmed'), /now supersedes/);
  assert.match(runFacts('conflicts'), /no conflicting facts/);
  const stderr = (() => { try { runFacts('add-fact', 'x', 'y'); return ''; } catch (e) { return String(e.message); } })();
  assert.match(stderr, /usage: add-fact/);
});

test('overview answers what needs doing, and names the next application', () => {
  const overviewStore = path.join(dir, 'overview.json');
  const empty = runOn(overviewStore, 'overview');
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /No applications tracked yet/);

  const appId = /registered (\S+)/.exec(runOn(overviewStore, 'add-posting', postingFile).stdout)[1];
  const ready = runOn(overviewStore, 'overview');
  assert.equal(ready.status, 0, ready.stderr);
  assert.match(ready.stdout, /Tracked: 1 application\(s\)/);
  assert.match(ready.stdout, /READY TO DRAFT \(1\)/);
  assert.match(ready.stdout, new RegExp(`NEXT: brief ${appId}`));

  // The horizon flag is checked rather than silently ignored.
  const bad = runOn(overviewStore, 'overview', '--days', 'soon');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /usage: overview/);
});

test('export writes the approved draft to a file, and never overwrites one', () => {
  const exportStore = path.join(dir, 'export.json');
  const appId = /registered (\S+)/.exec(runOn(exportStore, 'add-posting', postingFile).stdout)[1];
  const draftId = /draft (\S+) awaiting approval/.exec(runOn(exportStore, 'draft', appId).stdout)[1];
  assert.equal(runOn(exportStore, 'approve', draftId, '--by', 'Reviewer').status, 0);

  const outFile = path.join(dir, 'draft.md');
  const written = runOn(exportStore, 'export', draftId, '--out', outFile);
  assert.equal(written.status, 0, written.stderr);
  assert.match(written.stdout, new RegExp(`wrote the approved draft to ${outFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  // The file is the draft body itself, with no tracker metadata around it.
  const body = readFileSync(outFile, 'utf8');
  assert.match(body, /Application: AI Intern at Acme/);
  assert.doesNotMatch(body, /wrote the approved draft/);

  // A path that already exists is refused rather than silently replaced.
  const second = path.join(dir, 'export-two.json');
  const secondApp = /registered (\S+)/.exec(runOn(second, 'add-posting', postingFile).stdout)[1];
  const secondDraft = /draft (\S+) awaiting approval/.exec(runOn(second, 'draft', secondApp).stdout)[1];
  runOn(second, 'approve', secondDraft, '--by', 'Reviewer');
  const clash = runOn(second, 'export', secondDraft, '--out', outFile);
  assert.equal(clash.status, 1);
  assert.match(clash.stderr, /already exists/);
  // The refused export left the application open, not marked exported.
  assert.match(runOn(second, 'list').stdout, new RegExp(`${secondApp} +approved`));

  const missingPath = runOn(second, 'export', secondDraft, '--out');
  assert.equal(missingPath.status, 1);
  assert.match(missingPath.stderr, /usage: export/);
});
