import React from 'react';
import clsx from 'clsx';
import { Check } from 'lucide-react';
import type { Theme } from '../../../types/theme';

interface ThemeSwatchProps {
  theme: Theme;
  active: boolean;
  onSelect: () => void;
  /** Extra controls under the name (custom theme actions) */
  actions?: React.ReactNode;
}

/**
 * A small preview of a theme: header strip, page, canvas with three tool
 * blocks and an accent wire. Built from the theme's own colors, so it shows
 * what the theme looks like without applying it.
 */
export const ThemeSwatch: React.FC<ThemeSwatchProps> = ({ theme, active, onSelect, actions }) => {
  const c = theme.colors;
  const p = c.palette;
  return (
    <div
      className={clsx(
        'rounded-md border overflow-hidden transition-colors',
        active
          ? 'border-theme-border-focus ring-1 ring-theme-border-focus'
          : 'border-theme-border-primary hover:border-theme-border-focus',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={active}
        aria-label={`${theme.name} theme`}
        title={theme.description}
        className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-theme-border-focus"
      >
        <div aria-hidden="true" style={{ background: c.surfaces.page }}>
          <div className="h-2" style={{ background: c.header.background }} />
          <div className="flex gap-1 p-1">
            <div className="w-3 rounded-sm" style={{ background: c.surfaces.panel }} />
            <div
              className="relative flex-1 h-8 rounded-sm"
              style={{ background: c.canvas.background }}
            >
              <span className="absolute left-1 top-1 h-2.5 w-2.5 rounded-sm border-2" style={{ borderColor: p.tools.connect[500] }} />
              <span className="absolute left-[38%] top-3.5 h-2.5 w-2.5 rounded-sm border-2" style={{ borderColor: p.tools.compute[500] }} />
              <span className="absolute right-1 top-1 h-2.5 w-2.5 rounded-sm border-2" style={{ borderColor: p.tools.combine[500] }} />
              <span className="absolute left-3.5 right-3.5 top-2 h-0.5 rounded" style={{ background: c.edges.selected.stroke }} />
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 px-1.5 py-1 bg-theme-surface-panel">
          <span className="flex-1 min-w-0 text-[11px] leading-tight truncate text-theme-text-primary">
            {theme.name}
          </span>
          {active && <Check className="w-3 h-3 shrink-0 text-theme-interactive-accent" aria-label="Active" />}
        </div>
      </button>
      {actions && <div className="flex items-center justify-end gap-0.5 px-1 pb-1 bg-theme-surface-panel">{actions}</div>}
    </div>
  );
};
