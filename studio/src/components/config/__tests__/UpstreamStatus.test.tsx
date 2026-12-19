import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Tool } from "@domain/workflow/entities/workflow";
import { useWorkflowStore } from "@state/workflowStore";
import { useUIStore } from "@state/uiStore";
import {
  getUpstreamState,
  upstreamToolLabel,
  UpstreamErrors,
  UpstreamStatus,
  savedSettings,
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
  it("uses the tool's name, numbered when there are several of its kind and nothing else tells them apart", () => {
    expect(upstreamToolLabel(TOOLS, "f1")).toBe("Filter");
    expect(upstreamToolLabel(TOOLS, "in1")).toBe("Read 1");
    expect(upstreamToolLabel(TOOLS, "in2")).toBe("Read 2");
    expect(upstreamToolLabel(TOOLS, "gone")).toBeNull();
  });

  it("prefers the note shown under the tool on the canvas", () => {
    const tools: Tool[] = [
      { ...tool("a", "Input"), config: { filePath: "/data/orders.csv" } },
      { ...tool("b", "Input"), config: { filePath: "/data/customers.csv" } },
      { ...tool("c", "Input"), comment: "Last year's   returns" },
    ];
    expect(upstreamToolLabel(tools, "a")).toBe("Read (orders.csv)");
    expect(upstreamToolLabel(tools, "c")).toBe("Read (Last year's returns)");
  });

  it("falls back to a number when the notes are blank or the same", () => {
    const tools: Tool[] = [
      { ...tool("a", "Input"), config: { filePath: "/x/orders.csv" } },
      { ...tool("b", "Input"), config: { filePath: "/y/orders.csv" } },
      { ...tool("c", "Input"), comment: "" },
    ];
    expect(upstreamToolLabel(tools, "a")).toBe("Read 1");
    expect(upstreamToolLabel(tools, "b")).toBe("Read 2");
    expect(upstreamToolLabel(tools, "c")).toBe("Read 3");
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
    expect(screen.getByText("Connect a tool to this input.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("names the input on tools with several", () => {
    renderStatus({ hasInput: false, columnCount: 0, inputName: "Left (L) input" });
    expect(screen.getByText("Connect a tool to this Left (L) input.")).toBeInTheDocument();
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
    expect(alert).toHaveTextContent("Fix the settings of Read 2, then retry.");
    // The alert is the message only; the buttons sit outside it.
    expect(within(alert).queryByRole("button")).not.toBeInTheDocument();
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

  it("keeps the message and its focused Retry button up while retrying", async () => {
    const user = userEvent.setup();
    const props = { toolId: "s1", hasInput: true, columnCount: 0, errorToolId: "f1" } as const;
    const onRetry = vi.fn();
    const { rerender } = render(<UpstreamStatus {...props} loading={false} error="boom" onRetry={onRetry} />);

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry).toHaveFocus();

    // The fetch clears the error while it runs.
    rerender(<UpstreamStatus {...props} loading error={null} onRetry={onRetry} />);
    expect(screen.queryByText("Loading columns...")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("boom");
    expect(screen.getByRole("button", { name: "Retry" })).toBe(retry);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "true");
    await user.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<UpstreamStatus {...props} loading={false} error="still broken" onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("still broken");
    expect(retry).not.toHaveAttribute("aria-disabled");
  });

  it("shows a spinner on a first load, with no earlier problem to keep", () => {
    renderStatus({ loading: true, columnCount: 0 });
    expect(screen.getByRole("status")).toHaveTextContent("Loading columns...");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("names the input in button labels on tools with several", () => {
    renderStatus({ columnCount: 0, error: "boom", errorToolId: "f1", inputName: "Right (R) input" });
    expect(screen.getByRole("button", { name: "Retry the Right (R) input" })).toHaveTextContent("Retry");
    expect(screen.getByRole("button", { name: "Select Filter for the Right (R) input" })).toHaveTextContent(
      "Select Filter"
    );
  });

  it("lists saved settings read-only below the message", () => {
    renderStatus({
      columnCount: 0,
      error: "boom",
      saved: savedSettings(
        { label: "Group by", values: ["region", "day"] },
        { label: "Order by", values: [] },
        { label: "Columns", values: ["a", "b", "c", "d", "e", "f", "g", "h"] },
        false
      ),
    });
    const saved = screen.getByText("Saved settings").parentElement!;
    expect(saved).toHaveTextContent("Group by:region, day");
    expect(saved).toHaveTextContent("Columns:a, b, c, d, e, f, and 2 more");
    expect(saved).not.toHaveTextContent("Order by");
    expect(within(saved).queryByRole("button")).not.toBeInTheDocument();
    expect(within(saved).queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("shows only the states it is asked to", () => {
    const { container, rerender } = render(
      <UpstreamStatus toolId="s1" hasInput={false} loading={false} error={null} columnCount={0} show={["error"]} />
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<UpstreamStatus toolId="s1" hasInput loading={false} error="boom" columnCount={0} show={["error"]} />);
    expect(screen.getByRole("alert")).toHaveTextContent("boom");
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
