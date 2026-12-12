import { describe, expect, it } from "vitest";
import { classifyDuration, dailyMedians, median, medianByWorkflow, trendChange } from "./durations";

const run = (workflow_id: string, duration_seconds: number | null, queued_at: string, status = "completed") => ({
  workflow_id,
  duration_seconds,
  queued_at,
  status,
});

describe("durations", () => {
  it("takes the median of odd and even lists", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("groups completed runs by workflow and ignores the rest", () => {
    const typical = medianByWorkflow([
      run("a", 10, "2026-03-01T10:00:00Z"),
      run("a", 20, "2026-03-01T11:00:00Z"),
      run("a", 30, "2026-03-01T12:00:00Z"),
      run("a", 500, "2026-03-01T13:00:00Z", "failed"),
      run("b", null, "2026-03-01T13:00:00Z"),
    ]);
    expect(typical.get("a")).toEqual({ median: 20, count: 3 });
    expect(typical.has("b")).toBe(false);
  });

  it("labels runs against their workflow's median", () => {
    const typical = { median: 20, count: 5 };
    expect(classifyDuration(40, typical).tone).toBe("slow");
    expect(classifyDuration(10, typical).tone).toBe("fast");
    expect(classifyDuration(22, typical).tone).toBe("typical");
    expect(classifyDuration(40, { median: 20, count: 2 }).tone).toBe("unknown");
    expect(classifyDuration(null, typical).tone).toBe("unknown");
  });

  it("builds a daily series with empty days and spots a slowdown", () => {
    const now = new Date(2026, 2, 10, 15, 0);
    const day = (d: number) => new Date(2026, 2, d, 9, 0).toISOString();
    const series = dailyMedians(
      [run("a", 10, day(5)), run("a", 10, day(6)), run("a", 20, day(9)), run("a", 20, day(10)), run("a", 9, day(1))],
      6,
      now
    );
    expect(series.map((p) => p.day)).toEqual([
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
      "2026-03-10",
    ]);
    expect(series.map((p) => p.median)).toEqual([10, 10, null, null, 20, 20]);
    expect(trendChange(series)).toBeCloseTo(1);
    expect(trendChange(series.slice(0, 3))).toBeNull();
  });
});
