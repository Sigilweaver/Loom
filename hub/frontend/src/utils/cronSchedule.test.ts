import { describe, expect, it } from "vitest";
import {
  describeCron,
  nextCronRuns,
  parseCronExpression,
  zonedInstant,
  type CronFields,
} from "./cronSchedule";

function fields(expression: string): CronFields {
  const parsed = parseCronExpression(expression);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.fields;
}

function text(expression: string): string {
  const result = describeCron(expression);
  if (!result.ok) throw new Error(result.error);
  return result.text;
}

describe("parseCronExpression", () => {
  it("expands lists, ranges, steps and names", () => {
    const f = fields("0,30 9-17/4 1,15 jan-mar mon-fri");
    expect(f.minutes).toEqual([0, 30]);
    expect(f.hours).toEqual([9, 13, 17]);
    expect(f.days).toEqual([1, 15]);
    expect(f.months).toEqual([1, 2, 3]);
    expect(f.weekdays).toEqual([1, 2, 3, 4, 5]);
  });

  it("treats 7 and 0 as Sunday, as the scheduler does", () => {
    expect(fields("0 0 * * 7").weekdays).toEqual([0]);
    expect(fields("0 0 * * 5-7").weekdays).toEqual([0, 5, 6]);
    expect(fields("0 0 * * fri-sun").weekdays).toEqual([0, 5, 6]);
    expect(fields("0 0 * * */2").weekdays).toEqual([0, 2, 4, 6]);
  });

  it("reads a start with a step as running to the end of the range", () => {
    expect(fields("5/20 * * * *").minutes).toEqual([5, 25, 45]);
  });

  it("rejects malformed expressions with a reason", () => {
    for (const bad of ["", "* * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "5-1 * * * *", "*/0 * * * *", "x * * * *", "1,,2 * * * *", "0 0 * * 1-2-3"]) {
      const result = parseCronExpression(bad);
      expect(result.ok, bad).toBe(false);
    }
  });
});

describe("describeCron", () => {
  it.each([
    ["* * * * *", "Every minute"],
    ["*/15 * * * *", "Every 15 minutes"],
    ["0 * * * *", "Every hour, on the hour"],
    ["30 * * * *", "Every hour at :30 past"],
    ["0 */6 * * *", "Every 6 hours, on the hour"],
    ["30 9 * * *", "At 9:30 AM every day"],
    ["0 9,17 * * *", "At 9:00 AM and 5:00 PM every day"],
    ["0 9 * * 1-5", "At 9:00 AM on weekdays"],
    ["0 10 * * 0,6", "At 10:00 AM on weekends"],
    ["0 8 * * 1", "At 8:00 AM on Monday"],
    ["0 8 * * 1,3,5", "At 8:00 AM on Monday, Wednesday and Friday"],
    ["0 8 * * 5-7", "At 8:00 AM on Friday through Sunday"],
    ["0 0 1 * *", "At 12:00 AM on the 1st of the month"],
    ["0 6 1,15 * *", "At 6:00 AM on the 1st and 15th of the month"],
    ["0 6 1 1,7 *", "At 6:00 AM on the 1st of the month in January and July"],
    ["0 12 13 * 5", "At 12:00 PM on the 13th of the month, when that day is a Friday"],
    ["*/10 9-17 * * 1-5", "Every 10 minutes during the 9 AM through 5 PM hours on weekdays"],
  ])("%s -> %s", (expression, expected) => {
    expect(text(expression)).toBe(expected);
  });

  it("does not flatten compound step lists into simple step phrases", () => {
    expect(text("*/15,5 * * * *")).not.toBe("Every 15 minutes");
    expect(text("0 */6,3 * * *")).not.toBe("Every 6 hours, on the hour");
  });
});

describe("zonedInstant", () => {
  it("finds the instant for a wall-clock time in a zone", () => {
    // 9:00 in New York in January is 14:00 UTC.
    expect(new Date(zonedInstant(Date.UTC(2026, 0, 15, 9, 0), "America/New_York") as number).toISOString()).toBe(
      "2026-01-15T14:00:00.000Z"
    );
  });

  it("returns null for a time skipped when clocks go forward", () => {
    expect(zonedInstant(Date.UTC(2026, 2, 8, 2, 30), "America/New_York")).toBeNull();
  });

  it("picks the earlier instant when clocks go back", () => {
    expect(new Date(zonedInstant(Date.UTC(2026, 10, 1, 1, 30), "America/New_York") as number).toISOString()).toBe(
      "2026-11-01T05:30:00.000Z"
    );
  });
});

describe("nextCronRuns", () => {
  const from = new Date("2026-03-04T12:00:00Z"); // a Wednesday

  it("lists the next five runs in the schedule's time zone", () => {
    const runs = nextCronRuns(fields("0 9 * * 1-5"), { timeZone: "America/New_York", from });
    expect(runs.map((d) => d.toISOString())).toEqual([
      "2026-03-04T14:00:00.000Z",
      "2026-03-05T14:00:00.000Z",
      "2026-03-06T14:00:00.000Z",
      // Clocks go forward on Sunday March 8, so 9 AM is 13:00 UTC from Monday.
      "2026-03-09T13:00:00.000Z",
      "2026-03-10T13:00:00.000Z",
    ]);
  });

  it("skips a run whose time does not exist that day", () => {
    const runs = nextCronRuns(fields("30 2 * * *"), {
      timeZone: "America/New_York",
      from: new Date("2026-03-07T00:00:00Z"),
      count: 2,
    });
    expect(runs.map((d) => d.toISOString())).toEqual(["2026-03-07T07:30:00.000Z", "2026-03-09T06:30:00.000Z"]);
  });

  it("waits for the start time", () => {
    const runs = nextCronRuns(fields("0 0 * * *"), {
      timeZone: "UTC",
      from,
      count: 1,
      startAt: new Date("2026-04-01T00:00:00Z"),
    });
    expect(runs[0]?.toISOString()).toBe("2026-04-01T00:00:00.000Z");
  });

  it("requires both day of month and weekday when both are set", () => {
    const runs = nextCronRuns(fields("0 12 13 * 5"), { timeZone: "UTC", from, count: 2 });
    expect(runs.map((d) => d.toISOString())).toEqual(["2026-03-13T12:00:00.000Z", "2026-11-13T12:00:00.000Z"]);
  });

  it("finds rare dates far ahead", () => {
    const runs = nextCronRuns(fields("0 0 29 2 *"), { timeZone: "UTC", from, count: 1 });
    expect(runs[0]?.toISOString()).toBe("2028-02-29T00:00:00.000Z");
  });

  it("returns nothing for a date that never comes", () => {
    expect(nextCronRuns(fields("0 0 31 2 *"), { timeZone: "UTC", from })).toEqual([]);
  });

  it("is quick for every-minute schedules", () => {
    const runs = nextCronRuns(fields("* * * * *"), { timeZone: "UTC", from });
    expect(runs.map((d) => d.toISOString())).toEqual([
      "2026-03-04T12:01:00.000Z",
      "2026-03-04T12:02:00.000Z",
      "2026-03-04T12:03:00.000Z",
      "2026-03-04T12:04:00.000Z",
      "2026-03-04T12:05:00.000Z",
    ]);
  });
});
