import type { FieldDef } from '@kinote/contracts';

/** One CSV cell (RFC 4180): quoted when it holds a comma, a quote or a line break. */
function cell(value: unknown): string {
  const s = value === undefined || value === null ? '' : Array.isArray(value) ? value.join(', ') : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * A collection's rows as CSV: `Title`, `Path`, then one column per field in
 * the order given, each value as exported to front matter (lists joined with
 * `, `). CRLF line ends, as RFC 4180 and spreadsheet tools expect.
 */
export function collectionCsv(
  fields: FieldDef[],
  rows: Array<{ title: string; path: string; values: Record<string, unknown> }>
): string {
  const lines = [['Title', 'Path', ...fields.map((f) => f.name)].map(cell).join(',')];
  for (const row of rows) lines.push([row.title, row.path, ...fields.map((f) => row.values[f.name])].map(cell).join(','));
  return lines.map((l) => `${l}\r\n`).join('');
}
