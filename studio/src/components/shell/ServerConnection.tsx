/**
 * Server connection UI: the live health of the Server Studio uses, shown in
 * Settings > Execution, and the "Connect to a Server" prompt shown at start
 * when nothing answers at the Server URL in External mode (or in Bundled mode
 * when the bundled Server is switched off).
 */

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CheckCircle2, Loader2, PlugZap, XCircle, AlertTriangle } from 'lucide-react';
import { checkServerHealth, type ServerHealth } from '@api/serverHealth';
import { whenAuthInitialized } from '@api/backend';
import { DEFAULT_SERVER_URL, getServerUrl, getShellServerUrl } from '@api/serverUrl';
import { useSettingsStore } from '@state/settingsStore';
import { useUIStore } from '@state/uiStore';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui';

/**
 * The health of a Server, and a way to check it again. Only the latest check
 * is shown, so a slow answer from an address the user has since changed
 * never replaces a newer one.
 */
export function useServerHealth() {
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  // Leaving drops any check still waiting for an answer.
  useEffect(() => () => inFlight.current?.abort(), []);

  /** Check `url`; resolves to null when a newer check or leaving dropped it. */
  const check = useCallback(async (url: string = getServerUrl()): Promise<ServerHealth | null> => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setHealth({ state: 'checking', url });
    const result = await checkServerHealth(url, { signal: controller.signal });
    if (controller.signal.aborted) return null;
    inFlight.current = null;
    setHealth(result);
    return result;
  }, []);

  /** Drop the check still waiting for an answer, if any. */
  const cancel = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);

  return { health, check, cancel };
}

/** One line (and a reason when it failed) saying where the Server stands. */
export function ServerHealthLine({ health }: { health: ServerHealth | null }) {
  let body: ReactNode;
  if (health === null || health.state === 'checking') {
    body = (
      <span className="inline-flex items-center gap-1.5 text-theme-text-secondary">
        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
        Checking{health ? ` ${health.url}` : ''}…
      </span>
    );
  } else if (health.state === 'connected') {
    body = (
      <span className="inline-flex items-center gap-1.5 text-theme-status-success-text">
        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden />
        Connected{health.version ? ` (Server ${health.version})` : ''}
      </span>
    );
  } else {
    const Icon = health.state === 'unreachable' ? XCircle : AlertTriangle;
    const color =
      health.state === 'unreachable' ? 'text-theme-status-error-text' : 'text-theme-status-warning-text';
    body = (
      <>
        <span className={`inline-flex items-center gap-1.5 ${color}`}>
          <Icon className="w-3.5 h-3.5" aria-hidden />
          {health.state === 'unreachable' ? "Can't reach" : "Can't use"}
        </span>
        <span className="block mt-1 text-theme-text-secondary">{health.message}</span>
      </>
    );
  }
  return (
    <div role="status" aria-label="Server status" className="text-xs">
      {body}
    </div>
  );
}

/**
 * Asks for a Server address when Studio starts and nothing answers at the
 * one it would use, instead of letting the first preview fail: in External
 * mode, and in Bundled mode when this shell's bundled Server is switched off
 * (auto-start off). Checks once per start, after the session token has
 * loaded, and waits for the "Restore unsaved work?" question if that is open.
 * Hub mode never sees it.
 */
