/**
 * Named conversations for the active workflow tab: pick one, start a new
 * one, rename or delete the current one. Switching is disabled while the
 * assistant is working.
 */

import React, { useState } from 'react';
import { Check, MessageSquarePlus, Pencil, Trash2, X } from 'lucide-react';
import { useAIStore } from '@state/aiStore';
import { confirmAction } from '@state/confirmStore';

const ThreadPicker: React.FC = () => {
  const threads = useAIStore((s) => s.threads);
  const activeThreadId = useAIStore((s) => s.activeThreadId);
  const isGenerating = useAIStore((s) => s.isGenerating);
  // Re-sort when messages change so the newest conversation is listed first.
  useAIStore((s) => s.messages.length);
  const [editing, setEditing] = useState<string | null>(null);

  const sorted = useAIStore.getState().getThreads();
  const active = threads.find((t) => t.id === activeThreadId);
  const busyTitle = 'Wait for the assistant to finish, or stop it, to change conversations.';

  if (editing !== null && active) {
    const save = () => {
      useAIStore.getState().renameThread(active.id, editing);
      setEditing(null);
    };
    return (
      <form
        className="flex items-center gap-1 min-w-0 flex-1"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input
          autoFocus
          aria-label="Conversation name"
          value={editing}
          maxLength={80}
          onChange={(e) => setEditing(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEditing(null);
          }}
          className="min-w-0 flex-1 px-1.5 py-0.5 text-xs rounded border border-theme-border-primary bg-theme-bg-input text-theme-text-primary"
        />
        <button type="submit" className="p-1 rounded hover:bg-theme-surface-hover" title="Save name">
          <Check className="w-3 h-3 text-theme-text-tertiary" />
        </button>
        <button type="button" onClick={() => setEditing(null)} className="p-1 rounded hover:bg-theme-surface-hover" title="Cancel">
          <X className="w-3 h-3 text-theme-text-tertiary" />
        </button>
      </form>
    );
  }

  return (
    <div className="flex items-center gap-0.5 min-w-0 flex-1">
      <select
        aria-label="Conversation"
        value={activeThreadId}
        disabled={isGenerating}
        title={isGenerating ? busyTitle : 'Conversations in this tab'}
        onChange={(e) => useAIStore.getState().switchThread(e.target.value)}
        className="min-w-0 flex-1 max-w-[180px] truncate px-1 py-0.5 text-xs rounded border border-theme-border-primary bg-theme-surface-page text-theme-text-primary disabled:opacity-60"
      >
        {sorted.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
            {t.messages.length > 0 ? ` (${t.messages.length})` : ''}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => useAIStore.getState().newThread()}
        disabled={isGenerating}
        className="p-1 rounded hover:bg-theme-surface-hover disabled:opacity-50"
        title={isGenerating ? busyTitle : 'New conversation'}
      >
        <MessageSquarePlus className="w-3 h-3 text-theme-text-tertiary" />
      </button>
      <button
        type="button"
        onClick={() => active && setEditing(active.name)}
        className="p-1 rounded hover:bg-theme-surface-hover"
        title="Rename conversation"
      >
        <Pencil className="w-3 h-3 text-theme-text-tertiary" />
      </button>
      {threads.length > 1 && (
        <button
          type="button"
          disabled={isGenerating}
          onClick={async () => {
            if (!active) return;
            const ok = await confirmAction({
              title: `Delete "${active.name}"?`,
              message: 'Its messages are removed from this tab. Canvas changes it made stay.',
              confirmLabel: 'Delete conversation',
              destructive: true,
            });
            if (ok) useAIStore.getState().deleteThread(active.id);
          }}
          className="p-1 rounded hover:bg-theme-surface-hover disabled:opacity-50"
          title={isGenerating ? busyTitle : 'Delete conversation'}
        >
          <Trash2 className="w-3 h-3 text-theme-text-tertiary" />
        </button>
      )}
    </div>
  );
};

export default ThreadPicker;
