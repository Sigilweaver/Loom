/**
 * Hub workflow dialogs: Open from Hub, Save to Hub as, and the sign-in that
 * either may need first. Mounted once in App; shown through useHubWorkflowUI.
 */

import React, { useEffect, useId, useMemo, useState } from 'react';
import { AlertCircle, Loader2, Search } from 'lucide-react';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui';
import { HubError, type HubWorkflowSummary } from '../../api/hub';
import {
  expireHubSignIn,
  listHubWorkflows,
  openHubWorkflow,
  saveActiveTabToHubAs,
  showOpenFromHub,
  useHubWorkflowUI,
} from '@state/hubWorkflows';
import { useSettingsStore } from '@state/settingsStore';
import { useTabStore } from '@state/tabStore';
import { useWorkflowStore } from '@state/workflowStore';
import HubLoginDialog from './HubLoginDialog';

const INPUT_CLASS =
  'w-full px-3 py-2 text-sm rounded focus:outline-none focus:ring-1 focus:ring-theme-border-focus bg-theme-bg-input border border-theme-border-primary text-theme-text-primary';

/** "3 minutes ago"-style time, with the full date in a tooltip. */
function relativeTime(iso: string, now: number = Date.now()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const seconds = Math.round((now - then) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 365 * 24 * 3600],
    ['month', 30 * 24 * 3600],
    ['day', 24 * 3600],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return format.format(-Math.round(seconds / size), unit);
  }
  return format.format(0, 'second');
}

function matches(workflow: HubWorkflowSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    workflow.name,
    workflow.description,
    workflow.uploaded_by,
    workflow.folder_path,
    ...workflow.tags,
  ]
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).every((word) => haystack.includes(word));
}

// =============================================================================
// Open from Hub
// =============================================================================

