/**
 * Text Input: a small typed table stored in the workflow.
 *
 * These checks match the Server's TextInputTool (text_input.py), so Studio
 * can show the same problems before a run: the same column types, limits,
 * cell rules and messages.
 */

import type { FieldValue, ToolConfig } from "@domain/workflow/entities/workflow";

export const TEXT_INPUT_COLUMN_TYPES = ["String", "Int64", "Float64", "Boolean", "Date"] as const;
export type TextInputColumnType = (typeof TEXT_INPUT_COLUMN_TYPES)[number];

export interface TextInputColumn {
  name: string;
  type: TextInputColumnType;
}

// The table lives in the workflow file, so it stays small (as on the Server).
export const TEXT_INPUT_MAX_COLUMNS = 100;
export const TEXT_INPUT_MAX_ROWS = 1000;
export const TEXT_INPUT_MAX_CELLS = 20_000;
export const TEXT_INPUT_MAX_CELL_CHARS = 1000;
export const TEXT_INPUT_MAX_NAME_CHARS = 200;

const INT_RE = /^[+-]?\d+$/;
const FLOAT_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TRUE_WORDS = new Set(["true", "yes", "1"]);
const FALSE_WORDS = new Set(["false", "no", "0"]);
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

const isColumnType = (value: unknown): value is TextInputColumnType =>
  typeof value === "string" && (TEXT_INPUT_COLUMN_TYPES as readonly string[]).includes(value);

/** A cell as text, or null when empty. Numbers and booleans are accepted as their text. */
export function cellText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value === "" ? null : value;
  return null;
}

/**
 * Rows as a config value. FieldValue has no list-of-lists member, and adding
 * one would loosen every other array setting, so the table is cast here.
 */
export const rowsValue = (rows: string[][]): FieldValue => rows as unknown as FieldValue;

/**
 * Why a cell does not fit its column type, or null when it fits (or is empty).
 * The reasons are the Server's.
 */
export function cellProblem(value: unknown, type: string): string | null {
  if (value !== null && value !== undefined && typeof value === "object") return "must be text";
  const text = cellText(value);
  if (text === null || type === "String") return null;
  const stripped = text.trim();
  if (stripped === "") return null;
  switch (type) {
    case "Int64": {
      if (!INT_RE.test(stripped)) return "is not a whole number";
      const number = BigInt(stripped);
      return number < INT64_MIN || number > INT64_MAX
        ? "is too large for a whole number column"
        : null;
    }
    case "Float64":
      if (!FLOAT_RE.test(stripped)) return "is not a number";
      return Number.isFinite(Number(stripped)) ? null : "is too large for a number column";
    case "Boolean": {
      const lowered = stripped.toLowerCase();
      return TRUE_WORDS.has(lowered) || FALSE_WORDS.has(lowered) ? null : "is not true or false";
    }
    case "Date": {
      const match = DATE_RE.exec(stripped);
      if (!match) return "is not a date written as YYYY-MM-DD";
      const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
      const parsed = new Date(Date.UTC(year, month - 1, day));
      const real =
        year >= 1 &&
        parsed.getUTCFullYear() === year &&
        parsed.getUTCMonth() === month - 1 &&
        parsed.getUTCDate() === day;
      return real ? null : "is not a real date";
    }
    default:
      return `has an unknown column type '${type}'`;
  }
}

/** The config's columns, keeping each one's position even when it is malformed. */
export function readColumns(config: ToolConfig): TextInputColumn[] {
  const raw = Array.isArray(config.columns) ? config.columns : [];
  return raw.map((column) => {
    const record = (column && typeof column === "object" ? column : {}) as Record<string, unknown>;
    return {
      name: typeof record.name === "string" ? record.name : "",
      type: isColumnType(record.type) ? record.type : "String",
    };
  });
}

/** The config's rows as text cells, padded or cut to the column count. */
export function readRows(config: ToolConfig, columnCount: number): string[][] {
  const raw = Array.isArray(config.rows) ? config.rows : [];
  return raw.map((row) => {
    const cells = Array.isArray(row) ? row : [];
    return Array.from({ length: columnCount }, (_, i) => cellText(cells[i]) ?? "");
  });
}

/**
 * Every problem the Server would refuse the table for, in its order and words.
 * Cell problems name their row and column.
 */
export function textInputProblems(config: ToolConfig): string[] {
  const columns = config.columns === undefined ? [{ name: "Column1", type: "String" }] : config.columns;
  const rows = config.rows === undefined ? [[""]] : config.rows;
  if (!Array.isArray(columns)) return ["'columns' must be a list of columns"];
  if (!Array.isArray(rows) || !rows.every(Array.isArray)) {
    return ["'rows' must be a list of rows, each a list of cells"];
  }

  const problems: string[] = [];
  if (columns.length === 0) problems.push("Add at least one column");
  if (columns.length > TEXT_INPUT_MAX_COLUMNS) {
    problems.push(`A Text Input table can have at most ${TEXT_INPUT_MAX_COLUMNS} columns`);
  }
  if (rows.length > TEXT_INPUT_MAX_ROWS) {
    problems.push(`A Text Input table can have at most ${TEXT_INPUT_MAX_ROWS} rows`);
  }
  if (columns.length * rows.length > TEXT_INPUT_MAX_CELLS) {
    problems.push(`A Text Input table can have at most ${TEXT_INPUT_MAX_CELLS} cells`);
  }

  const seen = new Set<string>();
  const types: string[] = [];
  columns.forEach((column, i) => {
    const index = i + 1;
    if (!column || typeof column !== "object" || Array.isArray(column)) {
      problems.push(`Column ${index} must have a name and a type`);
      types.push("String");
      return;
    }
    const record = column as Record<string, unknown>;
    const name = record.name ?? "";
    if (typeof name !== "string" || name.trim() === "") {
      problems.push(`Column ${index} has no name`);
    } else if (name.length > TEXT_INPUT_MAX_NAME_CHARS) {
      problems.push(`Column ${index}'s name is longer than ${TEXT_INPUT_MAX_NAME_CHARS} characters`);
    } else if (seen.has(name)) {
      problems.push(`Two columns are named '${name}'. Column names must be unique`);
    } else {
      seen.add(name);
    }
    const type = record.type ?? "String";
    if (!isColumnType(type)) {
      problems.push(
        `Column ${index} has type '${String(type)}'. Use one of: ${TEXT_INPUT_COLUMN_TYPES.join(", ")}`
      );
    }
    types.push(typeof type === "string" ? type : "String");
  });

  const wide = (rows as unknown[][]).findIndex((row) => row.length > columns.length);
  if (wide >= 0) {
    const cells = (rows[wide] as unknown[]).length;
    problems.push(`Row ${wide + 1} has ${cells} cells but the table has ${columns.length} columns`);
  }
  if (problems.length > 0) return problems;

  // Cell values, checked only once the shape is right (as on the Server).
  const names = columns.map((c) => String((c as Record<string, unknown>).name));
  (rows as unknown[][]).forEach((row, r) => {
    row.forEach((cell, c) => {
      const where = `row ${r + 1}, column '${names[c]}'`;
      if (typeof cell === "string" && cell.length > TEXT_INPUT_MAX_CELL_CHARS) {
        problems.push(`${where} is longer than ${TEXT_INPUT_MAX_CELL_CHARS} characters`);
        return;
      }
      const reason = cellProblem(cell, types[c] ?? "String");
      if (reason) {
        const shown = cell !== null && typeof cell === "object" ? "(a list)" : cellText(cell) ?? "";
        problems.push(`${where}: '${shown}' ${reason}`);
      }
    });
  });
  return problems;
}
