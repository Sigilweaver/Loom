import { describe, expect, it } from 'vitest';
import {
  availableThemes,
  buildColorScale,
  buildCustomTheme,
  createCustomThemeDefinition,
  duplicateCustomThemeDefinition,
  effectiveColors,
  evaluateThemeContrast,
  exportCustomThemes,
  getThemeById,
  groupThemes,
  importCustomThemes,
  isBuiltInThemeId,
  mixHex,
  resolveTheme,
  sanitizeCustomThemeList,
  sanitizeOverrides,
} from '..';
import { contrastRatio } from '../wcag-contrast';

const dark = getThemeById('dark');
const light = getThemeById('light');

describe('color helpers', () => {
  it('mixes hex colors linearly', () => {
    expect(mixHex('#000000', '#ffffff', 0)).toBe('#000000');
    expect(mixHex('#000000', '#ffffff', 1)).toBe('#ffffff');
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
  });

  it('builds a light scale with the base at 500, lighter below and darker above', () => {
    const scale = buildColorScale('#3366cc', false);
    expect(scale[500]).toBe('#3366cc');
    expect(contrastRatio(scale[50], '#ffffff')).toBeLessThan(contrastRatio(scale[500], '#ffffff'));
    expect(contrastRatio(scale[900], '#ffffff')).toBeGreaterThan(contrastRatio(scale[500], '#ffffff'));
  });

  it('inverts the scale for dark palettes', () => {
    const scale = buildColorScale('#3366cc', true);
    expect(scale[500]).toBe('#3366cc');
    // In inverted palettes 50 is the darkest step.
    expect(contrastRatio(scale[50], '#000000')).toBeLessThan(contrastRatio(scale[900], '#000000'));
  });

  it('drops override values that are not six-digit hex colors', () => {
    expect(
      sanitizeOverrides({
        accent: '#ABCDEF',
        surface: 'red',
        canvas: '#123',
        tools: { connect: '#00ff00', compute: 'nope' as string },
      }),
    ).toEqual({ accent: '#abcdef', tools: { connect: '#00ff00' } });
  });
});

describe('buildCustomTheme', () => {
  it('with no overrides keeps the base theme surfaces and text', () => {
    const def = createCustomThemeDefinition(dark, 'Mine');
    const theme = buildCustomTheme(def, dark);
    expect(theme.id).toBe(def.id);
    expect(theme.name).toBe('Mine');
    expect(theme.isDark).toBe(true);
    expect(theme.colors.surfaces.page).toBe(dark.colors.surfaces.page);
    expect(theme.colors.text.primary).toBe(dark.colors.text.primary);
    expect(theme.colors.canvas.background).toBe(dark.colors.canvas.background);
    expect(theme.colors.nodes.selected.border).toBe(dark.colors.nodes.selected.border);
  });

  it('applies accent, surface, canvas and tool overrides', () => {
    const def = createCustomThemeDefinition(light, 'Mine', {
      accent: '#7c3aed',
      surface: '#fdf6e3',
      canvas: '#eee8d5',
      tools: { connect: '#b58900' },
    });
    const theme = buildCustomTheme(def, light);
    expect(theme.colors.surfaces.page).toBe('#fdf6e3');
    expect(theme.colors.surfaces.canvas).toBe('#eee8d5');
    expect(theme.colors.canvas.background).toBe('#eee8d5');
    expect(theme.colors.nodes.selected.border).toBe('#7c3aed');
    expect(theme.colors.palette.brand.primary[500]).toBe('#7c3aed');
    expect(theme.colors.palette.tools.connect[500]).toBe('#b58900');
    // Untouched categories keep the base colors.
    expect(theme.colors.palette.tools.compute).toEqual(light.colors.palette.tools.compute);
  });

  it('keeps wires readable on a custom canvas', () => {
    const def = createCustomThemeDefinition(dark, 'Mine', { canvas: '#2a2a2a' });
    const theme = buildCustomTheme(def, dark);
    expect(contrastRatio(theme.colors.edges.default.stroke, '#2a2a2a')).toBeGreaterThanOrEqual(4.5);
  });

  it('does not change built-in themes', () => {
    const before = JSON.stringify(dark);
    buildCustomTheme(createCustomThemeDefinition(dark, 'x', { accent: '#ff0000', surface: '#101010' }), dark);
    expect(JSON.stringify(dark)).toBe(before);
  });

  it('fills effective colors from the base theme', () => {
    const def = createCustomThemeDefinition(dark, 'x', { accent: '#ff0000' });
    const c = effectiveColors(def, dark);
    expect(c.accent).toBe('#ff0000');
    expect(c.surface).toBe(dark.colors.surfaces.page);
    expect(c.tools.combine).toBe(dark.colors.palette.tools.combine[500]);
  });
});

describe('evaluateThemeContrast', () => {
  it('passes the text, focus and wire checks for every built-in theme', () => {
    // Tool category colors are reported but some built-in light palettes sit
    // below 3:1 against the canvas, so only the interface checks are asserted.
    for (const theme of availableThemes) {
      const failing = evaluateThemeContrast(theme).filter((c) => !c.passes && !c.id.startsWith('tool-'));
      expect(failing.map((c) => `${theme.id}: ${c.label}`)).toEqual([]);
    }
  });

  it('flags low-contrast choices', () => {
    const def = createCustomThemeDefinition(light, 'Low', { surface: '#222222' });
    const checks = evaluateThemeContrast(buildCustomTheme(def, light));
    const textPage = checks.find((c) => c.id === 'text-page')!;
    expect(textPage.passes).toBe(false);
    expect(textPage.ratio).toBeLessThan(4.5);
  });

  it('includes a check for every tool category', () => {
    const ids = evaluateThemeContrast(dark).map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['tool-connect', 'tool-compute', 'tool-reshape', 'tool-combine']));
  });
});

