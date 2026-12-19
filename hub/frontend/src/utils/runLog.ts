/**
 * The text log shown for a run: the Hub's persisted step log when it has one,
 * otherwise a timeline built from the run's own fields followed by any log
 * lines recorded for it.
 */

import type { ExecutionLogEntry, ExecutionLogs, ExecutionResponse } from "@api";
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

/** One persisted step as a log line: time, level (when not info), tool and message. */
export function stepLine(entry: ExecutionLogEntry): string {
  const parts = [entry.timestamp];
  if (entry.level !== "info") parts.push(entry.level.toUpperCase());
  if (entry.tool_id && !entry.message.includes(entry.tool_id)) parts.push(`[${entry.tool_id}]`);
  parts.push(entry.message);
  return parts.join(" ");
}

export function buildRunLog(execution: ExecutionResponse, logs: ExecutionLogs | null): string[] {
  if (logs && logs.source === "hub" && logs.logs.length > 0) {
    const lines: string[] = [];
    for (const entry of logs.logs) {
      stepLine(entry)
        .split(/\r?\n/)
        .forEach((line, index) => lines.push(index === 0 ? line : `  ${line}`));
    }
    const terminal = logs.logs.some((entry) => ["completed", "failed", "cancelled", "interrupted", "not_started"].includes(entry.step));
    if (!terminal && ["queued", "running"].includes(execution.status)) lines.push(`Status: ${execution.status}`);
    return lines;
  }
  const lines = hubTimeline(execution);
  if (logs && logs.logs.length > 0) {
    lines.push("", "Server log:");
    for (const entry of logs.logs) lines.push(...logEntryText(entry).split(/\r?\n/));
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
