/**
 * Pivot and Unpivot edits must mark the keys they change in _emit, so they
 * are saved once the config has an _emit map (e.g. after loading a workflow).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { Tool, ToolConfig, Wire, WorkflowMeta } from "@domain/workflow/entities/workflow";
import { PivotConfiguration } from "../PivotConfiguration";
import { UnpivotConfiguration } from "../UnpivotConfiguration";
import * as hooks from "@api/hooks";

vi.mock("@api/hooks", () => ({
  useMetadata: vi.fn(),
}));

const meta: WorkflowMeta = {
  name: "Reshape",
  workflowId: "wf-reshape",
  description: "",
  author: "test",
  created: new Date().toISOString(),
};

const wires: Wire[] = [
  { from: { tool: "in1", socket: "output" }, to: { tool: "t1", socket: "input" } },
];

const props = {
  toolId: "t1",
  tools: [] as Tool[],
  wires,
  workflowMeta: meta,
};

describe("reshape panels mark the settings they change", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(hooks.useMetadata).mockReturnValue({
      metadata: null,
      columns: [
        { name: "region", dtype: "String" },
        { name: "month", dtype: "String" },
        { name: "sales", dtype: "Int64" },
      ],
      loading: false,
      error: null,
      fetchMetadata: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useMetadata>);
  });

  it("Pivot marks aggregateFunction", () => {
    const onChange = vi.fn();
    const config: ToolConfig = {
      on: "month",
      index: ["region"],
      values: "sales",
      aggregateFunction: "first",
      _emit: { on: true, index: true, values: true },
    };
    render(<PivotConfiguration {...props} config={config} onChange={onChange} />);

    const aggSelect = screen
      .getAllByRole("combobox")
      .find((el) => (el as HTMLSelectElement).value === "first")!;
    fireEvent.change(aggSelect, { target: { value: "sum" } });

    const next = onChange.mock.lastCall![0] as ToolConfig;
    expect(next.aggregateFunction).toBe("sum");
    expect(next._emit).toMatchObject({ on: true, index: true, values: true, aggregateFunction: true });
  });

  it("Unpivot marks variableName", () => {
    const onChange = vi.fn();
    const config: ToolConfig = {
      on: ["sales"],
      index: ["region"],
      variableName: "variable",
      valueName: "value",
      _emit: { on: true, index: true },
    };
    render(<UnpivotConfiguration {...props} config={config} onChange={onChange} />);

    fireEvent.change(screen.getByPlaceholderText("variable"), { target: { value: "metric" } });

    const next = onChange.mock.lastCall![0] as ToolConfig;
    expect(next.variableName).toBe("metric");
    expect(next._emit).toMatchObject({ on: true, index: true, variableName: true });
  });
});