export function ConnectServerPrompt() {
  const loaded = useSettingsStore((s) => s.loaded);
  const updateBackendUrl = useSettingsStore((s) => s.updateBackendUrl);
  const updateExecutionMode = useSettingsStore((s) => s.updateExecutionMode);
  const recoveryOpen = useUIStore((s) => s.sessionRecoveryOpen);

  const [open, setOpen] = useState(false);
  const [bundledOff, setBundledOff] = useState(false);
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const startupChecked = useRef(false);
  const mounted = useRef(true);
  const { health, check } = useServerHealth();
  const urlId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Mounted once the shell has reported, so whether it has a bundled Server
  // is already known (or will stay unknown): only the settings must be in.
  useEffect(() => {
    if (!loaded || startupChecked.current) return;
    startupChecked.current = true;
    const { executionMode, bundledServer } = useSettingsStore.getState();
    const switchedOff = executionMode === 'bundled' && bundledServer === true && !getShellServerUrl();
    if (executionMode !== 'external' && !switchedOff) return;
    void whenAuthInitialized().then(async () => {
      if (!mounted.current) return;
      const current = getServerUrl();
      const result = await check(current);
      if (mounted.current && result?.state === 'unreachable') {
        setUrl(current);
        setBundledOff(switchedOff);
        setOpen(true);
      }
    });
  }, [loaded, check]);

  const target = url.trim() || DEFAULT_SERVER_URL;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await updateBackendUrl(target);
      // Saving an address is choosing External mode, so it sticks.
      await updateExecutionMode('external');
      setBundledOff(false);
      const result = await check(getServerUrl());
      if (result?.state === 'connected') setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open && !recoveryOpen} onOpenChange={(next) => !saving && setOpen(next)}>
      <DialogContent className="max-w-md">
        <div className="flex items-center gap-2 px-4 py-3 pr-10 border-b border-theme-border-primary">
          <PlugZap className="w-5 h-5 text-theme-interactive-accent" aria-hidden />
          <DialogTitle className="text-sm">Connect to a Loom Server</DialogTitle>
        </div>
        <form onSubmit={save} className="p-4 space-y-4">
          <DialogDescription className="text-xs">
            Studio builds workflows; a Loom Server runs them and shows previews.
            {bundledOff
              ? ' The bundled Server is switched off (auto-start is off in Settings > Execution), and nothing answers at the address below. Turn auto-start back on and restart Studio, or enter the address of a Server that is running.'
              : ' Enter the address of your Server.'}{' '}
            You can change it later in Settings &gt; Execution, or switch to Hub there.
          </DialogDescription>
          <div>
            <label htmlFor={urlId} className="block text-xs font-medium mb-1.5 text-theme-text-primary">
              Server URL
            </label>
            <input
              id={urlId}
              type="text"
              inputMode="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={DEFAULT_SERVER_URL}
              autoComplete="url"
              spellCheck={false}
              className="w-full px-3 py-2 text-sm border rounded focus:outline-none focus:ring-1 focus:ring-theme-border-focus bg-theme-bg-input border-theme-border-primary text-theme-text-primary"
            />
          </div>
          <ServerHealthLine health={health} />
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
              disabled={saving}
            >
              Not now
            </Button>
            <Button
              type="button"
              onClick={() => void check(target)}
              disabled={saving || health?.state === 'checking'}
              aria-label="Test the Server URL"
            >
              Test
            </Button>
            <Button type="submit" variant="primary" disabled={saving} aria-label="Save the Server URL">
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Wait after the Server URL changes before checking it, so typing doesn't fire a check per key. */
export const URL_CHECK_DELAY_MS = 500;

/**
 * Settings > Execution status box: which Server Studio uses, whether it
 * answers, and a Test button. Checks when shown and again shortly after the
 * address changes.
 */
export function ServerStatusPanel() {
  const executionMode = useSettingsStore((s) => s.executionMode);
  // Follows the settings as the address is edited.
  const url = useSettingsStore(getServerUrl);
  const { health, check, cancel } = useServerHealth();
  const firstCheck = useRef(true);

  useEffect(() => {
    const delay = firstCheck.current ? 0 : URL_CHECK_DELAY_MS;
    firstCheck.current = false;
    const timer = setTimeout(() => void check(url), delay);
    return () => {
      clearTimeout(timer);
      // An answer for the old address would only be stale.
      cancel();
    };
  }, [url, check, cancel]);

  return (
    <div className="p-3 border rounded bg-theme-bg-secondary border-theme-border-primary">
      <div className="space-y-2 text-xs text-theme-text-primary">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <strong>Status:</strong>
            <div className="mt-1">
              <ServerHealthLine health={health} />
            </div>
          </div>
          <Button
            size="sm"
            onClick={() => void check(url)}
            disabled={health?.state === 'checking'}
            aria-label="Test the connection to the Server"
          >
            Test
          </Button>
        </div>
        <div>
          <strong>Mode:</strong> {executionMode === 'bundled' ? 'Bundled server' : 'External server'}
        </div>
        <div className="truncate" title={url}>
          <strong>Server:</strong> <span className="font-mono">{url}</span>
        </div>
      </div>
    </div>
  );
}
