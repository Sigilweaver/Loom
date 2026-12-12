/**
 * Custom Themes
 *
 * A custom theme is a built-in theme plus a few color overrides (accent,
 * surface, canvas background and node category colors). The overrides are
 * turned into palette scales and fed back through createTheme, so a custom
 * theme gets the same derived states (hover, focus, disabled, auto text
 * color) as the built-in ones.
 */

import type {
  ColorPalette,
  CustomThemeDefinition,
  CustomThemeOverrides,
  CustomThemeToolCategory,
  Theme,
} from '../types/theme';
import { createTheme } from './createTheme';
import {
  contrastRatio,
  WCAG_AA_LARGE,
  WCAG_AA_NORMAL,
} from './wcag-contrast';

export const CUSTOM_THEME_PREFIX = 'custom-';
export const CUSTOM_THEME_TOOL_CATEGORIES: CustomThemeToolCategory[] = [
  'connect',
  'compute',
  'reshape',
  'combine',
];

/** Version tag written into exported theme files. */
export const CUSTOM_THEME_FILE_FORMAT = 'loom-custom-themes';
export const CUSTOM_THEME_FILE_VERSION = 1;
export const MAX_CUSTOM_THEME_IMPORT_BYTES = 512 * 1024;
export const MAX_CUSTOM_THEMES = 50;

const HEX_RE = /^#[0-9a-f]{6}$/i;
const CUSTOM_THEME_ID_RE = /^custom-[a-zA-Z0-9_-]{1,80}$/;

type ScaleIdx = 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;
type Scale = Record<ScaleIdx, string>;

const SCALE_INDICES: ScaleIdx[] = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900];

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_RE.test(value);
}

export function isCustomThemeId(id: string): boolean {
  return id.startsWith(CUSTOM_THEME_PREFIX);
}

function toRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function toHex([r, g, b]: [number, number, number]): string {
  const c = (n: number) =>
    Math.round(Math.min(255, Math.max(0, n)))
      .toString(16)
      .padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/**
 * Linear blend of two hex colors. `amount` 0 returns `a`, 1 returns `b`.
 */
export function mixHex(a: string, b: string, amount: number): string {
  const ca = toRgb(a);
  const cb = toRgb(b);
  return toHex([
    ca[0] + (cb[0] - ca[0]) * amount,
    ca[1] + (cb[1] - ca[1]) * amount,
    ca[2] + (cb[2] - ca[2]) * amount,
  ]);
}

// How far each step moves toward white (before 500) or black (after 500).
const TINTS: Record<ScaleIdx, number> = {
  50: 0.92,
  100: 0.8,
  200: 0.62,
  300: 0.42,
  400: 0.2,
  500: 0,
  600: 0.16,
  700: 0.32,
  800: 0.48,
  900: 0.62,
};

/**
 * Build a 50-900 color scale with `base` at 500.
 *
 * Light palettes run light to dark (50 lightest). Dark palettes in this
 * codebase are inverted (50 darkest), so `inverted` flips the direction.
 */
export function buildColorScale(base: string, inverted: boolean): Scale {
  const scale = {} as Scale;
  for (const idx of SCALE_INDICES) {
    const before = idx < 500;
    const amount = TINTS[idx];
    // Light: lower indices go toward white. Inverted: toward black.
    const towardLight = inverted ? !before : before;
    scale[idx] =
      amount === 0
        ? base.toLowerCase()
        : mixHex(base, towardLight ? '#ffffff' : '#000000', amount);
  }
  return scale;
}

function clonePalette(p: ColorPalette): ColorPalette {
  return JSON.parse(JSON.stringify(p)) as ColorPalette;
}

/** Remove override values that are not valid hex colors. */
export function sanitizeOverrides(o: CustomThemeOverrides | undefined): CustomThemeOverrides {
  const out: CustomThemeOverrides = {};
  if (!o || typeof o !== 'object') return out;
  if (isHexColor(o.accent)) out.accent = o.accent.toLowerCase();
  if (isHexColor(o.surface)) out.surface = o.surface.toLowerCase();
  if (isHexColor(o.canvas)) out.canvas = o.canvas.toLowerCase();
  if (o.tools && typeof o.tools === 'object') {
    const tools: Partial<Record<CustomThemeToolCategory, string>> = {};
    for (const cat of CUSTOM_THEME_TOOL_CATEGORIES) {
      const v = o.tools[cat];
      if (isHexColor(v)) tools[cat] = v.toLowerCase();
    }
    if (Object.keys(tools).length > 0) out.tools = tools;
  }
  return out;
}

/**
 * Build a full Theme from a custom definition and its base theme.
 */
export function buildCustomTheme(def: CustomThemeDefinition, base: Theme): Theme {
  const isDark = base.isDark;
  const o = sanitizeOverrides(def.overrides);
  const palette = clonePalette(base.colors.palette);

  if (o.accent) {
    palette.brand.primary = buildColorScale(o.accent, isDark);
  }
  if (o.surface) {
    palette.gray = {
      ...palette.gray,
      50: o.surface,
      // Panels sit one step away from the page, toward the base theme's
      // next gray, so they stay distinguishable from the page.
      100: mixHex(o.surface, palette.gray[200], 0.4),
    };
  }
  if (o.tools) {
    for (const cat of CUSTOM_THEME_TOOL_CATEGORIES) {
      const color = o.tools[cat];
      if (color) palette.tools[cat] = buildColorScale(color, isDark);
    }
  }

  return createTheme({
    id: def.id,
    name: def.name,
    description: `Custom theme based on ${base.name}`,
    palette,
    isDark,
    headerBackground: base.colors.header.background,
    accentEdge: o.accent ?? base.colors.nodes.selected.border,
    ...(o.accent ? {} : { accentEdgeAnimated: base.colors.edges.animated.stroke }),
    ...(o.canvas ? { canvasBackground: o.canvas } : {}),
  });
}

/**
 * The starting colors shown in the editor for a definition: its overrides,
 * filled in from the base theme where it has none.
 */
export function effectiveColors(def: CustomThemeDefinition, base: Theme): Required<Omit<CustomThemeOverrides, 'tools'>> & {
  tools: Record<CustomThemeToolCategory, string>;
} {
  const o = sanitizeOverrides(def.overrides);
  const p = base.colors.palette;
  return {
    accent: o.accent ?? base.colors.nodes.selected.border,
    surface: o.surface ?? base.colors.surfaces.page,
    canvas: o.canvas ?? base.colors.canvas.background,
    tools: {
      connect: o.tools?.connect ?? p.tools.connect[500],
      compute: o.tools?.compute ?? p.tools.compute[500],
      reshape: o.tools?.reshape ?? p.tools.reshape[500],
      combine: o.tools?.combine ?? p.tools.combine[500],
    },
  };
}

// ---------------------------------------------------------------------------
// Contrast report
// ---------------------------------------------------------------------------

export interface ThemeContrastCheck {
  id: string;
  label: string;
  fg: string;
  bg: string;
  ratio: number;
  required: number;
  passes: boolean;
}

/**
 * The color pairs that matter most when a user changes accent, surface,
 * canvas or category colors, checked against WCAG 2.1 AA.
 * Text needs 4.5:1; wires, focus rings and node borders need 3:1.
 */
export function evaluateThemeContrast(theme: Theme): ThemeContrastCheck[] {
  const c = theme.colors;
  const pairs: Array<Omit<ThemeContrastCheck, 'ratio' | 'passes'>> = [
    { id: 'text-page', label: 'Text on page', fg: c.text.primary, bg: c.surfaces.page, required: WCAG_AA_NORMAL },
    { id: 'text-panel', label: 'Text on panels', fg: c.text.primary, bg: c.surfaces.panel, required: WCAG_AA_NORMAL },
    { id: 'text-secondary-panel', label: 'Secondary text on panels', fg: c.text.secondary, bg: c.surfaces.panel, required: WCAG_AA_NORMAL },
    { id: 'button-text', label: 'Primary button text', fg: c.forms.button.primary.default.text, bg: c.forms.button.primary.default.background, required: WCAG_AA_NORMAL },
    { id: 'focus-page', label: 'Focus ring on page', fg: c.borders.focus, bg: c.surfaces.page, required: WCAG_AA_LARGE },
    { id: 'wire-canvas', label: 'Wires on canvas', fg: c.edges.default.stroke, bg: c.canvas.background, required: WCAG_AA_LARGE },
    { id: 'selected-canvas', label: 'Selected wires on canvas', fg: c.edges.selected.stroke, bg: c.canvas.background, required: WCAG_AA_LARGE },
  ];
  const p = c.palette;
  for (const cat of CUSTOM_THEME_TOOL_CATEGORIES) {
    pairs.push({
      id: `tool-${cat}`,
      label: `${cat.charAt(0).toUpperCase()}${cat.slice(1)} tools on canvas`,
      fg: p.tools[cat][500],
      bg: c.canvas.background,
      required: WCAG_AA_LARGE,
    });
  }
  return pairs.map((pair) => {
    const ratio = contrastRatio(pair.fg, pair.bg);
    return { ...pair, ratio, passes: ratio >= pair.required };
  });
}

// ---------------------------------------------------------------------------
// Definitions: create, duplicate, import, export
// ---------------------------------------------------------------------------

function newCustomId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${CUSTOM_THEME_PREFIX}${rand}`;
}

export function createCustomThemeDefinition(
  base: Theme,
  name?: string,
  overrides: CustomThemeOverrides = {},
): CustomThemeDefinition {
  const now = new Date().toISOString();
  return {
    id: newCustomId(),
    name: name?.trim() || `My ${base.name}`,
    baseThemeId: base.id,
    overrides: sanitizeOverrides(overrides),
    createdAt: now,
    updatedAt: now,
  };
}

/** Copy a custom theme under a new id and name. */
export function duplicateCustomThemeDefinition(
  def: CustomThemeDefinition,
  existingNames: string[] = [],
): CustomThemeDefinition {
  const now = new Date().toISOString();
  const taken = new Set(existingNames);
  let name = `${def.name} copy`;
  let n = 2;
  while (taken.has(name)) {
    name = `${def.name} copy ${n}`;
    n += 1;
  }
  return {
    id: newCustomId(),
    name,
    baseThemeId: def.baseThemeId,
    overrides: sanitizeOverrides(def.overrides),
    createdAt: now,
    updatedAt: now,
  };
}

export interface CustomThemeFile {
  format: typeof CUSTOM_THEME_FILE_FORMAT;
  version: number;
  themes: Array<Pick<CustomThemeDefinition, 'name' | 'baseThemeId' | 'overrides'>>;
}

/** Serialize custom themes to the JSON file format used for export. */
export function exportCustomThemes(defs: CustomThemeDefinition[]): string {
  const file: CustomThemeFile = {
    format: CUSTOM_THEME_FILE_FORMAT,
    version: CUSTOM_THEME_FILE_VERSION,
    themes: defs.map((d) => ({
      name: d.name,
      baseThemeId: d.baseThemeId,
      overrides: sanitizeOverrides(d.overrides),
    })),
  };
  return JSON.stringify(file, null, 2);
}

export interface CustomThemeImportResult {
  themes: CustomThemeDefinition[];
  /** One message per theme entry that was skipped */
  skipped: string[];
}

/**
 * Parse an exported theme file (or a single theme object) into fresh
 * definitions with new ids. Entries with an unknown base theme or no name
 * are skipped and reported. Throws when the text is not a theme file.
 */
export function importCustomThemes(
  json: string,
  isKnownBaseTheme: (id: string) => boolean,
): CustomThemeImportResult {
  if (json.length > MAX_CUSTOM_THEME_IMPORT_BYTES) {
    throw new Error('The theme file is too large (maximum 512 KB)');
  }
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('The file is not valid JSON');
  }
  if (typeof data !== 'object' || data === null) {
    throw new Error('The file does not contain a theme');
  }
  const obj = data as Record<string, unknown>;
  let entries: unknown[];
  if (Array.isArray(obj.themes)) {
    if (obj.format !== undefined && obj.format !== CUSTOM_THEME_FILE_FORMAT) {
      throw new Error('The file is not a Loom theme file');
    }
    entries = obj.themes;
  } else if ('baseThemeId' in obj) {
    entries = [obj];
  } else {
    throw new Error('The file does not contain a theme');
  }

  const themes: CustomThemeDefinition[] = [];
  const skipped: string[] = [];
  const capped = entries.slice(0, MAX_CUSTOM_THEMES);
  if (entries.length > MAX_CUSTOM_THEMES) {
    skipped.push(`Only the first ${MAX_CUSTOM_THEMES} themes were processed`);
  }
  capped.forEach((entry, i) => {
    if (typeof entry !== 'object' || entry === null) {
      skipped.push(`Entry ${i + 1} is not a theme`);
      return;
    }
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === 'string' ? e.name.trim().slice(0, 80) : '';
    const baseThemeId = typeof e.baseThemeId === 'string' ? e.baseThemeId : '';
    if (!name) {
      skipped.push(`Entry ${i + 1} has no name`);
      return;
    }
    if (!isKnownBaseTheme(baseThemeId)) {
      skipped.push(`"${name}" is based on an unknown theme`);
      return;
    }
    const now = new Date().toISOString();
    themes.push({
      id: newCustomId(),
      name,
      baseThemeId,
      overrides: sanitizeOverrides(e.overrides as CustomThemeOverrides | undefined),
      createdAt: now,
      updatedAt: now,
    });
  });
  return { themes, skipped };
}

/**
 * Keep only well-formed definitions (used when settings are loaded, since
 * stored settings may have been edited by hand).
 */
export function sanitizeCustomThemeList(value: unknown): CustomThemeDefinition[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: CustomThemeDefinition[] = [];
  for (const item of value) {
    if (out.length >= MAX_CUSTOM_THEMES) break;
    if (typeof item !== 'object' || item === null) continue;
    const d = item as Partial<CustomThemeDefinition>;
    if (typeof d.id !== 'string' || !CUSTOM_THEME_ID_RE.test(d.id) || seen.has(d.id)) continue;
    if (typeof d.name !== 'string' || typeof d.baseThemeId !== 'string') continue;
    const name = d.name.trim().slice(0, 80);
    const baseThemeId = d.baseThemeId.trim();
    if (!name || !baseThemeId) continue;
    seen.add(d.id);
    out.push({
      id: d.id,
      name,
      baseThemeId,
      overrides: sanitizeOverrides(d.overrides),
      createdAt: typeof d.createdAt === 'string' ? d.createdAt : '',
      updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : '',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Grouping for the picker
// ---------------------------------------------------------------------------

export type ThemeGroup = 'dark' | 'light' | 'high-contrast';

export function themeGroupOf(theme: Theme): ThemeGroup {
  if (theme.id === 'high-contrast') return 'high-contrast';
  return theme.isDark ? 'dark' : 'light';
}

export function groupThemes(themes: Theme[]): Record<ThemeGroup, Theme[]> {
  const groups: Record<ThemeGroup, Theme[]> = { dark: [], light: [], 'high-contrast': [] };
  for (const t of themes) groups[themeGroupOf(t)].push(t);
  return groups;
}
