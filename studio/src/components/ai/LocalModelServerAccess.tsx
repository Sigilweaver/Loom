/**
 * Shown under an OpenAI-compatible Base URL that points at this computer or a
 * local network. The Server's AI proxy refuses such addresses unless they are
 * allowed: with the desktop app's built-in Server the user allows the exact
 * origin here (the app restarts that Server); with any other Server this says
 * what to ask its admin for.
 */

import React, { useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { Checkbox } from '@components/ui/Checkbox';
import { useSettingsStore } from '@state/settingsStore';
import { getServerUrl } from '@api/serverUrl';
import {
  ALLOW_LIST_SETTING,
  DEFAULT_COMPATIBLE_BASE_URL,
  originKind,
  upstreamOrigin,
  usesBuiltInServer,
  useLocalModelServers,
} from '../../ai/localModels';

interface LocalModelServerAccessProps {
  /** The Base URL as typed (empty: the default local address). */
  baseUrl: string;
}

const LocalModelServerAccess: React.FC<LocalModelServerAccessProps> = ({ baseUrl }) => {
  // Subscribed so this follows the Server URL and execution mode.
  useSettingsStore((st) => st.backend.url);
  useSettingsStore((st) => st.executionMode);
  const builtIn = usesBuiltInServer();
  const { origins, loaded, saving, error, load, setAllowed } = useLocalModelServers();

  useEffect(() => {
    if (builtIn && !loaded) void load();
  }, [builtIn, loaded, load]);

  const origin = upstreamOrigin(baseUrl || DEFAULT_COMPATIBLE_BASE_URL);
  if (!origin) return null;
  const kind = originKind(origin);
  if (kind === 'other') return null;

  if (!builtIn) {
    return (
      <p className="mt-1.5 text-xs text-theme-text-tertiary" data-testid="local-model-server-note">
        The Server at {getServerUrl()} reaches {kind === 'loopback' ? 'local' : 'private network'} addresses
        only if its admin has added {origin} to {ALLOW_LIST_SETTING}.
        {kind === 'loopback' && ' Here localhost means the computer that Server runs on, not this one.'}
        {' '}Test Connection shows whether it can reach the model server.
      </p>
    );
  }

  const allowed = origins.includes(origin);
  const others = origins.filter((o) => o !== origin);
  const description = kind === 'loopback'
    ? `Lets Loom's built-in Server send AI requests to the model server on this computer at ${origin}. Nothing else on this computer is opened up.`
    : `${origin} is on your local network, not this computer. Allow it only if you run that model server on a network you trust: your prompts and workflow context are sent to it.`;

  return (
    <div className="mt-2 space-y-1.5 rounded border border-theme-border-secondary p-2.5" data-testid="local-model-server-access">
      <Checkbox
        checked={allowed}
        disabled={!loaded || saving}
        onCheckedChange={(checked) => void setAllowed(origin, checked === true)}
        label="Allow this local model server"
        description={description}
      />
      <p className="text-xs text-theme-text-tertiary">
        Changing this restarts the built-in Server, which stops a workflow that is running.
      </p>
      {saving && (
        <p className="flex items-center gap-1.5 text-xs text-theme-text-secondary" role="status">
          <Loader2 className="w-3 h-3 animate-spin" aria-hidden />
          Restarting the built-in Server...
        </p>
      )}
      {error && <p className="text-xs text-theme-status-error-text" role="alert">{error}</p>}
      {others.length > 0 && (
        <div className="pt-1 text-xs text-theme-text-tertiary">
          Also allowed:
          <ul className="mt-0.5 space-y-0.5">
            {others.map((other) => (
              <li key={other} className="flex items-center gap-2">
                <span className="font-mono text-theme-text-secondary">{other}</span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void setAllowed(other, false)}
                  className="text-theme-text-secondary underline hover:text-theme-text-primary disabled:opacity-40"
                  aria-label={`Stop allowing ${other}`}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export default LocalModelServerAccess;
