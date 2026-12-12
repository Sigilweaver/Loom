import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CanvasArrangeMenu } from "../CanvasArrangeMenu";

function renderMenu(selectedCount: number) {
  const props = {
    onAlign: vi.fn(),
    onDistribute: vi.fn(),
    onAutoLayout: vi.fn(),
    onClose: vi.fn(),
  };
  render(<CanvasArrangeMenu open coords={{ x: 10, y: 10 }} selectedCount={selectedCount} {...props} />);
  return props;
}

describe("CanvasArrangeMenu", () => {
  it("aligns and closes", () => {
    const p = renderMenu(2);
    fireEvent.click(screen.getByRole("button", { name: "Align left edges" }));
    expect(p.onAlign).toHaveBeenCalledWith("left");
    expect(p.onClose).toHaveBeenCalled();
  });

  it("needs three tools to distribute", () => {
    renderMenu(2);
    expect((screen.getByRole("button", { name: "Distribute horizontally" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Align bottom edges" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("explains what to select and still offers auto layout", () => {
    const p = renderMenu(0);
    expect(screen.getByText(/Select two or more tools/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Auto layout workflow" }));
    expect(p.onAutoLayout).toHaveBeenCalled();
  });

  it("distributes with three or more", () => {
    const p = renderMenu(3);
    fireEvent.click(screen.getByRole("button", { name: "Distribute vertically" }));
    expect(p.onDistribute).toHaveBeenCalledWith("vertical");
  });
});
