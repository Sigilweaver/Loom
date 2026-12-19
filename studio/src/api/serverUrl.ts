/**
 * Where the Server is.
 *
 * Every request to the Server (workflow API, the AI proxy, remote file
 * browsing) takes its address from here, read at the time of the request:
 *
 * 1. Execution mode "external" with a Server URL set: that URL. The user
 *    chose a Server.
 * 2. The Server the desktop shell started (Full build), at the address the
 *    shell reported. Its port is 25811 unless another program held it.
 * 3. `VITE_API_URL`, when the build set one. It also wins over the Server
 *    URL from Settings while External mode is only the default for a shell
 *    without a bundled Server (the user never chose a mode or an address).
 * 4. The Server URL from Settings (Client build, browser build).
 * 5. http://localhost:25811.
 */

import { useSettingsStore } from '@state/settingsStore';
import type { ExecutionMode } from '../types/settings';

/** The settings the Server address depends on. */
interface ServerUrlSettings {
  executionMode: ExecutionMode;
  executionModeDefaulted: boolean;
  backend: { url: string };
}

export const DEFAULT_SERVER_URL = 'http://localhost:25811';

let shellServerUrl: string | null = null;

function trimUrl(url: string | undefined | null): string {
  return (url ?? '').trim().replace(/\/+$/, '');
}

/** Record the address of the Server the desktop shell started. */
export function setShellServerUrl(url: string | null): void {
  shellServerUrl = url ? trimUrl(url) : null;
}

/** The address of the Server the desktop shell started, if any. */
export function getShellServerUrl(): string | null {
  return shellServerUrl;
}

/**
 * The Server's base URL, without a trailing slash or `/api`. Pass settings to
 * use it as a store selector; it reads the settings store otherwise.
 */
export function getServerUrl(settings: ServerUrlSettings = useSettingsStore.getState()): string {
  const { executionMode, executionModeDefaulted, backend } = settings;
  const configured = trimUrl(backend.url);
  const built = builtServerUrl();
  if (executionMode === 'external' && configured && !(executionModeDefaulted && built)) {
    return configured;
  }
  if (shellServerUrl) {
    return shellServerUrl;
  }
  if (built) {
    return built;
  }
  return configured || DEFAULT_SERVER_URL;
}

/** The Server address the build was made with (`VITE_API_URL`), if any. */
function builtServerUrl(): string {
  const built = import.meta.env.VITE_API_URL as string | undefined;
  return built ? trimUrl(built).replace(/\/api$/, '') : '';
}

/** The Server's API root, `<server URL>/api`. */
export function getApiBase(): string {
  return `${getServerUrl()}/api`;
}

/**
 * What to tell the user when the Server at `url` does not answer: where it
 * was looked for, and where to fix it.
 */
export function unreachableServerMessage(url: string): string {
  const server = trimUrl(url) || DEFAULT_SERVER_URL;
  if (useSettingsStore.getState().executionMode === 'hub') {
    // Hub picks the Server; there is no address in Settings to fix.
    return (
      `Can't reach the Loom Server at ${server}, which your Hub chose. Check that it is running ` +
      'and that this computer can reach it, or ask your Hub administrator.'
    );
  }
  if (shellServerUrl && server === shellServerUrl) {
    return (
      `Can't reach the Loom Server at ${server}. The Server Studio started may have stopped: ` +
      'restart Studio, or choose another Server in Settings > Execution.'
    );
  }
  return (
    `Can't reach the Loom Server at ${server}. Check that it is running and that the address ` +
    'is right in Settings > Execution.'
  );
}
