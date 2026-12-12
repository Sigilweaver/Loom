/**
 * Color math for the Hub themes: parsing, alpha compositing and WCAG 2.1
 * contrast ratios. Used by the theme tests and by the custom accent, which
 * derives readable shades from any color a user picks.
 */

export type Rgba = [number, number, number, number];

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:,\s*(\d*(?:\.\d+)?)\s*)?\)$/i;

/** True for the #rgb / #rrggbb (optionally with alpha) forms a color input produces. */
export function isHexColor(value: string): boolean {
  return HEX.test(value.trim());
}

/** Parse #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() or rgba() into [r, g, b, a] (0-255, alpha 0-1). */
export function parseColor(value: string): Rgba {
  const color = value.trim();
  const hex = HEX.exec(color);
  if (hex) {
    let digits = hex[1]!;
    if (digits.length <= 4) digits = [...digits].map((d) => d + d).join("");
    const channel = (i: number) => parseInt(digits.slice(i, i + 2), 16);
    return [channel(0), channel(2), channel(4), digits.length === 8 ? channel(6) / 255 : 1];
  }
  const rgb = RGB.exec(color);
  if (rgb) {
    const alpha = rgb[4] === undefined || rgb[4] === "" ? 1 : Number(rgb[4]);
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Math.min(1, Math.max(0, alpha))];
  }
  throw new Error(`Cannot parse color: "${value}"`);
}

function toHexByte(n: number): string {
  return Math.round(Math.min(255, Math.max(0, n)))
    .toString(16)
    .padStart(2, "0");
}

/** Format an opaque color as #rrggbb. */
export function toHex([r, g, b]: Rgba | [number, number, number]): string {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

/** rgba() string with the given alpha, for the translucent "soft" and "line" tones. */
export function withAlpha(color: string, alpha: number): string {
  const [r, g, b] = parseColor(color);
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

/** The opaque color seen when `fg` (possibly translucent) is drawn over an opaque `bg`. */
export function composite(fg: string, bg: string): string {
  const [fr, fg_, fb, fa] = parseColor(fg);
  const [br, bg_, bb] = parseColor(bg);
  return toHex([fr * fa + br * (1 - fa), fg_ * fa + bg_ * (1 - fa), fb * fa + bb * (1 - fa)]);
}

/** Mix two colors in sRGB; `amount` 0 gives `a`, 1 gives `b`. */
export function mix(a: string, b: string, amount: number): string {
  const [ar, ag, ab] = parseColor(a);
  const [br, bg, bb] = parseColor(b);
  const t = Math.min(1, Math.max(0, amount));
  return toHex([ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t]);
}

function linear(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** WCAG 2.1 relative luminance of an opaque color. */
export function relativeLuminance(color: string): number {
  const [r, g, b] = parseColor(color);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/**
 * WCAG 2.1 contrast ratio between a foreground and a background. A
 * translucent background is composited over `backdrop` first, and a
 * translucent foreground over the (composited) background.
 */
export function contrastRatio(fg: string, bg: string, backdrop: string = "#ffffff"): number {
  const solidBg = parseColor(bg)[3] < 1 ? composite(bg, backdrop) : bg;
  const solidFg = parseColor(fg)[3] < 1 ? composite(fg, solidBg) : fg;
  const a = relativeLuminance(solidFg);
  const b = relativeLuminance(solidBg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** WCAG AA minimums: 4.5:1 for normal text, 3:1 for large text and UI graphics. */
export const AA_TEXT = 4.5;
export const AA_GRAPHIC = 3;

/** White or near-black, whichever reads better on `bg`. One always reaches 4.5:1. */
export function readableOn(bg: string, light = "#ffffff", dark = "#0b0f17"): string {
  return contrastRatio(light, bg) >= contrastRatio(dark, bg) ? light : dark;
}

/**
 * Move `color` toward white or black in small steps until it reaches
 * `minimum` contrast against every background, keeping as much of its hue as
 * possible. Returns the adjusted color (or the extreme if nothing smaller works).
 */
export function ensureContrast(color: string, backgrounds: string[], minimum: number, backdrop?: string): string {
  const passes = (candidate: string) =>
    backgrounds.every((bg) => contrastRatio(candidate, bg, backdrop) >= minimum);
  if (passes(color)) return toHex(parseColor(color));
  // Lighten on dark backgrounds, darken on light ones.
  const reference = backgrounds[0] ?? "#ffffff";
  const solidReference = parseColor(reference)[3] < 1 ? composite(reference, backdrop ?? "#ffffff") : reference;
  const target =
    contrastRatio("#ffffff", solidReference) >= contrastRatio("#000000", solidReference)
      ? "#ffffff"
      : "#000000";
  for (let step = 1; step <= 20; step++) {
    const candidate = mix(color, target, step / 20);
    if (passes(candidate)) return candidate;
  }
  return target;
}
