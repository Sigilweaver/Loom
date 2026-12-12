import React, { useMemo, useState } from 'react';
import { Copy, Download, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useSettingsStore } from '@state/settingsStore';
import { useUIStore } from '@state/uiStore';
import { confirmAction } from '@state/confirmStore';
import { Button, IconButton } from '@components/ui/Button';
import {
  availableThemes,
  buildCustomTheme,
  createCustomThemeDefinition,
  duplicateCustomThemeDefinition,
  exportCustomThemes,
  getThemeById,
  groupThemes,
  importCustomThemes,
  isBuiltInThemeId,
  type ThemeGroup,
} from '../../../themes';
import type { CustomThemeDefinition } from '../../../types/theme';
import { ThemeSwatch } from './ThemeSwatch';
import { CustomThemeEditor } from './CustomThemeEditor';
import { openThemeFile, saveThemeFile, themeFileName } from './themeFiles';

const GROUP_LABELS: Record<ThemeGroup, string> = {
  dark: 'Dark',
  light: 'Light',
  'high-contrast': 'High contrast',
};
const GROUP_ORDER: ThemeGroup[] = ['dark', 'light', 'high-contrast'];

/**
 * Theme picker: swatch grid grouped by Dark, Light and High contrast, plus the
 * user's custom themes with create, edit, duplicate, delete, import and export.
 */
export const ThemePicker: React.FC = () => {
  const themeId = useSettingsStore((s) => s.theme.id);
  const customThemes = useSettingsStore((s) => s.customThemes);
  const updateTheme = useSettingsStore((s) => s.updateTheme);
  const saveCustomTheme = useSettingsStore((s) => s.saveCustomTheme);
  const deleteCustomTheme = useSettingsStore((s) => s.deleteCustomTheme);
  const addCustomThemes = useSettingsStore((s) => s.addCustomThemes);
  const showNotification = useUIStore((s) => s.showNotification);
  const [editing, setEditing] = useState<CustomThemeDefinition | null>(null);

  const groups = useMemo(() => groupThemes(availableThemes), []);
  const builtCustom = useMemo(
    () => customThemes.map((def) => ({ def, theme: buildCustomTheme(def, getThemeById(def.baseThemeId)) })),
    [customThemes],
  );

  const startNewTheme = () => {
    const active = customThemes.find((t) => t.id === themeId);
    const base = getThemeById(active ? active.baseThemeId : themeId);
    setEditing(createCustomThemeDefinition(base, undefined, active?.overrides));
  };

  const handleSave = async (def: CustomThemeDefinition) => {
    await saveCustomTheme(def);
    await updateTheme(def.id);
    setEditing(null);
    showNotification(`Saved theme "${def.name}"`, 'success');
  };

  const handleDuplicate = async (def: CustomThemeDefinition) => {
    const copy = duplicateCustomThemeDefinition(def, customThemes.map((t) => t.name));
    await saveCustomTheme(copy);
    showNotification(`Duplicated as "${copy.name}"`, 'success');
  };

  const handleDelete = async (def: CustomThemeDefinition) => {
    const ok = await confirmAction({
      title: `Delete "${def.name}"?`,
      message: themeId === def.id
        ? 'This theme is in use. Studio will switch to the theme it was based on.'
        : 'The theme is removed from this device. Export it first to keep a copy.',
      confirmLabel: 'Delete theme',
      destructive: true,
    });
    if (ok) await deleteCustomTheme(def.id);
  };

  const handleExport = async (defs: CustomThemeDefinition[], name: string) => {
    try {
      const saved = await saveThemeFile(themeFileName(name), exportCustomThemes(defs));
      if (saved) showNotification(defs.length === 1 ? `Exported "${name}"` : `Exported ${defs.length} themes`, 'success');
    } catch (error) {
      console.warn('[ThemePicker] Could not export theme file:', error);
      showNotification('Could not export the theme file', 'error');
    }
  };

  const handleImport = async () => {
    try {
      const text = await openThemeFile();
      if (!text) return;
      const { themes, skipped } = importCustomThemes(text, isBuiltInThemeId);
      await addCustomThemes(themes);
      if (themes.length === 0) {
        showNotification(skipped[0] ?? 'No themes found in the file', 'error');
      } else {
        const note = skipped.length > 0 ? ` (${skipped.length} skipped)` : '';
        showNotification(`Imported ${themes.length} theme${themes.length === 1 ? '' : 's'}${note}`, 'success');
      }
    } catch (error) {
      showNotification(error instanceof Error ? error.message : 'Could not import the theme file', 'error');
    }
  };

  return (
    <div className="space-y-3">
      {GROUP_ORDER.map((group) => (
        groups[group].length > 0 && (
          <section key={group} aria-labelledby={`theme-group-${group}`}>
            <h5 id={`theme-group-${group}`} className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-theme-text-tertiary">
              {GROUP_LABELS[group]}
            </h5>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {groups[group].map((t) => (
                <ThemeSwatch key={t.id} theme={t} active={themeId === t.id} onSelect={() => updateTheme(t.id)} />
              ))}
            </div>
          </section>
        )
      ))}

      <section aria-labelledby="theme-group-custom">
        <div className="flex items-center gap-1 mb-1.5">
          <h5 id="theme-group-custom" className="flex-1 text-[11px] font-medium uppercase tracking-wide text-theme-text-tertiary">
            Custom
          </h5>
          <IconButton label="Import themes from a file" onClick={handleImport}>
            <Upload className="w-3.5 h-3.5" />
          </IconButton>
          <IconButton
            label="Export all custom themes"
            onClick={() => handleExport(customThemes, 'custom-themes')}
            disabled={customThemes.length === 0}
          >
            <Download className="w-3.5 h-3.5" />
          </IconButton>
        </div>
        {builtCustom.length > 0 ? (
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {builtCustom.map(({ def, theme }) => (
              <ThemeSwatch
                key={def.id}
                theme={theme}
                active={themeId === def.id}
                onSelect={() => updateTheme(def.id)}
                actions={(
                  <>
                    <IconButton label={`Edit ${def.name}`} onClick={() => setEditing(def)}>
                      <Pencil className="w-3 h-3" />
                    </IconButton>
                    <IconButton label={`Duplicate ${def.name}`} onClick={() => handleDuplicate(def)}>
                      <Copy className="w-3 h-3" />
                    </IconButton>
                    <IconButton label={`Export ${def.name}`} onClick={() => handleExport([def], def.name)}>
                      <Download className="w-3 h-3" />
                    </IconButton>
                    <IconButton label={`Delete ${def.name}`} variant="danger" onClick={() => handleDelete(def)}>
                      <Trash2 className="w-3 h-3" />
                    </IconButton>
                  </>
                )}
              />
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-theme-text-tertiary">
            Make your own theme from the current one: pick an accent, surface, canvas and tool colors.
          </p>
        )}
        <Button size="sm" variant="secondary" className="w-full mt-2" onClick={startNewTheme}>
          <Plus className="w-3.5 h-3.5" />
          New custom theme
        </Button>
      </section>

      <CustomThemeEditor
        definition={editing}
        onCancel={() => setEditing(null)}
        onSave={handleSave}
      />
    </div>
  );
};
