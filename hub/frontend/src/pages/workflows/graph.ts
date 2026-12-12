/**
 * The shape of a workflow file for the read-only diagram: tools placed where
 * Studio left them, the wires between them and any containers around them.
 *
 * Files come from users and older Studio versions, so every field is read
 * defensively; what cannot be drawn is counted rather than dropped silently.
 */

import type { WorkflowContent } from "@api";

export const NODE_WIDTH = 168;
export const NODE_HEIGHT = 56;
const GRID_GAP_X = 220;
const GRID_GAP_Y = 110;
const CONTAINER_HEADER = 28;
const COLLAPSED_WIDTH = 200;
const COLLAPSED_HEIGHT = 44;

export interface GraphNode {
  id: string;
  type: string;
  engine: string | null;
  comment: string;
  x: number;
  y: number;
  config: Record<string, unknown>;
  /** Id of the collapsed container hiding this tool, if any. */
  hiddenIn: string | null;
}

export interface GraphEdge {
  key: string;
  from: string;
  fromSocket: string;
  to: string;
  toSocket: string;
}

export interface GraphContainer {
  id: string;
  title: string;
  color: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  toolIds: string[];
  collapsed: boolean;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorkflowGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  containers: GraphContainer[];
  /** Wires naming a tool that is not in the file. */
  danglingWires: number;
  /** Tools without a saved position, laid out on a grid instead. */
  unplacedTools: number;
  bounds: Bounds;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

function endpoint(value: unknown): { tool: string; socket: string } | null {
  const end = record(value);
  if (!end) return null;
  const tool = text(end.tool);
  return tool ? { tool, socket: text(end.socket) } : null;
}

/** Read a workflow file's tools, wires and containers into drawable form. */
export function buildGraph(content: Pick<WorkflowContent, "tools" | "wires" | "meta">): WorkflowGraph {
  const nodes: GraphNode[] = [];
  const seen = new Set<string>();
  let unplaced = 0;
  const placed: Array<{ x: number; y: number }> = [];
  const pending: GraphNode[] = [];

  for (const raw of content.tools) {
    const tool = record(raw);
    const id = text(tool?.id);
    if (!tool || !id || seen.has(id)) continue;
    seen.add(id);
    const x = finite(tool.x);
    const y = finite(tool.y);
    const node: GraphNode = {
      id,
      type: text(tool.type) || "Tool",
      engine: text(tool.engine) || null,
      comment: text(tool.comment),
      x: x ?? 0,
      y: y ?? 0,
      config: record(tool.config) ?? {},
      hiddenIn: null,
    };
    if (x === null || y === null) {
      unplaced += 1;
      pending.push(node);
    } else {
      placed.push({ x, y });
    }
    nodes.push(node);
  }

  // Tools Studio never placed go on a grid below the placed ones.
  if (pending.length > 0) {
    const left = placed.length ? Math.min(...placed.map((p) => p.x)) : 0;
    const top = placed.length ? Math.max(...placed.map((p) => p.y)) + GRID_GAP_Y * 1.5 : 0;
    const columns = Math.max(1, Math.ceil(Math.sqrt(pending.length)));
    pending.forEach((node, index) => {
      node.x = left + (index % columns) * GRID_GAP_X;
      node.y = top + Math.floor(index / columns) * GRID_GAP_Y;
    });
  }

  const containers: GraphContainer[] = [];
  const rawContainers = Array.isArray(content.meta.containers) ? content.meta.containers : [];
  for (const raw of rawContainers) {
    const box = record(raw);
    const id = text(box?.id);
    if (!box || !id) continue;
    const toolIds = Array.isArray(box.toolIds) ? box.toolIds.map(text).filter((t) => seen.has(t)) : [];
    const collapsed = box.collapsed === true;
    let x = finite(box.x);
    let y = finite(box.y);
    let width = finite(box.width);
    let height = finite(box.height);
    if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) {
      // Fall back to a frame around the member tools.
      const members = nodes.filter((n) => toolIds.includes(n.id));
      if (members.length === 0) continue;
      x = Math.min(...members.map((n) => n.x)) - 16;
      y = Math.min(...members.map((n) => n.y)) - CONTAINER_HEADER - 8;
      width = Math.max(...members.map((n) => n.x + NODE_WIDTH)) - x + 16;
      height = Math.max(...members.map((n) => n.y + NODE_HEIGHT)) - y + 16;
    }
    if (collapsed) {
      width = COLLAPSED_WIDTH;
      height = COLLAPSED_HEIGHT;
      for (const node of nodes) if (toolIds.includes(node.id)) node.hiddenIn = id;
    }
    containers.push({
      id,
      title: text(box.title) || "Container",
      color: text(box.color) || null,
      x,
      y,
      width,
      height,
      toolIds,
      collapsed,
    });
  }

  const edges: GraphEdge[] = [];
  let dangling = 0;
  content.wires.forEach((raw, index) => {
    const wire = record(raw);
    const from = endpoint(wire?.from);
    const to = endpoint(wire?.to);
    if (!from || !to || !seen.has(from.tool) || !seen.has(to.tool)) {
      dangling += 1;
      return;
    }
    edges.push({
      key: `${from.tool}:${from.socket}->${to.tool}:${to.socket}#${index}`,
      from: from.tool,
      fromSocket: from.socket,
      to: to.tool,
      toSocket: to.socket,
    });
  });

