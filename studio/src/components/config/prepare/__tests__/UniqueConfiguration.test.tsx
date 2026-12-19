import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { UniqueConfiguration } from "../UniqueConfiguration";
import { WorkflowSerializer } from "@domain/workflow/services/WorkflowSerializer";
import type { Tool, ToolConfig, Wire, WorkflowMeta } from "@domain/workflow/entities/workflow";
import { UniqueSockets } from "@domain/workflow/constants/socketIds";
import * as hooks from "@api/hooks";
import { useWorkflowStore } from "@state/workflowStore";
import { useUIStore } from "@state/uiStore";

vi.mock("@api/hooks", () => ({
  useMetadata: vi.fn(),
}));

const meta: WorkflowMeta = {
  name: "Unique test",
  workflowId: "wf-unique",
  description: "",
  author: "test",
  created: new Date().toISOString(),
};

const wires: Wire[] = [
  { from: { tool: "in1", socket: "output" }, to: { tool: "u1", socket: UniqueSockets.INPUT } },
];

/** Keeps the panel's config in state, like the real config pane does. */
function Harness({ initial, onConfig }: { initial: ToolConfig; onConfig: (c: ToolConfig) => void }) {
  const [config, setConfig] = useState<ToolConfig>(initial);
  return (
    <UniqueConfiguration
      config={config}
      onChange={(next) => {
        setConfig(next);
        onConfig(next);
      }}
      toolId="u1"
      tools={[]}
      wires={wires}
      workflowMeta={meta}
    />
  );
}

/** Serialize a single Unique tool and return its saved config. */
function savedConfig(config: ToolConfig): Record<string, unknown> {
  const tool: Tool = { id: "u1", type: "Unique", x: 0, y: 0, config, sockets: [] };
  const json = JSON.parse(WorkflowSerializer.toJSON([tool], [], meta));
  return json.tools[0].config;
}

describe("UniqueConfiguration", () => {
  beforeEach(() => {
    // Radix Select scrolls the highlighted option into view; jsdom lacks it
    Element.prototype.scrollIntoView ??= vi.fn();

    vi.mocked(hooks.useMetadata).mockReturnValue({
      metadata: null,
      columns: [
        { name: "id", dtype: "Int64" },
        { name: "email", dtype: "String" },
        { name: "name", dtype: "String" },
      ],
      loading: false,
      error: null,
      fetchMetadata: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useMetadata>);
  });

  it("keeps the picked columns in the saved workflow after the mode was changed", async () => {
    const user = userEvent.setup();
    let latest: ToolConfig = { columns: [], mode: "First" };
    render(<Harness initial={latest} onConfig={(c) => (latest = c)} />);

    // Change the mode first: this is what creates the _emit map
    await user.click(screen.getByRole("combobox", { name: /Duplicate Detection Mode/ }));
    await user.click(await screen.findByRole("option", { name: /Strictly Unique/ }));
    expect(latest.mode).toBe("Strict");
    expect(latest._emit).toBeDefined();

    // Then narrow the check to one column by unticking the others
    await user.click(screen.getByRole("checkbox", { name: /id/ }));
    await user.click(screen.getByRole("checkbox", { name: /name/ }));
    expect(latest.columns).toEqual(["email"]);

    const saved = savedConfig(latest);
    expect(saved.mode).toBe("Strict");
    expect(saved.columns).toEqual(["email"]);
  });

  it("marks columns for saving on select all and clear", async () => {
    const user = userEvent.setup();
    let latest: ToolConfig = { columns: ["id"], mode: "Strict", _emit: { mode: true } };
    render(<Harness initial={latest} onConfig={(c) => (latest = c)} />);

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(latest.columns).toEqual(["id"]);
    expect(latest._emit).toMatchObject({ columns: true, mode: true });

    await user.click(screen.getByRole("button", { name: "All" }));
    expect(latest.columns).toEqual([]);
    expect(latest._emit).toMatchObject({ columns: true, mode: true });
  });
  it("shows the upstream tool's error instead of an empty column list", async () => {
    const user = userEvent.setup();
    const fetchMetadata = vi.fn();
    const input: Tool = { id: "in1", type: "Input", x: 0, y: 0, config: {}, sockets: [] };
    useWorkflowStore.setState({ tools: [input], wires, selectedTool: null });
    useUIStore.setState({ revealToolRequest: null });
    vi.mocked(hooks.useMetadata).mockReturnValue({
      metadata: null,
      columns: [],
      loading: false,
      error: "File not found: /data/customers.csv",
      errorToolId: "in1",
      fetchMetadata,
    } as unknown as ReturnType<typeof hooks.useMetadata>);

    render(<Harness initial={{ columns: [], mode: "First" }} onConfig={() => {}} />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Read has a problem");
    expect(alert).toHaveTextContent("File not found: /data/customers.csv");
    expect(screen.queryByText(/No columns available/)).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Select Read" }));
    expect(useUIStore.getState().revealToolRequest?.toolId).toBe("in1");

    fetchMetadata.mockClear();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(fetchMetadata).toHaveBeenCalledWith("u1", expect.any(Object), UniqueSockets.INPUT, { force: true });
  });
});
