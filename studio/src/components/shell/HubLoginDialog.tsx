/**
 * Hub Login Dialog
 *
 * Modal dialog for signing in to the Hub, with a username and password or
 * with a personal API token (for accounts that sign in to the Hub through
 * single sign-on and have no password).
 */

import React, { useId, useState } from 'react';
import { Globe, AlertCircle, Loader2 } from 'lucide-react';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui';
import { HubError, initHubClient, clearHubClient, HUB_API_TOKEN_PREFIX } from '../../api/hub';
import { useSettingsStore } from '../../state/settingsStore';

interface HubLoginDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

type SignInMethod = 'password' | 'token';

const INPUT_CLASS =
  'w-full px-3 py-2 text-sm rounded focus:outline-none focus:ring-1 focus:ring-theme-border-focus bg-theme-bg-input border border-theme-border-primary text-theme-text-primary';

export const HubLoginDialog: React.FC<HubLoginDialogProps> = ({ isOpen, onClose, onSuccess }) => {
  const { hub } = useSettingsStore();
  const [method, setMethod] = useState<SignInMethod>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [apiToken, setApiToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const usernameId = useId();
  const passwordId = useId();
  const tokenId = useId();
  const tokenHintId = useId();

  const canSubmit =
    !!hub.url && (method === 'password' ? !!username && !!password : !!apiToken.trim());

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const client = initHubClient({
        url: hub.url,
        sessionToken: null,
      });

      const result =
        method === 'password'
          ? await client.login(username, password)
          : await client.loginWithToken(apiToken);

      // The store keeps the token for this session, and for later ones only
      // while Remember login is on.
      await useSettingsStore.getState().updateHubSessionToken(result.token);

      setPassword('');
      setApiToken('');
      onSuccess();
      onClose();
    } catch (err) {
      if (err instanceof HubError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Login failed');
      }
      // Clear the failed client
      clearHubClient();
    } finally {
      setLoading(false);
    }
  };

  const switchMethod = (next: SignInMethod) => {
    setMethod(next);
    setError(null);
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !loading) onClose(); }}>
      <DialogContent className="max-w-md">
        {/* Header */}
        <div className="flex items-center gap-2 px-4 py-3 pr-10 border-b border-theme-border-primary">
          <Globe className="w-5 h-5 text-theme-interactive-accent" aria-hidden />
          <DialogTitle className="text-sm">Login to Hub</DialogTitle>
        </div>

        {/* Content */}
        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          {/* Hub URL display */}
          <div className="p-3 rounded bg-theme-bg-secondary border border-theme-border-secondary">
            <DialogDescription className="text-xs text-theme-text-tertiary">Connecting to</DialogDescription>
            <div className="text-sm text-theme-text-primary font-mono truncate">
              {hub.url || '(No Hub URL configured)'}
            </div>
          </div>

          {/* Sign-in method */}
          <div
            role="group"
            aria-label="Sign-in method"
            className="flex overflow-hidden border rounded border-theme-border-primary"
          >
            {([
              { id: 'password', label: 'Username and password' },
              { id: 'token', label: 'API token' },
            ] as const).map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={method === id}
                disabled={loading}
                onClick={() => switchMethod(id)}
                className={`flex-1 px-3 py-1.5 text-xs font-medium transition-colors ${method === id
                    ? 'bg-theme-interactive-accent text-theme-text-on-accent'
                    : 'bg-theme-bg-secondary text-theme-text-secondary hover:bg-theme-bg-tertiary'
                  }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Error message */}
          {error && (
            <div role="alert" className="flex items-start gap-2 p-3 rounded bg-theme-status-error-bg border border-theme-status-error-border">
              <AlertCircle className="w-4 h-4 text-theme-status-error-text flex-shrink-0 mt-0.5" aria-hidden />
              <span className="text-sm text-theme-status-error-text">{error}</span>
            </div>
          )}

          {method === 'password' ? (
            <>
              {/* Username */}
              <div>
                <label htmlFor={usernameId} className="block text-xs font-medium mb-1.5 text-theme-text-primary">
                  Username
                </label>
                <input
                  id={usernameId}
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className={INPUT_CLASS}
                  placeholder="Enter username"
                  autoFocus
                  disabled={loading}
                />
              </div>

              {/* Password */}
              <div>
                <label htmlFor={passwordId} className="block text-xs font-medium mb-1.5 text-theme-text-primary">
                  Password
                </label>
                <input
                  id={passwordId}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={INPUT_CLASS}
                  placeholder="Enter password"
                  disabled={loading}
                />
              </div>
            </>
          ) : (
            <div>
              <label htmlFor={tokenId} className="block text-xs font-medium mb-1.5 text-theme-text-primary">
                API token
              </label>
              <input
                id={tokenId}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={apiToken}
                onChange={(e) => setApiToken(e.target.value)}
                aria-describedby={tokenHintId}
                className={`${INPUT_CLASS} font-mono`}
                placeholder={`${HUB_API_TOKEN_PREFIX}...`}
                autoFocus
                disabled={loading}
              />
              <p id={tokenHintId} className="mt-1.5 text-xs text-theme-text-tertiary">
                For accounts that sign in with single sign-on. Create a token in the Hub web app:
                open your account menu at the foot of the sidebar and choose API tokens. Pick
                write access to save and run workflows; a read-only token can only open them.
                {hub.url && (
                  <>
                    {' '}
                    <a
                      href={hub.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline text-theme-interactive-accent"
                    >
                      Open the Hub
                    </a>
                  </>
                )}
              </p>
            </div>
          )}

          {/* Actions */}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={onClose} disabled={loading}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={loading || !canSubmit}
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
              {loading ? 'Logging in...' : 'Login'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default HubLoginDialog;
