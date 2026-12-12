import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Node } from "@xyflow/react";
import type { Tool } from "@domain/workflow/entities/workflow";
import { useWorkflowStore } from "@state/workflowStore";
import { useHistoryStore } from "@state/historyStore";
import { useCanvasContainers } from "../useCanvasContainers";

const tool = (id: string, x: number, y: number): Tool => ({ id, type: "Filter", x, y, config: {}, sockets: [] });

function node(t: Tool, selected = false): Node {
  return { id: t.id, type: "workflow", position: { x: t.x, y: t.y }, data: {}, selected, measured: { width: 60, height: 60 } };
}

describe("useCanvasContainers", () => {
  let nodes: Node[];
  const getNodes = () => nodes;
  const setNodes = vi.fn((updater: (ns: Node[]) => Node[]) => {
    nodes = updater(nodes);
  });

  beforeEach(() => {
    const tools = [tool("a", 0, 0), tool("b", 200, 0), tool("c", 600, 600)];
    useWorkflowStore.getState().loadWorkflow(tools, [], {
      name: "W", description: "", author: "", workflowId: "wf", created: "now",
    });
    useHistoryStore.getState().clear();
    nodes = tools.map((t) => node(t, t.id !== "c"));
    setNodes.mockClear();
  });

  const setup = () => renderHook(() => useCanvasContainers({ getNodes, setNodes })).result;

  const containers = () => useWorkflowStore.getState().workflowMeta.containers ?? [];

  it("groups the selected tools as one undo step", () => {
    const result = setup();
    let id: string | null = null;
    act(() => { id = result.current.groupSelected(); });
    expect(id).not.toBeNull();
    expect(containers()).toHaveLength(1);
    expect(containers()[0]!.toolIds).toEqual(["a", "b"]);
    expect(useHistoryStore.getState().past).toHaveLength(1);
    // The snapshot taken before grouping has no containers, so undo removes it.
    expect(useHistoryStore.getState().past[0]!.meta.containers).toBeUndefined();
  });

  it("moves the container and its tools together", () => {
    const result = setup();
    act(() => { result.current.groupSelected(); });
    const c = containers()[0]!;
    act(() => { result.current.moveContainer(c.id, c.x + 100, c.y + 40); });
    const tools = useWorkflowStore.getState().tools;
    expect(tools.find((t) => t.id === "a")).toMatchObject({ x: 100, y: 40 });
    expect(tools.find((t) => t.id === "b")).toMatchObject({ x: 300, y: 40 });
    expect(tools.find((t) => t.id === "c")).toMatchObject({ x: 600, y: 600 });
    expect(containers()[0]).toMatchObject({ x: c.x + 100, y: c.y + 40 });
    expect(nodes.find((n) => n.id === "a")!.position).toEqual({ x: 100, y: 40 });
  });

  it("renames, recolors, collapses and mutes", () => {
    const result = setup();
    act(() => { result.current.groupSelected(); });
    const id = containers()[0]!.id;
    act(() => { result.current.rename(id, "  Inputs  "); });
    act(() => { result.current.recolor(id, "green"); });
    act(() => { result.current.toggleCollapsed(id); });
    act(() => { result.current.toggleMuted(id); });
    expect(containers()[0]).toMatchObject({ title: "Inputs", color: "green", collapsed: true, muted: true });
    // Collapsing clears the selection of hidden tools.
    expect(nodes.filter((n) => n.selected)).toEqual([]);
    act(() => { result.current.toggleCollapsed(id); });
    expect(containers()[0]).not.toHaveProperty("collapsed");
    // An empty rename changes nothing and adds no history.
    const depth = useHistoryStore.getState().past.length;
    act(() => { result.current.rename(id, "   "); });
    expect(useHistoryStore.getState().past).toHaveLength(depth);
  });

  it("refits membership when resized", () => {
    const result = setup();
    act(() => { result.current.groupSelected(); });
    const c = containers()[0]!;
    act(() => { result.current.resizeContainer(c.id, 800, 800); });
    expect([...containers()[0]!.toolIds].sort()).toEqual(["a", "b", "c"]);
  });

  it("ungroups and removes selected tools from containers", () => {
    const result = setup();
    act(() => { result.current.groupSelected(); });
    nodes = nodes.map((n) => ({ ...n, selected: n.id === "a" }));
    act(() => { result.current.removeSelectedFromContainers(); });
    expect(containers()[0]!.toolIds).toEqual(["b"]);
    act(() => { result.current.ungroup(containers()[0]!.id); });
    expect(useWorkflowStore.getState().workflowMeta.containers).toBeUndefined();
  });

  it("puts dropped tools into the container they land in without extra history", () => {
    const result = setup();
    act(() => { result.current.groupSelected(); });
    const depth = useHistoryStore.getState().past.length;
    nodes = nodes.map((n) => (n.id === "c" ? { ...n, selected: true, position: { x: 100, y: 20 } } : { ...n, selected: false }));
    act(() => { result.current.onToolsDropped(); });
    expect(containers()[0]!.toolIds).toContain("c");
    expect(useHistoryStore.getState().past).toHaveLength(depth);
  });

  it("drops deleted tools from their container", () => {
    const result = setup();
    act(() => { result.current.groupSelected(); });
    act(() => { useWorkflowStore.getState().removeTool("a"); });
    expect(containers()[0]!.toolIds).toEqual(["b"]);
  });
});
