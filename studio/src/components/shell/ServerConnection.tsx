/**
 * Server connection UI: the live health of the Server Studio uses, shown in
 * Settings > Execution, and the "Connect to a Server" prompt shown at start
 * when Studio is in External mode and nothing answers at the Server URL.
 */

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CheckCircle2, Loader2, PlugZap, XCircle, AlertTriangle } from 'lucide-react';
import { checkServerHealth, type ServerHealth } from '@api/serverHealth';
import { DEFAULT_SERVER_URL, getServerUrl } from '@api/serverUrl';
import { useSettingsStore } from '@state/settingsStore';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui';

/**
 * The health of a Server, and a way to check it again. Only the latest check
 * is shown, so a slow answer from an address the user has since changed
 * never replaces a newer one.
 */
export function useServerHealth() {
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const latest = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const check = useCallback(async (url: string = getServerUrl()): Promise<ServerHealth> => {
    const id = ++latest.current;
    setHealth({ state: 'checking', url });
    const result = await checkServerHealth(url);
    if (mounted.current && id === latest.current) setHealth(result);
    return result;
  }, []);

  return { health, check };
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
    <div role="status" aria-live="polite" aria-label="Server status" className="text-xs">
      {body}
    </div>
  );
}

/**
 * Asks for a Server address when Studio starts in External mode and nothing
 * answers at the configured one, instead of letting the first preview fail.
 * Checks once per start; Bundled and Hub modes never see it.
 */
export function ConnectServerPrompt() {
  const loaded = useSettingsStore((s) => s.loaded);
  const bundledServer = useSettingsStore((s) => s.bundledServer);
  const executionMode = useSettingsStore((s) => s.executionMode);
  const savedUrl = useSettingsStore((s) => s.backend.url);
  const updateBackendUrl = useSettingsStore((s) => s.updateBackendUrl);
  const updateExecutionMode = useSettingsStore((s) => s.updateExecutionMode);

  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const startupChecked = useRef(false);
  const { health, check } = useServerHealth();
  const urlId = useId();

  const ready = loaded && bundledServer !== null;
  useEffect(() => {
    if (!ready || startupChecked.current) return;
    startupChecked.current = true;
    if (executionMode !== 'external') return;
    const current = getServerUrl();
    void check(current).then((result) => {
      if (result.state === 'unreachable') {
        setUrl(savedUrl.trim() || current);
        setOpen(true);
      }
    });
  }, [ready, executionMode, savedUrl, check]);

  const target = url.trim() || DEFAULT_SERVER_URL;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await updateBackendUrl(target);
      // Saving an address is choosing External mode, so it sticks.
      await updateExecutionMode('external');
      const result = await check(getServerUrl());
      if (result.state === 'connected') setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
      <DialogContent className="max-w-md">
        <div className="flex items-center gap-2 px-4 py-3 pr-10 border-b border-theme-border-primary">
          <PlugZap className="w-5 h-5 text-theme-interactive-accent" aria-hidden />
          <DialogTitle className="text-sm">Connect to a Loom Server</DialogTitle>
        </div>
        <form onSubmit={save} className="p-4 space-y-4">
          <DialogDescription className="text-xs">
            Studio builds workflows; a Loom Server runs them and shows previews. Enter the
            address of your Server. You can change it later in Settings &gt; Execution, or
            switch to Hub there.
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
              disabled={saving}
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
  // Subscribed so the address below follows the setting as it is edited.
  useSettingsStore((s) => s.backend.url);
  const { health, check } = useServerHealth();
  const url = getServerUrl();
  const firstCheck = useRef(true);

  useEffect(() => {
    const delay = firstCheck.current ? 0 : URL_CHECK_DELAY_MS;
    firstCheck.current = false;
    const timer = setTimeout(() => void check(url), delay);
    return () => clearTimeout(timer);
  }, [url, check]);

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
