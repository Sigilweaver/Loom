/**
 * Custom accent colors.
 *
 * A user can replace a theme's accent with any color. The accent alone is not
 * enough to paint with: buttons need readable text on it, badges need a soft
 * tint and an ink that reads on that tint, and the focus ring must stand out
 * from the page. deriveAccentTokens() works those out for the active theme,
 * moving each shade lighter or darker only as far as WCAG AA requires.
 */

import {
  AA_GRAPHIC,
  AA_TEXT,
  composite,
  ensureContrast,
  isHexColor,
  mix,
  parseColor,
  readableOn,
  toHex,
  withAlpha,
} from "./contrast";
import type { ThemeDefinition, TokenName } from "./registry";

/** The tokens a custom accent replaces. */
export const ACCENT_TOKENS = [
  "accent-soft",
  "accent-ink",
  "accent-line",
  "focus",
  "brand-500",
  "brand-600",
  "brand-700",
  "on-brand",
] as const satisfies readonly TokenName[];

export type AccentTokens = Record<(typeof ACCENT_TOKENS)[number], string>;

/** Quick picks offered next to the free color input. */
export const ACCENT_PRESETS: readonly { label: string; value: string }[] = [
  { label: "Violet", value: "#8b5cf6" },
  { label: "Indigo", value: "#6366f1" },
  { label: "Blue", value: "#3b82f6" },
  { label: "Cyan", value: "#06b6d4" },
  { label: "Teal", value: "#14b8a6" },
  { label: "Green", value: "#22c55e" },
  { label: "Amber", value: "#f59e0b" },
  { label: "Orange", value: "#f97316" },
  { label: "Rose", value: "#f43f5e" },
  { label: "Pink", value: "#ec4899" },
];

/** Lower-case #rrggbb for a valid hex color, or null. */
export function normalizeAccent(value: string | null | undefined): string | null {
  if (!value || !isHexColor(value)) return null;
  return toHex(parseColor(value));
}

export function deriveAccentTokens(accent: string, theme: ThemeDefinition): AccentTokens {
  const base = toHex(parseColor(accent));
  const { bg, raised } = theme.tokens;
  const dark = theme.appearance === "dark";

  // Primary buttons paint with the accent; pick the text that reads on it and,
  // for mid-tone accents where neither white nor near-black quite reaches AA,
  // shift the button shade just enough.
  const onBrand = readableOn(base);
  const brand600 = ensureContrast(base, [onBrand], AA_TEXT);
  // Hover shade: a step lighter on dark themes and darker on light ones, kept readable.
  const hover = mix(brand600, dark ? "#ffffff" : "#000000", 0.15);
  const brand700 = ensureContrast(hover, [onBrand], AA_TEXT);

  const soft = dark ? withAlpha(base, 0.18) : mix(raised, base, 0.1);
  const line = dark ? withAlpha(base, 0.4) : mix(raised, base, 0.35);
  const softOnRaised = composite(soft, raised);
  const softOnBg = composite(soft, bg);

  return {
    "accent-soft": soft,
    "accent-ink": ensureContrast(base, [softOnRaised, softOnBg, raised, bg], AA_TEXT),
    "accent-line": line,
    focus: ensureContrast(base, [bg, raised], AA_GRAPHIC),
    "brand-500": base,
    "brand-600": brand600,
    "brand-700": brand700,
    "on-brand": onBrand,
  };
}
