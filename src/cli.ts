#!/usr/bin/env node
import { parsePostingText } from './intake';
import { parseFactText } from './fact-intake';
import { parseTrackerCsv } from './tracker-import';
import { sortForTracker, formatListLine, formatHistory, trackerCsv, trackerMarkdown } from './tracker';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Store } from './store';
import { FactSheet } from './facts';
import { evaluateEligibility } from './eligibility';
import { dedupeKeyFor } from './dedupe';
import { TemplateProvider, buildDraft } from './drafting';
import { approveDraft, assertExportable, assertNotWithdrawn, withdrawApplication } from './approval';
import { assessReadiness, formatReadiness } from './readiness';
import { buildBrief, formatBrief } from './brief';
import { buildOverview, formatOverview, localToday, DEFAULT_DEADLINE_HORIZON_DAYS } from './overview';
import { buildFactReport, formatFactReport } from './fact-report';
import { ApplicationRecord, DraftKind, FactSource, JobPosting } from './model';

const storePath = process.env.JAA_STORE ?? 'data.json';
const factsPath = process.env.JAA_FACTS ?? 'facts.json';

function loadSheet(): FactSheet {
  const sheet = new FactSheet();
  try {
    const rows = JSON.parse(readFileSync(factsPath, 'utf8')) as { key: string; value: string; source: FactSource; supersededBy?: string }[];
    for (const row of rows) {
      const fact = sheet.add(row.key, row.value, row.source);
      if (row.supersededBy) fact.supersededBy = row.supersededBy;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return sheet;
}

function saveSheet(sheet: FactSheet): void {
  writeFileSync(factsPath, JSON.stringify(sheet.all(), null, 2));
}

// The only sanctioned way a fact changes hands: every carry of a value names
// where it came from, and a conflict is resolved by superseding a stated old
// value, never by silently overwriting.
function reportConflicts(sheet: FactSheet): void {
  const conflicts = sheet.conflicts();
  for (const conflict of conflicts) console.log(`CONTESTED: ${conflict.key} now has ${conflict.values.length} live values - run "conflicts" and supersede the outdated one`);
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function register(store: Store, posting: JobPosting): { record: ApplicationRecord; duplicate: boolean } {
  const at = new Date().toISOString();
  const { record, duplicate } = store.addApplication({
    id: newId('app'),
    dedupeKey: dedupeKeyFor(posting),
    posting,
    status: 'discovered',
    checks: [],
    draftIds: [],
    history: [{ at, event: 'discovered' }],
    createdAt: at,
    updatedAt: at,
  });
  console.log(duplicate ? `duplicate of ${record.id} - not a new application` : `registered ${record.id}`);
  return { record, duplicate };
}

const [, , command, ...args] = process.argv;
const store = new Store(storePath);
const sheet = loadSheet();

switch (command) {
  case 'add-posting': {
    const posting = JSON.parse(readFileSync(args[0]!, 'utf8')) as JobPosting;
    register(store, posting);
    break;
  }
  case 'add-posting-text': {
    const parsed = parsePostingText(readFileSync(args[0]!, 'utf8'), new Date().toISOString());
    if (parsed.ok === false) {
      for (const error of parsed.errors) console.error(`cannot register: ${error}`);
      process.exitCode = 1;
      break;
    }
    register(store, parsed.posting);
    break;
  }
  case 'check': {
    const record = store.getApplication(args[0]!);
    if (!record) throw new Error(`unknown application ${args[0]}`);
    const checks = evaluateEligibility(record.posting, sheet);
    record.checks = checks;
    record.status = checks.some((check) => check.status === 'fail') ? 'ineligible' : 'checked';
    record.updatedAt = new Date().toISOString();
    record.history.push({ at: record.updatedAt, event: 'eligibility_checked' });
    store.updateApplication(record);
    for (const check of checks) console.log(`${check.status.toUpperCase().padEnd(7)} ${check.requirement.description} - ${check.reason}`);
    console.log(`status: ${record.status}`);
    break;
  }
  case 'draft': {
    const record = store.getApplication(args[0]!);
    if (!record) throw new Error(`unknown application ${args[0]}`);
    assertNotWithdrawn(record);
    const kind = (args[1] ?? 'cover_note') as DraftKind;
    const readiness = assessReadiness(record, sheet);
    if (readiness.failed.length > 0) {
      console.error(`cannot draft: ${record.id} fails ${readiness.failed.length} requirement(s)\n${formatReadiness(record, readiness)}`);
      process.exitCode = 1;
      break;
    }
    if (readiness.missing.length > 0) console.log(`${formatReadiness(record, readiness)}\n`);
    const draft = buildDraft(new TemplateProvider(), { application: record, kind, sheet, at: new Date().toISOString() }, newId('draft'));
    store.addDraft(draft);
    record.draftIds.push(draft.id);
    record.status = 'awaiting_approval';
    record.updatedAt = draft.createdAt;
    record.history.push({ at: draft.createdAt, event: 'drafted', detail: draft.id });
    store.updateApplication(record);
    console.log(`draft ${draft.id} awaiting approval`);
    if (draft.unresolvedClaims.length > 0) console.log(`UNVERIFIED: ${draft.unresolvedClaims.join('; ')}`);
    console.log(`\n${draft.body}`);
    break;
  }
  case 'approve': {
    const draft = store.getDraft(args[0]!);
    if (!draft) throw new Error(`unknown draft ${args[0]}`);
    const byIndex = args.indexOf('--by');
    const approver = byIndex === -1 ? '' : args[byIndex + 1]!;
    const record = store.getApplication(draft.applicationId)!;
    assertNotWithdrawn(record);
    approveDraft(draft, record, approver, new Date().toISOString());
    store.updateDraft(draft);
    store.updateApplication(record);
    console.log(`draft ${draft.id} approved by ${approver}`);
    break;
  }
  case 'export': {
    const draft = store.getDraft(args[0]!);
    if (!draft) throw new Error(`unknown draft ${args[0]}`);
    assertExportable(draft);
    const record = store.getApplication(draft.applicationId)!;
    assertNotWithdrawn(record);
    // The file path is checked before anything is marked exported: a bad path
    // must not leave the record closed with nothing written.
    const outIndex = args.indexOf('--out');
    const outFile = outIndex === -1 ? undefined : args[outIndex + 1];
    if (outIndex !== -1 && !outFile) throw new Error('usage: export <draftId> [--out <file>]');
    if (outFile && existsSync(outFile)) {
      throw new Error(`${outFile} already exists; choose another path so nothing is overwritten`);
    }
    record.status = 'exported';
    record.updatedAt = new Date().toISOString();
    record.history.push({ at: record.updatedAt, event: 'exported', detail: draft.id });
    store.updateApplication(record);
    if (outFile) {
      // The file is the draft body alone: that is what gets pasted into the
      // employer's form, with no tracker metadata mixed in.
      writeFileSync(outFile, draft.body);
      console.log(`wrote the approved draft to ${outFile}`);
    } else {
      console.log(draft.body);
    }
    break;
  }
  case 'list': {
    for (const record of sortForTracker(store.applications())) console.log(formatListLine(record));
    break;
  }
  case 'export-tracker': {
    const format = args[0];
    const file = args[1];
    if ((format !== 'csv' && format !== 'md') || !file) throw new Error('usage: export-tracker <csv|md> <file>');
    writeFileSync(file, format === 'csv' ? trackerCsv(store.applications()) : trackerMarkdown(store.applications()));
    console.log(`wrote ${store.applications().length} applications to ${file}`);
    break;
  }
  case 'import-tracker': {
    const file = args[0];
    if (!file) throw new Error('usage: import-tracker <file.csv>');
    const parsed = parseTrackerCsv(readFileSync(file, 'utf8'));
    if (parsed.ok === false) {
      for (const error of parsed.errors) console.error(`cannot import: ${error}`);
      process.exitCode = 1;
      break;
    }
    let added = 0;
    let already = 0;
    const capturedAt = new Date().toISOString();
    for (const row of parsed.rows) {
      const posting: JobPosting = { url: row.url, company: row.company, title: row.title, requirements: [], capturedAt };
      if (row.location) posting.location = row.location;
      if (row.deadline) posting.deadline = row.deadline;
      const { duplicate } = register(store, posting);
      if (duplicate) already += 1;
      else added += 1;
    }
    console.log(`imported ${added} new, ${already} already tracked`);
    break;
  }
  case 'history': {
    const record = store.getApplication(args[0]!);
    if (!record) throw new Error(`unknown application ${args[0]}`);
    console.log(formatHistory(record));
    break;
  }
  case 'missing': {
    const record = store.getApplication(args[0]!);
    if (!record) throw new Error(`unknown application ${args[0]}`);
    const readiness = assessReadiness(record, sheet);
    console.log(formatReadiness(record, readiness));
    process.exitCode = readiness.ready ? 0 : 1;
    break;
  }
  case 'brief': {
    const record = store.getApplication(args[0]!);
    if (!record) throw new Error(`unknown application ${args[0]}`);
    console.log(formatBrief(buildBrief(record, store.applications(), store.draftsFor(record.id), sheet)));
    break;
  }
  case 'overview': {
    const daysIndex = args.indexOf('--days');
    const horizonDays = daysIndex === -1 ? DEFAULT_DEADLINE_HORIZON_DAYS : Number(args[daysIndex + 1]);
    if (!Number.isInteger(horizonDays) || horizonDays < 0) throw new Error('usage: overview [--days <n>]');
    const applications = store.applications();
    const drafts = applications.flatMap((record) => store.draftsFor(record.id));
    console.log(formatOverview(buildOverview({ applications, drafts, sheet, today: localToday(), horizonDays })));
    break;
  }
  case 'add-facts': {
    const parsed = parseFactText(readFileSync(args[0]!, 'utf8'), new Date().toISOString());
    if (parsed.ok === false) {
      for (const error of parsed.errors) console.error(`cannot add: ${error}`);
      process.exitCode = 1;
      break;
    }
    for (const fact of parsed.facts) sheet.add(fact.key, fact.value, fact.source);
    saveSheet(sheet);
    console.log(`added ${parsed.facts.length} fact(s)`);
    reportConflicts(sheet);
    break;
  }
  case 'add-fact': {
    const [key, value] = args;
    const byIndex = args.indexOf('--source');
    const kindIndex = args.indexOf('--kind');
    const reference = byIndex === -1 ? '' : args[byIndex + 1]!;
    const kind = (kindIndex === -1 ? 'user' : args[kindIndex + 1]!) as FactSource['kind'];
    if (!key || !value || !reference) throw new Error('usage: add-fact <key> <value> --source <reference> [--kind user|document|form]');
    if (!['user', 'document', 'form'].includes(kind)) throw new Error(`unknown fact kind "${kind}"`);
    sheet.add(key, value, { kind, reference, at: new Date().toISOString() });
    saveSheet(sheet);
    console.log(`added ${key}`);
    reportConflicts(sheet);
    break;
  }
  case 'supersede-fact': {
    const [key, oldValue, newValue] = args;
    const byIndex = args.indexOf('--source');
    const reference = byIndex === -1 ? '' : args[byIndex + 1]!;
    if (!key || !oldValue || !newValue || !reference) throw new Error('usage: supersede-fact <key> <oldValue> <newValue> --source <reference>');
    if (!sheet.live(key).some((fact) => fact.value === oldValue)) {
      console.error(`cannot supersede: no live "${key}" fact says "${oldValue}"`);
      process.exitCode = 1;
      break;
    }
    sheet.supersede(key, oldValue, newValue, { kind: 'user', reference, at: new Date().toISOString() });
    saveSheet(sheet);
    console.log(`${key}: "${newValue}" now supersedes "${oldValue}"`);
    reportConflicts(sheet);
    break;
  }
  case 'withdraw': {
    const record = store.getApplication(args[0]!);
    if (!record) throw new Error(`unknown application ${args[0]}`);
    withdrawApplication(record, args.slice(1).join(' '), new Date().toISOString());
    store.updateApplication(record);
    console.log(`${record.id} withdrawn`);
    break;
  }
  case 'facts': {
    const keyIndex = args.indexOf('--key');
    const key = keyIndex === -1 ? undefined : args[keyIndex + 1];
    if (keyIndex !== -1 && !key) throw new Error('usage: facts [--key <key>]');
    console.log(formatFactReport(buildFactReport(sheet, key ? { key } : {}), key ? { key } : {}));
    break;
  }
  case 'conflicts': {
    const conflicts = sheet.conflicts();
    if (conflicts.length === 0) console.log('no conflicting facts');
    for (const conflict of conflicts) {
      console.log(`${conflict.key}:`);
      for (const entry of conflict.values) console.log(`  "${entry.value}" (${entry.source.kind} ${entry.source.reference}, ${entry.source.at})`);
    }
    break;
  }
  default:
    console.log('commands: add-posting <file.json> | add-posting-text <file.txt> | check <appId> | draft <appId> [kind] | approve <draftId> --by <name> | export <draftId> [--out <file>] | list | overview [--days <n>] | history <appId> | missing <appId> | brief <appId> | withdraw <appId> [reason] | export-tracker <csv|md> <file> | import-tracker <file.csv> | add-facts <file.txt> | add-fact <key> <value> --source <ref> [--kind user|document|form] | supersede-fact <key> <old> <new> --source <ref> | conflicts | facts [--key <key>]');
    process.exitCode = command ? 1 : 0;
}
