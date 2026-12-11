import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "@domain/workflow/entities/workflow";
import { BackendError } from "@api/backend";
import { useExecutionStore } from "@state/executionStore";
import { useTabStore } from "@state/tabStore";
import { useUIStore } from "@state/uiStore";
import { useWorkflowStore } from "@state/workflowStore";
import { useWorkflowRunner } from "../useWorkflowRunner";

const executeWorkflow = vi.fn();

vi.mock("@api/execution", () => ({
  executeWorkflow: (...args: unknown[]) => executeWorkflow(...args),
  previewAllTools: vi.fn(),
  needsHubLogin: () => false,
}));

vi.mock("@api/connectionResolver", () => ({
  resolveWorkflowConnections: async (workflow: unknown) => workflow,
}));

const reader: Tool = {
  id: "in1",
  type: "Input",
  x: 0,
  y: 0,
  config: { category: "file", source: "a.csv" },
  sockets: [{ id: "output", direction: "output" }],
};

const writer: Tool = {
  id: "out1",
  type: "Output",
  x: 200,
  y: 0,
  config: { category: "file", destination: "b.csv" },
  sockets: [{ id: "input", direction: "input" }],
};

const TAB = "tab-1";

async function run() {
  const { result } = renderHook(() => useWorkflowRunner());
  await act(async () => {
    await result.current.handleRunWorkflow();
  });
}

function messages() {
  return useExecutionStore.getState().executions[TAB]?.logs.map((log) => log.message) ?? [];
}

describe("useWorkflowRunner Run", () => {
  const showNotification = vi.fn();

  beforeEach(() => {
    executeWorkflow.mockReset();
    showNotification.mockReset();
    useUIStore.setState({ showNotification });
    useTabStore.setState({ activeTabId: TAB });
    useExecutionStore.setState({ executions: {}, activeTabId: null });
    useExecutionStore.getState().setActiveTab(TAB);
    useWorkflowStore.setState({ tools: [reader, writer], wires: [], selectedTool: null });
  });

  it("reports a failed run as a failure and names the tool the Server blamed", async () => {
    executeWorkflow.mockRejectedValue(
      new BackendError("Failed to execute tool in1 (Input): file not found", 400, "Tool error", "in1")
    );

    await run();

    const execution = useExecutionStore.getState().executions[TAB];
    expect(execution).toMatchObject({
      isExecuting: false,
      error: "Failed to execute tool in1 (Input): file not found",
      failedToolId: "in1",
    });
    expect(messages()).toContain("Execution failed: Failed to execute tool in1 (Input): file not found");
    expect(messages()).not.toContain("Workflow execution completed successfully");
    expect(execution?.logs[execution.logs.length - 1]).toMatchObject({ level: "error", toolId: "in1" });
    expect(showNotification).toHaveBeenCalledWith(
      "Execution failed: Failed to execute tool in1 (Input): file not found",
      "error"
    );
    expect(showNotification).not.toHaveBeenCalledWith("Workflow executed successfully!", "success");
  });

  it("marks no tool when the named tool is not in the workflow", async () => {
    executeWorkflow.mockRejectedValue(new BackendError("boom", 400, "Tool error", "gone"));

    await run();

    expect(useExecutionStore.getState().executions[TAB]?.failedToolId).toBeNull();
    const logs = useExecutionStore.getState().executions[TAB]?.logs ?? [];
    expect(logs[logs.length - 1]).not.toHaveProperty("toolId");
  });

  it("reports a failure that names no tool", async () => {
    executeWorkflow.mockRejectedValue(new Error("Failed to connect to server"));

    await run();

    expect(useExecutionStore.getState().executions[TAB]).toMatchObject({
      error: "Failed to connect to server",
      failedToolId: null,
    });
    expect(showNotification).toHaveBeenCalledWith("Execution failed: Failed to connect to server", "error");
  });

  it("reports success and clears an earlier failure", async () => {
    useExecutionStore.getState().failExecution("old", TAB, "in1");
    executeWorkflow.mockResolvedValue({ tool_id: "out1", outputs: {} });

    await run();

    expect(useExecutionStore.getState().executions[TAB]).toMatchObject({
      error: null,
      failedToolId: null,
    });
    expect(messages()).toContain("Workflow execution completed successfully");
    expect(showNotification).toHaveBeenCalledWith("Workflow executed successfully!", "success");
  });
});
