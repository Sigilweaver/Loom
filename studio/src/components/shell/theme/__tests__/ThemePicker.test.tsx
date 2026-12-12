import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { ThemePicker } from "../ThemePicker";
import { useSettingsStore } from "@state/settingsStore";
import { DEFAULT_SETTINGS } from "../../../../types/settings";
import { availableThemes, getThemeById } from "../../../../themes";

describe("ThemePicker", () => {
  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, customThemes: [], loaded: true });
  });

  it("groups the built-in themes into Dark, Light and High contrast", () => {
    render(<ThemePicker />);
    expect(screen.getByRole("heading", { name: "Dark" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Light" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "High contrast" })).toBeTruthy();
    for (const theme of availableThemes) {
      expect(screen.getByRole("button", { name: `${theme.name} theme` })).toBeTruthy();
    }
  });

  it("marks the active theme and switches on click", async () => {
    render(<ThemePicker />);
    const active = screen.getByRole("button", { name: `${getThemeById(DEFAULT_SETTINGS.theme.id).name} theme` });
    expect(active.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Nord theme" }));
    await waitFor(() => expect(useSettingsStore.getState().theme.id).toBe("nord"));
  });

  it("creates a custom theme from the editor and applies it", async () => {
    render(<ThemePicker />);
    expect(screen.getByText(/Make your own theme/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /New custom theme/ }));
    const name = await screen.findByLabelText("Name");
    fireEvent.change(name, { target: { value: "Late night" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and apply" }));
    await waitFor(() => expect(useSettingsStore.getState().customThemes).toHaveLength(1));
    const saved = useSettingsStore.getState().customThemes[0]!;
    expect(saved.name).toBe("Late night");
    expect(useSettingsStore.getState().theme.id).toBe(saved.id);
    expect(await screen.findByRole("button", { name: "Late night theme" })).toBeTruthy();
  });

  it("duplicates a custom theme", async () => {
    await useSettingsStore.getState().saveCustomTheme({
      id: "custom-one",
      name: "One",
      baseThemeId: "dark",
      overrides: { accent: "#ff8800" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    render(<ThemePicker />);
    fireEvent.click(screen.getByRole("button", { name: "Duplicate One" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().customThemes.map((t) => t.name)).toEqual(["One", "One copy"]),
    );
  });
});
