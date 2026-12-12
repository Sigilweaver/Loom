/**
 * Generate Rows: one column of evenly spaced numbers, dates or date-times.
 *
 * These checks match the Server's GenerateRowsTool (generate_rows.py), so
 * Studio can show the same problems, and the same row count, before a run.
 */

import type { ToolConfig } from "@domain/workflow/entities/workflow";

export const GENERATE_ROWS_KINDS = ["number", "date", "datetime"] as const;
export type GenerateRowsKind = (typeof GENERATE_ROWS_KINDS)[number];

/** The most rows the tool makes (as on the Server). */
export const GENERATE_ROWS_MAX_ROWS = 10_000_000;
export const GENERATE_ROWS_MAX_NAME_CHARS = 200;

export const GENERATE_ROWS_DATE_UNITS = ["d", "w", "mo", "q", "y"] as const;
export const GENERATE_ROWS_DATETIME_UNITS = [...GENERATE_ROWS_DATE_UNITS, "h", "m", "s"] as const;
export type GenerateRowsUnit = (typeof GENERATE_ROWS_DATETIME_UNITS)[number];

// Defaults match the Server's tool and Studio's defaultConfig.
export const GENERATE_ROWS_DEFAULT_KIND: GenerateRowsKind = "number";
export const GENERATE_ROWS_DEFAULT_START = 1;
export const GENERATE_ROWS_DEFAULT_END = 10;
export const GENERATE_ROWS_DEFAULT_STEP = 1;
export const GENERATE_ROWS_DEFAULT_INTERVAL = "1d";
export const GENERATE_ROWS_DEFAULT_COLUMN = "Value";

const MAX_SAFE_INT = Number.MAX_SAFE_INTEGER;
const LAND_TOLERANCE = 1e-9;
const INTERVAL_RE = /^([1-9][0-9]{0,4})(mo|d|w|q|y|h|m|s)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

const UNIT_MS: Partial<Record<GenerateRowsUnit, number>> = {
  d: 86_400_000,
  w: 7 * 86_400_000,
  h: 3_600_000,
  m: 60_000,
  s: 1_000,
};
const UNIT_MONTHS: Partial<Record<GenerateRowsUnit, number>> = { mo: 1, q: 3, y: 12 };

export const isGenerateRowsKind = (value: unknown): value is GenerateRowsKind =>
  typeof value === "string" && (GENERATE_ROWS_KINDS as readonly string[]).includes(value);

/** A step such as "15m" split into its amount and unit, or null when it is not one. */
export function parseInterval(value: unknown): { amount: number; unit: GenerateRowsUnit } | null {
  if (typeof value !== "string") return null;
  const match = INTERVAL_RE.exec(value);
  if (!match) return null;
  return { amount: Number(match[1]), unit: match[2] as GenerateRowsUnit };
}

/** Calendar parts of a moment, read as UTC so no time zone shifts it. */
interface Moment {
  year: number;
  month: number; // 1 to 12
  day: number;
  ms: number; // Time of day in milliseconds
}

const daysInMonth = (year: number, month: number): number => {
  const d = new Date(0);
  d.setUTCFullYear(year, month, 0); // Day 0 of the next month: the last day
  return d.getUTCDate();
};

/** Milliseconds since 1970 for a moment (years 1 to 9999 included). */
function momentMs(m: Moment): number {
  const d = new Date(0);
  d.setUTCFullYear(m.year, m.month - 1, m.day);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() + m.ms;
}

function parseMoment(value: unknown, kind: "date" | "datetime"): Moment | "format" | "unreal" {
  if (typeof value !== "string") return "format";
  const match = (kind === "date" ? DATE_RE : DATETIME_RE).exec(value);
  if (!match) return "format";
  // A date has no time parts: they are midnight.
  const part = (i: number) => Number(match[i] ?? 0);
  const [year, month, day, hour, minute, second] = [1, 2, 3, 4, 5, 6].map(part) as [
    number, number, number, number, number, number,
  ];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return "unreal";
  if (hour > 23 || minute > 59 || second > 59) return "unreal";
  return { year, month, day, ms: ((hour * 60 + minute) * 60 + second) * 1000 };
}

function addMonths(m: Moment, months: number): Moment | null {
  const index = m.month - 1 + months;
  const year = m.year + Math.floor(index / 12);
  const month = (index % 12) + 1;
  if (year > 9999) return null;
  return { ...m, year, month, day: Math.min(m.day, daysInMonth(year, month)) };
}

/** How many of start, start + interval, ... are on or before end (as the Server counts). */
function momentCount(start: Moment, end: Moment, amount: number, unit: GenerateRowsUnit): number {
  const perStep = UNIT_MONTHS[unit];
  if (perStep !== undefined) {
    const step = amount * perStep;
    const months = (end.year - start.year) * 12 + end.month - start.month;
    const last = Math.floor(months / step);
    const candidate = addMonths(start, last * step);
    return candidate !== null && momentMs(candidate) <= momentMs(end) ? last + 1 : last;
  }
  return Math.floor((momentMs(end) - momentMs(start)) / (amount * UNIT_MS[unit]!)) + 1;
}

const isNumber = (value: unknown): value is number => typeof value === "number";