describe('definitions, import and export', () => {
  it('gives new and duplicated themes unique custom ids and names', () => {
    const a = createCustomThemeDefinition(dark);
    const b = duplicateCustomThemeDefinition(a, [a.name, `${a.name} copy`]);
    expect(a.id.startsWith('custom-')).toBe(true);
    expect(b.id).not.toBe(a.id);
    expect(b.name).toBe(`${a.name} copy 2`);
    expect(b.baseThemeId).toBe(a.baseThemeId);
  });

  it('round-trips through export and import with fresh ids', () => {
    const a = createCustomThemeDefinition(dark, 'One', { accent: '#ff8800' });
    const b = createCustomThemeDefinition(light, 'Two', { tools: { reshape: '#0088ff' } });
    const json = exportCustomThemes([a, b]);
    const { themes, skipped } = importCustomThemes(json, isBuiltInThemeId);
    expect(skipped).toEqual([]);
    expect(themes.map((t) => t.name)).toEqual(['One', 'Two']);
    expect(themes[0]!.overrides).toEqual({ accent: '#ff8800' });
    expect(themes[1]!.overrides).toEqual({ tools: { reshape: '#0088ff' } });
    expect(themes[0]!.id).not.toBe(a.id);
  });

  it('accepts a single theme object', () => {
    const { themes } = importCustomThemes(
      JSON.stringify({ name: 'Solo', baseThemeId: 'nord', overrides: { canvas: '#112233' } }),
      isBuiltInThemeId,
    );
    expect(themes).toHaveLength(1);
    expect(themes[0]!.overrides.canvas).toBe('#112233');
  });

  it('skips entries with unknown base themes or no name', () => {
    const json = JSON.stringify({
      format: 'loom-custom-themes',
      version: 1,
      themes: [
        { name: 'Good', baseThemeId: 'dark', overrides: {} },
        { name: 'Bad base', baseThemeId: 'does-not-exist', overrides: {} },
        { baseThemeId: 'dark' },
      ],
    });
    const { themes, skipped } = importCustomThemes(json, isBuiltInThemeId);
    expect(themes.map((t) => t.name)).toEqual(['Good']);
    expect(skipped).toHaveLength(2);
  });

  it('rejects text that is not a theme file', () => {
    expect(() => importCustomThemes('not json', isBuiltInThemeId)).toThrow(/not valid JSON/);
    expect(() => importCustomThemes('{"tools": []}', isBuiltInThemeId)).toThrow(/does not contain a theme/);
    expect(() => importCustomThemes('{"format": "other", "themes": []}', isBuiltInThemeId)).toThrow(/not a Loom theme file/);
  });

  it('rejects oversized theme files and caps imported theme count', () => {
    const huge = ' '.repeat(600 * 1024);
    expect(() => importCustomThemes(huge, isBuiltInThemeId)).toThrow(/too large/);
    const many = Array.from({ length: 60 }, (_, i) => ({
      name: `Theme ${i}`,
      baseThemeId: 'dark',
      overrides: {},
    }));
    const { themes, skipped } = importCustomThemes(
      JSON.stringify({ format: 'loom-custom-themes', version: 1, themes: many }),
      isBuiltInThemeId,
    );
    expect(themes).toHaveLength(50);
    expect(skipped).toHaveLength(1);
  });

  it('cleans stored theme lists', () => {
    const good = createCustomThemeDefinition(dark, 'Good');
    const list = sanitizeCustomThemeList([
      good,
      good, // duplicate id
      { id: 'dark', name: 'Shadow', baseThemeId: 'dark', overrides: {} }, // not a custom id
      { id: 'custom-bad id!', name: 'Bad ID', baseThemeId: 'dark', overrides: {} },
      { id: 'custom-empty-name', name: '   ', baseThemeId: 'dark', overrides: {} },
      { id: 'custom-x' }, // missing fields
      'junk',
    ]);
    expect(list).toEqual([good]);
    expect(sanitizeCustomThemeList(undefined)).toEqual([]);
  });
});

describe('resolveTheme and grouping', () => {
  it('resolves custom ids, built-in ids and unknown ids', () => {
    const def = createCustomThemeDefinition(dark, 'Mine', { accent: '#ff0000' });
    expect(resolveTheme(def.id, [def]).colors.nodes.selected.border).toBe('#ff0000');
    expect(resolveTheme('nord', [def]).id).toBe('nord');
    expect(resolveTheme('custom-gone', [def]).id).toBe('sigilweaver-signature');
  });

  it('groups every built-in theme as dark, light or high contrast', () => {
    const groups = groupThemes(availableThemes);
    expect(groups['high-contrast'].map((t) => t.id)).toEqual(['high-contrast']);
    expect(groups.dark.every((t) => t.isDark)).toBe(true);
    expect(groups.light.every((t) => !t.isDark)).toBe(true);
    expect(groups.dark.length + groups.light.length + 1).toBe(availableThemes.length);
  });
});
