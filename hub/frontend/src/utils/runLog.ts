/**
 * The text log shown for a run: the Hub's own record of what happened to it,
 * followed by any log lines the Server sent back.
 */

import type { ExecutionResponse } from "@api";
import { formatDuration } from "./format";

/** One Server log entry as text, whatever shape the Server sent. */
export function logEntryText(entry: unknown): string {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    const record = entry as Record<string, unknown>;
    const message = record.message ?? record.msg ?? record.text;
    if (typeof message === "string") {
      const time = record.timestamp ?? record.time ?? record.ts;
      const level = record.level ?? record.severity;
      return [time, level ? String(level).toUpperCase() : null, message]
        .filter((part) => part !== null && part !== undefined && part !== "")
        .map(String)
        .join(" ");
    }
  }
  return JSON.stringify(entry);
}

/** Timeline lines built from the run's own fields. */
export function hubTimeline(execution: ExecutionResponse): string[] {
  const lines = [
    `${execution.queued_at} Queued (${execution.trigger_type}${
      execution.triggered_by ? `, by ${execution.triggered_by}` : ""
    })`,
  ];
  if (execution.started_at) lines.push(`${execution.started_at} Started on ${execution.server_name}`);
  const end = execution.completed_at ?? "";
  switch (execution.status) {
    case "completed":
      lines.push(`${end} Completed in ${formatDuration(execution.duration_seconds)}`.trim());
      break;
    case "failed":
      lines.push(`${end} Failed${execution.duration_seconds !== null ? ` after ${formatDuration(execution.duration_seconds)}` : ""}`.trim());
      if (execution.error_message) {
        for (const line of execution.error_message.split(/\r?\n/)) lines.push(`  ${line}`);
      }
      break;
    case "cancelled":
      lines.push(`${end} Cancelled`.trim());
      break;
    default:
      lines.push(`Status: ${execution.status}`);
  }
  return lines;
}

export function buildRunLog(execution: ExecutionResponse, serverLogs: readonly unknown[] | null): string[] {
  const lines = hubTimeline(execution);
  if (serverLogs && serverLogs.length > 0) {
    lines.push("", "Server log:");
    for (const entry of serverLogs) lines.push(...logEntryText(entry).split(/\r?\n/));
  }
  return lines;
}

/** Lines containing the search text, case ignored, with their line numbers. */
export function searchLines(lines: readonly string[], query: string): Array<{ number: number; text: string }> {
  const needle = query.trim().toLowerCase();
  return lines
    .map((text, index) => ({ number: index + 1, text }))
    .filter((line) => needle === "" || line.text.toLowerCase().includes(needle));
}
