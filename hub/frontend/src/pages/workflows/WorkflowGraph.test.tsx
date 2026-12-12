import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/render";
import { buildGraph } from "./graph";
import { WorkflowGraph, fitView } from "./WorkflowGraph";

const graph = buildGraph({
  tools: [
    { id: "in", type: "Input", x: 0, y: 0, config: { path: "sales.csv" } },
    { id: "f", type: "Filter", x: 300, y: 0, config: { expression: "year = 2026" } },
  ],
  wires: [{ from: { tool: "in", socket: "output" }, to: { tool: "f", socket: "input" } }],
  meta: {},
});

describe("WorkflowGraph", () => {
  it("shows tool details and the failing tool from the latest run", async () => {
    renderWithProviders(
      <WorkflowGraph
        graph={graph}
        latestRun={{ status: "failed", error_message: "boom" }}
        logs={{ failed_tool_id: "f", logs: [{ step: "failed", tool_id: "f", message: "Tool error: bad column" }] }}
      />
    );
    const panel = screen.getByRole("complementary", { name: "Tool details" });
    expect(within(panel).getByText(/Select a tool/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^Filter \(f\)/ }));
    expect(within(panel).getByText("Latest run failed at this tool")).toBeInTheDocument();
    expect(within(panel).getByText("Tool error: bad column")).toBeInTheDocument();
    expect(within(panel).getByText("year = 2026")).toBeInTheDocument();
    expect(within(panel).getByText("1 in, 0 out")).toBeInTheDocument();

    // Keyboard selection works too.
    screen.getByRole("button", { name: /^Input \(in\)/ }).focus();
    await userEvent.keyboard("{Enter}");
    expect(within(panel).getByText("Latest run failed at tool f")).toBeInTheDocument();
  });

  it("zooms and fits with the toolbar", async () => {
    const { container } = renderWithProviders(<WorkflowGraph graph={graph} latestRun={null} logs={null} />);
    const svg = container.querySelector("svg");
    const before = svg?.getAttribute("viewBox");
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    const zoomed = svg?.getAttribute("viewBox");
    expect(zoomed).not.toBe(before);
    await userEvent.click(screen.getByRole("button", { name: "Fit to view" }));
    expect(svg?.getAttribute("viewBox")).toBe(before);
  });

  it("reports wires it could not draw", () => {
    const broken = buildGraph({ tools: [{ id: "a", type: "A", x: 0, y: 0 }], wires: [{ from: { tool: "a" }, to: { tool: "z" } }], meta: {} });
    renderWithProviders(<WorkflowGraph graph={broken} latestRun={null} logs={null} />);
    expect(screen.getByText(/1 connection names a tool not in the file/)).toBeInTheDocument();
  });
});

describe("fitView", () => {
  it("centres the bounds in the frame", () => {
    const view = fitView({ x: 0, y: 0, width: 100, height: 100 }, 400, 200);
    expect(view.scale).toBeCloseTo(200 / 180);
    // The visible width spans the bounds' centre.
    const visibleWidth = 400 / view.scale;
    expect(view.x + visibleWidth / 2).toBeCloseTo(50);
  });
});
