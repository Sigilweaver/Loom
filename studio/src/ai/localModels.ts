/**
 * Local model servers (Ollama, LM Studio, vLLM and the like).
 *
 * Every LLM call goes through the Server's AI proxy, which refuses loopback
 * and private addresses unless its `AI_ALLOWED_PRIVATE_UPSTREAMS` setting
 * lists their origins. In the desktop app with its built-in Server the user
 * allows a model server from Settings -> AI: the shell keeps the list of
 * exact origins and restarts its Server with it. Another Server (External or
 * Hub mode) is its operator's to configure, so Studio only says what to ask
 * for.
 */

import { create } from 'zustand';
import { platform, type BackendStatus } from '@platform';
import { getServerUrl, getShellServerUrl, setShellServerUrl } from '@api/serverUrl';
import { confirmAction } from '@state/confirmStore';
import { useExecutionStore } from '@state/executionStore';

/** Where an OpenAI-compatible server is looked for when no Base URL is set. */
export const DEFAULT_COMPATIBLE_BASE_URL = 'http://localhost:11434';

/** The name the Server's refusal and its admin docs use for the allow-list. */
export const ALLOW_LIST_SETTING = 'AI_ALLOWED_PRIVATE_UPSTREAMS';

/**
 * What kind of address a host is: this computer (`loopback`), a private or
 * local network (`private`), or anything else (`other`: public addresses,
 * and link-local, unspecified or multicast ones, which Studio never offers to
 * allow). The desktop shell applies the same rule before it keeps an origin.
 */
export type HostKind = 'loopback' | 'private' | 'other';

/** A label the system resolver may read as a number (`127`, `0x7f`). */
const NUMERIC_LABEL = /^(\d+|0x[0-9a-f]*)$/;
const NAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The octets of a canonical dotted quad (no leading zeros), else null. */
function ipv4Octets(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p))) return null;
  const octets = parts.map(Number);
  return octets.every((o) => o <= 255) ? octets : null;
}

/**
 * Classify a URL hostname (lower-case; IPv6 in brackets, as `URL` gives it).
 * Only these count as local: a canonical dotted quad in 127/8, 10/8,
 * 172.16/12, 192.168/16 or 100.64/10; `[::1]` and unique local IPv6
 * (fc00::/7); `localhost`, `*.localhost`, single-label names and names under
 * `.local`, `.lan` and `.home.arpa`. A name with an empty label, or a label
 * that is all digits or `0x` and hex, is never local: the resolver can read
 * it as an IPv4 address.
 */
