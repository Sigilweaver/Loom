import clsx from "clsx";
import type { ThemeDefinition } from "../../themes/registry";

interface ThemeSwatchProps {
  theme: ThemeDefinition;
  /** Accent to show instead of the theme's own (the custom accent). */
  accent?: string | null;
  className?: string;
}

/**
 * A miniature of a theme: its page, a card with two lines of text and an
 * accent button. Painted from the theme's own tokens so every swatch shows
 * its theme whatever theme is active. Decorative; callers label it.
 */
export function ThemeSwatch({ theme, accent, className }: ThemeSwatchProps) {
  const t = theme.tokens;
  return (
    <span
      aria-hidden="true"
      className={clsx("flex h-10 w-full overflow-hidden rounded-md border", className)}
      style={{ background: t.bg, borderColor: t["line-strong"] }}
    >
      <span
        className="m-1.5 flex flex-1 flex-col justify-center gap-1 rounded-sm px-1.5"
        style={{ background: t.raised }}
      >
        <span className="block h-1 w-3/4 rounded-full" style={{ background: t.ink }} />
        <span className="block h-1 w-1/2 rounded-full" style={{ background: t["ink-subtle"] }} />
      </span>
      <span className="my-1.5 mr-1.5 w-2.5 rounded-sm" style={{ background: accent ?? t["brand-600"] }} />
    </span>
  );
}
