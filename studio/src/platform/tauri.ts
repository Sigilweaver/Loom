/**
 * Tauri Platform Adapter
 *
 * Implements the PlatformAdapter interface on top of Tauri's invoke system.
 * The commands live in studio/tauri/src/commands.
 *
 * Note on argument names: Tauri converts command parameter names from
 * snake_case in Rust to camelCase in JavaScript, so `db_type` is `dbType`.
 */

import type {
  PlatformAdapter,
  PlatformCapabilities,
  FileOperations,
  SettingsOperations,
  CredentialOperations,
  HubTokenEntry,
  BackendOperations,
  WindowOperations,
  BackendStatus,
} from './types';
import type { AppSettings } from '../types/settings';
import { DEFAULT_SETTINGS, mergeWithDefaults } from '../types/settings';
import type {
  ConnectionInfo,
  ConnectionTestResult,
} from '../types/connections';
import {
  createAuthOps,
  responseFromProxy,
  toProxyRequest,
  type ProxyResponsePayload,
} from './shared';

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

// The Tauri API is loaded lazily so non-Tauri builds never touch it.
let invoke: InvokeFn | null = null;

async function initTauriApi(): Promise<void> {
  if (invoke) return;

  try {
    const core = await import('@tauri-apps/api/core');
    invoke = core.invoke;
  } catch (e) {
    console.warn('[Platform/Tauri] Failed to load Tauri API:', e);
  }
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  await initTauriApi();
  if (!invoke) {
    throw new Error('Tauri API not available');
  }
  return invoke(cmd, args) as Promise<T>;
}

// =============================================================================
// File Operations Implementation
// =============================================================================

const tauriFileOps: FileOperations = {
  async readFile(filePath) {
    return tauriInvoke<string>('read_file', { path: filePath });
  },

  async writeFile(filePath, content) {
    await tauriInvoke('write_file', { path: filePath, content });
  },

  async showOpenDialog(options) {
    return tauriInvoke<string | null>('show_open_dialog', {
      options: options
        ? {
            title: options.title,
            defaultPath: options.defaultPath,
            filters: options.filters,
          }
        : null,
    });
  },

  async showSaveDialog(options) {
    return tauriInvoke<string | null>('show_save_dialog', {
      options: options
        ? {
            title: options.title,
            defaultPath: options.defaultPath,
            filters: options.filters,
          }
        : null,
    });
  },
};

// =============================================================================
// Settings Operations Implementation
// =============================================================================

const tauriSettingsOps: SettingsOperations = {
  async getSettings(): Promise<AppSettings> {
    try {
      // The shell stores the settings object verbatim (null before first
      // save); defaults for any missing fields are filled in here.
      const stored = await tauriInvoke<Record<string, unknown> | null>('get_settings');
      return stored ? mergeWithDefaults(stored) : DEFAULT_SETTINGS;
    } catch (e) {
      console.error('[Platform/Tauri] Failed to get settings:', e);
      return DEFAULT_SETTINGS;
    }
  },

  async setSettings(settings) {
    await tauriInvoke('set_settings', { settings });
  },
};

// =============================================================================
// Auth Operations Implementation
// =============================================================================

// Tauri manages the token in Rust; setSessionToken only updates the cache.
const tauriAuthOps = createAuthOps({
  fromShell: () => tauriInvoke<string | null>('get_session_token'),
  persist: false,
});

// =============================================================================
// Credential Operations Implementation
// =============================================================================

/**
 * Read a remembered Hub sign-in back from its keychain entry, which holds the
 * token together with the Hub it is for. Anything else is ignored.
 */
function parseHubTokenEntry(stored: string | null): HubTokenEntry | null {
  if (!stored) return null;
  try {
    const value = JSON.parse(stored) as Partial<HubTokenEntry> | null;
    if (value && typeof value.hubUrl === 'string' && typeof value.token === 'string' && value.token) {
      return { hubUrl: value.hubUrl, token: value.token };
    }
  } catch {
    // Not an entry this Studio wrote.
  }
  return null;
}

