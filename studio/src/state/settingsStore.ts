/**
 * Settings Store
 * 
 * Manages application settings with persistence via platform adapter.
 * Uses the Tauri store plugin in desktop mode, localStorage in browser mode.
 */

import { create } from 'zustand';
import { platform, capabilitiesReady, type HubTokenEntry } from '@platform';
import { createLogger } from '../utils/logger';
import { clearHubClient, normalizeHubUrl } from '../api/hub';
import { useUIStore } from './uiStore';
import type { AppSettings } from '../types/settings';
import { DEFAULT_SETTINGS, initialExecutionMode } from '../types/settings';
import type { CustomThemeDefinition } from '../types/theme';
import { MAX_CUSTOM_THEMES, sanitizeCustomThemeList } from '../themes/customTheme';
import { isBuiltInThemeId } from '../themes';

interface SettingsState extends AppSettings {
  loaded: boolean;
  /**
   * Whether this shell has a bundled Server (Full desktop build), as the
   * shell reported it; null until it has. Not saved.
   */
  bundledServer: boolean | null;
  /**
   * True while executionMode is External only because this shell has no
   * bundled Server and the user never chose a mode. The saved mode then stays
   * the default. Not saved.
   */
  executionModeDefaulted: boolean;
  /**
   * Whether the Hub token is written to the settings file. Only while
   * Remember login is on and the OS keychain cannot hold it (browser, or a
   * desktop without a keychain). Not saved.
   */
  hubTokenInSettings: boolean;
  loadSettings: () => Promise<void>;
  /** Record whether the shell has a bundled Server, and pick the mode to start in. */
  setBundledServer: (hasBundledServer: boolean) => void;
  updateAuthor: (author: string) => Promise<void>;
  updateExecutionMode: (mode: AppSettings['executionMode']) => Promise<void>;
  updateBackendUrl: (url: string) => Promise<void>;
  updateBackendAutoStart: (autoStart: boolean) => Promise<void>;
  updateBackendPreviewRows: (previewRows: number) => Promise<void>;
  updateHubUrl: (url: string) => Promise<void>;
  /** Turn Remember login on or off. Off forgets the saved token but keeps this session signed in. */
  updateHubRememberLogin: (rememberLogin: boolean) => Promise<void>;
  /**
   * Set the Hub sign-in token for this session. It is kept after a restart
   * only while Remember login is on: in the OS keychain where there is one,
   * otherwise in the settings file.
   */
  updateHubSessionToken: (token: string | null) => Promise<void>;
  updateTheme: (themeId: string) => Promise<void>;
  /** Add a custom theme, or replace the one with the same id */
  saveCustomTheme: (theme: CustomThemeDefinition) => Promise<void>;
  /** Delete a custom theme; if it is active, switch to its base theme */
  deleteCustomTheme: (themeId: string) => Promise<void>;
  /** Append imported custom themes */
  addCustomThemes: (themes: CustomThemeDefinition[]) => Promise<void>;
  updateSnapToGrid: (enabled: boolean) => Promise<void>;
  updateMinimapVisible: (visible: boolean) => Promise<void>;
  updateMinimapPosition: (position: AppSettings['ui']['minimapPosition']) => Promise<void>;
  updateEdgeStyle: (edgeStyle: AppSettings['ui']['edgeStyle']) => Promise<void>;
  updateAutoConnect: (autoConnect: boolean) => Promise<void>;
  updateAutoConnectRadius: (radius: number) => Promise<void>;
  updateShowBlockingIndicators: (show: boolean) => Promise<void>;
  updateShowToolSummaries: (show: boolean) => Promise<void>;
  updateCommentsVisible: (visible: boolean) => Promise<void>;
  updateCommentsAlignment: (alignment: AppSettings['comments']['alignment']) => Promise<void>;
  updateCommentsMaxWidth: (maxWidth: number) => Promise<void>;
  updateCommentsMaxHeight: (maxHeight: number) => Promise<void>;
  updateLayoutAlignment: (alignment: AppSettings['layout']['alignment']) => Promise<void>;
  updateLayoutHorizontalSpacing: (spacing: number) => Promise<void>;
  updateLayoutVerticalSpacing: (spacing: number) => Promise<void>;
  updateLayoutGridSnap: (gridSnap: number) => Promise<void>;
  resetToDefaults: () => Promise<void>;
}