  return {
    nodes,
    edges,
    containers,
    danglingWires: dangling,
    unplacedTools: unplaced,
    bounds: graphBounds(nodes, containers),
  };
}

export function graphBounds(nodes: readonly GraphNode[], containers: readonly GraphContainer[]): Bounds {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const node of nodes) {
    if (node.hiddenIn) continue;
    xs.push(node.x, node.x + NODE_WIDTH);
    ys.push(node.y, node.y + NODE_HEIGHT);
  }
  for (const box of containers) {
    xs.push(box.x, box.x + box.width);
    ys.push(box.y, box.y + box.height);
  }
  if (xs.length === 0) return { x: 0, y: 0, width: NODE_WIDTH, height: NODE_HEIGHT };
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Where a wire attaches: a visible tool, or the collapsed container hiding it. */
export function anchor(
  graph: WorkflowGraph,
  toolId: string,
  side: "out" | "in"
): { x: number; y: number } | null {
  const node = graph.nodes.find((n) => n.id === toolId);
  if (!node) return null;
  if (node.hiddenIn) {
    const box = graph.containers.find((c) => c.id === node.hiddenIn);
    if (!box) return null;
    return { x: side === "out" ? box.x + box.width : box.x, y: box.y + box.height / 2 };
  }
  return { x: side === "out" ? node.x + NODE_WIDTH : node.x, y: node.y + NODE_HEIGHT / 2 };
}

/** A smooth left-to-right curve between two points. */
export function wirePath(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const bend = Math.max(40, Math.abs(to.x - from.x) / 2);
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`;
}

export interface ConfigLine {
  key: string;
  value: string;
}

const MAX_VALUE_LENGTH = 80;

function preview(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string") {
    const flat = value.replace(/\s+/g, " ").trim();
    if (flat === "") return '""';
    return flat.length > MAX_VALUE_LENGTH ? `${flat.slice(0, MAX_VALUE_LENGTH - 1)}…` : flat;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? "item" : "items"}`;
  if (typeof value === "object") {
    const count = Object.keys(value).length;
    return `${count} ${count === 1 ? "setting" : "settings"}`;
  }
  return String(value);
}

/** A short, readable summary of a tool's top-level settings. */
export function configSummary(config: Record<string, unknown>, limit = 12): { lines: ConfigLine[]; more: number } {
  const keys = Object.keys(config);
  return {
    lines: keys.slice(0, limit).map((key) => ({ key, value: preview(config[key]) })),
    more: Math.max(0, keys.length - limit),
  };
}

export type ToolRunState = "none" | "queued" | "running" | "completed" | "failed" | "other_failed" | "unknown_failed" | "cancelled";

export interface ToolRunInfo {
  state: ToolRunState;
  label: string;
  /** Output row counts by socket, when the run reported them for this tool. */
  rows: Record<string, number> | null;
  message: string | null;
}

interface LatestRun {
  status: string;
  error_message?: string | null;
}

interface StepEntry {
  step: string;
  tool_id?: string | null;
  message: string;
  details?: Record<string, unknown>;
}

/**
 * What the latest run says about one tool. The Server reports only the tool
 * it failed at and the output tool's row counts, so a failed run marks only
 * the failing tool and says nothing about the others.
 */
export function toolRunInfo(
  toolId: string,
  run: LatestRun | null,
  logs: { logs: readonly StepEntry[]; failed_tool_id?: string | null } | null
): ToolRunInfo {
  if (!run) return { state: "none", label: "Not run yet", rows: null, message: null };
  const entries = logs?.logs ?? [];
  switch (run.status) {
    case "queued":
      return { state: "queued", label: "Latest run is queued", rows: null, message: null };
    case "running":
      return { state: "running", label: "Latest run is in progress", rows: null, message: null };
    case "cancelled":
      return { state: "cancelled", label: "Latest run was cancelled", rows: null, message: null };
    case "completed": {
      const done = [...entries].reverse().find((e) => e.step === "completed" && e.tool_id === toolId);
      const outputs = record(done?.details?.outputs);
      const rows = outputs
        ? Object.fromEntries(
            Object.entries(outputs).flatMap(([socket, count]) => {
              const n = finite(count);
              return n === null ? [] : [[socket, n]];
            })
          )
        : null;
      return { state: "completed", label: "Latest run completed", rows, message: null };
    }
    case "failed": {
      const failedTool = logs?.failed_tool_id ?? null;
      if (failedTool === toolId) {
        const step = [...entries].reverse().find((e) => e.step === "failed" && e.tool_id === toolId);
        return { state: "failed", label: "Latest run failed at this tool", rows: null, message: step?.message ?? run.error_message ?? null };
      }
      if (failedTool) return { state: "other_failed", label: `Latest run failed at tool ${failedTool}`, rows: null, message: null };
      return { state: "unknown_failed", label: "Latest run failed before or without naming a tool", rows: null, message: run.error_message ?? null };
    }
    default:
      return { state: "none", label: `Latest run: ${run.status}`, rows: null, message: null };
  }
}
