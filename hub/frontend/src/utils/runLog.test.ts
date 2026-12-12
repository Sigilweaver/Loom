import { describe, expect, it } from "vitest";
import type { ExecutionLogEntry, ExecutionLogs, ExecutionResponse } from "@api";
import { buildRunLog, logEntryText, searchLines, stepLine } from "./runLog";

const run: ExecutionResponse = {
  id: "e1",
  workflow_id: "wf",
  workflow_name: "Sales",
  server_id: "srv",
  server_name: "Server A",
  trigger_type: "manual",
  triggered_by: "ada",
  status: "failed",
  queued_at: "2026-01-01T00:00:00Z",
  started_at: "2026-01-01T00:00:01Z",
  completed_at: "2026-01-01T00:00:05Z",
  success: false,
  error_message: "boom",
  duration_seconds: 4,
  schedule_id: null,
};

function entry(extra: Partial<ExecutionLogEntry>): ExecutionLogEntry {
  return { id: 1, timestamp: "T", level: "info", step: "queued", message: "Queued", tool_id: null, details: {}, ...extra };
}

describe("stepLine", () => {
  it("leaves the level out for info steps", () => {
    expect(stepLine(entry({ message: "Queued by ada" }))).toBe("T Queued by ada");
  });

  it("names the level and the tool", () => {
    expect(stepLine(entry({ level: "error", step: "failed", message: "Tool error", tool_id: "f1" }))).toBe(
      "T ERROR [f1] Tool error"
    );
  });

  it("does not repeat a tool already named in the message", () => {
    expect(stepLine(entry({ level: "error", message: "Tool error (tool f1)", tool_id: "f1" }))).toBe(
      "T ERROR Tool error (tool f1)"
    );
  });
});

describe("buildRunLog", () => {
  it("uses the persisted step log when the Hub kept one", () => {
    const logs: ExecutionLogs = {
      source: "hub",
      failed_tool_id: null,
      logs: [entry({ id: 1 }), entry({ id: 2, level: "error", step: "failed", message: "line one\nline two" })],
    };
    expect(buildRunLog(run, logs)).toEqual(["T Queued", "T ERROR line one", "  line two"]);
  });

  it("adds the current status while a run is still going", () => {
    const logs: ExecutionLogs = { source: "hub", failed_tool_id: null, logs: [entry({})] };
    expect(buildRunLog({ ...run, status: "running" }, logs)).toEqual(["T Queued", "Status: running"]);
  });

  it("falls back to the run's own fields with no step log", () => {
    const lines = buildRunLog(run, null);
    expect(lines[0]).toContain("Queued (manual, by ada)");
    expect(lines).toContain("  boom");
    expect(lines).not.toContain("Server log:");
  });

  it("appends lines recorded by older versions after the timeline", () => {
    const logs: ExecutionLogs = { source: "record", failed_tool_id: null, logs: [entry({ level: "warning", message: "slow" })] };
    const lines = buildRunLog(run, logs);
    expect(lines.slice(-2)).toEqual(["Server log:", "T WARNING slow"]);
  });
});

describe("logEntryText", () => {
  it("handles strings, records and anything else", () => {
    expect(logEntryText("plain")).toBe("plain");
    expect(logEntryText({ msg: "hi", severity: "warn" })).toBe("WARN hi");
    expect(logEntryText(42)).toBe("42");
  });
});

describe("searchLines", () => {
  it("keeps line numbers of matches", () => {
    expect(searchLines(["a", "B", "ab"], "b")).toEqual([
      { number: 2, text: "B" },
      { number: 3, text: "ab" },
    ]);
  });
});
