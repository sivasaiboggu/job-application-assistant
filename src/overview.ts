import { FactSheet } from './facts';
import { ApplicationRecord, ApplicationStatus, Draft } from './model';
import { assessReadiness } from './readiness';

// The order statuses are reported in: the pipeline a person walks an
// application through, then the ways one leaves it.
const STATUS_ORDER: ApplicationStatus[] = [
  'discovered',
  'checked',
  'drafted',
  'awaiting_approval',
  'approved',
  'exported',
  'skipped_duplicate',
  'ineligible',
  'withdrawn',
];

// A closed application needs nothing from anyone; it is counted but never
// listed under a section that asks for action.
const CLOSED = new Set<ApplicationStatus>(['exported', 'skipped_duplicate', 'ineligible', 'withdrawn']);

export const DEFAULT_DEADLINE_HORIZON_DAYS = 7;

export type OverviewRow = { id: string; company: string; title: string };

export type Overview = {
  total: number;
  counts: { status: ApplicationStatus; count: number }[];
  awaitingApproval: (OverviewRow & { draftId?: string; unverifiedClaims: number })[];
  deadlines: (OverviewRow & { deadline: string; daysLeft: number })[];
  readyToExport: (OverviewRow & { draftId?: string })[];
  blocked: (OverviewRow & { failed: number })[];
  waitingOnFacts: (OverviewRow & { facts: string[] })[];
  readyToDraft: OverviewRow[];
  next?: { id: string; why: string };
};

export type OverviewInput = {
  applications: ApplicationRecord[];
  drafts: Draft[];
  sheet: FactSheet;
  /** Local calendar day as YYYY-MM-DD; deadline distance is measured from it. */
  today: string;
  /** How many days ahead a deadline counts as near. Default 7. */
  horizonDays?: number;
};

/** The local calendar day, not the UTC one: a deadline "due today" must read
 * the same on the user's clock, and UTC would call 1am IST the previous day. */
