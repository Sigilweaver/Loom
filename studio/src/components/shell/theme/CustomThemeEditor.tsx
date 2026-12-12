import React, { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { CheckCircle2, AlertTriangle, RotateCcw } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@components/ui/Dialog';
import { Button, IconButton } from '@components/ui/Button';
import {
  availableThemes,
  buildCustomTheme,
  effectiveColors,
  evaluateThemeContrast,
  getThemeById,
  isHexColor,
  CUSTOM_THEME_TOOL_CATEGORIES,
} from '../../../themes';
import type {
  CustomThemeDefinition,
  CustomThemeOverrides,
  CustomThemeToolCategory,
  Theme,
} from '../../../types/theme';

interface CustomThemeEditorProps {
  /** The theme being edited, or null when the editor is closed */
  definition: CustomThemeDefinition | null;
  onCancel: () => void;
  onSave: (definition: CustomThemeDefinition) => void;
}

const CATEGORY_LABELS: Record<CustomThemeToolCategory, string> = {
  connect: 'Connect',
  compute: 'Compute',
  reshape: 'Reshape',
  combine: 'Combine',
};

interface ColorFieldProps {
  id: string;
  label: string;
  value: string;
  overridden: boolean;
  onChange: (hex: string) => void;
  onReset: () => void;
}

/** A color picker with a hex text field and a reset-to-base button. */
const ColorField: React.FC<ColorFieldProps> = ({ id, label, value, overridden, onChange, onReset }) => {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const valid = isHexColor(text);
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={`${id}-text`} className="w-24 text-xs shrink-0 text-theme-text-secondary">
        {label}
      </label>
      <input
        type="color"
        aria-label={`${label} color picker`}
        value={isHexColor(value) ? value : '#000000'}
        onChange={(e) => onChange(e.target.value)}
        className="w-8 h-7 p-0.5 rounded border border-theme-border-primary bg-theme-bg-input cursor-pointer"
      />
      <input
        id={`${id}-text`}
        type="text"
        value={text}
        spellCheck={false}
        maxLength={7}
        aria-invalid={!valid}
        onChange={(e) => {
          const next = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
          setText(next);
          if (isHexColor(next)) onChange(next.toLowerCase());
        }}
        onBlur={() => setText(value)}
        className={clsx(
          'w-20 h-7 px-2 text-xs font-mono rounded border bg-theme-bg-input text-theme-text-primary',
          'focus:outline-none focus:border-theme-border-focus',
          valid ? 'border-theme-border-primary' : 'border-theme-status-error-border',
        )}
      />
      <IconButton
        label={`Reset ${label.toLowerCase()} to the base theme`}
        onClick={onReset}
        disabled={!overridden}
        className={overridden ? '' : 'invisible'}
      >
        <RotateCcw className="w-3.5 h-3.5" />
      </IconButton>
    </div>
  );
};

/** A small mock of the Studio canvas painted with the draft theme. */
const ThemePreview: React.FC<{ theme: Theme }> = ({ theme }) => {
  const c = theme.colors;
  const p = c.palette;
  const node = (left: string, top: string, color: string, selected = false) => (
    <div
      className="absolute w-9 h-9 rounded"
      style={{
        left,
        top,
        background: c.nodes.default.background,
        border: `2px solid ${selected ? c.nodes.selected.border : color}`,
        boxShadow: selected ? `0 0 0 2px ${c.edges.animated.stroke}` : undefined,
      }}
    />
  );
  return (
    <div
      aria-hidden="true"
      className="overflow-hidden border rounded-md border-theme-border-primary"
      style={{ background: c.surfaces.page }}
    >
      <div className="flex items-center gap-2 px-2 h-7" style={{ background: c.header.background }}>
        <span className="text-[11px] font-semibold" style={{ color: c.header.title.text }}>Loom</span>
        <span className="flex-1" />
        <span
          className="px-2 rounded text-[10px] leading-5"
          style={{
            background: c.header.buttons.run.default.background,
            color: c.header.buttons.run.default.text,
          }}
        >
          Run
        </span>
      </div>
      <div className="flex h-32">
        <div className="w-24 p-2 space-y-1.5" style={{ background: c.surfaces.panel }}>
          <div className="text-[10px] font-medium" style={{ color: c.text.primary }}>Tools</div>
          {CUSTOM_THEME_TOOL_CATEGORIES.map((cat) => (
            <div key={cat} className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm" style={{ background: p.tools[cat][500] }} />
              <span className="text-[10px]" style={{ color: c.text.secondary }}>{CATEGORY_LABELS[cat]}</span>
            </div>
          ))}
          <div
            className="mt-1 text-[10px] text-center rounded leading-5"
            style={{
              background: c.forms.button.primary.default.background,
              color: c.forms.button.primary.default.text,
            }}
          >
            Save
          </div>
        </div>
        <div className="relative flex-1" style={{ background: c.canvas.background }}>
          <svg className="absolute inset-0 w-full h-full" preserveAspectRatio="none">
            <path d="M 52 34 C 80 34, 80 76, 108 76" stroke={c.edges.default.stroke} strokeWidth="2" fill="none" />
            <path d="M 144 76 C 170 76, 170 40, 196 40" stroke={c.edges.selected.stroke} strokeWidth="2" fill="none" />
          </svg>
          {node('16px', '16px', p.tools.connect[500])}
          {node('108px', '58px', p.tools.compute[500])}
          {node('196px', '22px', p.tools.reshape[500], true)}
          {node('196px', '84px', p.tools.combine[500])}
        </div>
      </div>
    </div>
  );
};