export const HubOpenDialog: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const [workflows, setWorkflows] = useState<HubWorkflowSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  const searchId = useId();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setWorkflows(null);
    setError(null);
    setQuery('');
    listHubWorkflows()
      .then((list) => {
        if (cancelled) return;
        // Most recently changed first.
        setWorkflows([...list].sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof HubError && err.statusCode === 401) {
          // The sign-in expired: sign in again, then come back here.
          onClose();
          void expireHubSignIn(() => void showOpenFromHub());
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
    // Load once per opening; onClose changes on every render of the host.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const shown = useMemo(
    () => (workflows ?? []).filter((w) => matches(w, query)),
    [workflows, query],
  );

  const handleOpen = async (workflow: HubWorkflowSummary) => {
    setOpening(workflow.id);
    const opened = await openHubWorkflow(workflow);
    setOpening(null);
    if (opened) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !opening) onClose(); }}>
      <DialogContent className="max-w-xl">
        <div className="px-4 py-3 pr-10 border-b border-theme-border-primary">
          <DialogTitle className="text-sm">Open from Hub</DialogTitle>
          <DialogDescription className="text-xs text-theme-text-tertiary">
            Workflows on the Hub that you can open. It opens at its newest revision.
          </DialogDescription>
        </div>
        <div className="p-4 space-y-3">
          <div className="relative">
            <Search className="absolute w-4 h-4 -translate-y-1/2 left-2.5 top-1/2 text-theme-text-tertiary" aria-hidden />
            <label htmlFor={searchId} className="sr-only">Search Hub workflows</label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name, owner, folder or tag"
              className={`${INPUT_CLASS} pl-8`}
              autoFocus
            />
          </div>

          {error && (
            <div role="alert" className="flex items-start gap-2 p-3 rounded bg-theme-status-error-bg border border-theme-status-error-border">
              <AlertCircle className="w-4 h-4 text-theme-status-error-text flex-shrink-0 mt-0.5" aria-hidden />
              <span className="text-sm text-theme-status-error-text">Could not list Hub workflows: {error}</span>
            </div>
          )}

          {!workflows && !error && (
            <div role="status" className="flex items-center gap-2 py-6 justify-center text-sm text-theme-text-tertiary">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
              Loading workflows...
            </div>
          )}

          {workflows && shown.length === 0 && (
            <p className="py-6 text-sm text-center text-theme-text-tertiary">
              {workflows.length === 0
                ? 'No workflows on the Hub yet. Use Save to Hub as to upload one.'
                : 'No workflows match your search.'}
            </p>
          )}

          {workflows && shown.length > 0 && (
            <ul aria-label="Hub workflows" className="overflow-y-auto border rounded max-h-80 border-theme-border-primary divide-y divide-theme-border-secondary">
              {shown.map((w) => (
                <li key={w.id}>
                  <button
                    type="button"
                    onClick={() => void handleOpen(w)}
                    disabled={opening !== null}
                    className="w-full px-3 py-2 text-left transition-colors hover:bg-theme-bg-secondary focus-visible:outline-none focus-visible:bg-theme-bg-secondary disabled:opacity-60"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm font-medium truncate text-theme-text-primary">{w.name}</span>
                      {opening === w.id ? (
                        <Loader2 className="w-4 h-4 animate-spin text-theme-text-tertiary" aria-label="Opening" />
                      ) : (
                        <span className="text-xs shrink-0 text-theme-text-tertiary" title={new Date(w.updated_at).toLocaleString()}>
                          {relativeTime(w.updated_at)}
                        </span>
                      )}
                    </div>
                    <div className="text-xs truncate text-theme-text-tertiary">
                      {w.uploaded_by}
                      {w.folder_path && w.folder_path !== '/' ? ` · ${w.folder_path}` : ''}
                      {w.description ? ` · ${w.description}` : ''}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex justify-end pt-1">
            <Button variant="secondary" onClick={onClose} disabled={opening !== null}>
              Cancel
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

// =============================================================================
// Save to Hub as
// =============================================================================

export const HubSaveAsDialog: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const workflowName = useWorkflowStore((s) => s.workflowMeta.name);
  const saving = useHubWorkflowUI((s) => s.saving);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('/');
  const [message, setMessage] = useState('');
  const nameId = useId();
  const folderId = useId();
  const messageId = useId();

  useEffect(() => {
    if (!open) return;
    setName(workflowName);
    setFolder('/');
    setMessage('');
    // Fill in once per opening, not on every rename while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const saved = await saveActiveTabToHubAs({ name, folderPath: folder, message });
    if (saved) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <DialogContent className="max-w-md">
        <div className="px-4 py-3 pr-10 border-b border-theme-border-primary">
          <DialogTitle className="text-sm">Save to Hub as</DialogTitle>
          <DialogDescription className="text-xs text-theme-text-tertiary">
            Uploads this workflow as a new Hub workflow. After that, Save adds revisions to it.
          </DialogDescription>
        </div>
        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          <div>
            <label htmlFor={nameId} className="block text-xs font-medium mb-1.5 text-theme-text-primary">
              Name
            </label>
            <input
              id={nameId}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={INPUT_CLASS}
              autoFocus
              disabled={saving}
            />
          </div>
          <div>
            <label htmlFor={folderId} className="block text-xs font-medium mb-1.5 text-theme-text-primary">
              Folder
            </label>
            <input
              id={folderId}
              type="text"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
              placeholder="/"
              disabled={saving}
            />
          </div>
          <div>
            <label htmlFor={messageId} className="block text-xs font-medium mb-1.5 text-theme-text-primary">
              Note (optional)
            </label>
            <input
              id={messageId}
              type="text"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className={INPUT_CLASS}
              placeholder="Initial upload"
              disabled={saving}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={saving || !name.trim()}>
              {saving && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
              {saving ? 'Saving...' : 'Save to Hub'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};

// =============================================================================
// Host
// =============================================================================

export const HubWorkflowDialogs: React.FC = () => {
  const dialog = useHubWorkflowUI((s) => s.dialog);
  const setDialog = useHubWorkflowUI((s) => s.setDialog);
  const loginOpen = useHubWorkflowUI((s) => s.loginOpen);
  const finishLogin = useHubWorkflowUI((s) => s.finishLogin);
  const hasTab = useTabStore((s) => s.activeTabId !== null);
  const hubUrl = useSettingsStore((s) => s.hub.url);

  return (
    <>
      <HubOpenDialog open={dialog === 'open' && !!hubUrl} onClose={() => setDialog(null)} />
      <HubSaveAsDialog open={dialog === 'saveAs' && hasTab && !!hubUrl} onClose={() => setDialog(null)} />
      <HubLoginDialog
        isOpen={loginOpen}
        onClose={() => {
          // Closing after a sign-in already ran finishLogin(true).
          if (useHubWorkflowUI.getState().loginOpen) finishLogin(false);
        }}
        onSuccess={() => finishLogin(true)}
      />
    </>
  );
};

export default HubWorkflowDialogs;
