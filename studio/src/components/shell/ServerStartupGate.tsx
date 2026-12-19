/**
 * Holds the app back until the Server the desktop shell starts is ready.
 *
 * The desktop window opens at once. While the bundled Server starts (a first
 * start can take a while: the server unpacks, the disk cache is cold,
 * antivirus scans it) this shows a "starting" screen instead of a blank or
 * frozen window. When the shell runs no Server (browser build, Client build,
 * development) it renders the app straight away. When the Server could not
 * start it says why, shows the Server's last output, and offers Retry.
 *
 * It also tells the settings whether this shell has a bundled Server, so a
 * shell without one starts in External mode, and once the app is up it asks
 * for a Server address if Studio is in External mode and nothing answers.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { platform, type BackendStatus } from '@platform';
import { hasBundledServer } from '../../platform/types';
import { setShellServerUrl } from '@api/serverUrl';
import { useSettingsStore } from '@state/settingsStore';
import { Button } from '../ui';
import { ConnectServerPrompt } from './ServerConnection';

/** How often the shell is asked while the Server starts. */
export const STATUS_POLL_MS = 250;

interface ServerStartupGateProps {
  children: ReactNode;
}

export function ServerStartupGate({ children }: ServerStartupGateProps) {
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [seconds, setSeconds] = useState(0);
  // Each start (the first, then each Retry) polls the shell afresh.
  const [round, setRound] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      const next = await platform.backend.status();
      if (cancelled) return;
      setShellServerUrl(next.state === 'ready' ? next.url : null);
      // Unknown (an older shell, or the status call failed): keep the stored mode.
      const bundled = hasBundledServer(next);
      if (bundled !== null) useSettingsStore.getState().setBundledServer(bundled);
      setStatus(next);
      if (next.state === 'starting') {
        timer = setTimeout(poll, STATUS_POLL_MS);
      }
    };
    void poll();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [round]);

  const retry = async () => {
    setStatus({ state: 'starting' });
    setSeconds(0);
    await platform.backend.retry();
    setRound((r) => r + 1);
  };

  const starting = status?.state === 'starting';
  useEffect(() => {
    if (!starting) return;
    const started = Date.now();
    const tick = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(tick);
  }, [starting]);

  // The first answer comes back within milliseconds.
  if (status === null) return null;

  if (status.state === 'starting') {
    return (
      <StartupScreen busy>
        <div className="flex items-center gap-3">
          <Loader2 className="w-5 h-5 animate-spin text-theme-text-secondary" aria-hidden />
          <h1 className="text-base font-medium text-theme-text-primary">Starting the Loom server</h1>
        </div>
        <p className="mt-3 text-sm text-theme-text-secondary">
          The first start after an install or update can take up to a minute.
        </p>
        {seconds >= 5 && (
          <p className="mt-1 text-xs text-theme-text-tertiary">{seconds} seconds</p>
        )}
      </StartupScreen>
    );
  }

  if (status.state === 'failed') {
    return <StartupFailure message={status.message} output={status.output ?? []} onRetry={retry} />;
  }

  return (
    <>
      {children}
      <ConnectServerPrompt />
    </>
  );
}

function StartupScreen({ children, busy = false }: { children: ReactNode; busy?: boolean }) {
  return (
    <main
      className="flex flex-col items-center justify-center min-h-screen bg-theme-surface-page p-8"
      aria-live="polite"
      aria-busy={busy}
    >
      <div className="max-w-md w-full bg-theme-surface-elevated rounded-lg border border-theme-border-primary p-6">
        {children}
      </div>
    </main>
  );
}

type CopyState = 'idle' | 'copied' | 'failed';

function StartupFailure({
  message,
  output,
  onRetry,
}: {
  message: string;
  output: string[];
  onRetry: () => void;
}) {
  const [copy, setCopy] = useState<CopyState>('idle');

  const copyDetails = async () => {
    const details = output.length > 0 ? `${message}\n\nServer output:\n${output.join('\n')}` : message;
    try {
      await navigator.clipboard.writeText(details);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };

  return (
    <StartupScreen>
      <h1 className="text-base font-medium text-theme-text-primary">The Loom server could not start</h1>
      <p className="mt-3 text-sm text-theme-text-secondary whitespace-pre-wrap">{message}</p>
      {output.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-theme-text-secondary">
            Server output ({output.length} {output.length === 1 ? 'line' : 'lines'})
          </summary>
          <pre
            className="mt-2 max-h-64 overflow-auto rounded border border-theme-border-primary bg-theme-surface-page p-2 text-xs text-theme-text-secondary whitespace-pre-wrap select-text"
            aria-label="Server output"
          >
            {output.join('\n')}
          </pre>
        </details>
      )}
      <div className="mt-4 flex items-center gap-2">
        <Button variant="primary" onClick={onRetry}>
          Retry
        </Button>
        <Button onClick={() => void copyDetails()}>{copy === 'copied' ? 'Copied' : 'Copy details'}</Button>
      </div>
      {copy === 'failed' && (
        <p className="mt-2 text-xs text-theme-text-tertiary" role="status">
          Could not copy. Select the text above instead.
        </p>
      )}
    </StartupScreen>
  );
}
