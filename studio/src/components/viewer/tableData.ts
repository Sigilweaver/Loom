/**
 * Pure helpers for the Data Viewer: per-column profiles computed from the
 * loaded preview rows (no server calls) and text formats for copying rows.
 */

export interface ProfileColumnInput {
  name: string;
  dtype: string;
}

export interface TopValue {
  value: string;
  count: number;
}

export interface ColumnStats {
  name: string;
  dtype: string;
  rowCount: number;
  nullCount: number;
  nullPercent: number;
  distinctCount: number;
  numeric: { min: number; max: number; mean: number; median: number } | null;
  topValues: TopValue[];
}

const NUMERIC_DTYPES = ['Int8', 'Int16', 'Int32', 'Int64', 'UInt8', 'UInt16', 'UInt32', 'UInt64', 'Float32', 'Float64', 'Decimal'];

export function isNumericDtype(dtype: string): boolean {
  return NUMERIC_DTYPES.some((t) => dtype.includes(t));
}

function toKey(value: unknown): string {
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}

/** Profile one column of the preview rows. */
export function profileColumn(
  rows: Record<string, unknown>[],
  column: ProfileColumnInput,
  topN = 5
): ColumnStats {
  const counts = new Map<string, number>();
  const numbers: number[] = [];
  const numeric = isNumericDtype(column.dtype);
  let nullCount = 0;

  for (const row of rows) {
    const value = row[column.name];
    if (value === null || value === undefined) {
      nullCount++;
      continue;
    }
    const key = toKey(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (numeric) {
      const n = typeof value === 'number' ? value : Number(value);
      if (Number.isFinite(n)) numbers.push(n);
    }
  }

  let stats: ColumnStats['numeric'] = null;
  if (numeric && numbers.length > 0) {
    const sorted = [...numbers].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
    const sum = sorted.reduce((acc, n) => acc + n, 0);
    stats = { min: sorted[0]!, max: sorted[sorted.length - 1]!, mean: sum / sorted.length, median };
  }

  const topValues = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, topN)
    .map(([value, count]) => ({ value, count }));

  return {
    name: column.name,
    dtype: column.dtype,
    rowCount: rows.length,
    nullCount,
    nullPercent: rows.length === 0 ? 0 : (nullCount / rows.length) * 100,
    distinctCount: counts.size,
    numeric: stats,
    topValues,
  };
}

/** Keep rows where any of the given columns contains the query (case-insensitive). */
export function filterRows(
  rows: Record<string, unknown>[],
  columns: string[],
  query: string
): Record<string, unknown>[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((row) =>
    columns.some((c) => {
      const v = row[c];
      return v !== null && v !== undefined && toKey(v).toLowerCase().includes(q);
    })
  );
}

export type CopyFormat = 'tsv' | 'csv' | 'json' | 'markdown';

function cellText(value: unknown): string {
  return value === null || value === undefined ? '' : toKey(value);
}

function csvCell(value: unknown): string {
  const s = cellText(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function tsvCell(value: unknown): string {
  const s = cellText(value);
  return /[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function markdownCell(value: unknown): string {
  return cellText(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Format rows for the clipboard. JSON keeps nulls and native values. */
export function formatRows(
  rows: Record<string, unknown>[],
  columns: string[],
  format: CopyFormat,
  includeHeaders = true
): string {
  if (format === 'json') {
    const objects = rows.map((row) => Object.fromEntries(columns.map((c) => [c, row[c] ?? null])));
    return JSON.stringify(objects, null, 2);
  }
  if (format === 'markdown') {
    const lines = [
      `| ${columns.map(markdownCell).join(' | ')} |`,
      `| ${columns.map(() => '---').join(' | ')} |`,
      ...rows.map((row) => `| ${columns.map((c) => markdownCell(row[c])).join(' | ')} |`),
    ];
    return lines.join('\n');
  }
  const cell = format === 'csv' ? csvCell : tsvCell;
  const sep = format === 'csv' ? ',' : '\t';
  const lines: string[] = [];
  if (includeHeaders) lines.push(columns.map(cell).join(sep));
  for (const row of rows) lines.push(columns.map((c) => cell(row[c])).join(sep));
  return lines.join('\n');
}
