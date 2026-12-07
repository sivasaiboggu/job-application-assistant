import { JobPosting } from './model';
import { isRealDate } from './intake';

export type TrackerImportRow = Pick<JobPosting, 'company' | 'title' | 'url'> &
  Partial<Pick<JobPosting, 'location' | 'deadline'>>;

export type TrackerImportResult =
  | { ok: true; rows: TrackerImportRow[] }
  | { ok: false; errors: string[] };

const HEADER = 'id,status,deadline,company,title,location,url,updated';

// Reads a csv file in the shape of `export-tracker csv` back into posting
// rows. Only the posting identity (company, title, url, location, deadline)
// is imported: ids, statuses and timestamps belong to the tracker that
// exported them, so every row enters as a fresh discovered application and
// the store's dedupe decides whether it is already tracked. The whole file
// is validated first - one bad row fails the import with nothing registered.
export function parseTrackerCsv(text: string): TrackerImportResult {
  const records = parseCsv(text);
  if (records.length === 0 || records[0]?.join(',') !== HEADER) {
    return { ok: false, errors: [`header must be ${HEADER}`] };
  }
  const errors: string[] = [];
  const rows: TrackerImportRow[] = [];
  for (const [index, cells] of records.slice(1).entries()) {
    const rowNumber = index + 1;
    if (cells.length !== 8) {
      errors.push(`row ${rowNumber}: expected 8 columns, got ${cells.length}`);
      continue;
    }
    const [, , deadline, company, title, location, url] = cells.map(unguard);
    if (!company) errors.push(`row ${rowNumber}: missing company`);
    if (!title) errors.push(`row ${rowNumber}: missing title`);
    if (!url) errors.push(`row ${rowNumber}: missing url`);
    else if (!/^https?:\/\/\S+$/i.test(url)) errors.push(`row ${rowNumber}: url is not an http(s) link: ${url}`);
    if (deadline && !isRealDate(deadline)) errors.push(`row ${rowNumber}: deadline must be a real date as YYYY-MM-DD: ${deadline}`);
    if (company && title && url && /^https?:\/\/\S+$/i.test(url) && (!deadline || isRealDate(deadline))) {
      const row: TrackerImportRow = { company, title, url };
      if (location) row.location = location;
      if (deadline) row.deadline = deadline;
      rows.push(row);
    }
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, rows };
}

// Export prefixes a cell that starts with = + - @ (or whitespace) with an
// apostrophe so spreadsheets do not run it as a formula; import strips that
// guard back off. A genuine leading apostrophe stays untouched.
function unguard(cell: string): string {
  return /^'[=+\-@\t\r]/.test(cell) ? cell.slice(1) : cell;
}

// Small csv reader: quoted cells, escaped quotes ("") and newlines inside
// quotes. Suits the tracker's own export format and hand-written files in
// the same shape.
function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let cells: string[] = [];
  let cell = '';
  let inQuotes = false;
  let started = false;
  const pushCell = () => {
    cells.push(cell);
    cell = '';
    started = false;
  };
  const pushRecord = () => {
    pushCell();
    records.push(cells);
    cells = [];
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && !started) {
      inQuotes = true;
      started = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      pushCell();
      i += 1;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      pushRecord();
      i += 1;
      continue;
    }
    cell += ch;
    started = true;
    i += 1;
  }
  if (started || cells.length > 0) pushRecord();
  return records;
}