const tauriCredentialOps: CredentialOperations = {
  async isAvailable() {
    try {
      return await tauriInvoke<boolean>('is_encryption_available');
    } catch {
      return false;
    }
  },

  async list() {
    return tauriInvoke<ConnectionInfo[]>('list_connections');
  },

  async get(id) {
    return tauriInvoke<ConnectionInfo | null>('get_connection', { id });
  },

  async create(input) {
    return tauriInvoke<ConnectionInfo>('create_connection', { input });
  },

  async update(id, input) {
    return tauriInvoke<ConnectionInfo>('update_connection', { id, input });
  },

  async delete(id) {
    await tauriInvoke('delete_connection', { id });
  },

  async fetch(url, init) {
    const payload = await tauriInvoke<ProxyResponsePayload>('backend_request', {
      request: toProxyRequest(url, init),
    });
    return responseFromProxy(payload);
  },

  async test(id) {
    return tauriInvoke<ConnectionTestResult>('test_connection', { id });
  },

  async getHubToken() {
    return parseHubTokenEntry(await tauriInvoke<string | null>('get_hub_token'));
  },

  async setHubToken(entry) {
    await tauriInvoke('set_hub_token', { token: entry ? JSON.stringify(entry) : null });
  },
};

// =============================================================================
// Bundled Server
// =============================================================================

const tauriBackendOps: BackendOperations = {
  async status() {
    try {
      return await tauriInvoke<BackendStatus>('backend_status');
    } catch (error) {
      // An older shell without the command, or no shell at all. Whether it
      // has a bundled Server is unknown, so `bundled` is left out.
      console.warn('[Platform/Tauri] backend_status failed:', error);
      return { state: 'external' };
    }
  },

  async retry() {
    try {
      await tauriInvoke<void>('retry_backend');
    } catch (error) {
      // An older shell without the command: the next status() still answers.
      console.warn('[Platform/Tauri] retry_backend failed:', error);
    }
  },

  async localModelServers() {
    try {
      return await tauriInvoke<string[]>('local_model_servers');
    } catch (error) {
      // An older shell without the command allows none.
      console.warn('[Platform/Tauri] local_model_servers failed:', error);
      return [];
    }
  },

  async setLocalModelServers(origins) {
    try {
      return await tauriInvoke<BackendStatus>('set_local_model_servers', { origins });
    } catch (error) {
      // Tauri rejects with the command's error string.
      throw new Error(typeof error === 'string' ? error : error instanceof Error ? error.message : String(error));
    }
  },
};

// =============================================================================
// Window
// =============================================================================

// The shell holds the flag and asks before the window closes (see
// studio/tauri/src/close_guard.rs), because the close happens in Rust.
const tauriWindowOps: WindowOperations = {
  async setUnsavedChanges(dirty) {
    try {
      await tauriInvoke<void>('set_unsaved_changes', { dirty });
    } catch (error) {
      // An older shell without the command: closing just won't ask.
      console.warn('[Platform/Tauri] set_unsaved_changes failed:', error);
    }
  },
};

// =============================================================================
// Platform Adapter
// =============================================================================

// secureStorage starts false and is set once the keyring probe answers (see
// capabilitiesReady), so nothing acts on an assumed keyring.
const tauriCapabilities: PlatformCapabilities = {
  secureStorage: false,
  nativeDialogs: true,
  credentialProxy: false,
};

let settleCapabilities: () => void = () => {};
const capabilitiesSettled = new Promise<void>((resolve) => {
  settleCapabilities = resolve;
});

export const tauriPlatform: PlatformAdapter = {
  name: 'tauri',
  capabilities: tauriCapabilities,
  files: tauriFileOps,
  settings: tauriSettingsOps,
  auth: tauriAuthOps,
  credentials: tauriCredentialOps,
  backend: tauriBackendOps,
  window: tauriWindowOps,

  async initialize(): Promise<void> {
    await initTauriApi();

    if (!invoke) {
      console.warn('[Platform/Tauri] Tauri API not available, some features will be limited');
      tauriCapabilities.secureStorage = false;
      tauriCapabilities.nativeDialogs = false;
      tauriCapabilities.credentialProxy = false;
      settleCapabilities();
      return;
    }

    // Pre-fetch session token
    await tauriAuthOps.getSessionToken();

    // The shell always proxies requests that carry connection references (to
    // the bundled server or a Server on loopback); it never hands stored
    // credentials to the renderer.
    tauriCapabilities.credentialProxy = true;

    // Probe the keyring without holding up the first render.
    void tauriCredentialOps
      .isAvailable()
      .then((available) => {
        tauriCapabilities.secureStorage = available;
        console.info(`[Platform/Tauri] Secure storage ${available ? 'available' : 'not available'}`);
      })
      .finally(settleCapabilities);

    console.info('[Platform/Tauri] Initialized successfully');
  },

  capabilitiesReady() {
    return capabilitiesSettled;
  },
};
