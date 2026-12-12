/**
 * Pinned tools in the AI chat panel: a Pin menu that lists the tools of the
 * current workflow (with a shortcut for the selected tool) and chips for the
 * pinned ones, each with Unpin. Pinned tools' settings and known columns are
 * added to the assistant's context on every turn.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Check, Pin, X } from 'lucide-react';
import type { Tool } from '@domain/workflow/entities/workflow';
import { useWorkflowStore } from '@state/workflowStore';
import { MAX_PINNED_TOOLS, pinTool, unpinTool, usePinnedTools } from '../../ai/pins';

/** "Filter (Adults) [f1234567]" */
export function pinLabel(tool: Pick<Tool, 'id' | 'type' | 'comment'>): string {
  return `${tool.type}${tool.comment ? ` (${tool.comment})` : ''} [${tool.id.slice(0, 8)}]`;
}

export const PinMenu: React.FC = () => {
  const tools = useWorkflowStore((s) => s.tools);
  const selected = useWorkflowStore((s) => s.selectedTool);
  const pinned = usePinnedTools();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const pinnedIds = new Set(pinned.map((t) => t.id));
  const full = pinned.length >= MAX_PINNED_TOOLS;
  const selectedTool = selected ? tools.find((t) => t.id === selected.id) : undefined;

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [open]);

  const toggle = (toolId: string) => {
    if (pinnedIds.has(toolId)) {
      unpinTool(toolId);
      setNotice(null);
      return;
    }
    const result = pinTool(toolId);
    setNotice(result.ok ? null : result.reason);
  };

  return (
    <div
      ref={rootRef}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={tools.length === 0}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Pin tools to the conversation"
        title={tools.length === 0
          ? 'Add tools to the canvas first'
          : 'Pin tools so their settings and columns stay in the assistant\'s context'}
        className="flex items-center gap-1 px-1.5 py-0.5 text-xs rounded hover:bg-theme-surface-hover text-theme-text-secondary disabled:opacity-50"
      >
        <Pin aria-hidden className="w-3 h-3" />
        Pin
        {pinned.length > 0 && <span className="text-theme-text-tertiary">{pinned.length}</span>}
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Tools to pin"
          className="absolute right-0 z-20 mt-1 w-64 max-h-72 overflow-y-auto rounded border border-theme-border-primary bg-theme-surface-elevated shadow-lg py-1"
        >
          {selectedTool && !pinnedIds.has(selectedTool.id) && (
            <button
              type="button"
              role="menuitem"
              disabled={full}
              onClick={() => toggle(selectedTool.id)}
              className="block w-full px-3 py-1.5 text-xs text-left font-medium text-theme-text-primary hover:bg-theme-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Pin the selected tool: {pinLabel(selectedTool)}
            </button>
          )}
          <div className="px-3 py-1 text-[10px] text-theme-text-tertiary">
            {pinned.length} of {MAX_PINNED_TOOLS} pinned
          </div>
          {tools.map((t) => {
            const isPinned = pinnedIds.has(t.id);
            return (
              <button
                key={t.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={isPinned}
                disabled={!isPinned && full}
                onClick={() => toggle(t.id)}
                className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-left text-theme-text-primary hover:bg-theme-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span aria-hidden className="w-3 flex-shrink-0 text-theme-interactive-accent">
                  {isPinned && <Check className="w-3 h-3" />}
                </span>
                <span className="truncate">{pinLabel(t)}</span>
              </button>
            );
          })}
          {notice && (
            <div role="alert" className="px-3 py-1 text-[11px] text-theme-status-error-text">{notice}</div>
          )}
        </div>
      )}
    </div>
  );
};

export const PinnedToolChips: React.FC = () => {
  const pinned = usePinnedTools();
  if (pinned.length === 0) return null;
  return (
    <ul
      aria-label="Pinned tools"
      className="flex flex-wrap items-center gap-1 px-3 py-1 border-b border-theme-border-primary bg-theme-surface-page"
    >
      {pinned.map((t) => {
        const label = pinLabel(t);
        return (
          <li
            key={t.id}
            className="flex items-center gap-1 max-w-[200px] pl-1.5 pr-0.5 py-0.5 text-[11px] rounded-full border border-theme-border-primary bg-theme-surface-elevated text-theme-text-secondary"
            title={`${label}: its settings and known columns are sent with every message`}
          >
            <Pin aria-hidden className="w-2.5 h-2.5 flex-shrink-0 text-theme-interactive-accent" />
            <span className="truncate">{label}</span>
            <button
              type="button"
              onClick={() => unpinTool(t.id)}
              aria-label={`Unpin ${label}`}
              title="Unpin"
              className="p-0.5 rounded-full hover:bg-theme-surface-hover"
            >
              <X aria-hidden className="w-2.5 h-2.5" />
            </button>
          </li>
        );
      })}
    </ul>
  );
};
