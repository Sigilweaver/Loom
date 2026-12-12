/**
 * Read any five-field cron expression the Hub accepts, describe it in plain
 * English and work out when it runs next.
 *
 * Field rules follow the Hub's scheduler: minute, hour, day of month, month
 * and weekday, each a list of values, ranges (`1-5`), steps (`*\/15`, `9-17/2`,
 * `5/10`) or names (`jan`, `mon`). Weekdays count from 0 = Sunday, and 7 is
 * Sunday too. When both the day of month and the weekday are restricted, a
 * run needs both to match, as the scheduler does.
 */

export interface CronFields {
  minutes: number[];
  hours: number[];
  days: number[];
  months: number[];
  /** 0 = Sunday. */
  weekdays: number[];
  /** Whether each field was left open (`*`), which changes the wording. */
  any: { minute: boolean; hour: boolean; day: boolean; month: boolean; weekday: boolean };
  /** The original step of a `*\/n` minute or hour field, used for wording. */
  everyMinutes: number | null;
  everyHours: number | null;
}

export type CronParseResult = { ok: true; fields: CronFields } | { ok: false; error: string };

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export const MONTH_LABELS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
export const WEEKDAY_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface FieldSpec {
  label: string;
  min: number;
  max: number;
  names?: string[];
  /** Offset added to a name's index (months count from 1). */
  nameBase?: number;
}

const SPECS: FieldSpec[] = [
  { label: "minute", min: 0, max: 59 },
  { label: "hour", min: 0, max: 23 },
  { label: "day of month", min: 1, max: 31 },
  { label: "month", min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 },
  { label: "weekday", min: 0, max: 7, names: DAY_NAMES, nameBase: 0 },
];

function parseValue(text: string, spec: FieldSpec): number {
  const lower = text.toLowerCase();
  if (spec.names) {
    const index = spec.names.indexOf(lower);
    if (index >= 0) return index + (spec.nameBase ?? 0);
  }
  if (!/^\d+$/.test(text)) throw new Error(`"${text}" is not a valid ${spec.label}`);
  const value = Number(text);
  if (value < spec.min || value > spec.max) {
    throw new Error(`${spec.label} ${value} is outside ${spec.min}-${spec.max}`);
  }
  return value;
}

function parseField(text: string, spec: FieldSpec): { values: number[]; any: boolean; step: number | null } {
  const values = new Set<number>();
  let any = false;
  let step: number | null = null;
  const isWeekday = spec.label === "weekday";
  for (const item of text.split(",")) {
    if (item === "") throw new Error(`Empty item in the ${spec.label} field`);
    const [base, stepText, extra] = item.split("/");
    if (extra !== undefined || base === undefined) throw new Error(`Invalid step in the ${spec.label} field`);
    const itemStep = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(itemStep) || itemStep < 1 || (stepText !== undefined && !/^\d+$/.test(stepText))) {
      throw new Error(`The ${spec.label} step must be a whole number of 1 or more`);
    }
    let start: number;
    let end: number;
    if (base === "*") {
      start = spec.min;
      end = isWeekday ? 6 : spec.max;
      if (stepText === undefined) any = true;
      else step = itemStep;
    } else if (base.includes("-")) {
      const bounds = base.split("-");
      if (bounds.length !== 2) throw new Error(`Invalid range "${base}" in the ${spec.label} field`);
      const [first, last] = bounds as [string, string];
      start = parseValue(first, spec);
      end = parseValue(last, spec);
      // "fri-sun" reads as Friday through Sunday.
      if (isWeekday && last.toLowerCase() === "sun" && start > 0) end = 7;
    } else {
      start = parseValue(base, spec);
      end = stepText === undefined ? start : isWeekday ? 7 : spec.max;
    }
    if (start > end) throw new Error(`The ${spec.label} range ${base} runs backwards`);
    for (let value = start; value <= end; value += itemStep) {
      values.add(isWeekday ? value % 7 : value);
    }
  }
  return { values: [...values].sort((a, b) => a - b), any, step };
}

