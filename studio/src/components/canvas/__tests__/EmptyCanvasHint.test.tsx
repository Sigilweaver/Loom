import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyCanvasHint } from "../EmptyCanvasHint";
import { SAMPLE_WORKFLOWS } from "@data/sampleWorkflows";

describe("EmptyCanvasHint", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders a hint that lets drops through to the canvas", () => {
    render(<EmptyCanvasHint toolCount={0} />);
    const hint = screen.getByTestId("empty-canvas-hint");
    expect(hint).toHaveTextContent(/Drag a tool from the palette/);
    expect(hint).toHaveTextContent("Ctrl+O");
    expect(hint).toHaveTextContent("Ctrl+K");
    expect(hint.className).toContain("pointer-events-none");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the macOS shortcut on a Mac", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    render(<EmptyCanvasHint toolCount={0} />);
    expect(screen.getByTestId("empty-canvas-hint")).toHaveTextContent("Cmd+O");
  });

  it("offers every sample and opens the one pressed", () => {
    const onOpenSample = vi.fn();
    render(<EmptyCanvasHint toolCount={0} onOpenSample={onOpenSample} />);
    const list = screen.getByRole("list", { name: /start from a sample/ });
    expect(list.className).toContain("pointer-events-auto");
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(SAMPLE_WORKFLOWS.length);
    fireEvent.click(screen.getByRole("button", { name: /Tidy a contact list/ }));
    expect(onOpenSample).toHaveBeenCalledWith(SAMPLE_WORKFLOWS.find((s) => s.id === "tidy-contacts"));
  });

  it("renders nothing once the workflow has tools", () => {
    render(<EmptyCanvasHint toolCount={1} onOpenSample={vi.fn()} />);
    expect(screen.queryByTestId("empty-canvas-hint")).toBeNull();
  });
});
