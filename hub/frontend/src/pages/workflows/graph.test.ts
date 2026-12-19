import { describe, expect, it } from "vitest";
import type { WorkflowContent } from "@api";
import { NODE_HEIGHT, NODE_WIDTH, anchor, buildGraph, configSummary, toolRunInfo } from "./graph";

/** Files from users can hold anything; the parser must cope. */
const untyped = (items: unknown[]) => items as WorkflowContent["tools"];

const tools = [
  { id: "in", type: "Input", x: 0, y: 0, config: { path: "sales.csv" } },
  { id: "f", type: "Filter", x: 300, y: 0, comment: "Only 2026", config: { expression: "year = 2026" } },
  { id: "out", type: "Output", x: 600, y: 0, config: {} },
];
const wires = [
  { from: { tool: "in", socket: "output" }, to: { tool: "f", socket: "input" } },
  { from: { tool: "f", socket: "true" }, to: { tool: "out", socket: "input" } },
];

describe("buildGraph", () => {
  it("reads tools, wires and bounds", () => {
    const graph = buildGraph({ tools, wires, meta: {} });
    expect(graph.nodes.map((n) => n.id)).toEqual(["in", "f", "out"]);
    expect(graph.edges.map((e) => `${e.from}->${e.to}`)).toEqual(["in->f", "f->out"]);
    expect(graph.bounds).toEqual({ x: 0, y: 0, width: 600 + NODE_WIDTH, height: NODE_HEIGHT });
    expect(graph.danglingWires).toBe(0);
  });

  it("counts wires to missing tools instead of drawing them", () => {
    const graph = buildGraph({
      tools,
      wires: untyped([...wires, { from: { tool: "gone", socket: "o" }, to: { tool: "f", socket: "i" } }, "junk"]),
      meta: {},
    });
    expect(graph.edges).toHaveLength(2);
    expect(graph.danglingWires).toBe(2);
  });

  it("skips malformed and duplicate tools and grids unplaced ones", () => {
    const graph = buildGraph({
      tools: untyped([...tools, { id: "f", type: "Again" }, null, { type: "NoId" }, { id: "loose", type: "Sort" }]),
      wires: [],
      meta: {},
    });
    expect(graph.nodes.map((n) => n.id)).toEqual(["in", "f", "out", "loose"]);
    expect(graph.unplacedTools).toBe(1);
    const loose = graph.nodes.find((n) => n.id === "loose");
    expect(loose?.y).toBeGreaterThan(NODE_HEIGHT);
  });

  it("draws containers and hides tools in collapsed ones", () => {
    const graph = buildGraph({
      tools,
      wires,
      meta: {
        containers: [
          { id: "c1", title: "Prep", x: -20, y: -40, width: 520, height: 120, toolIds: ["in", "f"], collapsed: true },
          { id: "c2", toolIds: ["out"] },
          { id: "c3", toolIds: ["nothing"] },
        ],
      },
    });
    expect(graph.containers.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(graph.nodes.filter((n) => n.hiddenIn === "c1").map((n) => n.id)).toEqual(["in", "f"]);
    // The wire out of the collapsed group starts at the group's right edge.
    const c1 = graph.containers[0]!;
    expect(anchor(graph, "f", "out")).toEqual({ x: c1.x + c1.width, y: c1.y + c1.height / 2 });
    expect(graph.containers[1]?.title).toBe("Container");
  });
});

describe("configSummary", () => {
  it("previews values and counts the rest", () => {
    const { lines, more } = configSummary(
      { a: "x".repeat(200), b: [1, 2], c: { d: 1 }, e: null, f: true, g: "" },
      5
    );
    expect(lines.map((l) => l.value)).toEqual([`${"x".repeat(79)}…`, "2 items", "1 setting", "none", "true"]);
    expect(more).toBe(1);
  });
});

describe("toolRunInfo", () => {
  const failedLogs = {
    failed_tool_id: "f",
    logs: [{ step: "failed", tool_id: "f", message: "Tool error: bad expression" }],
  };

  it("says when a workflow never ran", () => {
    expect(toolRunInfo("f", null, null).state).toBe("none");
  });

  it("marks only the failing tool of a failed run", () => {
    const run = { status: "failed", error_message: "boom" };
    expect(toolRunInfo("f", run, failedLogs)).toMatchObject({ state: "failed", message: "Tool error: bad expression" });
    expect(toolRunInfo("in", run, failedLogs)).toMatchObject({ state: "other_failed", label: "Latest run failed at tool f" });
    expect(toolRunInfo("in", run, { logs: [], failed_tool_id: null })).toMatchObject({ state: "unknown_failed", message: "boom" });
  });

  it("gives row counts for the tool that reported them", () => {
    const logs = { logs: [{ step: "completed", tool_id: "out", message: "done", details: { outputs: { result: 12, bad: "x" } } }] };
    expect(toolRunInfo("out", { status: "completed" }, logs).rows).toEqual({ result: 12 });
    expect(toolRunInfo("in", { status: "completed" }, logs).rows).toBeNull();
  });
});
