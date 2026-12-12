import { beforeEach, describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useThemeStore } from "@state/themeStore";
import { renderWithProviders } from "../../test/render";
import { AppearanceDialog } from "./AppearanceDialog";

beforeEach(() => {
  useThemeStore.setState({ theme: "sigilweaver", accent: null });
});

describe("AppearanceDialog", () => {
  it("switches theme and accent and can reset the accent", async () => {
    renderWithProviders(<AppearanceDialog onClose={() => {}} />);

    await userEvent.click(screen.getByRole("radio", { name: "Nord" }));
    expect(useThemeStore.getState().theme).toBe("nord");
    expect(document.documentElement.classList.contains("theme-nord")).toBe(true);

    await userEvent.click(screen.getByRole("radio", { name: "Teal" }));
    expect(useThemeStore.getState().accent).toBe("#14b8a6");
    expect(document.documentElement.style.getPropertyValue("--c-brand-500")).toBe("#14b8a6");

    const hex = screen.getByRole("textbox", { name: "Custom" });
    await userEvent.clear(hex);
    await userEvent.type(hex, "#ff6600");
    expect(useThemeStore.getState().accent).toBe("#ff6600");

    await userEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(useThemeStore.getState().accent).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--c-brand-500")).toBe("");
  });

  it("shows the contrast of the preview button", () => {
    renderWithProviders(<AppearanceDialog onClose={() => {}} />);
    expect(screen.getByRole("region", { name: "Preview" })).toHaveTextContent(/:1/);
  });
});
