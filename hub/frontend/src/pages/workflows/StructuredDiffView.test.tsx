import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { StructuralDiff } from "@api";
import { StructuredDiffView, valueText } from "./StructuredDiffView";

function diff(extra: Partial<StructuralDiff> = {}): StructuralDiff {
  return {
    tools_added: [],
    tools_removed: [],
    tools_modified: [],
    connections_added: [],
    connections_removed: [],
    containers_added: [],
    containers_removed: [],
    containers_modified: [],
    metadata_changes: [],
    skipped: 0,
    summary: {
      tools_added: 0,
      tools_removed: 0,
      tools_modified: 0,
      tools_moved_only: 0,
      connections_added: 0,
      connections_removed: 0,
      containers_changed: 0,
      metadata_changed: 0,
    },
    ...extra,
  };
}

describe("StructuredDiffView", () => {
  it("says when nothing changed", () => {
    render(<StructuredDiffView diff={diff()} />);
    expect(screen.getByText(/No tools, connections, containers or details changed/)).toBeInTheDocument();
  });

  it("lists added, removed and changed tools with their settings", () => {
    render(
      <StructuredDiffView
        diff={diff({
          tools_added: [{ id: "s1", type: "Sort", comment: "by date" }],
          tools_removed: [{ id: "o1", type: "Output", comment: "" }],
          tools_modified: [
            {
              id: "f1",
              type: "Filter",
              comment: "",
              moved: true,
              more_config_changes: 0,
              changes: [],
              config_changes: [
                { path: "expression", change: "changed", before: "x > 1", after: "x > 2" },
                { path: "options.limit", change: "added", before: null, after: 10 },
              ],
            },
            { id: "m1", type: "Input", comment: "", moved: true, more_config_changes: 0, changes: [], config_changes: [] },
          ],
          connections_added: [{ from_tool: "f1", from_socket: "true", to_tool: "s1", to_socket: "input" }],
          summary: { ...diff().summary, tools_added: 1, tools_removed: 1, tools_modified: 1, tools_moved_only: 1, connections_added: 1 },
        })}
      />
    );
    expect(screen.getByText("1 tools added")).toBeInTheDocument();
    expect(screen.getByText("(by date)")).toBeInTheDocument();
    const settings = screen.getByRole("table", { name: "Setting changes for f1" });
    expect(within(settings).getByText("x > 1")).toBeInTheDocument();
    expect(within(settings).getByText("x > 2")).toBeInTheDocument();
    expect(within(settings).getByText("not set")).toBeInTheDocument();
    expect(screen.getByText("Moved on the canvas only: Input m1.")).toBeInTheDocument();
    expect(screen.getByText("f1.true to s1.input")).toBeInTheDocument();
  });
});

describe("valueText", () => {
  it("shows values compactly", () => {
    expect(valueText(null)).toBe("none");
    expect(valueText("")).toBe('""');
    expect(valueText(["a", 1])).toBe('["a",1]');
    expect(valueText(false)).toBe("false");
  });
});
