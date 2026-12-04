import { FactSource } from './model';

export type ParsedFact = { key: string; value: string; source: FactSource };

export type FactIntakeResult =
  | { ok: true; facts: ParsedFact[] }
  | { ok: false; errors: string[] };

const KIND_LABELS: Record<string, FactSource['kind']> = {
  fact: 'user',
  document: 'document',
  form: 'form',
};

// Turns labelled lines into sourced facts: "Fact: key | value | where it came
// from" for something the person stated, "Document:" for a value read from a
// document, "Form:" for one copied off a submitted form. Nothing is guessed:
// a line missing its key, value or source reference is an error, so a fact
// can never enter the sheet without saying where it came from.
export function parseFactText(text: string, at: string): FactIntakeResult {
  const facts: ParsedFact[] = [];
  const errors: string[] = [];

  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const label = line.slice(0, colon).trim().toLowerCase();
    const kind = KIND_LABELS[label];
    if (!kind) continue;
    const parts = line.slice(colon + 1).split('|').map((part) => part.trim());
    const [key, value, reference] = parts;
    const lineNumber = index + 1;
    if (!key) {
      errors.push(`line ${lineNumber}: a ${label} entry needs a key`);
      continue;
    }
    if (!value) {
      errors.push(`line ${lineNumber}: "${key}" needs a value`);
      continue;
    }
    if (!reference) {
      errors.push(`line ${lineNumber}: "${key}" needs a source reference (where the value came from)`);
      continue;
    }
    if (parts.length > 3) {
      errors.push(`line ${lineNumber}: "${key}" has extra fields - the format is "${label}: key | value | source"`);
      continue;
    }
    facts.push({ key, value, source: { kind, reference, at } });
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, facts };
}
