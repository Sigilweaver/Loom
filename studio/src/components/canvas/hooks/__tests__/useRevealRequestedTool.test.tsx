import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "@domain/workflow/entities/workflow";
import { useUIStore } from "@state/uiStore";
import { useWorkflowStore } from "@state/workflowStore";
import { useRevealRequestedTool } from "../useRevealRequestedTool";

const setNodes = vi.fn();
const fitView = vi.fn();

vi.mock("@xyflow/react", () => ({
  useReactFlow: () => ({ setNodes, fitView }),
}));

const input: Tool = { id: "in1", type: "Input", x: 0, y: 0, config: {}, sockets: [] };
const sort: Tool = { id: "sort1", type: "Sort", x: 0, y: 0, config: {}, sockets: [] };

describe("useRevealRequestedTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.setState({ revealToolRequest: null });
    useWorkflowStore.setState({ tools: [input, sort], wires: [], selectedTool: sort });
  });

  it("selects and shows the tool a panel asks for", () => {
    renderHook(() => useRevealRequestedTool());

    useUIStore.getState().requestRevealTool("in1");

    expect(useWorkflowStore.getState().selectedTool?.id).toBe("in1");
    expect(fitView).toHaveBeenCalledWith(expect.objectContaining({ nodes: [{ id: "in1" }] }));
  });

  it("acts on a repeated request for the same tool", () => {
    renderHook(() => useRevealRequestedTool());

    useUIStore.getState().requestRevealTool("in1");
    useWorkflowStore.setState({ selectedTool: sort });
    useUIStore.getState().requestRevealTool("in1");

    expect(fitView).toHaveBeenCalledTimes(2);
    expect(useWorkflowStore.getState().selectedTool?.id).toBe("in1");
  });

  it("ignores other changes to the UI store", () => {
    renderHook(() => useRevealRequestedTool());

    useUIStore.getState().requestRevealTool("in1");
    useUIStore.getState().setBottomPaneOpen(true);

    expect(fitView).toHaveBeenCalledTimes(1);
  });
});
