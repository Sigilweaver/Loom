/** Workflow executions, including the live event stream. */

import type { Schemas } from "./schema";
import { API_BASE, authHeaders, errorFromResponse, isApiError, request } from "./http";
import { expireSession } from "@state/authStore";

export type ExecutionResponse = Schemas["app__api__v1__routes__executions__ExecutionResponse"];

export type ExecutionListResponse = Schemas["ExecutionListResponse"];

export type ExecutionSortKey = "queued_at" | "started_at" | "workflow_name" | "status" | "duration";

export interface ExecutionListParams {
  workflow_id?: string;
  server_id?: string;
  status?: string;
  triggeredBy?: string;
  limit?: number;
  offset?: number;
  /** ISO time: only runs queued at or after it. */
  since?: string;
  /** ISO time: only runs queued at or before it. */
  until?: string;
  /** Text matched against workflow, server and triggered-by names. */
  search?: string;
  sort?: ExecutionSortKey;
  order?: "asc" | "desc";
}

/** List executions (auto-filtered by ownership for regular users). */
export function listExecutions(params?: ExecutionListParams): Promise<ExecutionListResponse> {
  return request("/executions", {
    query: {
      workflow_id: params?.workflow_id,
      server_id: params?.server_id,
      status: params?.status,
      triggered_by: params?.triggeredBy,
      limit: params?.limit,
      offset: params?.offset,
      since: params?.since,
      until: params?.until,
      search: params?.search || undefined,
      sort: params?.sort,
      order: params?.order,
    },
  });
}

export type ExecutionLogEntry = Schemas["ExecutionLogEntryResponse"];
export type ExecutionLogs = Schemas["ExecutionLogsResponse"];

/**
 * The persisted step log for a run, or null when the Hub holds none for it
 * (runs from before the Hub kept step logs).
 */
export async function getExecutionLogs(id: string): Promise<ExecutionLogs | null> {
  try {
    return await request<ExecutionLogs>(`/executions/${id}/logs`);
  } catch (error) {
    if (isApiError(error) && error.isNotFound) return null;
    throw error;
  }
}

export type ExecutionComparison = Schemas["ExecutionComparisonResponse"];

/** Two runs side by side: status, duration, rows per output, steps and errors. */
export function compareExecutions(a: string, b: string): Promise<ExecutionComparison> {
  return request("/executions/compare", { query: { a, b } });
}

export function triggerExecution(data: Schemas["ExecutionTrigger"]): Promise<ExecutionResponse> {
  return request("/executions", { method: "POST", json: data });
}

export function getExecution(id: string): Promise<ExecutionResponse> {
  return request(`/executions/${id}`);
}

export function cancelExecution(id: string): Promise<ExecutionResponse> {
  return request(`/executions/${id}/cancel`, { method: "POST" });
}

export interface ExecutionStreamHandlers {
  onUpdate: (execution: ExecutionResponse) => void;
  onError?: (error: unknown) => void;
}

export function parseSseFrame(
  frame: string
): { event: string | null; data: string } | null {
  let event: string | null = null;
  const dataLines: string[] = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) continue; // heartbeat / comment
    if (line.startsWith("event:")) {
      event = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).replace(/^ /, ""));
    }
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}

/**
 * Subscribe to the live execution event stream (Server-Sent Events).
 *
 * Uses fetch + ReadableStream rather than the browser EventSource API so that
 * a rejected session (HTTP 401) can be told apart from a dropped connection.
 * Returns a function that cancels the subscription.
 */
export function streamExecutions(handlers: ExecutionStreamHandlers): () => void {
  const controller = new AbortController();

  void (async () => {
    try {
      const response = await fetch(`${API_BASE}/executions/stream`, {
        headers: authHeaders(),
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        if (response.status === 401) expireSession();
        throw response.ok
          ? new Error("Execution stream returned no body")
          : await errorFromResponse(response);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const parsed = parseSseFrame(frame);
          if (parsed?.event === "update" && parsed.data) {
            try {
              handlers.onUpdate(JSON.parse(parsed.data) as ExecutionResponse);
            } catch (error) {
              // One bad frame should not end the stream; report it and carry on.
              console.warn("Ignoring malformed execution stream frame:", error);
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        handlers.onError?.(error);
      }
    }
  })();

  return () => controller.abort();
}
