import { fireEvent, render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { CanvasControls } from "../CanvasControls";

function renderControls(summariesVisible: boolean, onToggleSummaries = vi.fn()) {
  render(
    <ReactFlowProvider>
      <CanvasControls
        minimapVisible
        minimapPosition="bottom-right"
        snapToGrid
        onToggleMinimap={vi.fn()}
        onToggleSnap={vi.fn()}
        summariesVisible={summariesVisible}
        onToggleSummaries={onToggleSummaries}
        onContextMenuMinimap={vi.fn()}
        minimapButtonRef={createRef<HTMLDivElement>()}
      />
    </ReactFlowProvider>
  );
  return onToggleSummaries;
}

describe("CanvasControls settings summaries toggle", () => {
  it("shows whether summaries are on and toggles them", () => {
    const toggle = renderControls(true);
    const button = screen.getByRole("button", { name: "Show settings summaries" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("title")).toBe("Hide settings summaries under tools");
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("reads as off when summaries are hidden", () => {
    renderControls(false);
    const button = screen.getByRole("button", { name: "Show settings summaries" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("title")).toBe("Show settings summaries under tools");
  });
});