export function parseCronExpression(expression: string): CronParseResult {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5 || parts[0] === "") {
    return { ok: false, error: `A cron expression has 5 fields; this one has ${parts[0] === "" ? 0 : parts.length}.` };
  }
  try {
    const [minute, hour, day, month, weekday] = parts.map((part, index) =>
      parseField(part, SPECS[index] as FieldSpec)
    ) as [
      ReturnType<typeof parseField>,
      ReturnType<typeof parseField>,
      ReturnType<typeof parseField>,
      ReturnType<typeof parseField>,
      ReturnType<typeof parseField>,
    ];
    return {
      ok: true,
      fields: {
        minutes: minute.values,
        hours: hour.values,
        days: day.values,
        months: month.values,
        weekdays: weekday.values,
        any: {
          minute: minute.any,
          hour: hour.any,
          day: day.any,
          month: month.any,
          weekday: weekday.any || weekday.values.length === 7,
        },
        everyMinutes: !parts[0]?.includes(",") && parts[0]?.startsWith("*/") ? minute.step : null,
        everyHours: !parts[1]?.includes(",") && parts[1]?.startsWith("*/") ? hour.step : null,
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// ---------------------------------------------------------------------------
// Plain-English description
// ---------------------------------------------------------------------------

/** "9:05 AM" for 24-hour clock values. */
export function formatClock(hour: number, minute: number): string {
  const suffix = hour < 12 ? "AM" : "PM";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${String(minute).padStart(2, "0")} ${suffix}`;
}

export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Group sorted numbers into runs, e.g. [1,2,3,5] -> [[1,3],[5,5]]. */
function runs(values: readonly number[]): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  for (const value of values) {
    const last = result[result.length - 1];
    if (last && value === last[1] + 1) last[1] = value;
    else result.push([value, value]);
  }
  return result;
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th"}`;
}

function describeRuns(values: readonly number[], label: (value: number) => string): string {
  return joinList(
    runs(values).map(([from, to]) =>
      from === to ? label(from) : to === from + 1 ? `${label(from)} and ${label(to)}` : `${label(from)} through ${label(to)}`
    )
  );
}

function evenStep(values: readonly number[], min: number, max: number): number | null {
  if (values.length < 2 || values[0] !== min) return null;
  const step = (values[1] as number) - (values[0] as number);
  for (let i = 1; i < values.length; i += 1) {
    if ((values[i] as number) - (values[i - 1] as number) !== step) return null;
  }
  return (values[values.length - 1] as number) + step > max ? step : null;
}

function describeTime(fields: CronFields): string {
  const { minutes, hours, any } = fields;
  const minuteStep = fields.everyMinutes ?? evenStep(minutes, 0, 59);
  const pad = (m: number) => `:${String(m).padStart(2, "0")}`;

  if (any.minute && any.hour) return "Every minute";
  if (any.minute) {
    return `Every minute during the ${describeRuns(hours, (h) => formatClock(h, 0).replace(":00", ""))} ${
      hours.length === 1 ? "hour" : "hours"
    }`;
  }
  if (any.hour) {
    if (minuteStep && minuteStep > 1) return `Every ${minuteStep} minutes`;
    if (minutes.length === 1) {
      return minutes[0] === 0 ? "Every hour, on the hour" : `Every hour at ${pad(minutes[0] as number)} past`;
    }
    return `Every hour at ${joinList(minutes.map(pad))} past`;
  }
  const hourStep = fields.everyHours ?? evenStep(hours, 0, 23);
  if (hourStep && hourStep > 1 && minutes.length === 1) {
    const at = minutes[0] === 0 ? "on the hour" : `at ${pad(minutes[0] as number)} past`;
    return `Every ${hourStep} hours, ${at}`;
  }
  if (minuteStep && minuteStep > 1) {
    return `Every ${minuteStep} minutes during the ${describeRuns(hours, (h) =>
      formatClock(h, 0).replace(":00", "")
    )} ${hours.length === 1 ? "hour" : "hours"}`;
  }
  const times: string[] = [];
  for (const hour of hours) for (const minute of minutes) times.push(formatClock(hour, minute));
  if (times.length <= 6) return `At ${joinList(times)}`;
  return `At ${joinList(minutes.map(pad))} past ${describeRuns(hours, (h) => formatClock(h, 0).replace(":00", ""))}`;
}

function describeDays(fields: CronFields): string {
  const { days, weekdays, any } = fields;
  let weekdayText = "";
  if (!any.weekday) {
    const key = weekdays.join(",");
    if (key === "1,2,3,4,5") weekdayText = "on weekdays";
    else if (key === "0,6") weekdayText = "on weekends";
    else {
      // Read Sunday after Saturday when that makes a single range ("Friday through Sunday").
      const ordered = weekdays[0] === 0 && weekdays.includes(6) ? [...weekdays.slice(1), 7] : weekdays;
      weekdayText = `on ${describeRuns(ordered, (d) => WEEKDAY_LABELS[d % 7] as string)}`;
    }
  }
  let dayText = "";
  if (!any.day) {
    const step = evenStep(days, 1, 31);
    dayText =
      step && step > 1
        ? `every ${step} days of the month`
        : `on the ${describeRuns(days, ordinal)} of the month`;
  }
  if (dayText && weekdayText) return `${dayText}, when that day is ${weekdayText.replace(/^on /, "a ")}`;
  return dayText || weekdayText || "every day";
}

/** Plain-English summary, e.g. "At 9:00 AM on weekdays". */
export function describeCronFields(fields: CronFields): string {
  const time = describeTime(fields);
  const days = describeDays(fields);
  const months = fields.any.month ? "" : ` in ${describeRuns(fields.months, (m) => MONTH_LABELS[m - 1] as string)}`;
  return `${time} ${days === "every day" && time.startsWith("Every") ? "" : days}${months}`
    .replace(/\s+/g, " ")
    .trim();
}

/** Describe an expression, or explain why it can't be read. */
export function describeCron(expression: string): { ok: true; text: string } | { ok: false; error: string } {
  const parsed = parseCronExpression(expression);
  return parsed.ok ? { ok: true, text: describeCronFields(parsed.fields) } : parsed;
}

// ---------------------------------------------------------------------------
// Upcoming runs
// ---------------------------------------------------------------------------

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** How far ahead to look, in days. Covers rare matches like Feb 29 on a Monday. */
const SEARCH_DAYS = 366 * 28;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function wallFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

/** True when the browser knows this IANA time zone. */
export function isKnownTimeZone(timeZone: string): boolean {
  try {
    wallFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock time in `timeZone` for an instant, as a UTC-based millisecond count. */
function wallTime(instant: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const part of wallFormatter(timeZone).formatToParts(new Date(instant))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return Date.UTC(
    parts.year as number,
    (parts.month as number) - 1,
    parts.day as number,
    parts.hour as number,
    parts.minute as number
  );
}

/**
 * The instant at which the clock in `timeZone` shows `wall`, or null when it
 * never does (the hour skipped when clocks go forward). When it shows it twice
 * (clocks going back), the earlier instant is returned.
 */
export function zonedInstant(wall: number, timeZone: string): number | null {
  const candidates = new Set<number>();
  for (const probe of [wall - DAY_MS, wall, wall + DAY_MS]) {
    const offset = wallTime(probe, timeZone) - probe;
    candidates.add(wall - offset);
  }
  const matches = [...candidates].filter((instant) => wallTime(instant, timeZone) === wall);
  return matches.length === 0 ? null : Math.min(...matches);
}

/**
 * The next `count` run times after `from`, computed in the schedule's time
 * zone. Runs before `startAt` are skipped, as the scheduler skips them.
 */
export function nextCronRuns(
  fields: CronFields,
  {
    timeZone,
    from = new Date(),
    count = 5,
    startAt = null,
  }: { timeZone: string; from?: Date; count?: number; startAt?: Date | null }
): Date[] {
  const after = Math.max(from.getTime(), startAt ? startAt.getTime() - 1 : -Infinity);
  const startWall = wallTime(after, timeZone);
  const startDay = new Date(startWall);
  const months = new Set(fields.months);
  const days = new Set(fields.days);
  const weekdays = new Set(fields.weekdays);
  const results: Date[] = [];

  for (let offset = 0; offset < SEARCH_DAYS && results.length < count; offset += 1) {
    const day = new Date(
      Date.UTC(startDay.getUTCFullYear(), startDay.getUTCMonth(), startDay.getUTCDate() + offset)
    );
    if (!months.has(day.getUTCMonth() + 1)) continue;
    if (!days.has(day.getUTCDate())) continue;
    if (!weekdays.has(day.getUTCDay())) continue;
    for (const hour of fields.hours) {
      for (const minute of fields.minutes) {
        const wall = day.getTime() + hour * 3_600_000 + minute * MINUTE_MS;
        if (wall < startWall - DAY_MS) continue;
        const instant = zonedInstant(wall, timeZone);
        if (instant === null || instant <= after) continue;
        results.push(new Date(instant));
        if (results.length >= count) return results;
      }
    }
  }
  return results;
}
