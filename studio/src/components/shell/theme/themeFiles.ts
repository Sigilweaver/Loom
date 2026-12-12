/**
 * Save and open custom theme JSON files: native dialogs in the desktop app,
 * a download and a file input in the browser.
 */
import { platform, hasNativeDialogs } from '@platform';

const THEME_FILTERS = [{ name: 'Loom theme', extensions: ['json'] }];

export async function saveThemeFile(fileName: string, json: string): Promise<boolean> {
  if (hasNativeDialogs()) {
    const filePath = await platform.files.showSaveDialog({
      defaultPath: fileName,
      filters: THEME_FILTERS,
    });
    if (!filePath) return false;
    await platform.files.writeFile(filePath, json);
    return true;
  }
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return true;
}

export async function openThemeFile(): Promise<string | null> {
  if (hasNativeDialogs()) {
    const filePath = await platform.files.showOpenDialog({
      filters: THEME_FILTERS,
      properties: ['openFile'],
    });
    if (!filePath) return null;
    return platform.files.readFile(filePath);
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => reject(new Error('Could not read the theme file'));
      reader.readAsText(file);
    };
    input.click();
  });
}

/** File-system-safe file name for a theme. */
export function themeFileName(name: string): string {
  const safe = name.trim().replace(/[^a-z0-9-_ ]/gi, '').replace(/\s+/g, '-').toLowerCase();
  return `${safe || 'theme'}.loom-theme.json`;
}