/**
 * Load settings from platform storage
 */
async function loadFromStorage(): Promise<AppSettings> {
  return platform.settings.getSettings();
}

/**
 * Save settings to platform storage
 */
async function saveToStorage(settings: AppSettings): Promise<void> {
  await platform.settings.setSettings(settings);
}

/**
 * Build AppSettings object from current state
 */
function buildSettings(state: SettingsState): AppSettings {
  return {
    author: state.author,
    executionMode: state.executionModeDefaulted ? DEFAULT_SETTINGS.executionMode : state.executionMode,
    backend: state.backend,
    // The token goes into the settings file only when it is to be remembered
    // and no keychain can hold it.
    hub: { ...state.hub, sessionToken: state.hubTokenInSettings ? state.hub.sessionToken : null },
    theme: state.theme,
    customThemes: state.customThemes,
    ui: state.ui,
    behavior: state.behavior,
    comments: state.comments,
    layout: state.layout,
  };
}

/**
 * The execution mode fields for a stored mode, once the shell has said
 * whether it has a bundled Server (unknown: keep the stored mode for now).
 */
function startingMode(
  stored: AppSettings['executionMode'],
  bundledServer: boolean | null,
): Pick<SettingsState, 'executionMode' | 'executionModeDefaulted'> {
  if (bundledServer === null) return { executionMode: stored, executionModeDefaulted: false };
  const executionMode = initialExecutionMode(stored, bundledServer);
  return { executionMode, executionModeDefaulted: executionMode !== stored };
}

const logger = createLogger('Settings');

/** Whether the OS keychain can hold the Hub token (waits for the keychain probe). */
async function keychainUsable(): Promise<boolean> {
  try {
    await capabilitiesReady();
  } catch {
    return false;
  }
  return platform.capabilities.secureStorage;
}

/**
 * Bumped by every change to the Hub sign-in (sign in, sign out, Remember
 * login, Hub URL), so a remembered token read back slowly after start never
 * undoes a newer change.
 */
let hubSignInGeneration = 0;

/** Whether the keychain holds a Hub sign-in; null when not known. */
let keychainHoldsHubToken: boolean | null = null;

/** Keychain reads and writes of the Hub sign-in run one at a time, in order. */
let keychainQueue: Promise<unknown> = Promise.resolve();

function inKeychainQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = keychainQueue.then(task);
  keychainQueue = run.catch(() => undefined);
  return run;
}

function writeKeychain(entry: HubTokenEntry | null): Promise<void> {
  return inKeychainQueue(async () => {
    try {
      await platform.credentials.setHubToken(entry);
      keychainHoldsHubToken = entry !== null;
    } catch (error) {
      keychainHoldsHubToken = null;
      throw error;
    }
  });
}

function readKeychain(): Promise<HubTokenEntry | null> {
  return inKeychainQueue(async () => {
    const entry = await platform.credentials.getHubToken();
    keychainHoldsHubToken = entry !== null;
    return entry;
  });
}

let keychainFallbackNoticeShown = false;

/** Say once per session that the sign-in went to the settings file instead. */
function noticeKeychainFallback(): void {
  if (keychainFallbackNoticeShown) return;
  keychainFallbackNoticeShown = true;
  useUIStore
    .getState()
    .showNotification(
      "The system keychain could not store your Hub sign-in, so it is saved with Studio's settings on this computer.",
      'warning',
      8000
    );
}

/**
 * Keep the Hub token where it should be for a restart: in the keychain
 * (with the Hub it is for) when remembered and one is usable, else nowhere
 * (forgotten). Returns whether the settings file has to hold it instead.
 */
