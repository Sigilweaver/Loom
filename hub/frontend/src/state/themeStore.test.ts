import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, useThemeStore } from "./themeStore";

const root = document.documentElement;

afterEach(() => {
  useThemeStore.setState({ theme: "sigilweaver", accent: null });
  applyTheme("sigilweaver", null);
});

describe("themeStore", () => {
  it("swaps the theme class and marks dark appearances", () => {
    useThemeStore.getState().setTheme("github-light");
    expect(root.classList.contains("theme-github-light")).toBe(true);
    expect(root.classList.contains("theme-sigilweaver")).toBe(false);
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.dataset.theme).toBe("github-light");

    useThemeStore.getState().setTheme("nord");
    expect(root.classList.contains("theme-nord")).toBe(true);
    expect(root.classList.contains("theme-github-light")).toBe(false);
    expect(root.classList.contains("dark")).toBe(true);
  });

  it("applies a custom accent inline and clears it again", () => {
    useThemeStore.getState().setAccent("#14B8A6");
    expect(useThemeStore.getState().accent).toBe("#14b8a6");
    expect(root.style.getPropertyValue("--c-brand-500")).toBe("#14b8a6");
    expect(root.style.getPropertyValue("--c-on-brand")).not.toBe("");

    // The accent survives a theme change, re-derived for the new surfaces.
    useThemeStore.getState().setTheme("light");
    expect(root.style.getPropertyValue("--c-brand-500")).toBe("#14b8a6");

    useThemeStore.getState().setAccent(null);
    expect(root.style.getPropertyValue("--c-brand-500")).toBe("");
    expect(root.dataset.accent).toBeUndefined();
  });

  it("ignores values that are not colors", () => {
    useThemeStore.getState().setAccent("red; background: url(x)");
    expect(useThemeStore.getState().accent).toBeNull();
    expect(root.style.getPropertyValue("--c-accent-ink")).toBe("");
  });

  it("falls back to the default for an unknown theme", () => {
    useThemeStore.getState().setTheme("solarized" as never);
    expect(useThemeStore.getState().theme).toBe("sigilweaver");
    expect(root.classList.contains("theme-sigilweaver")).toBe(true);
  });
});
