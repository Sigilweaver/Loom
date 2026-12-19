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
 * 3. `VITE_API_URL`, when the build set one.
 * 4. The Server URL from Settings (Client build, browser build).
 * 5. http://localhost:25811.
 */

import { useSettingsStore } from '@state/settingsStore';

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

/** The Server's base URL, without a trailing slash or `/api`. */
export function getServerUrl(): string {
  const { executionMode, backend } = useSettingsStore.getState();
  const configured = trimUrl(backend.url);
  if (executionMode === 'external' && configured) {
    return configured;
  }
  if (shellServerUrl) {
    return shellServerUrl;
  }
  const built = import.meta.env.VITE_API_URL as string | undefined;
  if (built) {
    return trimUrl(built).replace(/\/api$/, '');
  }
  return configured || DEFAULT_SERVER_URL;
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