async function storeHubToken(token: string | null, remember: boolean, hubUrl: string): Promise<boolean> {
  const keep = remember && token !== null;
  if (!(await keychainUsable())) return keep;
  // Nothing to forget: leave the keychain alone.
  if (!keep && keychainHoldsHubToken === false) return false;
  try {
    await writeKeychain(keep ? { hubUrl: normalizeHubUrl(hubUrl), token } : null);
    return false;
  } catch (error) {
    // A keychain that answered the probe but refuses the write: remember the
    // token the way Studio did before rather than lose the sign-in.
    logger.warn('Could not keep the Hub token in the keychain; saving it with the settings', error);
    if (keep) noticeKeychainFallback();
    return keep;
  }
}

/** Forget what is known about the keychain and the fallback notice. For tests. */
export function resetHubTokenStorageState(): void {
  keychainHoldsHubToken = null;
  keychainFallbackNoticeShown = false;
}

let hubTokenRestore: Promise<void> = Promise.resolve();

/** Resolves once a remembered Hub token has been read back after loadSettings. */
export function whenHubTokenRestored(): Promise<void> {
  return hubTokenRestore;
}

export const useSettingsStore = create<SettingsState>()((set, get) => ({
  ...DEFAULT_SETTINGS,
  loaded: false,
  bundledServer: null,
  executionModeDefaulted: false,
  hubTokenInSettings: false,

  loadSettings: async () => {
    const settings = await loadFromStorage();
    const remember = settings.hub.rememberLogin;
    const savedToken = settings.hub.sessionToken;
    set({
      ...settings,
      hub: { ...settings.hub, sessionToken: remember ? savedToken : null },
      hubTokenInSettings: remember && savedToken !== null,
      ...startingMode(settings.executionMode, get().bundledServer),
      customThemes: sanitizeCustomThemeList(settings.customThemes),
      loaded: true,
    });

    if (!remember && savedToken !== null) {
      // An older Studio saved the token even with Remember login off.
      await saveToStorage(buildSettings(get()));
    }
    if (!remember) return;

    // The keychain probe can be slow, so the remembered token is read back
    // (and a plaintext one moved into the keychain) without holding up start.
    // A sign-in change made meanwhile wins over what is read back.
    const generation = hubSignInGeneration;
    const unchanged = () => generation === hubSignInGeneration;
    hubTokenRestore = (async () => {
      if (!(await keychainUsable())) return;
      if (savedToken !== null) {
        const hub = get().hub;
        if (!unchanged() || !hub.rememberLogin || hub.sessionToken !== savedToken) return;
        try {
          await writeKeychain({ hubUrl: normalizeHubUrl(hub.url), token: savedToken });
        } catch (error) {
          logger.warn('Could not move the Hub token into the keychain; it stays with the settings', error);
          noticeKeychainFallback();
          return;
        }
        // A change made during the write has stored its own sign-in since.
        if (!unchanged()) return;
        set({ hubTokenInSettings: false });
        await saveToStorage(buildSettings(get()));
        return;
      }
      try {
        const entry = await readKeychain();
        const hub = get().hub;
        // Only a sign-in for this Hub, and only if nothing changed meanwhile.
        if (
          entry &&
          unchanged() &&
          hub.rememberLogin &&
          hub.sessionToken === null &&
          entry.hubUrl === normalizeHubUrl(hub.url)
        ) {
          set({ hub: { ...hub, sessionToken: entry.token } });
        }
      } catch (error) {
        logger.warn('Could not read the remembered Hub token from the keychain', error);
      }
    })();
  },

  setBundledServer: (bundledServer) => {
    const state = get();
    // The shell is asked often while its Server starts: only a change matters.
    if (state.bundledServer === bundledServer) return;
    // Settings not loaded yet: loadSettings applies it.
    const stored = state.executionModeDefaulted ? DEFAULT_SETTINGS.executionMode : state.executionMode;
    set({ bundledServer, ...(state.loaded ? startingMode(stored, bundledServer) : {}) });
  },

  updateAuthor: async (author) => {
    set({ author });
    await saveToStorage(buildSettings(get()));
  },

  updateExecutionMode: async (executionMode) => {
    set({ executionMode, executionModeDefaulted: false });
    await saveToStorage(buildSettings(get()));
  },

  updateBackendUrl: async (url) => {
    const state = get();
    const newBackend = { ...state.backend, url };
    // An address typed while External is only the default is a choice of
    // External, so it is saved and wins over a build-time address.
    set({ backend: newBackend, executionModeDefaulted: false });
    await saveToStorage(buildSettings(get()));
  },

  updateBackendAutoStart: async (autoStart) => {
    const state = get();
    const newBackend = { ...state.backend, autoStart };
    set({ backend: newBackend });
    await saveToStorage(buildSettings(get()));
  },

  updateBackendPreviewRows: async (previewRows) => {
    const state = get();
    const newBackend = { ...state.backend, previewRows };
    set({ backend: newBackend });
    await saveToStorage(buildSettings(get()));
  },

  updateHubUrl: async (url) => {
    const state = get();
    if (normalizeHubUrl(url) === normalizeHubUrl(state.hub.url)) {
      set({ hub: { ...state.hub, url } });
      await saveToStorage(buildSettings(get()));
      return;
    }
    // A sign-in belongs to the Hub that issued it: another address signs out
    // (and forgets a remembered sign-in) rather than send the token there.
    hubSignInGeneration += 1;
    clearHubClient();
    set({ hub: { ...state.hub, url, sessionToken: null }, hubTokenInSettings: false });
    await storeHubToken(null, false, url);
    await saveToStorage(buildSettings(get()));
  },

  updateHubRememberLogin: async (rememberLogin) => {
    hubSignInGeneration += 1;
    const state = get();
    const newHub = { ...state.hub, rememberLogin };
    // Turning it off forgets the saved token at once; this session stays signed in.
    set({ hub: newHub, hubTokenInSettings: rememberLogin && state.hubTokenInSettings });
    const inSettings = await storeHubToken(get().hub.sessionToken, rememberLogin, newHub.url);
    set({ hubTokenInSettings: inSettings });
    await saveToStorage(buildSettings(get()));
  },

  updateHubSessionToken: async (sessionToken) => {
    hubSignInGeneration += 1;
    const state = get();
    const newHub = { ...state.hub, sessionToken };
    set({ hub: newHub, hubTokenInSettings: state.hubTokenInSettings && sessionToken !== null });
    const inSettings = await storeHubToken(sessionToken, get().hub.rememberLogin, newHub.url);
    set({ hubTokenInSettings: inSettings });
    await saveToStorage(buildSettings(get()));
  },

  updateTheme: async (themeId) => {
    const newTheme = { id: themeId };
    set({ theme: newTheme });
    await saveToStorage(buildSettings(get()));
  },

  saveCustomTheme: async (theme) => {
    const current = get().customThemes;
    const exists = current.some((t) => t.id === theme.id);
    const stamped = { ...theme, updatedAt: new Date().toISOString() };
    const customThemes = exists
      ? current.map((t) => (t.id === theme.id ? stamped : t))
      : [...current, stamped];
    set({ customThemes });
    await saveToStorage(buildSettings(get()));
  },

  deleteCustomTheme: async (themeId) => {
    const state = get();
    const target = state.customThemes.find((t) => t.id === themeId);
    if (!target) return;
    const customThemes = state.customThemes.filter((t) => t.id !== themeId);
    const fallbackId = isBuiltInThemeId(target.baseThemeId) ? target.baseThemeId : 'sigilweaver';
    const theme = state.theme.id === themeId ? { id: fallbackId } : state.theme;
    set({ customThemes, theme });
    await saveToStorage(buildSettings(get()));
  },

  addCustomThemes: async (themes) => {
    if (themes.length === 0) return;
    const combined = [...get().customThemes, ...themes].slice(0, MAX_CUSTOM_THEMES);
    set({ customThemes: combined });
    await saveToStorage(buildSettings(get()));
  },

  updateSnapToGrid: async (snapToGrid) => {
    const state = get();
    const newUI = { ...state.ui, snapToGrid };
    set({ ui: newUI });
    await saveToStorage(buildSettings(get()));
    
    // Sync with uiStore
    const { useUIStore } = await import('./uiStore');
    const currentSnap = useUIStore.getState().snapToGrid;
    if (currentSnap !== snapToGrid) {
      useUIStore.getState().toggleSnapToGrid();
    }
  },

  updateMinimapVisible: async (minimapVisible) => {
    const state = get();
    const newUI = { ...state.ui, minimapVisible };
    set({ ui: newUI });
    await saveToStorage(buildSettings(get()));
    
    // Sync with uiStore
    const { useUIStore } = await import('./uiStore');
    const currentVisible = useUIStore.getState().minimapVisible;
    if (currentVisible !== minimapVisible) {
      useUIStore.getState().toggleMinimap();
    }
  },

  updateMinimapPosition: async (minimapPosition) => {
    const state = get();
    const newUI = { ...state.ui, minimapPosition };
    set({ ui: newUI });
    await saveToStorage(buildSettings(get()));
    
    // Sync with uiStore
    const { useUIStore } = await import('./uiStore');
    useUIStore.getState().setMinimapPosition(minimapPosition);
  },

  updateEdgeStyle: async (edgeStyle) => {
    const state = get();
    const newUI = { ...state.ui, edgeStyle };
    set({ ui: newUI });
    await saveToStorage(buildSettings(get()));
  },

  updateAutoConnect: async (autoConnect) => {
    const state = get();
    const newBehavior = { ...state.behavior, autoConnect };
    set({ behavior: newBehavior });
    await saveToStorage(buildSettings(get()));
  },

  updateAutoConnectRadius: async (autoConnectRadius) => {
    const state = get();
    const newBehavior = { ...state.behavior, autoConnectRadius };
    set({ behavior: newBehavior });
    await saveToStorage(buildSettings(get()));
  },

  updateShowBlockingIndicators: async (showBlockingIndicators) => {
    const state = get();
    const newUI = { ...state.ui, showBlockingIndicators };
    set({ ui: newUI });
    await saveToStorage(buildSettings(get()));
  },

  updateShowToolSummaries: async (showToolSummaries) => {
    const state = get();
    const newUI = { ...state.ui, showToolSummaries };
    set({ ui: newUI });
    await saveToStorage(buildSettings(get()));
  },

  updateCommentsVisible: async (visible) => {
    const state = get();
    const newComments = { ...state.comments, visible };
    set({ comments: newComments });
    await saveToStorage(buildSettings(get()));
  },

  updateCommentsAlignment: async (alignment) => {
    const state = get();
    const newComments = { ...state.comments, alignment };
    set({ comments: newComments });
    await saveToStorage(buildSettings(get()));
  },

  updateCommentsMaxWidth: async (maxWidth) => {
    const state = get();
    const newComments = { ...state.comments, maxWidth };
    set({ comments: newComments });
    await saveToStorage(buildSettings(get()));
  },

  updateCommentsMaxHeight: async (maxHeight) => {
    const state = get();
    const newComments = { ...state.comments, maxHeight };
    set({ comments: newComments });
    await saveToStorage(buildSettings(get()));
  },

  updateLayoutAlignment: async (alignment) => {
    const state = get();
    const newLayout = { ...state.layout, alignment };
    set({ layout: newLayout });
    await saveToStorage(buildSettings(get()));
  },

  updateLayoutHorizontalSpacing: async (horizontalSpacing) => {
    const state = get();
    const newLayout = { ...state.layout, horizontalSpacing };
    set({ layout: newLayout });
    await saveToStorage(buildSettings(get()));
  },

  updateLayoutVerticalSpacing: async (verticalSpacing) => {
    const state = get();
    const newLayout = { ...state.layout, verticalSpacing };
    set({ layout: newLayout });
    await saveToStorage(buildSettings(get()));
  },

  updateLayoutGridSnap: async (gridSnap) => {
    const state = get();
    const newLayout = { ...state.layout, gridSnap };
    set({ layout: newLayout });
    await saveToStorage(buildSettings(get()));
  },

  resetToDefaults: async () => {
    // Defaults do not remember a Hub sign-in.
    hubSignInGeneration += 1;
    clearHubClient();
    await storeHubToken(null, false, '');
    set({
      ...DEFAULT_SETTINGS,
      hubTokenInSettings: false,
      ...startingMode(DEFAULT_SETTINGS.executionMode, get().bundledServer),
      loaded: true,
    });
    await saveToStorage(DEFAULT_SETTINGS);
  },
}));
