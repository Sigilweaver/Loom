import { render } from "@testing-library/react";
import { ReactFlowProvider, type Node } from "@xyflow/react";
import { beforeEach, describe, expect, it } from "vitest";
import { getToolDefinition } from "@data/tools";
import type { Tool, ToolConfig } from "@domain/workflow/entities/workflow";
import { SUMMARY_MAX_LENGTH } from "@domain/workflow/services/toolSummary";
import { useSettingsStore } from "@state/settingsStore";
import { DEFAULT_SETTINGS } from "../../../types/settings";
import CanvasComments from "../CanvasComments";
import { describeToolLabel, resolveToolLabelText } from "../toolLabelText";

function tool(id: string, type: string, config: ToolConfig, comment?: string): Tool {
  return { id, type, x: 0, y: 0, config, sockets: [], ...(comment === undefined ? {} : { comment }) };
}

function node(t: Tool, extra: Partial<Node> = {}): Node {
  return {
    id: t.id,
    type: "workflow",
    position: { x: t.x, y: t.y },
    data: { tool: t, definition: getToolDefinition(t.type), onToolMove: () => {} },
    ...extra,
  };
}

function renderLabels(tools: Tool[], extra: Partial<Node> = {}) {
  const { container } = render(
    <ReactFlowProvider initialNodes={tools.map((t) => node(t, extra))}>
      <CanvasComments />
    </ReactFlowProvider>
  );
  return {
    labels: () => Array.from(container.querySelectorAll<HTMLElement>("[data-tool-label]")),
    summaries: () => Array.from(container.querySelectorAll<HTMLElement>("[data-tool-summary]")).map((e) => e.textContent),
    comments: () => Array.from(container.querySelectorAll<HTMLElement>("[data-tool-comment]")).map((e) => e.textContent),
    container,
  };
}

const sort = tool("s", "Sort", {
  sortColumns: [
    { column: "Region", direction: "asc" },
    { column: "Amount", direction: "desc" },
  ],
});

function setVisibility(summaries: boolean, comments = true) {
  useSettingsStore.setState({
    ui: { ...DEFAULT_SETTINGS.ui, showToolSummaries: summaries },
    comments: { ...DEFAULT_SETTINGS.comments, visible: comments },
  });
}

describe("CanvasComments", () => {
  beforeEach(() => {
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, loaded: true });
  });

  it("shows each tool's name and settings summary under it", () => {
    const view = renderLabels([sort, tool("i", "Input", { category: "file", type: "csv", source: "/d/sales.csv" })]);
    expect(view.labels().map((l) => l.firstElementChild?.textContent)).toEqual(["Sort", "Read"]);
    expect(view.summaries()).toEqual(["Region ↑, Amount ↓", "sales.csv"]);
  });

  it("shows a muted Not set up hint for a tool with no settings yet", () => {
    const view = renderLabels([tool("i", "Input", {})]);
    expect(view.summaries()).toEqual(["Not set up"]);
  });

  it("shows the user's comment above the summary", () => {
    const view = renderLabels([tool("s", "Sort", sort.config, "Newest first for the report")]);
    expect(view.comments()).toEqual(["Newest first for the report"]);
    const label = view.labels()[0]!;
    const comment = label.querySelector("[data-tool-comment]")!;
    const summary = label.querySelector("[data-tool-summary]")!;
    expect(comment.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("does not repeat a comment that only says what the summary says", () => {
    const view = renderLabels([tool("s", "Sort", sort.config, "Region ↑, Amount ↓")]);
    expect(view.comments()).toEqual([]);
    expect(view.summaries()).toEqual(["Region ↑, Amount ↓"]);
  });

  it("does not show text an older version saved as the comment next to the summary", () => {
    // Older versions saved the generated text as the comment of tools the
    // assistant built ("by Region ASC" for this Sort).
    const view = renderLabels([tool("s", "Sort", { sortColumns: [{ column: "Region", direction: "asc" }] }, "by Region ASC")]);
    expect(view.comments()).toEqual([]);
    expect(view.summaries()).toEqual(["Region ↑"]);
    // Anything else is the user's own comment and always shows.
    const own = renderLabels([tool("s2", "Sort", sort.config, "by Region ASC, then amount")]);
    expect(own.comments()).toEqual(["by Region ASC, then amount"]);
  });

  it("shows nothing under a tool whose comment was cleared", () => {
    const view = renderLabels([tool("s", "Sort", sort.config, "")]);
    expect(view.comments()).toEqual([]);
    expect(view.summaries()).toEqual([]);
  });

  it("cuts a long summary with an ellipsis", () => {
    const long = tool("f", "Filter", { mode: "Custom", expression: `pl.col("x") > ${"1".repeat(300)}` });
    const view = renderLabels([long]);
    const [text] = view.summaries();
    expect(text!.length).toBe(SUMMARY_MAX_LENGTH);
    expect(text!.endsWith("…")).toBe(true);
    const style = view.container.querySelector<HTMLElement>("[data-tool-summary]")!.style;
    expect(style.textOverflow).toBe("ellipsis");
    expect(style.whiteSpace).toBe("nowrap");
  });

  it("hides summaries when the View setting is off, keeping comments", () => {
    setVisibility(false);
    const view = renderLabels([tool("s", "Sort", sort.config, "Mine")]);
    expect(view.summaries()).toEqual([]);
    expect(view.comments()).toEqual(["Mine"]);
  });

  it("hides comments when comments are off, keeping summaries", () => {
    setVisibility(true, false);
    const view = renderLabels([tool("s", "Sort", sort.config, "Mine")]);
    expect(view.comments()).toEqual([]);
    expect(view.summaries()).toEqual(["Region ↑, Amount ↓"]);
  });

  it("skips tools in a collapsed container and is hidden from screen readers", () => {
    const view = renderLabels([sort], { hidden: true });
    expect(view.labels()).toEqual([]);
    expect(view.container.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });
});

describe("tool label text", () => {
  const on = { commentsVisible: true, summariesVisible: true };

  it("gives the full text for the tooltip and screen readers", () => {
    const long = tool("f", "Filter", { mode: "Custom", expression: "x".repeat(300) }, "Big ones");
    const text = resolveToolLabelText(long, on);
    expect(describeToolLabel("Filter", text)).toBe(`Filter\nBig ones\n${"x".repeat(300)}`);
    expect(describeToolLabel("Read", resolveToolLabelText(tool("i", "Input", {}), on))).toBe("Read\nNot set up");
    expect(describeToolLabel("Sort", resolveToolLabelText(sort, { ...on, summariesVisible: false }))).toBe("Sort");
  });
});
