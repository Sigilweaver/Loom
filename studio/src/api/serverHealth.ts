/**
 * Is the Loom Server there?
 *
 * Asks the Server's health endpoint (`GET /api/health/`) and sorts the answer
 * into what Settings and the first-run prompt show: connected, can't reach,
 * or reached but refused.
 */

import { getSessionToken } from './backend';
import { errorDetailMessage } from './errorDetail';
import { DEFAULT_SERVER_URL, getServerUrl, getShellServerUrl, unreachableServerMessage } from './serverUrl';
import { useSettingsStore } from '@state/settingsStore';

/** How long a check waits for the Server before calling it unreachable. */
export const HEALTH_CHECK_TIMEOUT_MS = 5000;

export type ServerHealth =
  | { state: 'checking'; url: string }
  /** The Server answered its health check. */
  | { state: 'connected'; url: string; version?: string }
  /** Nothing answered at the address (not running, wrong address, firewall). */
  | { state: 'unreachable'; url: string; message: string }
  /** Something answered, but not with a healthy Loom Server. */
  | { state: 'refused'; url: string; message: string; statusCode: number };

interface HealthCheckOptions {
  timeoutMs?: number;
  /** Abort the check (the address changed, or the asker went away). */
  signal?: AbortSignal;
}

function normalize(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/api$/, '') || DEFAULT_SERVER_URL;
}

/**
 * Whether the session token may go to `server`: only to a Server Studio
 * already sends it to (the one it uses now, the one the desktop shell
 * started, or the saved address), never to an address still being typed.
 */
function mayCarryToken(server: string): boolean {
  const trusted = [getServerUrl(), getShellServerUrl(), useSettingsStore.getState().backend.url];
  return trusted.some((url) => url && normalize(url) === server);
}

/**
 * Check the Server at `url` (default: the Server Studio uses now). Never
 * throws: every outcome is a ServerHealth.
 */
export async function checkServerHealth(
  url: string = getServerUrl(),
  { timeoutMs = HEALTH_CHECK_TIMEOUT_MS, signal }: HealthCheckOptions = {},
): Promise<ServerHealth> {
  const server = normalize(url);

  let endpoint: string;
  try {
    endpoint = new URL(`${server}/api/health/`).toString();
  } catch {
    return {
      state: 'unreachable',
      url: server,
      message: `"${server}" is not a web address. Use one like ${DEFAULT_SERVER_URL}.`,
    };
  }

  const headers: Record<string, string> = {};
  const token = getSessionToken();
  if (token && mayCarryToken(server)) headers['Authorization'] = `Bearer ${token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forwardAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', forwardAbort);
  try {
    const response = await fetch(endpoint, { headers, signal: controller.signal });
    if (!response.ok) {
      let detail = `HTTP ${response.status}${response.statusText ? `: ${response.statusText}` : ''}`;
      try {
        const body = (await response.json()) as { detail?: unknown };
        detail = errorDetailMessage(body.detail, detail);
      } catch {
        // Not JSON: keep the status line.
      }
      return {
        state: 'refused',
        url: server,
        statusCode: response.status,
        message: `The Server at ${server} answered but turned the request down (${detail}).`,
      };
    }
    let version: string | undefined;
    try {
      const body = (await response.json()) as { version?: unknown };
      if (typeof body.version === 'string') version = body.version;
    } catch {
      // A healthy answer without a body is still an answer.
    }
    return version ? { state: 'connected', url: server, version } : { state: 'connected', url: server };
  } catch {
    return { state: 'unreachable', url: server, message: unreachableServerMessage(server) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}
