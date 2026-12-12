/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCENT_PRESETS, deriveAccentTokens, normalizeAccent } from "./accent";
import { AA_GRAPHIC, AA_TEXT, composite, contrastRatio, parseColor } from "./contrast";
import { THEMES, TOKEN_NAMES, getTheme, isThemeId, type ThemeTokens } from "./registry";


/** The --c-* declarations of one `.theme-<id>` block in index.css. */
// Vitest stubs CSS imports (even ?raw), so read the stylesheet from disk.
const css = readFileSync(`${process.cwd()}/src/index.css`, "utf8");

function cssTokens(id: string): Record<string, string> {
  const block = new RegExp(`\\.theme-${id}\\s*\\{([^}]*)\\}`).exec(css);
  if (!block) throw new Error(`index.css has no .theme-${id} block`);
  const tokens: Record<string, string> = {};
  for (const match of block[1]!.matchAll(/--c-([a-z0-9-]+):\s*([^;]+);/g)) tokens[match[1]!] = match[2]!.trim();
  return tokens;
}

/**
 * Every text-on-surface pairing the Hub draws, with the surface translucent
 * tones sit on. Cards, tables and modals use `raised`; the page uses `bg`;
 * table rows and menu items highlight with `hover`.
 */
function textPairs(t: ThemeTokens): [string, string, string][] {
  const pairs: [string, string, string][] = [];
  for (const ink of ["ink", "ink-muted", "ink-subtle"] as const) {
    for (const surface of ["bg", "raised", "hover"] as const) pairs.push([ink, surface, t[surface]]);
  }
  for (const surface of ["bg", "raised", "field"] as const) pairs.push(["ink-faint", surface, t[surface]]);
  for (const tone of ["accent", "success", "danger", "warning", "info"] as const) {
    const soft = t[`${tone}-soft`];
    for (const surface of ["bg", "raised"] as const) {
      pairs.push([`${tone}-ink`, `${tone}-soft on ${surface}`, composite(soft, t[surface])]);
    }
  }
  pairs.push(["accent-ink", "raised", t.raised]);
  pairs.push(["on-brand", "brand-600", t["brand-600"]]);
  pairs.push(["on-brand", "brand-700", t["brand-700"]]);
  return pairs;
}

function failures(t: ThemeTokens) {
  const bad: string[] = [];
  for (const [fg, label, bg] of textPairs(t)) {
    const ratio = contrastRatio(t[fg as keyof ThemeTokens], bg);
    if (ratio < AA_TEXT) bad.push(`${fg} on ${label}: ${ratio.toFixed(2)}`);
  }
  for (const surface of ["bg", "raised"] as const) {
    const ratio = contrastRatio(t.focus, t[surface]);
    if (ratio < AA_GRAPHIC) bad.push(`focus on ${surface}: ${ratio.toFixed(2)}`);
  }
  return bad;
}

describe("theme registry", () => {
  it("offers the Hub's themes and Studio's most used palettes", () => {
    expect(THEMES.map((t) => t.id)).toEqual([
      "sigilweaver",
      "dark",
      "light",
      "nord",
      "dracula",
      "catppuccin-mocha",
      "gruvbox-dark",
      "tokyo-night",
      "github-light",
    ]);
  });

  it("defines every token, each a parseable color", () => {
    for (const theme of THEMES) {
      expect(Object.keys(theme.tokens).sort()).toEqual([...TOKEN_NAMES].sort());
      for (const value of Object.values(theme.tokens)) expect(() => parseColor(value)).not.toThrow();
    }
  });

  it.each(THEMES.map((t) => [t.id, t] as const))("index.css matches the registry for %s", (id, theme) => {
    expect(cssTokens(id)).toEqual(theme.tokens);
    expect(css).toMatch(new RegExp(`\\.theme-${id}\\s*\\{\\s*color-scheme:\\s*${theme.appearance};`));
  });

  it("falls back to the default theme for unknown ids", () => {
    expect(isThemeId("nord")).toBe(true);
    expect(isThemeId("solarized")).toBe(false);
    expect(getTheme("solarized").id).toBe("sigilweaver");
  });
});

describe("WCAG AA contrast", () => {
  it.each(THEMES.map((t) => [t.id, t] as const))("%s meets AA for text, badges, buttons and focus", (_id, theme) => {
    expect(failures(theme.tokens)).toEqual([]);
  });

  const accents = [...ACCENT_PRESETS.map((p) => p.value), "#ffff00", "#000080", "#ffffff", "#000000", "#777777"];
  it.each(THEMES.map((t) => [t.id, t] as const))("derived custom accents stay AA on %s", (_id, theme) => {
    for (const accent of accents) {
      const tokens = { ...theme.tokens, ...deriveAccentTokens(accent, theme) };
      expect(failures(tokens), accent).toEqual([]);
    }
  });
});

describe("normalizeAccent", () => {
  it("accepts hex colors and rejects anything else", () => {
    expect(normalizeAccent("#ABC")).toBe("#aabbcc");
    expect(normalizeAccent("#7C3AED")).toBe("#7c3aed");
    expect(normalizeAccent("red")).toBeNull();
    expect(normalizeAccent("")).toBeNull();
    expect(normalizeAccent(null)).toBeNull();
    expect(normalizeAccent("url(javascript:alert(1))")).toBeNull();
  });
});
