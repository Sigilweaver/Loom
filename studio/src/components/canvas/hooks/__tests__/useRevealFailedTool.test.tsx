import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "@domain/workflow/entities/workflow";
import { useExecutionStore } from "@state/executionStore";
import { useWorkflowStore } from "@state/workflowStore";
import { useRevealFailedTool } from "../useRevealFailedTool";

const setNodes = vi.fn();
const fitView = vi.fn();

vi.mock("@xyflow/react", () => ({
  useReactFlow: () => ({ setNodes, fitView }),
}));

const sort: Tool = {
  id: "sort1",
  type: "Sort",
  x: 0,
  y: 0,
  config: {},
  sockets: [{ id: "input", direction: "input" }],
};

describe("useRevealFailedTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useExecutionStore.setState({ executions: {}, activeTabId: null, failedToolId: null });
    useExecutionStore.getState().setActiveTab("a");
    useWorkflowStore.setState({ tools: [sort], wires: [], selectedTool: null });
  });

  it("selects and shows the tool a failed run names", () => {
    renderHook(() => useRevealFailedTool());

    useExecutionStore.getState().failExecution("Sort failed", "a", "sort1");

    expect(useWorkflowStore.getState().selectedTool?.id).toBe("sort1");
    expect(fitView).toHaveBeenCalledWith(expect.objectContaining({ nodes: [{ id: "sort1" }] }));
    const update = setNodes.mock.calls[0]?.[0] as (nodes: { id: string }[]) => { id: string; selected: boolean }[];
    expect(update([{ id: "in1" }, { id: "sort1" }])).toEqual([
      { id: "in1", selected: false },
      { id: "sort1", selected: true },
    ]);
  });

  it("does nothing for a failure that names no tool", () => {
    renderHook(() => useRevealFailedTool());

    useExecutionStore.getState().failExecution("Connection lost", "a");

    expect(fitView).not.toHaveBeenCalled();
    expect(useWorkflowStore.getState().selectedTool).toBeNull();
  });

  it("does not move the view again when switching back to a tab that failed", () => {
    useExecutionStore.getState().failExecution("Sort failed", "a", "sort1");
    useExecutionStore.getState().setActiveTab("b");
    renderHook(() => useRevealFailedTool());

    useExecutionStore.getState().setActiveTab("a");

    expect(fitView).not.toHaveBeenCalled();
  });

  it("shows the tool again when the next run fails at it too", () => {
    renderHook(() => useRevealFailedTool());
    const store = useExecutionStore.getState();
    store.failExecution("Sort failed", "a", "sort1");
    store.startExecution("a");
    store.failExecution("Sort failed", "a", "sort1");

    expect(fitView).toHaveBeenCalledTimes(2);
  });

  it("does not react to a failure on a tab in the background", () => {
    renderHook(() => useRevealFailedTool());

    useExecutionStore.getState().failExecution("Sort failed", "b", "sort1");

    expect(fitView).not.toHaveBeenCalled();
  });
});