/**
 * Dialog for editing a custom theme: base theme, accent, surface, canvas and
 * node category colors, with a live preview and WCAG AA contrast checks.
 */
export const CustomThemeEditor: React.FC<CustomThemeEditorProps> = ({ definition, onCancel, onSave }) => {
  const [draft, setDraft] = useState<CustomThemeDefinition | null>(definition);
  useEffect(() => setDraft(definition), [definition]);

  const base = useMemo(() => (draft ? getThemeById(draft.baseThemeId) : null), [draft]);
  const theme = useMemo(() => (draft && base ? buildCustomTheme(draft, base) : null), [draft, base]);
  const checks = useMemo(() => (theme ? evaluateThemeContrast(theme) : []), [theme]);
  const failing = checks.filter((c) => !c.passes).length;

  if (!draft || !base || !theme) {
    return null;
  }

  const colors = effectiveColors(draft, base);
  const o = draft.overrides;

  const setOverrides = (next: CustomThemeOverrides) => setDraft({ ...draft, overrides: next });
  const setTop = (key: 'accent' | 'surface' | 'canvas', value: string | undefined) => {
    const next = { ...o };
    if (value === undefined) delete next[key];
    else next[key] = value;
    setOverrides(next);
  };
  const setTool = (cat: CustomThemeToolCategory, value: string | undefined) => {
    const tools = { ...(o.tools ?? {}) };
    if (value === undefined) delete tools[cat];
    else tools[cat] = value;
    const next = { ...o };
    if (Object.keys(tools).length > 0) next.tools = tools;
    else delete next.tools;
    setOverrides(next);
  };

  const nameValid = draft.name.trim().length > 0;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent className="!max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit custom theme</DialogTitle>
          <DialogDescription>
            Change the colors you want; everything else follows the base theme.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 px-6 py-4 overflow-y-auto md:grid-cols-2">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <label htmlFor="custom-theme-name" className="w-24 text-xs shrink-0 text-theme-text-secondary">Name</label>
              <input
                id="custom-theme-name"
                type="text"
                value={draft.name}
                maxLength={80}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="flex-1 h-7 px-2 text-xs rounded border border-theme-border-primary bg-theme-bg-input text-theme-text-primary focus:outline-none focus:border-theme-border-focus"
              />
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="custom-theme-base" className="w-24 text-xs shrink-0 text-theme-text-secondary">Based on</label>
              <select
                id="custom-theme-base"
                value={draft.baseThemeId}
                onChange={(e) => setDraft({ ...draft, baseThemeId: e.target.value })}
                className="flex-1 h-7 px-1 text-xs rounded border border-theme-border-primary bg-theme-bg-input text-theme-text-primary focus:outline-none focus:border-theme-border-focus"
              >
                {availableThemes.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>

            <fieldset className="pt-2 space-y-2 border-t border-theme-border-divider">
              <legend className="mb-1 text-xs font-medium text-theme-text-primary">Interface</legend>
              <ColorField id="ct-accent" label="Accent" value={colors.accent} overridden={!!o.accent}
                onChange={(v) => setTop('accent', v)} onReset={() => setTop('accent', undefined)} />
              <ColorField id="ct-surface" label="Surface" value={colors.surface} overridden={!!o.surface}
                onChange={(v) => setTop('surface', v)} onReset={() => setTop('surface', undefined)} />
              <ColorField id="ct-canvas" label="Canvas" value={colors.canvas} overridden={!!o.canvas}
                onChange={(v) => setTop('canvas', v)} onReset={() => setTop('canvas', undefined)} />
            </fieldset>

            <fieldset className="pt-2 space-y-2 border-t border-theme-border-divider">
              <legend className="mb-1 text-xs font-medium text-theme-text-primary">Tool categories</legend>
              {CUSTOM_THEME_TOOL_CATEGORIES.map((cat) => (
                <ColorField key={cat} id={`ct-tool-${cat}`} label={CATEGORY_LABELS[cat]}
                  value={colors.tools[cat]} overridden={!!o.tools?.[cat]}
                  onChange={(v) => setTool(cat, v)} onReset={() => setTool(cat, undefined)} />
              ))}
            </fieldset>
          </div>

          <div className="space-y-3">
            <ThemePreview theme={theme} />
            <div>
              <div className="flex items-center justify-between mb-1">
                <h4 className="text-xs font-medium text-theme-text-primary">Contrast (WCAG AA)</h4>
                <span
                  role="status"
                  className={clsx(
                    'text-[11px]',
                    failing === 0 ? 'text-theme-status-success-text' : 'text-theme-status-warning-text',
                  )}
                >
                  {failing === 0 ? 'All checks pass' : `${failing} of ${checks.length} below AA`}
                </span>
              </div>
              <ul className="space-y-0.5" aria-label="Contrast checks">
                {checks.map((check) => (
                  <li key={check.id} className="flex items-center gap-1.5 text-[11px]">
                    {check.passes ? (
                      <CheckCircle2 className="w-3 h-3 shrink-0 text-theme-status-success-text" aria-label="Passes" />
                    ) : (
                      <AlertTriangle className="w-3 h-3 shrink-0 text-theme-status-warning-text" aria-label="Below AA" />
                    )}
                    <span className="flex-1 truncate text-theme-text-secondary">{check.label}</span>
                    <span className="font-mono text-theme-text-tertiary">
                      {check.ratio.toFixed(2)}:1
                      <span className="opacity-70"> / {check.required}:1</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => setOverrides({})} disabled={Object.keys(o).length === 0}>
            Reset all colors
          </Button>
          <span className="flex-1" />
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!nameValid}
            onClick={() => onSave({ ...draft, name: draft.name.trim() })}
          >
            Save and apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
