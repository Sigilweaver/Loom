/**
 * Run duration statistics for badges and trend charts.
 *
 * A run's duration is compared with the median of the other finished runs of
 * the same workflow, so a badge can say whether it was quick or slow for that
 * workflow rather than against a fixed threshold.
 */

export interface DurationSample {
  workflow_id: string;
  duration_seconds: number | null;
  queued_at: string;
  status: string;
}

export type DurationTone = "fast" | "typical" | "slow" | "unknown";

/** A run this much over or under its workflow's median counts as slow or fast. */
const SLOW_RATIO = 1.5;
const FAST_RATIO = 0.67;
/** Medians from fewer runs than this are too noisy to compare against. */
export const MIN_SAMPLES = 3;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
    : (sorted[middle] as number);
}

function finished(sample: DurationSample): sample is DurationSample & { duration_seconds: number } {
  return (
    sample.status === "completed" &&
    typeof sample.duration_seconds === "number" &&
    Number.isFinite(sample.duration_seconds)
  );
}

/** Median duration of completed runs, per workflow id, with the sample count. */
export function medianByWorkflow(
  samples: readonly DurationSample[]
): Map<string, { median: number; count: number }> {
  const groups = new Map<string, number[]>();
  for (const sample of samples) {
    if (!finished(sample)) continue;
    const list = groups.get(sample.workflow_id) ?? [];
    list.push(sample.duration_seconds);
    groups.set(sample.workflow_id, list);
  }
  const result = new Map<string, { median: number; count: number }>();
  for (const [workflowId, values] of groups) {
    result.set(workflowId, { median: median(values) as number, count: values.length });
  }
  return result;
}

/** How a duration compares with its workflow's typical duration. */
export function classifyDuration(
  seconds: number | null | undefined,
  typical: { median: number; count: number } | undefined
): { tone: DurationTone; ratio: number | null } {
  if (seconds === null || seconds === undefined || !typical || typical.count < MIN_SAMPLES) {
    return { tone: "unknown", ratio: null };
  }
  if (typical.median <= 0) return { tone: "typical", ratio: null };
  const ratio = seconds / typical.median;
  if (ratio >= SLOW_RATIO) return { tone: "slow", ratio };
  if (ratio <= FAST_RATIO) return { tone: "fast", ratio };
  return { tone: "typical", ratio };
}

export interface DailyDuration {
  /** Local date, YYYY-MM-DD. */
  day: string;
  median: number | null;
  runs: number;
}

function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Median completed-run duration for each of the last `days` local days,
 * oldest first. Days with no completed runs have a null median.
 */
export function dailyMedians(
  samples: readonly DurationSample[],
  days = 14,
  now: Date = new Date()
): DailyDuration[] {
  const byDay = new Map<string, number[]>();
  for (const sample of samples) {
    if (!finished(sample)) continue;
    const key = localDay(new Date(sample.queued_at));
    const list = byDay.get(key) ?? [];
    list.push(sample.duration_seconds);
    byDay.set(key, list);
  }
  const result: DailyDuration[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = localDay(date);
    const values = byDay.get(key) ?? [];
    result.push({ day: key, median: median(values), runs: values.length });
  }
  return result;
}

/**
 * The change between the median of the older and the newer half of the days
 * that have data, as a fraction (0.2 = 20% slower). Null with too little data.
 */
export function trendChange(series: readonly DailyDuration[]): number | null {
  const points = series.filter((point) => point.median !== null).map((p) => p.median as number);
  if (points.length < 4) return null;
  const half = Math.floor(points.length / 2);
  const before = median(points.slice(0, half));
  const after = median(points.slice(points.length - half));
  if (before === null || after === null || before <= 0) return null;
  return (after - before) / before;
}
