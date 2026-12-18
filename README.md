# Job Application Assistant

Local-first helper for managing internship/job applications. It tracks postings, checks eligibility against a sourced fact sheet, blocks duplicates, and drafts application text that a person must approve before it leaves the outbox. It has no send capability: exporting an approved draft for the person to submit is the final step.

Principles:

- Every candidate fact carries its source (who said it, where, when). Conflicting values (for example a CGPA given two ways) are flagged, and the contested value is withheld from drafts until resolved.
- Eligibility checks return pass, fail, or unknown per requirement. Missing or contested facts become explicit unanswered items, never assumptions.
- Duplicate postings are recognized across tracking links by company, title, and canonical URL.
- Drafts are assembled from sourced facts only. A verifier flags any quantitative claim no fact supports, and the approval gate refuses drafts with unresolved claims.
- No external service is contacted. No credentials. No auto-apply.

## Layout

- `src/model.ts` - shared types
- `src/facts.ts` - sourced fact sheet with conflict detection
- `src/eligibility.ts` - requirement checks with pass/fail/unknown
- `src/dedupe.ts` - URL canonicalization and duplicate keys
- `src/store.ts` - atomic JSON file store
- `src/intake.ts` - reads a labelled text posting (`Company:`, `Title:`, `URL:`, optional `Location:`/`Mode:`, `Requires: key | description | expected`); missing fields are errors, never guessed. CLI: `add-posting-text <file.txt>`
- `src/tracker.ts` - tracker views. `list` shows open applications by soonest stated deadline (`Deadline:` / `Apply by:` in posting text, YYYY-MM-DD), undated next, closed last; `history <appId>` shows one application's events.
- Local export: `export-tracker <csv|md> <file>` writes the tracker (same order as `list`). CSV cells that start with = + - @ are prefixed so spreadsheets do not run them. Export is a local file only; nothing is sent anywhere.
- Local import: `import-tracker <file.csv>` reads a CSV in the export shape back in as fresh discovered applications. The whole file is validated before anything is registered, rows already tracked are reported as duplicates, and the spreadsheet apostrophe guard is stripped back off.
- `src/readiness.ts` - `missing <appId>` re-reads the current fact sheet against a posting and lists each failed requirement (BLOCKED) and each fact still needed (MISSING, marked absent or contested, with the action to take). `draft` refuses a posting with a failed requirement and shows the missing-fact list before drafting when facts are unknown.
- `src/fact-intake.ts` - facts enter with a source or not at all: `add-facts <file.txt>` (lines `Fact: key | value | source`, `Document:`, `Form:`), `add-fact <key> <value> --source <ref> [--kind user|document|form]`, and `supersede-fact <key> <old> <new> --source <ref>` to resolve a conflict. A new value that disagrees with a live one is reported as CONTESTED; nothing is overwritten.
- `src/fact-report.ts` - `facts [--key <key>]` reads the fact sheet back with its sources: each key with its live value and who said it (kind, reference, date), a key whose live values disagree marked CONTESTED with every value shown, and superseded values kept in view with the value that replaced them. Nothing is summarised away and no value is picked for you.
- `src/overview.ts` - `overview [--days <n>]` answers "what needs me today" across every tracked application: what awaits an approval, which stated deadlines are inside the next 7 days (or already past), what an approved draft is waiting to export, what a failed requirement or a missing fact is holding up, and what is ready to draft. Readiness is re-read from the current fact sheet, and the last line names the one application to open next. `--days` sets how far ahead a deadline counts as near.
- `src/brief.ts` - `brief <appId>` shows one application's whole standing in a single view: posting details, current readiness, duplicate sightings, each draft's approval state and unverified-claim count, and the next step to take.
- `withdraw <appId> [reason]` closes an application (recorded in `history`, listed last). A withdrawn application refuses `draft`, `approve` and `export`, so nothing revives it by side effect; an exported one cannot be withdrawn. Registering the posting again starts a fresh record.
- `export <draftId> [--out <file>]` prints an approved draft, or writes it to a file when `--out` is given: the file is the draft body alone, ready to paste into the employer's form. The path is checked before anything is marked exported, and an existing file is refused rather than overwritten.
- `src/drafting.ts` - draft providers plus the unsupported-claim verifier
- `src/approval.ts` - the approval gate
- `tests/` - node:test suite (TypeScript compiled on the fly, no build artifacts)

## Develop

```
npm install
npm test
npm run typecheck
```
