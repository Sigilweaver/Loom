/**
 * The source picker lists every source; ones Loom cannot read or write yet
 * are shown as not supported and cannot be picked.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DataSourceSelector, DATA_SOURCES } from "../DataSourceSelector";
import { TOOL_DEFAULT_CONFIGS } from "@domain/workflow/constants/toolDefaults";

vi.mock("@contexts/ThemeContext", () => ({
  useTheme: () => ({ currentTheme: { id: "dark" } }),
}));

describe("DataSourceSelector", () => {
  it("marks a source that is not available as not supported, with no promise of a date", () => {
    render(<DataSourceSelector onSelect={() => {}} operation="input" />);

    const unavailable = DATA_SOURCES.filter((s) => !s.enabled);
    expect(unavailable.length).toBeGreaterThan(0);
    for (const source of unavailable) {
      const button = screen.getByRole("button", { name: new RegExp(source.name) });
      expect(button).toBeDisabled();
      expect(button.textContent).toContain("Not supported yet");
    }
    expect(document.body.textContent?.toLowerCase()).not.toContain("coming soon");
  });

  it("does not pick a source that is not available", async () => {
    const onSelect = vi.fn();
    render(<DataSourceSelector onSelect={onSelect} operation="input" />);

    const source = DATA_SOURCES.find((s) => !s.enabled)!;
    await userEvent.click(screen.getByRole("button", { name: new RegExp(source.name) }));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("picks an available source", async () => {
    const onSelect = vi.fn();
    render(<DataSourceSelector onSelect={onSelect} operation="input" />);

    await userEvent.click(screen.getByRole("button", { name: /^CSV/ }));

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "csv" }));
  });
});

describe("Input and Output defaults", () => {
  it("start with no settings until a source or destination is chosen", () => {
    expect(TOOL_DEFAULT_CONFIGS.Input).toEqual({});
    expect(TOOL_DEFAULT_CONFIGS.Output).toEqual({});
  });
});
