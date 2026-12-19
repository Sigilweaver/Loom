import { act, render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { beforeEach, describe, expect, it } from "vitest";
import { getToolDefinition } from "@data/tools";
import type { Tool } from "@domain/workflow/entities/workflow";
import { useSettingsStore } from "@state/settingsStore";
import { DEFAULT_SETTINGS } from "../../../types/settings";
import WorkflowNode from "../WorkflowNode";

const expression = `pl.col("Amount") > ${"9".repeat(200)}`;
const filter: Tool = {
  id: "f1",
  type: "Filter",
  x: 0,
  y: 0,
  comment: "Large orders",
  config: { mode: "Custom", expression },
  sockets: [],
};

function renderNode(tool: Tool = filter) {
  const definition = getToolDefinition(tool.type)!;
  return render(
    <ReactFlowProvider>
      <WorkflowNode data={{ tool, definition, onToolMove: () => {} }} />
    </ReactFlowProvider>
  );
}

describe("WorkflowNode settings summary", () => {
  beforeEach(() => {
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, loaded: true });
  });

  it("carries the comment and the full summary as its tooltip and for screen readers", () => {
    const { container } = renderNode();
    const full = `Filter\nLarge orders\n[Amount] > ${"9".repeat(200)}`;
    expect(container.querySelector(".sig-node")!.getAttribute("title")).toBe(full);
    expect(screen.getByTestId("tool-node-description").textContent).toBe(full);
    expect(screen.getByTestId("tool-node-description").className).toContain("sr-only");
  });

  it("says Not set up for a tool with no settings yet", () => {
    const read: Tool = { id: "r1", type: "Input", x: 0, y: 0, config: {}, sockets: [] };
    const { container } = renderNode(read);
    expect(container.querySelector(".sig-node")!.getAttribute("title")).toBe("Read\nNot set up");
  });

  it("leaves the summary out when summaries are hidden", () => {
    const { container } = renderNode();
    act(() => {
      useSettingsStore.setState({ ui: { ...DEFAULT_SETTINGS.ui, showToolSummaries: false } });
    });
    expect(container.querySelector(".sig-node")!.getAttribute("title")).toBe("Filter\nLarge orders");
  });

  it("sets no tooltip that would only repeat the tool's name", () => {
    const { container } = renderNode();
    act(() => {
      useSettingsStore.setState({
        ui: { ...DEFAULT_SETTINGS.ui, showToolSummaries: false },
        comments: { ...DEFAULT_SETTINGS.comments, visible: false },
      });
    });
    expect(container.querySelector(".sig-node")!.hasAttribute("title")).toBe(false);
    expect(screen.getByTestId("tool-node-description").textContent).toBe("Filter");
  });

  it("keeps its 60 px size whatever the summary", () => {
    const { container } = renderNode();
    const node = container.querySelector<HTMLElement>(".sig-node")!;
    expect(node.style.width).toBe("60px");
    expect(node.style.height).toBe("60px");
  });
});