export function localToday(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function dayNumber(isoDate: string): number {
  const [year, month, day] = isoDate.split('-');
  return Math.floor(Date.UTC(Number(year), Number(month) - 1, Number(day)) / 86_400_000);
}

/** Whole days from today to the deadline; negative once the deadline passed. */
export function daysUntil(deadline: string, today: string): number {
  return dayNumber(deadline) - dayNumber(today);
}

function row(record: ApplicationRecord): OverviewRow {
  return { id: record.id, company: record.posting.company, title: record.posting.title };
}

function byName(a: OverviewRow, b: OverviewRow): number {
  return a.company.localeCompare(b.company) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
}

/**
 * One screen answering "what needs me today" across every tracked
 * application: what awaits an approval, which stated deadlines are close or
 * past, what a failed requirement or a missing fact is holding up, and what
 * is ready to draft. Every line comes from the store or the current fact
 * sheet, re-read here, so a fact added since the last `check` is reflected.
 */
export function buildOverview(input: OverviewInput): Overview {
  const { applications, drafts, sheet, today } = input;
  const horizon = input.horizonDays ?? DEFAULT_DEADLINE_HORIZON_DAYS;

  const counts = STATUS_ORDER.map((status) => ({
    status,
    count: applications.filter((record) => record.status === status).length,
  })).filter((entry) => entry.count > 0);

  const open = applications.filter((record) => !CLOSED.has(record.status));

  const awaitingApproval = applications
    .filter((record) => record.status === 'awaiting_approval')
    .map((record) => {
      const mine = drafts.filter((draft) => draft.applicationId === record.id);
      const latest = [...mine].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
      return {
        ...row(record),
        ...(latest ? { draftId: latest.id } : {}),
        unverifiedClaims: mine.reduce((total, draft) => total + draft.unresolvedClaims.length, 0),
      };
    })
    .sort(byName);

  // A deadline the posting never stated is not an unknown deadline to guess
  // at; only stated ones appear here. A stored date that cannot be read is
  // left out rather than shown with a made-up distance.
  const deadlines = open
    .filter((record) => record.posting.deadline)
    .map((record) => ({
      ...row(record),
      deadline: record.posting.deadline!,
      daysLeft: daysUntil(record.posting.deadline!, today),
    }))
    .filter((entry) => Number.isFinite(entry.daysLeft) && entry.daysLeft <= horizon)
    .sort((a, b) => a.daysLeft - b.daysLeft || byName(a, b));

  const readiness = new Map(open.map((record) => [record.id, assessReadiness(record, sheet)]));

  // An approved draft has one step left: export it for the person to submit.
  const readyToExport = applications
    .filter((record) => record.status === 'approved')
    .map((record) => {
      const mine = drafts.filter((draft) => draft.applicationId === record.id);
      const latest = [...mine].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
      return { ...row(record), ...(latest ? { draftId: latest.id } : {}) };
    })
    .sort(byName);

  const blocked = open
    .map((record) => ({ record, result: readiness.get(record.id)! }))
    .filter(({ result }) => result.failed.length > 0)
    .map(({ record, result }) => ({ ...row(record), failed: result.failed.length }))
    .sort((a, b) => b.failed - a.failed || byName(a, b));

  const waitingOnFacts = open
    .map((record) => ({ record, result: readiness.get(record.id)! }))
    .filter(({ result }) => result.missing.length > 0)
    .map(({ record, result }) => ({
      ...row(record),
      facts: result.missing.map((item) => item.key),
    }))
    .sort(byName);

  // Ready means no failed requirement, no missing fact, and no draft yet:
  // once a draft exists the next step is approval, which has its own section.
  const readyToDraft = open
    .filter((record) => record.draftIds.length === 0 && readiness.get(record.id)!.ready)
    .map(row)
    .sort(byName);

  let next: Overview['next'];
  if (awaitingApproval[0]) {
    const first = awaitingApproval[0];
    const claims = first.unverifiedClaims > 0 ? ` (${first.unverifiedClaims} unverified claim(s) first)` : '';
    next = { id: first.id, why: `a draft awaits approval${claims}` };
  } else if (deadlines[0]) {
    const first = deadlines[0];
    next = {
      id: first.id,
      why: first.daysLeft < 0 ? `its deadline passed ${Math.abs(first.daysLeft)} day(s) ago` : `its deadline is ${first.daysLeft} day(s) away`,
    };
  } else if (readyToExport[0]) {
    const first = readyToExport[0];
    next = { id: first.id, why: first.draftId ? `draft ${first.draftId} is approved and ready to export` : 'approved and ready to export' };
  } else if (blocked[0]) {
    next = { id: blocked[0].id, why: `${blocked[0].failed} requirement(s) fail` };
  } else if (waitingOnFacts[0]) {
    next = { id: waitingOnFacts[0].id, why: `waiting on ${waitingOnFacts[0].facts.length} fact(s)` };
  } else if (readyToDraft[0]) {
    next = { id: readyToDraft[0].id, why: 'ready to draft' };
  }

  return {
    total: applications.length,
    counts,
    awaitingApproval,
    deadlines,
    readyToExport,
    blocked,
    waitingOnFacts,
    readyToDraft,
    ...(next ? { next } : {}),
  };
}

function statusLabel(status: ApplicationStatus): string {
  return status.replace(/_/g, ' ');
}

function deadlineLine(entry: Overview['deadlines'][number]): string {
  const when = entry.daysLeft < 0
    ? `OVERDUE by ${Math.abs(entry.daysLeft)} day(s)`
    : entry.daysLeft === 0
      ? 'due today'
      : `${entry.daysLeft} day(s) left`;
  return `  ${entry.id}  ${entry.company} - ${entry.title}: ${when} (${entry.deadline})`;
}

export function formatOverview(overview: Overview): string {
  if (overview.total === 0) {
    return 'No applications tracked yet. Add one with "add-posting-text <file.txt>" or "import-tracker <file.csv>".';
  }

  const lines: string[] = [
    `Tracked: ${overview.total} application(s)`,
    `  ${overview.counts.map((entry) => `${entry.count} ${statusLabel(entry.status)}`).join(', ')}`,
  ];

  const section = (heading: string, entries: string[]) => {
    if (entries.length === 0) return;
    lines.push('', `${heading} (${entries.length})`, ...entries);
  };

  section('AWAITING APPROVAL', overview.awaitingApproval.map((entry) => {
    const draft = entry.draftId ? `draft ${entry.draftId}` : 'no draft recorded';
    const claims = entry.unverifiedClaims > 0 ? `, ${entry.unverifiedClaims} unverified claim(s)` : '';
    return `  ${entry.id}  ${entry.company} - ${entry.title}: ${draft}${claims}`;
  }));
  section('DEADLINES', overview.deadlines.map(deadlineLine));
  section('READY TO EXPORT', overview.readyToExport.map(
    (entry) => `  ${entry.id}  ${entry.company} - ${entry.title}: ${entry.draftId ? `draft ${entry.draftId} approved` : 'approved'}`,
  ));
  section('BLOCKED BY A REQUIREMENT', overview.blocked.map(
    (entry) => `  ${entry.id}  ${entry.company} - ${entry.title}: ${entry.failed} requirement(s) fail`,
  ));
  section('WAITING ON A FACT', overview.waitingOnFacts.map(
    (entry) => `  ${entry.id}  ${entry.company} - ${entry.title}: ${entry.facts.join(', ')}`,
  ));
  section('READY TO DRAFT', overview.readyToDraft.map(
    (entry) => `  ${entry.id}  ${entry.company} - ${entry.title}`,
  ));

  if (overview.next) lines.push('', `NEXT: brief ${overview.next.id} - ${overview.next.why}`);
  else lines.push('', 'NEXT: nothing waiting. Every tracked application has a recorded outcome.');

  return lines.join('\n');
}
