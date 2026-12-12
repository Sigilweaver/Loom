/**
 * CSV and JSON export of table data.
 *
 * Lists in the Hub are paged on the server, so an export walks the pages
 * with the same filters the table shows, up to a cap that keeps a browser
 * download reasonable.
 */

import { saveBlob } from "./download";

export interface ExportColumn<T> {
  header: string;
  value: (row: T) => string | number | boolean | null | undefined;
}

export type ExportFormat = "csv" | "json";

/** Rows an export collects at most. */
export const EXPORT_ROW_CAP = 5000;

/** Quote a CSV field when it holds a comma, quote or line break. */
export function csvField(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  // A leading = + - @ makes spreadsheet apps run the cell as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv<T>(rows: readonly T[], columns: readonly ExportColumn<T>[]): string {
  const lines = [columns.map((column) => csvField(column.header)).join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => csvField(column.value(row))).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * Fetch every page of a list, `pageSize` rows at a time, stopping at `cap`.
 * Returns the rows and whether the cap cut the list short.
 */
export async function collectPages<T>(
  fetchPage: (offset: number, limit: number) => Promise<{ items: T[]; total: number }>,
  { pageSize = 200, cap = EXPORT_ROW_CAP }: { pageSize?: number; cap?: number } = {}
): Promise<{ rows: T[]; total: number; truncated: boolean }> {
  const rows: T[] = [];
  let total = 0;
  for (let offset = 0; offset < cap; offset += pageSize) {
    const limit = Math.min(pageSize, cap - offset);
    const page = await fetchPage(offset, limit);
    total = page.total;
    rows.push(...page.items);
    if (page.items.length < limit || rows.length >= total) break;
  }
  return { rows: rows.slice(0, cap), total, truncated: total > cap };
}

/** A file name like `executions-2026-03-02T1405.csv`. */
export function exportFilename(base: string, format: ExportFormat, now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(
    now.getHours()
  )}${pad(now.getMinutes())}`;
  return `${base}-${stamp}.${format}`;
}

/** Save rows as a CSV or JSON download. JSON keeps the full row objects. */
export function downloadRows<T>(
  rows: readonly T[],
  columns: readonly ExportColumn<T>[],
  format: ExportFormat,
  base: string
): void {
  const filename = exportFilename(base, format);
  if (format === "csv") {
    saveBlob(new Blob([toCsv(rows, columns)], { type: "text/csv;charset=utf-8" }), filename);
  } else {
    saveBlob(
      new Blob([`${JSON.stringify(rows, null, 2)}\n`], { type: "application/json" }),
      filename
    );
  }
}
