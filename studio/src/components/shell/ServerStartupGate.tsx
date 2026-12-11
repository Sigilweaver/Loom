/**
 * Holds the app back until the Server the desktop shell starts is ready.
 *
 * The desktop window opens at once. While the bundled Server starts (a first
 * start can take a while: the server unpacks, the disk cache is cold,
 * antivirus scans it) this shows a "starting" screen instead of a blank or
 * frozen window. When the shell runs no Server (browser build, Client build,
 * development) it renders the app straight away.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { platform, type BackendStatus } from '@platform';
import { setShellServerUrl } from '@api/serverUrl';

/** How often the shell is asked while the Server starts. */
export const STATUS_POLL_MS = 250;

interface ServerStartupGateProps {
  children: ReactNode;
}

export function ServerStartupGate({ children }: ServerStartupGateProps) {
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      const next = await platform.backend.status();
      if (cancelled) return;
      setShellServerUrl(next.state === 'ready' ? next.url : null);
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
  }, []);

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
    return (
      <StartupScreen>
        <h1 className="text-base font-medium text-theme-text-primary">The Loom server could not start</h1>
        <p className="mt-3 text-sm text-theme-text-secondary whitespace-pre-wrap">{status.message}</p>
      </StartupScreen>
    );
  }

  return <>{children}</>;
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
