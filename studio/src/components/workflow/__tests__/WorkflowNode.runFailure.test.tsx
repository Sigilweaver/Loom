import { act, render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { ArrowUpDown } from "lucide-react";
import { beforeEach, describe, expect, it } from "vitest";
import type { Tool, ToolDefinition } from "@domain/workflow/entities/workflow";
import { useExecutionStore } from "@state/executionStore";
import WorkflowNode from "../WorkflowNode";

const sort: Tool = {
  id: "sort1",
  type: "Sort",
  x: 0,
  y: 0,
  config: {},
  sockets: [
    { id: "input", direction: "input" },
    { id: "output", direction: "output" },
  ],
};

const definition: ToolDefinition = {
  type: "Sort",
  name: "Sort",
  description: "Order rows.",
  keywords: [],
  icon: ArrowUpDown,
  category: "reshape",
  defaultConfig: {},
  sockets: sort.sockets,
};

function renderNode() {
  return render(
    <ReactFlowProvider>
      <WorkflowNode data={{ tool: sort, definition, onToolMove: () => {} }} />
    </ReactFlowProvider>
  );
}

describe("WorkflowNode run failure", () => {
  beforeEach(() => {
    useExecutionStore.setState({ executions: {}, activeTabId: null, error: null, failedToolId: null });
    useExecutionStore.getState().setActiveTab("a");
  });

  it("shows no failure mark when the run did not fail here", () => {
    useExecutionStore.getState().failExecution("Read failed", "a", "in1");
    renderNode();

    expect(screen.queryByRole("img", { name: /Run failed here/ })).toBeNull();
  });

  it("marks the tool the last run failed at, with the Server's message", () => {
    useExecutionStore.getState().failExecution("Failed to execute tool sort1 (Sort): no column x", "a", "sort1");
    const { container } = renderNode();

    const badge = screen.getByRole("img", { name: "Run failed here: Failed to execute tool sort1 (Sort): no column x" });
    expect(badge.getAttribute("title")).toContain("no column x");
    expect((container.querySelector(".sig-node") as HTMLElement).style.borderColor).toBe("var(--color-error)");
  });

  it("drops the mark when the next run starts", () => {
    useExecutionStore.getState().failExecution("Sort failed", "a", "sort1");
    renderNode();

    expect(screen.getByRole("img", { name: /Run failed here/ })).toBeTruthy();

    act(() => useExecutionStore.getState().startExecution("a"));

    expect(screen.queryByRole("img", { name: /Run failed here/ })).toBeNull();
  });
});
