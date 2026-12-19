import { renderHook } from "@testing-library/react";
import type { Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { useNodeResync } from "../useNodeResync";

const data = (n: number) => ({ tool: { id: `t${n}` } });

function run(curr: Node[], next: Node[]) {
  let result: Node[] = curr;
  const setNodes = (updater: (c: Node[]) => Node[]) => {
    result = updater(curr);
  };
  renderHook(() => useNodeResync(next, setNodes));
  return result;
}

describe("useNodeResync", () => {
  const d1 = data(1);
  const d2 = data(2);
  const current: Node[] = [
    { id: "a", type: "workflow", position: { x: 0, y: 0 }, data: d1, selected: true, measured: { width: 60, height: 60 } },
    { id: "b", type: "workflow", position: { x: 100, y: 0 }, data: d2 },
  ];

  it("keeps the very same nodes and list when nothing changed", () => {
    const next: Node[] = [
      { id: "a", type: "workflow", position: { x: 0, y: 0 }, data: d1 },
      { id: "b", type: "workflow", position: { x: 100, y: 0 }, data: d2 },
    ];
    expect(run(current, next)).toBe(current);
  });

  it("replaces only the node whose data changed, keeping React Flow's state", () => {
    const changed = data(2);
    const next: Node[] = [
      { id: "a", type: "workflow", position: { x: 0, y: 0 }, data: d1 },
      { id: "b", type: "workflow", position: { x: 100, y: 0 }, data: changed },
    ];
    const result = run(current, next);
    expect(result).not.toBe(current);
    expect(result[0]).toBe(current[0]);
    expect(result[1]).not.toBe(current[1]);
    expect(result[1]?.data).toBe(changed);
  });

  it("still applies container visibility and styling", () => {
    const next: Node[] = [
      { id: "a", type: "workflow", position: { x: 0, y: 0 }, data: d1, hidden: true },
      { id: "b", type: "workflow", position: { x: 100, y: 0 }, data: d2, className: "loom-tool-muted" },
    ];
    const result = run(current, next);
    expect(result[0]?.hidden).toBe(true);
    expect(result[0]?.selected).toBe(false);
    expect(result[0]?.measured).toEqual({ width: 60, height: 60 });
    expect(result[1]?.className).toBe("loom-tool-muted");
  });
});
