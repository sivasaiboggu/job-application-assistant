import { FactSheet } from './facts';
import { ApplicationRecord, Draft } from './model';
import { assessReadiness, formatReadinessItems, Readiness } from './readiness';

export type DraftSummary = {
  id: string;
  kind: string;
  createdAt: string;
  approvedAt?: string;
  approvedBy?: string;
  unresolvedClaims: number;
};

export type Brief = {
  record: ApplicationRecord;
  readiness: Readiness;
  // Other live records sharing this posting's dedupe key.
  duplicates: { id: string; status: string }[];
  // How many times this same posting was re-registered as a duplicate.
  duplicateSightings: number;
  drafts: DraftSummary[];
  nextStep: string;
};

// One screen that answers "where does this application stand": readiness
// against the current fact sheet, duplicate sightings, and each draft's
// approval state. Everything shown comes from the store or the fact sheet;
// the brief never invents a status.
export function buildBrief(
  record: ApplicationRecord,
  applications: ApplicationRecord[],
  drafts: Draft[],
  sheet: FactSheet,
): Brief {
  const readiness = assessReadiness(record, sheet);
  const duplicates = applications
    .filter((entry) => entry.id !== record.id && entry.dedupeKey === record.dedupeKey)
    .map((entry) => ({ id: entry.id, status: entry.status }));
  const duplicateSightings = record.history.filter((entry) => entry.event === 'duplicate_seen').length;
  const summaries: DraftSummary[] = drafts.map((draft) => ({
    id: draft.id,
    kind: draft.kind,
    createdAt: draft.createdAt,
    approvedAt: draft.approvedAt,
    approvedBy: draft.approvedBy,
    unresolvedClaims: draft.unresolvedClaims.length,
  }));
  return { record, readiness, duplicates, duplicateSightings, drafts: summaries, nextStep: nextStep(record, readiness, summaries) };
}

function latest(drafts: DraftSummary[]): DraftSummary | undefined {
  return [...drafts].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
}

function nextStep(record: ApplicationRecord, readiness: Readiness, drafts: DraftSummary[]): string {
  if (record.status === 'withdrawn') return 'Withdrawn; nothing to do.';
  if (record.status === 'skipped_duplicate') return 'Skipped as a duplicate; nothing to do.';
  if (record.status === 'ineligible') return 'Ineligible: a requirement failed. Re-check if the posting changes.';
  if (readiness.failed.length > 0) return `Blocked by ${readiness.failed.length} failed requirement(s).`;
  if (readiness.missing.length > 0) return `Add or resolve ${readiness.missing.length} missing fact(s) before drafting.`;
  if (record.status === 'exported') return 'Exported.';
  const draft = latest(drafts);
  if (!draft) return 'Ready to draft.';
  if (!draft.approvedAt) {
    const claims = draft.unresolvedClaims > 0 ? `; ${draft.unresolvedClaims} unverified claim(s) to confirm first` : '';
    return `Draft ${draft.id} awaits approval${claims}.`;
  }
  return `Draft ${draft.id} approved by ${draft.approvedBy}; export when ready.`;
}

export function formatBrief(brief: Brief): string {
  const { record, readiness } = brief;
  const lines = [`${record.posting.company} - ${record.posting.title} [${record.status}]`];
  lines.push(`URL: ${record.posting.url}`);
  const where = [record.posting.location, record.posting.workArrangement].filter(Boolean).join(', ');
  if (where) lines.push(`Location: ${where}`);
  if (record.posting.deadline) lines.push(`Deadline: ${record.posting.deadline}`);
  lines.push('', `READINESS: ${readiness.ready ? 'READY to draft' : 'NOT ready'}`);
  lines.push(...formatReadinessItems(readiness));
  lines.push('');
  if (brief.duplicates.length === 0 && brief.duplicateSightings === 0) {
    lines.push('DUPLICATES: none seen');
  } else {
    for (const dup of brief.duplicates) lines.push(`DUPLICATE: same posting tracked as ${dup.id} [${dup.status}]`);
    if (brief.duplicateSightings > 0) lines.push(`DUPLICATE: this posting was re-registered ${brief.duplicateSightings} time(s)`);
  }
  lines.push('');
  if (brief.drafts.length === 0) {
    lines.push('DRAFTS: none');
  } else {
    lines.push('DRAFTS:');
    for (const draft of brief.drafts) {
      const approval = draft.approvedAt ? `approved by ${draft.approvedBy} at ${draft.approvedAt}` : 'awaiting approval';
      const claims = draft.unresolvedClaims > 0 ? `, ${draft.unresolvedClaims} unverified claim(s)` : '';
      lines.push(`  ${draft.id} (${draft.kind}, ${draft.createdAt}) - ${approval}${claims}`);
    }
  }
  lines.push('', `NEXT: ${brief.nextStep}`);
  return lines.join('\n');
}
