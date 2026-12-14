import { FactSheet } from './facts';
import { FactSource } from './model';

/**
 * The fact sheet, read back with its sources.
 *
 * Every value in this tool is supposed to be traceable to who said it, where
 * and when, but the only way to see the sheet was to open facts.json by hand.
 * `facts` lists each key with its live values and their sources, marks a key
 * whose live values disagree as contested, and keeps the superseded values
 * visible so a replaced answer is never mistaken for the current one.
 *
 * Nothing is summarised away: a contested key shows every live value rather
 * than picking one, and a key with no live value at all still appears.
 */

export type FactLine = { value: string; source: FactSource; supersededBy?: string };

export type FactGroup = {
  key: string;
  /** True when the live values for this key disagree. */
  contested: boolean;
  live: FactLine[];
  superseded: FactLine[];
};

export type FactReport = {
  groups: FactGroup[];
  totalFacts: number;
  contestedKeys: string[];
};

function line(fact: { value: string; source: FactSource; supersededBy?: string }): FactLine {
  return fact.supersededBy
    ? { value: fact.value, source: fact.source, supersededBy: fact.supersededBy }
    : { value: fact.value, source: fact.source };
}

export function buildFactReport(sheet: FactSheet, options: { key?: string } = {}): FactReport {
  const facts = sheet.all();
  const wanted = options.key;
  const keys = [...new Set(facts.map((fact) => fact.key))]
    .filter((key) => !wanted || key === wanted)
    .sort((a, b) => a.localeCompare(b));

  const groups: FactGroup[] = keys.map((key) => {
    const mine = facts.filter((fact) => fact.key === key);
    const live = mine.filter((fact) => !fact.supersededBy).map(line);
    const superseded = mine.filter((fact) => fact.supersededBy).map(line);
    const values = new Set(live.map((entry) => entry.value));
    return { key, contested: values.size > 1, live, superseded };
  });

  return {
    groups,
    totalFacts: facts.filter((fact) => !wanted || fact.key === wanted).length,
    contestedKeys: groups.filter((group) => group.contested).map((group) => group.key),
  };
}

function sourceLabel(source: FactSource): string {
  const date = /^\d{4}-\d{2}-\d{2}/.test(source.at) ? source.at.slice(0, 10) : source.at;
  return `${source.kind} ${source.reference}, ${date}`;
}

export function formatFactReport(report: FactReport, options: { key?: string } = {}): string {
  if (report.groups.length === 0) {
    return options.key
      ? `No facts recorded for "${options.key}". Add one with add-fact ${options.key} <value> --source <reference>.`
      : 'No facts recorded yet. Add one with add-fact <key> <value> --source <reference>.';
  }

  const keyCount = report.groups.length;
  const summary = [
    `${keyCount} key${keyCount === 1 ? '' : 's'}`,
    `${report.totalFacts} fact${report.totalFacts === 1 ? '' : 's'}`,
    report.contestedKeys.length > 0
      ? `${report.contestedKeys.length} contested (${report.contestedKeys.join(', ')})`
      : 'no conflicts',
  ].join(', ');

  const lines: string[] = [summary];
  for (const group of report.groups) {
    lines.push('', group.contested ? `${group.key}  CONTESTED - ${group.live.length} live values` : group.key);
    if (group.live.length === 0) {
      // Every value for this key has been superseded: say so rather than
      // showing an empty key with no explanation.
      lines.push('  no live value');
    }
    for (const entry of group.live) lines.push(`  ${entry.value}  (${sourceLabel(entry.source)})`);
    for (const entry of group.superseded) {
      lines.push(`  superseded by ${entry.supersededBy}: ${entry.value}  (${sourceLabel(entry.source)})`);
    }
  }
  if (report.contestedKeys.length > 0) {
    lines.push('', 'Resolve a contested key with supersede-fact <key> <old> <new> --source <reference>.');
  }
  return lines.join('\n');
}
