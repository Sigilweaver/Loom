import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Tool } from "@domain/workflow/entities/workflow";
import { useWorkflowStore } from "@state/workflowStore";
import { useUIStore } from "@state/uiStore";
import {
  getUpstreamState,
  upstreamToolLabel,
  UpstreamErrors,
  UpstreamStatus,
  type UpstreamStatusProps,
} from "../UpstreamStatus";

const tool = (id: string, type: string): Tool => ({ id, type, x: 0, y: 0, config: {}, sockets: [] });

const TOOLS = [tool("in1", "Input"), tool("f1", "Filter"), tool("in2", "Input"), tool("s1", "Sort")];

function renderStatus(props: Partial<UpstreamStatusProps> = {}) {
  const onRetry = vi.fn();
  const utils = render(
    <UpstreamStatus
      toolId="s1"
      hasInput
      loading={false}
      error={null}
      columnCount={3}
      onRetry={onRetry}
      {...props}
    />
  );
  return { ...utils, onRetry };
}

describe("getUpstreamState", () => {
  it("names each state", () => {
    const base = { hasInput: true, loading: false, error: null, columnCount: 2 };
    expect(getUpstreamState({ ...base, hasInput: false })).toBe("no-input");
    expect(getUpstreamState({ ...base, loading: true, columnCount: 0 })).toBe("loading");
    expect(getUpstreamState({ ...base, error: "boom", columnCount: 0 })).toBe("error");
    expect(getUpstreamState({ ...base, columnCount: 0 })).toBe("empty");
    expect(getUpstreamState(base)).toBe("ready");
  });

  it("keeps known columns while they are fetched again", () => {
    expect(getUpstreamState({ hasInput: true, loading: true, error: null, columnCount: 2 })).toBe("ready");
  });

  it("puts a missing input ahead of an old error", () => {
    expect(getUpstreamState({ hasInput: false, loading: false, error: "boom", columnCount: 0 })).toBe("no-input");
  });
});

describe("upstreamToolLabel", () => {
  it("uses the tool's name, numbered when there are several of its kind", () => {
    expect(upstreamToolLabel(TOOLS, "f1")).toBe("Filter");
    expect(upstreamToolLabel(TOOLS, "in1")).toBe("Read 1");
    expect(upstreamToolLabel(TOOLS, "in2")).toBe("Read 2");
    expect(upstreamToolLabel(TOOLS, "gone")).toBeNull();
  });
});

describe("UpstreamStatus", () => {
  beforeEach(() => {
    useWorkflowStore.setState({ tools: TOOLS, wires: [], selectedTool: null });
    useUIStore.setState({ revealToolRequest: null });
  });

  it("renders nothing once columns are available", () => {
    const { container } = renderStatus();
    expect(container).toBeEmptyDOMElement();
  });

  it("asks for a connection when nothing is connected", () => {
    renderStatus({ hasInput: false, columnCount: 0 });
    expect(screen.getByText("Connect a tool to this tool's input.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("names the input on tools with several", () => {
    renderStatus({ hasInput: false, columnCount: 0, inputName: "Left (L) input" });
    expect(screen.getByText("Connect a tool to this tool's Left (L) input.")).toBeInTheDocument();
  });

  it("shows loading while columns are fetched", () => {
    renderStatus({ loading: true, columnCount: 0 });
    expect(screen.getByRole("status")).toHaveTextContent("Loading columns...");
  });

  it("shows the Server's message and names the upstream tool it blamed", () => {
    renderStatus({
      columnCount: 0,
      error: "File not found: /data/missing.csv",
      errorToolId: "in2",
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Read 2 has a problem, so this tool can't list the columns of its input.");
    expect(alert).toHaveTextContent("File not found: /data/missing.csv");
    expect(alert).toHaveTextContent("Fix Read 2's settings, then retry.");
  });

  it("selects the blamed tool on the canvas", async () => {
    const user = userEvent.setup();
    renderStatus({ columnCount: 0, error: "Tool config error: no column 'x'", errorToolId: "f1" });

    await user.click(screen.getByRole("button", { name: "Select Filter" }));

    expect(useUIStore.getState().revealToolRequest).toEqual({ toolId: "f1", seq: 1 });

    // A second press is a new request, even for the same tool.
    await user.click(screen.getByRole("button", { name: "Select Filter" }));
    expect(useUIStore.getState().revealToolRequest).toEqual({ toolId: "f1", seq: 2 });
  });

  it("retries the schema fetch", async () => {
    const user = userEvent.setup();
    const { onRetry } = renderStatus({ columnCount: 0, error: "boom", errorToolId: "f1" });
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("explains an error that names no tool, with no Select button", () => {
    renderStatus({ columnCount: 0, error: "Failed to connect to backend: offline" });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("The input could not be read, so this tool can't list its columns.");
    expect(alert).toHaveTextContent("Failed to connect to backend: offline");
    expect(screen.queryByRole("button", { name: /^Select/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("offers no Select button when the blamed tool is this one or is gone", () => {
    const { rerender } = renderStatus({ columnCount: 0, error: "boom", errorToolId: "s1" });
    expect(screen.queryByRole("button", { name: /^Select/ })).not.toBeInTheDocument();

    rerender(
      <UpstreamStatus toolId="s1" hasInput loading={false} error="boom" errorToolId="deleted" columnCount={0} />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("The input could not be read");
    expect(screen.queryByRole("button", { name: /^Select/ })).not.toBeInTheDocument();
  });

  it("says when the input really has no columns, with a Refresh button", async () => {
    const user = userEvent.setup();
    const { onRetry } = renderStatus({ columnCount: 0 });
    expect(screen.getByText(/The input has no columns/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("UpstreamErrors", () => {
  beforeEach(() => {
    useWorkflowStore.setState({ tools: TOOLS, wires: [], selectedTool: null });
  });

  const socket = (overrides: Partial<{ hasInput: boolean; error: string | null; errorToolId: string | null }>) => ({
    columns: [],
    loading: false,
    error: null,
    errorToolId: null,
    hasInput: true,
    connectionKey: "x",
    refreshMetadata: vi.fn(),
    ...overrides,
  });

  it("shows only the inputs whose columns could not be read", () => {
    render(
      <UpstreamErrors
        toolId="j1"
        inputs={[
          { name: "Left (L) input", meta: socket({ error: "bad path", errorToolId: "in1" }) },
          { name: "Right (R) input", meta: socket({ hasInput: false }) },
        ]}
      />
    );
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("Read 1 has a problem, so this tool can't list the columns of its Left (L) input.");
    expect(screen.queryByText(/Right \(R\) input/)).not.toBeInTheDocument();
  });
});
