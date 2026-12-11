import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "@domain/workflow/entities/workflow";
import { BackendError } from "@api/backend";
import { useExecutionStore } from "@state/executionStore";
import { useTabStore } from "@state/tabStore";
import { useUIStore } from "@state/uiStore";
import { useWorkflowStore } from "@state/workflowStore";
import { newRunId, useWorkflowRunner } from "../useWorkflowRunner";

const executeWorkflow = vi.fn();
const cancelRun = vi.fn();

vi.mock("@api/execution", () => ({
  executeWorkflow: (...args: unknown[]) => executeWorkflow(...args),
  cancelRun: (...args: unknown[]) => cancelRun(...args),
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

describe("useWorkflowRunner Stop", () => {
  const showNotification = vi.fn();

  beforeEach(() => {
    executeWorkflow.mockReset();
    cancelRun.mockReset();
    showNotification.mockReset();
    useUIStore.setState({ showNotification });
    useTabStore.setState({ activeTabId: TAB });
    useExecutionStore.setState({ executions: {}, activeTabId: null });
    useExecutionStore.getState().setActiveTab(TAB);
    useWorkflowStore.setState({ tools: [reader, writer], wires: [], selectedTool: null });
  });

  /** Start a run that stays running until the returned functions settle it. */
  function startRun() {
    let settle!: { resolve: (v: unknown) => void; reject: (e: unknown) => void };
    executeWorkflow.mockImplementation(
      () => new Promise((resolve, reject) => { settle = { resolve, reject }; })
    );
    const hook = renderHook(() => useWorkflowRunner());
    let running!: Promise<void>;
    act(() => {
      running = hook.result.current.handleRunWorkflow();
    });
    return { hook, running, settle: () => settle };
  }

  async function waitForExecute() {
    await vi.waitFor(() => expect(executeWorkflow).toHaveBeenCalled());
  }

  it("gives each run its own id and sends it with the run", async () => {
    executeWorkflow.mockResolvedValue({ tool_id: "out1", outputs: {} });
    await run();
    await run();
    const ids = executeWorkflow.mock.calls.map((call) => call[4]);
    expect(ids[0]).toEqual(expect.any(String));
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("stops the run it started and reports a stop, not a failure", async () => {
    const { hook, running, settle } = startRun();
    await waitForExecute();
    const runId = executeWorkflow.mock.calls[0]?.[4] as string;
    expect(useExecutionStore.getState().executions[TAB]?.runId).toBe(runId);

    cancelRun.mockResolvedValue(true);
    await act(async () => {
      await hook.result.current.handleStopWorkflow();
    });
    expect(cancelRun).toHaveBeenCalledWith(runId);
    expect(useExecutionStore.getState().executions[TAB]?.isStopping).toBe(true);
    expect(hook.result.current.isStopping).toBe(true);

    await act(async () => {
      settle().reject(new BackendError("Run stopped", 409, "run_stopped"));
      await running;
    });

    expect(useExecutionStore.getState().executions[TAB]).toMatchObject({
      isExecuting: false,
      isStopping: false,
      runId: null,
      error: null,
      failedToolId: null,
    });
    expect(messages()).toContain("Run stopped");
    expect(messages().some((m) => m.startsWith("Execution failed"))).toBe(false);
    expect(showNotification).toHaveBeenCalledWith("Run stopped", "info");
    expect(showNotification).not.toHaveBeenCalledWith(expect.stringContaining("failed"), "error");
  });

  it("asks only once when Stop is pressed again", async () => {
    const { hook, running, settle } = startRun();
    await waitForExecute();
    cancelRun.mockResolvedValue(true);
    await act(async () => {
      await hook.result.current.handleStopWorkflow();
      await hook.result.current.handleStopWorkflow();
    });
    expect(cancelRun).toHaveBeenCalledTimes(1);
    await act(async () => {
      settle().reject(new BackendError("Run stopped", 409, "run_stopped"));
      await running;
    });
  });

  it("does nothing when no run is going", async () => {
    const { result } = renderHook(() => useWorkflowRunner());
    await act(async () => {
      await result.current.handleStopWorkflow();
    });
    expect(cancelRun).not.toHaveBeenCalled();
  });

  it("lets Stop be pressed again when the Server had no such run yet", async () => {
    const { hook, running, settle } = startRun();
    await waitForExecute();
    cancelRun.mockResolvedValue(false);
    await act(async () => {
      await hook.result.current.handleStopWorkflow();
    });
    expect(useExecutionStore.getState().executions[TAB]?.isStopping).toBe(false);
    expect(showNotification).toHaveBeenCalledWith(
      "The run could not be stopped yet. Try again.", "warning"
    );
    await act(async () => {
      settle().resolve({ tool_id: "out1", outputs: {} });
      await running;
    });
  });

  it("says so when the stop request fails, and the run goes on", async () => {
    const { hook, running, settle } = startRun();
    await waitForExecute();
    cancelRun.mockRejectedValue(new Error("Failed to connect to server"));
    await act(async () => {
      await hook.result.current.handleStopWorkflow();
    });
    expect(useExecutionStore.getState().executions[TAB]).toMatchObject({
      isExecuting: true,
      isStopping: false,
    });
    expect(showNotification).toHaveBeenCalledWith(
      "Could not stop the run: Failed to connect to server", "error"
    );
    await act(async () => {
      settle().resolve({ tool_id: "out1", outputs: {} });
      await running;
    });
    expect(messages()).toContain("Workflow execution completed successfully");
  });

  it("a failure after Stop is still reported as a failure", async () => {
    const { hook, running, settle } = startRun();
    await waitForExecute();
    cancelRun.mockResolvedValue(true);
    await act(async () => {
      await hook.result.current.handleStopWorkflow();
    });
    await act(async () => {
      settle().reject(new BackendError("Tool error: boom", 400, undefined, "in1"));
      await running;
    });
    expect(useExecutionStore.getState().executions[TAB]).toMatchObject({
      isExecuting: false,
      isStopping: false,
      failedToolId: "in1",
    });
  });
});

describe("newRunId", () => {
  it("works without crypto.randomUUID", () => {
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      const id = newRunId();
      expect(id).toMatch(/^[0-9a-f]{32}$/);
      expect(newRunId()).not.toBe(id);
    } finally {
      Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true });
    }
  });

  it("is accepted by the Server's run id rule", () => {
    expect(newRunId()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});
