/**
 * Theme state management using Zustand
 *
 * The Hub ships nine themes (see themes/registry.ts): its own Sigilweaver
 * Signature, Dark and Light, plus Studio's most used palettes. A user can also
 * replace the active theme's accent with any color.
 *
 * The active theme is applied as a class on the document root and persisted to
 * localStorage. Colors are driven by CSS custom properties (see index.css) that
 * back the Tailwind surface/ink/line tokens, so switching the root class
 * reskins the whole app without per-element variants. A custom accent sets the
 * accent and brand variables inline on the root, which outranks the class.
 */

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { ACCENT_TOKENS, deriveAccentTokens, normalizeAccent } from "../themes/accent";
import { DEFAULT_THEME, THEMES, getTheme, isThemeId, themeClass, type ThemeId } from "../themes/registry";

export type Theme = ThemeId;

const ALL_THEME_CLASSES = THEMES.map((theme) => themeClass(theme.id));

/**
 * Apply a theme, and optionally a custom accent, to the document root.
 * Safe to call on the server (no-op when document is unavailable).
 */
export function applyTheme(themeId: Theme, accent: string | null = null): void {
  if (typeof document === "undefined") return;
  const theme = getTheme(themeId);
  const root = document.documentElement;
  root.classList.remove(...ALL_THEME_CLASSES);
  root.classList.add(themeClass(theme.id));
  root.dataset.theme = theme.id;
  // Hook for any Tailwind dark: variants that may be added later.
  root.classList.toggle("dark", theme.appearance === "dark");

  const custom = normalizeAccent(accent);
  if (custom) {
    const tokens = deriveAccentTokens(custom, theme);
    for (const name of ACCENT_TOKENS) root.style.setProperty(`--c-${name}`, tokens[name]);
    root.dataset.accent = custom;
  } else {
    for (const name of ACCENT_TOKENS) root.style.removeProperty(`--c-${name}`);
    delete root.dataset.accent;
  }
}

interface ThemeState {
  theme: Theme;
  /** Custom accent as #rrggbb, or null for the theme's own accent. */
  accent: string | null;
  setTheme: (theme: Theme) => void;
  setAccent: (accent: string | null) => void;
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      theme: DEFAULT_THEME,
      accent: null,
      setTheme: (theme) => {
        const next = isThemeId(theme) ? theme : DEFAULT_THEME;
        applyTheme(next, get().accent);
        set({ theme: next });
      },
      setAccent: (accent) => {
        const next = normalizeAccent(accent);
        applyTheme(get().theme, next);
        set({ accent: next });
      },
    }),
    {
      name: "sigilweaver-loom-hub-theme",
      storage: createJSONStorage(() => localStorage),
      // Older versions stored only { theme }; an unknown or missing value
      // falls back to the defaults rather than leaving the root unstyled.
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as Partial<ThemeState>;
        return {
          ...current,
          theme: isThemeId(stored.theme) ? stored.theme : DEFAULT_THEME,
          accent: normalizeAccent(stored.accent ?? null),
        };
      },
      partialize: (state) => ({ theme: state.theme, accent: state.accent }),
      onRehydrateStorage: () => (state) => {
        // Re-apply the persisted theme once rehydration completes.
        applyTheme(state?.theme ?? DEFAULT_THEME, state?.accent ?? null);
      },
    }
  )
);
