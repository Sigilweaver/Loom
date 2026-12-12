/**
 * A read-only diagram of a workflow: tools where Studio placed them, the wires
 * between them and any containers, with zoom, pan, fit and a side panel for
 * the selected tool.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import clsx from "clsx";
import { Maximize, Minus, Plus } from "lucide-react";
import { IconButton } from "@components/ui";
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  anchor,
  configSummary,
  toolRunInfo,
  wirePath,
  type Bounds,
  type GraphNode,
  type ToolRunInfo,
  type WorkflowGraph as Graph,
} from "./graph";

export interface WorkflowGraphProps {
  graph: Graph;
  latestRun: Parameters<typeof toolRunInfo>[1];
  logs: Parameters<typeof toolRunInfo>[2];
  /** Height of the drawing area in pixels. */
  height?: number;
}

interface View {
  x: number;
  y: number;
  scale: number;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 3;
const PADDING = 40;

export function fitView(bounds: Bounds, width: number, height: number): View {
  const scale = Math.min(
    MAX_SCALE,
    Math.max(MIN_SCALE, Math.min(width / (bounds.width + PADDING * 2), height / (bounds.height + PADDING * 2)))
  );
  return {
    scale,
    x: bounds.x - (width / scale - bounds.width) / 2,
    y: bounds.y - (height / scale - bounds.height) / 2,
  };
}

function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

const stateClasses: Record<ToolRunInfo["state"], string> = {
  none: "fill-surface-raised stroke-line-strong",
  queued: "fill-surface-raised stroke-line-strong",
  running: "fill-info-soft stroke-info-line",
  completed: "fill-success-soft stroke-success-line",
  failed: "fill-danger-soft stroke-danger-ink",
  other_failed: "fill-surface-raised stroke-line-strong",
  unknown_failed: "fill-surface-raised stroke-line-strong",
  cancelled: "fill-warning-soft stroke-warning-line",
};

function nodeLabel(node: GraphNode): string {
  return node.comment ? `${node.type}: ${node.comment}` : node.type;
}

export function WorkflowGraph({ graph, latestRun, logs, height = 360 }: WorkflowGraphProps) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 640, height });
  const [view, setView] = useState<View>(() => fitView(graph.bounds, 640, height));
  const [selected, setSelected] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; view: View; pointer: number } | null>(null);

  useEffect(() => {
    const el = frame.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const width = Math.max(200, Math.round(entry.contentRect.width));
      setSize((previous) => (previous.width === width ? previous : { width, height }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [height]);

  const fit = useCallback(() => setView(fitView(graph.bounds, size.width, size.height)), [graph.bounds, size]);
  useEffect(fit, [fit]);

  const zoomAt = useCallback(
    (factor: number, cx = size.width / 2, cy = size.height / 2) =>
      setView((v) => {
        const scale = clampScale(v.scale * factor);
        // Keep the point under the cursor where it is.
        const wx = v.x + cx / v.scale;
        const wy = v.y + cy / v.scale;
        return { scale, x: wx - cx / scale, y: wy - cy / scale };
      }),
    [size]
  );

  const onWheel = (event: WheelEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    zoomAt(event.deltaY < 0 ? 1.15 : 1 / 1.15, event.clientX - rect.left, event.clientY - rect.top);
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || (event.target as Element).closest("[data-tool]")) return;
    drag.current = { x: event.clientX, y: event.clientY, view, pointer: event.pointerId };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    setView({
      scale: start.view.scale,
      x: start.view.x - (event.clientX - start.x) / start.view.scale,
      y: start.view.y - (event.clientY - start.y) / start.view.scale,
    });
  };
  const endDrag = () => {
    drag.current = null;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = 60 / view.scale;
    const moves: Record<string, () => void> = {
      "+": () => zoomAt(1.2),
      "=": () => zoomAt(1.2),
      "-": () => zoomAt(1 / 1.2),
      "0": fit,
      ArrowLeft: () => setView((v) => ({ ...v, x: v.x - step })),
      ArrowRight: () => setView((v) => ({ ...v, x: v.x + step })),
      ArrowUp: () => setView((v) => ({ ...v, y: v.y - step })),
      ArrowDown: () => setView((v) => ({ ...v, y: v.y + step })),
      Escape: () => setSelected(null),
    };
    const move = moves[event.key];
    if (move && !(event.target as Element).closest("[data-tool]")) {
      event.preventDefault();
      move();
    }
  };

  const runInfo = useMemo(() => {
    const map = new Map<string, ToolRunInfo>();
    for (const node of graph.nodes) map.set(node.id, toolRunInfo(node.id, latestRun, logs));
    return map;
  }, [graph.nodes, latestRun, logs]);

  const selectedNode = graph.nodes.find((n) => n.id === selected) ?? null;
  const visible = graph.nodes.filter((n) => !n.hiddenIn);
  const viewBox = `${view.x} ${view.y} ${size.width / view.scale} ${size.height / view.scale}`;

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_15rem]">
      <div className="relative">
        <div
          ref={frame}
          className="overflow-hidden rounded-lg border border-line bg-surface-sunken focus-visible:outline-2 focus-visible:outline-accent-line"
          style={{ height }}
          tabIndex={0}
          role="group"
          aria-label="Workflow diagram. Use the arrow keys to pan, plus and minus to zoom and 0 to fit."
          onKeyDown={onKeyDown}
        >
          <svg
            width="100%"
            height={height}
            viewBox={viewBox}
            className={clsx("block touch-none select-none", drag.current ? "cursor-grabbing" : "cursor-grab")}
            onWheel={onWheel}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            {graph.containers.map((box) => (
              <g key={box.id} data-container={box.id}>
                <rect
                  x={box.x}
                  y={box.y}
                  width={box.width}
                  height={box.height}
                  rx={10}
                  className="fill-surface stroke-line-strong"
                  style={box.color ? { stroke: box.color, fill: box.color, fillOpacity: 0.08 } : undefined}
                  strokeDasharray={box.collapsed ? undefined : "6 4"}
                />
                <text x={box.x + 12} y={box.y + 19} className="fill-ink-muted text-[13px] font-medium">
                  {box.collapsed ? `${box.title} (${box.toolIds.length} tools)` : box.title}
                </text>
              </g>
            ))}
            {graph.edges.map((edge) => {
              const from = anchor(graph, edge.from, "out");
              const to = anchor(graph, edge.to, "in");
              if (!from || !to) return null;
              const touchesSelection = selected !== null && (edge.from === selected || edge.to === selected);
              return (
                <path
                  key={edge.key}
                  d={wirePath(from, to)}
                  fill="none"
                  strokeWidth={touchesSelection ? 2.5 : 1.5}
                  className={touchesSelection ? "stroke-accent-ink" : "stroke-ink-faint"}
                  data-wire={`${edge.from}->${edge.to}`}
                />
              );
            })}
            {visible.map((node) => {
              const info = runInfo.get(node.id);
              const isSelected = node.id === selected;
              return (
                <g
                  key={node.id}
                  data-tool={node.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`${nodeLabel(node)} (${node.id}). ${info?.label ?? ""}`}
                  className="cursor-pointer focus:outline-none [&:focus-visible>rect]:stroke-accent-ink"
                  onClick={() => setSelected(isSelected ? null : node.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setSelected(isSelected ? null : node.id);
                    }
                  }}
                >
                  <rect
                    x={node.x}
                    y={node.y}
                    width={NODE_WIDTH}
                    height={NODE_HEIGHT}
                    rx={8}
                    strokeWidth={isSelected ? 3 : info?.state === "failed" ? 2.5 : 1.25}
                    className={clsx(stateClasses[info?.state ?? "none"], isSelected && "stroke-accent-ink")}
                  />
                  <text x={node.x + 12} y={node.y + 23} className="fill-ink text-[13px] font-semibold">
                    {node.type.length > 20 ? `${node.type.slice(0, 19)}…` : node.type}
                  </text>
                  <text x={node.x + 12} y={node.y + 42} className="fill-ink-subtle text-[11px]">
                    {(node.comment || node.id).slice(0, 24)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
        <div className="absolute top-2 right-2 flex gap-1 rounded-lg border border-line bg-surface-raised p-1 shadow-sm">
          <IconButton label="Zoom in" onClick={() => zoomAt(1.25)}>
            <Plus className="h-4 w-4" />
          </IconButton>
          <IconButton label="Zoom out" onClick={() => zoomAt(1 / 1.25)}>
            <Minus className="h-4 w-4" />
          </IconButton>
          <IconButton label="Fit to view" onClick={fit}>
            <Maximize className="h-4 w-4" />
          </IconButton>
        </div>
        {(graph.danglingWires > 0 || graph.unplacedTools > 0) && (
          <p className="mt-2 text-xs text-ink-subtle">
            {graph.danglingWires > 0 &&
              `${graph.danglingWires} ${graph.danglingWires === 1 ? "connection names a tool" : "connections name tools"} not in the file and ${graph.danglingWires === 1 ? "is" : "are"} not drawn. `}
            {graph.unplacedTools > 0 &&
              `${graph.unplacedTools} ${graph.unplacedTools === 1 ? "tool has" : "tools have"} no saved position and ${graph.unplacedTools === 1 ? "is" : "are"} placed below the others.`}
          </p>
        )}
      </div>
      <ToolPanel node={selectedNode} info={selectedNode ? runInfo.get(selectedNode.id) ?? null : null} graph={graph} />
    </div>
  );
}

function ToolPanel({ node, info, graph }: { node: GraphNode | null; info: ToolRunInfo | null; graph: Graph }) {
  if (!node) {
    return (
      <aside aria-label="Tool details" className="rounded-lg border border-line p-3 text-sm text-ink-subtle">
        Select a tool to see its settings and how it did in the latest run.
      </aside>
    );
  }
  const { lines, more } = configSummary(node.config);
  const inputs = graph.edges.filter((e) => e.to === node.id).length;
  const outputs = graph.edges.filter((e) => e.from === node.id).length;
  return (
    <aside aria-label="Tool details" className="space-y-3 rounded-lg border border-line p-3 text-sm">
      <div>
        <h4 className="font-semibold break-words text-ink">{node.type}</h4>
        <p className="font-mono text-xs break-all text-ink-subtle">{node.id}</p>
        {node.comment && <p className="mt-1 break-words text-ink-muted">{node.comment}</p>}
      </div>
      <dl className="grid grid-cols-2 gap-1 text-xs">
        <dt className="text-ink-subtle">Engine</dt>
        <dd className="text-ink">{node.engine ?? "Default"}</dd>
        <dt className="text-ink-subtle">Connections</dt>
        <dd className="text-ink">
          {inputs} in, {outputs} out
        </dd>
      </dl>
      {info && (
        <div>
          <h5 className="text-xs font-medium text-ink-muted">Latest run</h5>
          <p
            className={clsx(
              "mt-0.5 text-xs",
              info.state === "failed" ? "text-danger-ink" : info.state === "completed" ? "text-success-ink" : "text-ink"
            )}
          >
            {info.label}
          </p>
          {info.message && <p className="mt-1 text-xs break-words whitespace-pre-wrap text-danger-ink">{info.message}</p>}
          {info.rows && Object.keys(info.rows).length > 0 && (
            <ul className="mt-1 text-xs text-ink">
              {Object.entries(info.rows).map(([socket, rows]) => (
                <li key={socket}>
                  Output {socket}: {rows.toLocaleString()} rows
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div>
        <h5 className="text-xs font-medium text-ink-muted">Settings</h5>
        {lines.length === 0 ? (
          <p className="text-xs text-ink-subtle">No settings.</p>
        ) : (
          <dl className="mt-1 space-y-1 text-xs">
            {lines.map((line) => (
              <div key={line.key}>
                <dt className="font-mono break-all text-ink-subtle">{line.key}</dt>
                <dd className="break-words text-ink">{line.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {more > 0 && <p className="mt-1 text-xs text-ink-subtle">and {more} more</p>}
      </div>
    </aside>
  );
}
