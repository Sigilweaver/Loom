/**
 * Appearance settings: pick a theme from swatches and, optionally, replace
 * its accent with a preset or any custom color. Changes apply immediately so
 * the whole Hub previews them; the contrast notes show how the accent reads.
 */

import { useId, useState } from "react";
import clsx from "clsx";
import { Check, Palette, RotateCcw } from "lucide-react";
import { useThemeStore } from "@state/themeStore";
import { ACCENT_PRESETS, deriveAccentTokens, normalizeAccent } from "../../themes/accent";
import { AA_TEXT, contrastRatio } from "../../themes/contrast";
import { THEMES, getTheme, type ThemeDefinition } from "../../themes/registry";
import { Badge, Button, Input, Modal } from "@components/ui";
import { ThemeSwatch } from "./ThemeSwatch";

const GROUPS: { appearance: ThemeDefinition["appearance"]; label: string }[] = [
  { appearance: "dark", label: "Dark" },
  { appearance: "light", label: "Light" },
];

function ThemeOption({ theme, selected, name, onSelect }: { theme: ThemeDefinition; selected: boolean; name: string; onSelect: () => void }) {
  return (
    <label
      className={clsx(
        "group relative flex cursor-pointer flex-col gap-1.5 rounded-lg border p-2 transition-colors focus-within:ring-2 focus-within:ring-brand-500/60",
        selected ? "border-brand-500 bg-accent-soft" : "border-line hover:border-line-strong hover:bg-surface-hover"
      )}
    >
      <input type="radio" name={name} value={theme.id} checked={selected} onChange={onSelect} className="sr-only" />
      <ThemeSwatch theme={theme} />
      <span className="flex items-center gap-1 text-xs font-medium text-ink">
        <span className="min-w-0 flex-1 truncate">{theme.label}</span>
        {selected && <Check className="h-3.5 w-3.5 shrink-0 text-accent-ink" aria-hidden="true" />}
      </span>
    </label>
  );
}

function ratioLabel(ratio: number): string {
  return `${ratio.toFixed(1)}:1`;
}

export function AppearanceDialog({ onClose }: { onClose: () => void }) {
  const { theme: themeId, accent, setTheme, setAccent } = useThemeStore();
  const theme = getTheme(themeId);
  const groupName = useId();
  const accentName = useId();
  const hexId = useId();
  const [hex, setHex] = useState(accent ?? theme.tokens["brand-600"]);

  const effective = accent ? { ...theme.tokens, ...deriveAccentTokens(accent, theme) } : theme.tokens;
  const buttonRatio = contrastRatio(effective["on-brand"], effective["brand-600"]);
  const linkRatio = contrastRatio(effective["accent-ink"], effective.raised);
  const adjusted = accent !== null && effective["brand-600"] !== accent;

  const applyHex = (value: string) => {
    setHex(value);
    const normalized = normalizeAccent(value);
    if (normalized) setAccent(normalized);
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Appearance"
      description="Choose a theme and, if you like, your own accent color. This is saved in this browser."
      icon={<Palette className="h-5 w-5" />}
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="space-y-6">
        {GROUPS.map((group) => (
          <fieldset key={group.appearance}>
            <legend className="mb-2 text-sm font-medium text-ink-muted">{group.label} themes</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {THEMES.filter((t) => t.appearance === group.appearance).map((t) => (
                <ThemeOption
                  key={t.id}
                  theme={t}
                  name={groupName}
                  selected={t.id === theme.id}
                  onSelect={() => setTheme(t.id)}
                />
              ))}
            </div>
          </fieldset>
        ))}

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink-muted">Accent color</legend>
          <div className="flex flex-wrap items-center gap-2">
            <label
              className={clsx(
                "inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium focus-within:ring-2 focus-within:ring-brand-500/60",
                accent === null ? "border-brand-500 bg-accent-soft text-accent-ink" : "border-line text-ink-muted hover:bg-surface-hover"
              )}
            >
              <input
                type="radio"
                name={accentName}
                checked={accent === null}
                onChange={() => {
                  setAccent(null);
                  setHex(theme.tokens["brand-600"]);
                }}
                className="sr-only"
              />
              <span className="h-3 w-3 rounded-full" style={{ background: theme.tokens["brand-600"] }} aria-hidden="true" />
              Theme default
            </label>
            {ACCENT_PRESETS.map((preset) => (
              <label
                key={preset.value}
                title={preset.label}
                className={clsx(
                  "flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-2 focus-within:ring-2 focus-within:ring-brand-500/60",
                  accent === preset.value ? "border-ink" : "border-transparent"
                )}
                style={{ background: preset.value }}
              >
                <input
                  type="radio"
                  name={accentName}
                  checked={accent === preset.value}
                  onChange={() => applyHex(preset.value)}
                  className="sr-only"
                  aria-label={preset.label}
                />
                {accent === preset.value && <Check className="h-4 w-4 text-white mix-blend-difference" aria-hidden="true" />}
              </label>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label htmlFor={hexId} className="text-sm text-ink-muted">
              Custom
            </label>
            <input
              type="color"
              aria-label="Pick a custom accent color"
              value={normalizeAccent(hex) ?? "#8b5cf6"}
              onChange={(e) => applyHex(e.target.value)}
              className="h-9 w-12 cursor-pointer rounded-lg border border-line-strong bg-field p-1"
            />
            <Input
              id={hexId}
              value={hex}
              onChange={(e) => applyHex(e.target.value)}
              invalid={hex.trim() !== "" && normalizeAccent(hex) === null}
              placeholder="#8b5cf6"
              spellCheck={false}
              className="w-32 font-mono"
            />
            {accent !== null && (
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw className="h-4 w-4" />}
                onClick={() => {
                  setAccent(null);
                  setHex(theme.tokens["brand-600"]);
                }}
              >
                Reset
              </Button>
            )}
          </div>
        </fieldset>

        <section aria-label="Preview" className="rounded-xl border border-line bg-surface-sunken p-4">
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" tabIndex={-1}>
              Primary action
            </Button>
            <Badge tone="accent">Accent badge</Badge>
            <Badge tone="success">Completed</Badge>
            <Badge tone="danger">Failed</Badge>
          </div>
          <dl className="mt-3 grid grid-cols-1 gap-1 text-xs text-ink-subtle sm:grid-cols-2">
            <div>
              <dt className="inline">Button text contrast: </dt>
              <dd className="inline font-medium text-ink">
                {ratioLabel(buttonRatio)} {buttonRatio >= AA_TEXT ? "(meets AA)" : "(below AA)"}
              </dd>
            </div>
            <div>
              <dt className="inline">Accent text contrast: </dt>
              <dd className="inline font-medium text-ink">
                {ratioLabel(linkRatio)} {linkRatio >= AA_TEXT ? "(meets AA)" : "(below AA)"}
              </dd>
            </div>
          </dl>
          {adjusted && (
            <p className="mt-2 text-xs text-ink-subtle">
              The button shade was adjusted slightly so its text stays readable.
            </p>
          )}
        </section>
      </div>
    </Modal>
  );
}