function numberProblem(value: unknown, what: string): string | null {
  if (!isNumber(value)) return `${what} must be a number, such as 1 or 0.5`;
  if (!Number.isFinite(value)) return `${what} must be a finite number`;
  if (Number.isInteger(value) && Math.abs(value) > MAX_SAFE_INT) {
    return `${what} must be between -${MAX_SAFE_INT.toLocaleString("en-US")} and ${MAX_SAFE_INT.toLocaleString("en-US")} for whole numbers`;
  }
  return null;
}

const tooMany = (count: number | null) =>
  `This would make ${count === null ? "too many rows" : `${count.toLocaleString("en-US")} rows`}, more than the limit of ${GENERATE_ROWS_MAX_ROWS.toLocaleString("en-US")}. Use a larger step or a shorter range`;

export interface GenerateRowsCheck {
  /** The first problem, as the Server words it, or null. */
  problem: string | null;
  /** Rows the config makes, when it has no problem. */
  count: number | null;
}

/**
 * Check a Generate Rows config as the Server does. A whole number in Studio
 * may have been typed as a decimal (1.0), which JavaScript cannot tell apart,
 * so a number column is Int64 here when every value is whole.
 */
export function checkGenerateRows(config: ToolConfig): GenerateRowsCheck {
  const fail = (problem: string): GenerateRowsCheck => ({ problem, count: null });
  const kind = config.kind ?? GENERATE_ROWS_DEFAULT_KIND;
  if (!isGenerateRowsKind(kind)) {
    return fail(`Kind '${String(kind)}' is not known. Use one of: ${GENERATE_ROWS_KINDS.join(", ")}`);
  }
  const column = config.columnName ?? GENERATE_ROWS_DEFAULT_COLUMN;
  if (typeof column !== "string" || column.trim() === "") return fail("Enter a name for the new column");
  if (column.length > GENERATE_ROWS_MAX_NAME_CHARS) {
    return fail(`The column name is longer than ${GENERATE_ROWS_MAX_NAME_CHARS} characters`);
  }

  if (kind === "number") {
    const start = config.start === undefined ? GENERATE_ROWS_DEFAULT_START : config.start;
    const end = config.end === undefined ? GENERATE_ROWS_DEFAULT_END : config.end;
    const step = config.step === undefined ? GENERATE_ROWS_DEFAULT_STEP : config.step;
    const problem =
      numberProblem(start, "Start") ?? numberProblem(end, "End") ?? numberProblem(step, "Step");
    if (problem) return fail(problem);
    const [s, e, st] = [start, end, step] as number[];
    if (st === 0) return fail("Step cannot be 0");
    if (s !== e && e! > s! !== st! > 0) {
      return fail(
        st! > 0
          ? "Step is positive but End is less than Start, so the sequence never reaches End. Use a negative step to count down"
          : "Step is negative but End is greater than Start, so the sequence never reaches End. Use a positive step to count up"
      );
    }
    let count: number;
    if ([s, e, st].every((v) => Number.isInteger(v))) {
      count = Math.floor((e! - s!) / st!) + 1;
    } else {
      const steps = (e! - s!) / st!;
      if (!Number.isFinite(steps)) return fail(tooMany(null));
      const nearest = Math.round(steps);
      count =
        Math.abs(steps - nearest) <= LAND_TOLERANCE * Math.max(1, Math.abs(steps))
          ? nearest + 1
          : Math.floor(steps) + 1;
    }
    return count > GENERATE_ROWS_MAX_ROWS ? fail(tooMany(count)) : { problem: null, count };
  }

  const describe =
    kind === "date"
      ? "a date written as YYYY-MM-DD, such as 2026-01-31"
      : "a date and time written as YYYY-MM-DDTHH:MM or YYYY-MM-DDTHH:MM:SS, such as 2026-01-31T09:30";
  const moments: Moment[] = [];
  for (const [what, value] of [["Start", config.start], ["End", config.end]] as const) {
    const parsed = parseMoment(value, kind);
    if (parsed === "format") return fail(`${what} must be ${describe}`);
    if (parsed === "unreal") {
      return fail(`${what} '${String(value)}' is not a real ${kind === "date" ? "date" : "date and time"}`);
    }
    moments.push(parsed);
  }
  const units: readonly string[] = kind === "date" ? GENERATE_ROWS_DATE_UNITS : GENERATE_ROWS_DATETIME_UNITS;
  const interval = parseInterval(config.step === undefined ? GENERATE_ROWS_DEFAULT_INTERVAL : config.step);
  if (!interval || !units.includes(interval.unit)) {
    const examples = kind === "date" ? "1d, 1w, 1mo, 1q or 1y" : "1d, 1w, 1mo, 1h, 15m or 30s";
    return fail(
      `Step must be a whole number from 1 to 99999 followed by one of the units ${units.join(", ")}, such as ${examples}`
    );
  }
  const [start, end] = moments as [Moment, Moment];
  if (momentMs(end) < momentMs(start)) {
    return fail("End is before Start. Dates and times count up only, so swap them");
  }
  const count = momentCount(start, end, interval.amount, interval.unit);
  return count > GENERATE_ROWS_MAX_ROWS ? fail(tooMany(count)) : { problem: null, count };
}
