import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ToolPalette, { TOOL_TOUCH_DROP_EVENT, type ToolTouchDropDetail } from "../ToolPalette";

describe("ToolPalette search", () => {
  let dropTarget: HTMLDivElement;
  let drops: ToolTouchDropDetail[];
  const listener = (e: Event) => drops.push((e as CustomEvent<ToolTouchDropDetail>).detail);

  beforeEach(() => {
    drops = [];
    dropTarget = document.createElement("div");
    dropTarget.setAttribute("data-canvas-drop-target", "");
    document.body.appendChild(dropTarget);
    document.addEventListener(TOOL_TOUCH_DROP_EVENT, listener);
  });
  afterEach(() => {
    document.removeEventListener(TOOL_TOUCH_DROP_EVENT, listener);
    dropTarget.remove();
  });

  const search = () => screen.getByRole("textbox", { name: "Search tools" });
  const results = () => within(screen.getByRole("list", { name: "Matching tools" }));

  it("filters across categories by keyword and shows descriptions", () => {
    render(<ToolPalette />);
    fireEvent.change(search(), { target: { value: "group by" } });

    // Category sections give way to one list of matches.
    expect(screen.queryByRole("button", { expanded: true })).toBeNull();
    const first = results().getAllByRole("button", { name: /^Add .+ to the canvas$/ })[0]!;
    expect(first).toHaveAccessibleName("Add Aggregate to the canvas");
    expect(first).toHaveTextContent("Group rows and calculate totals");
    expect(first.getAttribute("title")).toMatch(/^Aggregate.*: Group rows/);
  });

  it("matches synonyms from other tools", () => {
    render(<ToolPalette />);
    fireEvent.change(search(), { target: { value: "vlookup" } });
    const names = results()
      .getAllByRole("button", { name: /^Add .+ to the canvas$/ })
      .map((b) => b.getAttribute("aria-label"));
    expect(names).toContain("Add Join to the canvas");
    expect(names).toContain("Add Find Replace to the canvas");
  });

  it("announces the number of matches, or that none match, in one live region", () => {
    render(<ToolPalette />);
    fireEvent.change(search(), { target: { value: "dedupe" } });
    const live = screen.getByRole("status");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveTextContent(/^1 tool$/);
    fireEvent.change(search(), { target: { value: "zzzzqq" } });
    expect(screen.getByRole("status")).toBe(live);
    expect(live).toHaveTextContent("No tools match “zzzzqq”.");
  });

  it("describes each result with the tool's description", () => {
    render(<ToolPalette />);
    fireEvent.change(search(), { target: { value: "dedupe" } });
    const row = results().getByRole("button", { name: "Add Unique to the canvas" });
    expect(row).toHaveAccessibleDescription(/^Remove duplicate rows by the columns you choose/);
  });

  it("leaves the empty search box for the palette with Escape", () => {
    const { container } = render(<ToolPalette />);
    search().focus();
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(document.activeElement).toBe(container.firstElementChild);
  });

  it("clears with Escape and brings the categories back", () => {
    render(<ToolPalette />);
    fireEvent.change(search(), { target: { value: "dedupe" } });
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search()).toHaveValue("");
    expect(screen.getAllByRole("button", { expanded: true }).length).toBeGreaterThanOrEqual(5);
  });

  it("adds the best match with Enter and moves through results with the arrow keys", () => {
    render(<ToolPalette />);
    fireEvent.change(search(), { target: { value: "dedupe" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(drops.map((d) => d.toolType)).toEqual(["Unique"]);

    fireEvent.change(search(), { target: { value: "join" } });
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    const rows = results().getAllByRole("button", { name: /^Add .+ to the canvas$/ });
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1]!, { key: "Enter" });
    expect(drops).toHaveLength(2);
    fireEvent.keyDown(rows[1]!, { key: "Escape" });
    expect(document.activeElement).toBe(search());

    // Up from the first result goes back to the search box.
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(rows[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(search());
  });

  it("puts the description in each tile's tooltip", () => {
    render(<ToolPalette />);
    const tile = screen.getAllByRole("button", { name: "Add Filter to the canvas" })[0]!;
    expect(tile.getAttribute("title")).toMatch(/^Filter: Split rows/);
  });
});
