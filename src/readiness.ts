import { FactSheet } from './facts';
import { evaluateEligibility } from './eligibility';
import { ApplicationRecord } from './model';

export type MissingFact = { key: string; why: 'absent' | 'contested'; neededFor: string };

export type Readiness = {
  // True only when no requirement fails and no needed fact is missing or contested.
  ready: boolean;
  failed: { description: string; reason: string }[];
  missing: MissingFact[];
};

// Re-reads the current fact sheet against the posting, so a fact added after
// the last `check` shows up here without re-registering anything. Failed
// requirements block outright; unknown ones are listed as the exact facts the
// person still has to supply or resolve.
export function assessReadiness(record: ApplicationRecord, sheet: FactSheet): Readiness {
  const failed: Readiness['failed'] = [];
  const missing: MissingFact[] = [];
  const seen = new Set<string>();
  for (const check of evaluateEligibility(record.posting, sheet)) {
    if (check.status === 'fail') failed.push({ description: check.requirement.description, reason: check.reason });
    if (check.status === 'unknown' && !seen.has(check.requirement.key)) {
      seen.add(check.requirement.key);
      missing.push({
        key: check.requirement.key,
        why: sheet.live(check.requirement.key).length > 0 ? 'contested' : 'absent',
        neededFor: check.requirement.description,
      });
    }
  }
  return { ready: failed.length === 0 && missing.length === 0, failed, missing };
}

export function formatReadinessItems(result: Readiness): string[] {
  const lines: string[] = [];
  for (const item of result.failed) lines.push(`  BLOCKED  ${item.description} - ${item.reason}`);
  for (const item of result.missing) {
    const action = item.why === 'contested' ? 'resolve the conflicting values' : 'add this fact with a source';
    lines.push(`  MISSING  ${item.key} (${item.neededFor}) - ${action}`);
  }
  return lines;
}

export function formatReadiness(record: ApplicationRecord, result: Readiness): string {
  const lines = [`${record.posting.company} - ${record.posting.title}: ${result.ready ? 'READY to draft' : 'NOT ready'}`];
  return [...lines, ...formatReadinessItems(result)].join('\n');
}