export function hostKind(hostname: string): HostKind {
  const host = hostname.toLowerCase();
  if (host === '[::1]') return 'loopback';

  const v4 = ipv4Octets(host);
  if (v4) {
    const [a = 0, b = 0] = v4;
    if (a === 127) return 'loopback';
    if (a === 10) return 'private';
    if (a === 172 && b >= 16 && b <= 31) return 'private';
    if (a === 192 && b === 168) return 'private';
    // Shared address space, used by VPN meshes such as Tailscale.
    if (a === 100 && b >= 64 && b <= 127) return 'private';
    return 'other';
  }

  if (host.startsWith('[')) {
    // Unique local addresses (fc00::/7), as URL writes them: a first group
    // of exactly four hex digits starting fc or fd.
    return /^\[f[cd][0-9a-f]{2}:/.test(host) ? 'private' : 'other';
  }

  const labels = host.split('.');
  if (!labels.every((label) => NAME_LABEL.test(label) && !NUMERIC_LABEL.test(label))) return 'other';
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  // Names that only resolve on a local network.
  const last = labels[labels.length - 1];
  if (labels.length === 1 || last === 'local' || last === 'lan' || (labels.length > 2 && host.endsWith('.home.arpa'))) {
    return 'private';
  }
  return 'other';
}

/**
 * The origin (`scheme://host:port`, port spelled out) of an OpenAI-compatible
 * Base URL, or null when it is not an http(s) URL. This exact origin is what
 * gets allowed: never a wider range.
 */
export function upstreamOrigin(baseUrl: string): string | null {
  const text = baseUrl.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null;
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `${url.protocol}//${url.hostname}:${port}`;
}

/** The kind of host an origin from {@link upstreamOrigin} points at. */
export function originKind(origin: string): HostKind {
  try {
    return hostKind(new URL(origin).hostname);
  } catch {
    return 'other';
  }
}

/**
 * Whether AI requests go to the Server the desktop shell started (Full build,
 * Built-in Server mode), the only Server whose allow-list Studio can change.
 */
export function usesBuiltInServer(): boolean {
  const shell = getShellServerUrl();
  return shell !== null && getServerUrl() === shell;
}

// ---------------------------------------------------------------------------
// The Server's refusal
// ---------------------------------------------------------------------------

const REFUSED_ORIGIN = /origin \(([^()\s"]+)\) to AI_ALLOWED_PRIVATE_UPSTREAMS/;

/** Texts an error carries: its message, a response body, and those of its causes. */
function errorTexts(err: unknown, depth = 0): string[] {
  if (depth > 4 || err === null || err === undefined) return [];
  if (typeof err === 'string') return [err];
  if (typeof err !== 'object') return [];
  const e = err as {
    message?: unknown;
    responseBody?: unknown;
    cause?: unknown;
    lastError?: unknown;
    errors?: unknown;
  };
  const texts: string[] = [];
  if (typeof e.message === 'string') texts.push(e.message);
  if (typeof e.responseBody === 'string') texts.push(e.responseBody);
  texts.push(...errorTexts(e.cause, depth + 1), ...errorTexts(e.lastError, depth + 1));
  if (Array.isArray(e.errors)) {
    for (const inner of e.errors.slice(-3)) texts.push(...errorTexts(inner, depth + 1));
  }
  return texts;
}

/**
 * When `err` is the Server's refusal to reach a loopback or private model
 * server, the refused origin (null when the Server did not name it, as older
 * Servers do not); otherwise undefined.
 */
export function privateUpstreamRefusal(err: unknown): { origin: string | null } | undefined {
  const texts = errorTexts(err).filter((t) => t.includes(ALLOW_LIST_SETTING));
  if (texts.length === 0) return undefined;
  for (const text of texts) {
    const match = REFUSED_ORIGIN.exec(text);
    if (match?.[1]) return { origin: match[1] };
  }
  return { origin: null };
}

/** What to tell the user when the Server refused a local model server. */
export function privateUpstreamMessage(origin: string | null, builtInServer: boolean): string {
  if (builtInServer) {
    if (origin && originKind(origin) === 'other') {
      // No box to allow it: the name may resolve to a private address
      // (a VPN or split-horizon name), but Studio cannot tell that it does.
      return (
        `Loom's built-in Server can't reach ${origin}: it is not a recognised local address. `
        + 'Use the model server\'s IP address, or a name ending in .local or .lan, as the Base URL.'
      );
    }
    const what = origin ?? 'this local model server';
    return `Loom's built-in Server is not allowed to reach ${what} yet. Allow it under Base URL in Settings -> AI.`;
  }
  const what = origin ?? "the model server's origin";
  return `Your Server doesn't allow local model addresses. Ask its admin to add ${what} to ${ALLOW_LIST_SETTING}.`;
}

// ---------------------------------------------------------------------------
// The allowed list, kept by the desktop shell
// ---------------------------------------------------------------------------

/** The list with `origin` added or removed (no duplicates, order kept). */
export function withOrigin(list: string[], origin: string, allowed: boolean): string[] {
  const rest = list.filter((o) => o !== origin);
  return allowed ? [...rest, origin] : rest;
}

interface LocalModelServersState {
  /** Allowed origins, as the shell keeps them. */
  origins: string[];
  loaded: boolean;
  /** True while the shell saves the list and restarts its Server. */
  saving: boolean;
  /** Why the last change failed, if it did. */
  error: string | null;
  /** The built-in Server did not come back after a restart: offer Retry. */
  restartFailed: boolean;
  load: () => Promise<void>;
  /**
   * Allow (or stop allowing) one origin; restarts the built-in Server. While a
   * workflow runs, asks first, since the restart stops it.
   */
  setAllowed: (origin: string, allowed: boolean) => Promise<void>;
  /** Start the built-in Server again after a failed restart. */
  retryServer: () => Promise<void>;
}

/** How often the shell is asked while its Server starts again after Retry. */
export const RESTART_POLL_MS = 500;
/** Longest Retry follows a start: the shell's own limit, plus the stop. */
const RESTART_WAIT_MS = 90_000;

/** What to say when the built-in Server did not come back after a restart. */
function restartProblem(status: BackendStatus): string | null {
  if (status.state === 'ready' || status.state === 'external') return null;
  if (status.state === 'failed') {
    return `The built-in Server did not restart: ${status.message.replace(/\.$/, '')}.`;
  }
  return 'The built-in Server is still starting.';
}

/**
 * Follow the shell's Server after a restart: requests go to its new address
 * once it is ready. When it failed, the old address stays, so requests fail
 * with the message for a stopped built-in Server rather than going elsewhere.
 */
function followServer(status: BackendStatus): void {
  if (status.state === 'ready') setShellServerUrl(status.url);
}

/** The shell's status once a start is over (or after {@link RESTART_WAIT_MS}). */
async function settledStatus(): Promise<BackendStatus> {
  const deadline = Date.now() + RESTART_WAIT_MS;
  for (;;) {
    const status = await platform.backend.status();
    if (status.state !== 'starting' || Date.now() >= deadline) return status;
    await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
  }
}

/** Whether a workflow is running in any tab. */
function workflowRunning(): boolean {
  const { isExecuting, executions } = useExecutionStore.getState();
  return isExecuting || Object.values(executions).some((tab) => tab.isExecuting);
}

export const useLocalModelServers = create<LocalModelServersState>()((set, get) => ({
  origins: [],
  loaded: false,
  saving: false,
  error: null,
  restartFailed: false,

  load: async () => {
    const origins = await platform.backend.localModelServers();
    set({ origins, loaded: true });
  },

  setAllowed: async (origin, allowed) => {
    if (get().saving) return;
    const next = withOrigin(get().origins, origin, allowed);
    if (workflowRunning()) {
      const confirmed = await confirmAction({
        title: 'Restart the built-in Server?',
        message: 'A workflow is running. Restarting the built-in Server to apply this change stops it.',
        confirmLabel: 'Restart and stop the workflow',
        destructive: true,
      });
      if (!confirmed || get().saving) return;
    }
    set({ saving: true, error: null, restartFailed: false });
    try {
      const status = await platform.backend.setLocalModelServers(next);
      // The restarted Server may listen on another port.
      followServer(status);
      // Read back what the shell kept (it spells each origin out the same way).
      const origins = await platform.backend.localModelServers();
      const error = restartProblem(status);
      set({ origins, saving: false, error, restartFailed: error !== null });
    } catch (err) {
      set({ saving: false, error: err instanceof Error ? err.message : String(err) });
    }
  },

  retryServer: async () => {
    if (get().saving) return;
    set({ saving: true, error: null });
    try {
      await platform.backend.retry();
      const status = await settledStatus();
      followServer(status);
      const error = restartProblem(status);
      set({ saving: false, error, restartFailed: error !== null });
    } catch (err) {
      set({ saving: false, error: err instanceof Error ? err.message : String(err), restartFailed: true });
    }
  },
}));
