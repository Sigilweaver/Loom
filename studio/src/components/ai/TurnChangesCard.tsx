/**
 * What one agent turn changed on the canvas, as a before/after diff, with a
 * button that reverts the whole turn through Undo history.
 */

import React, { useState } from 'react';
import { Undo2 } from 'lucide-react';
import type { ChatMessage, ConfigFieldChange } from '@state/aiStore';
import { useWorkflowStore } from '@state/workflowStore';
import { useHistoryStore } from '@state/historyStore';
import { useAIStore } from '@state/aiStore';
import { turnUndoBlocker, undoTurn } from '../../ai/turnChanges';

interface TurnChangesCardProps {
  messageId: string;
  changes: NonNullable<ChatMessage['changes']>;
}

const MAX_LISTED = 6;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function Listed<T>({ items, render, expanded }: { items: T[]; render: (item: T, i: number) => React.ReactNode; expanded: boolean }) {
  const shown = expanded ? items : items.slice(0, MAX_LISTED);
  return (
    <>
      {shown.map(render)}
      {!expanded && items.length > MAX_LISTED && (
        <li className="text-theme-text-tertiary">and {items.length - MAX_LISTED} more</li>
      )}
    </>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="font-medium text-theme-text-secondary">{label}</span>
      <ul className="ml-1 space-y-0.5">{children}</ul>
    </div>
  );
}

function SignedLine({ sign, text, tone }: { sign: string; text: string; tone: 'added' | 'removed' | 'changed' }) {
  const color =
    tone === 'added' ? 'text-theme-status-success-text' : tone === 'removed' ? 'text-theme-status-error-text' : 'text-theme-text-primary';
  return (
    <li className={`truncate font-mono ${color}`} title={text}>
      {sign} {text}
    </li>
  );
}

function FieldDiff({ field }: { field: ConfigFieldChange }) {
  return (
    <div className="ml-3 font-mono break-all" data-testid="field-diff">
      <span className="text-theme-text-secondary">{field.key}: </span>
      {field.before !== undefined ? (
        <span className="line-through text-theme-status-error-text" title="Before">{field.before}</span>
      ) : (
        <span className="text-theme-text-tertiary">(not set)</span>
      )}
      <span className="text-theme-text-tertiary"> {'->'} </span>
      {field.after !== undefined ? (
        <span className="text-theme-status-success-text" title="After">{field.after}</span>
      ) : (
        <span className="text-theme-text-tertiary">(removed)</span>
      )}
    </div>
  );
}

const TurnChangesCard: React.FC<TurnChangesCardProps> = ({ messageId, changes }) => {
  // Re-render when the canvas or history changes so the Revert state is current.
  useWorkflowStore((s) => s.tools);
  useWorkflowStore((s) => s.wires);
  useWorkflowStore((s) => s.workflowMeta);
  useHistoryStore((s) => s.past);
  useAIStore((s) => s.isGenerating);
  const [expanded, setExpanded] = useState(false);
  const blocker = turnUndoBlocker(messageId);
  const detail = changes.detail;

  const total =
    changes.added.length +
    changes.removed.length +
    (detail?.changedTools.length ?? changes.changed.length) +
    (detail?.wiresAdded.length ?? 0) +
    (detail?.wiresRemoved.length ?? 0);
  const canExpand = total > MAX_LISTED || (detail?.changedTools.some((t) => t.fields.length > 0) ?? false);

  const wireCounts = [
    changes.wiresAdded > 0 ? `${plural(changes.wiresAdded, 'connection')} added` : '',
    changes.wiresRemoved > 0 ? `${plural(changes.wiresRemoved, 'connection')} removed` : '',
  ].filter(Boolean);

  return (
    <div
      className="rounded border border-theme-border-primary bg-theme-surface-page px-3 py-2 text-xs text-theme-text-primary space-y-1"
      data-testid="turn-changes"
    >
      <div className="flex items-center gap-2">
        <span className="font-medium">Canvas changes</span>
        {canExpand && (
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            className="text-theme-text-tertiary hover:text-theme-text-primary hover:underline"
          >
            {expanded ? 'Show less' : 'Show before and after'}
          </button>
        )}
        <button
          type="button"
          onClick={() => undoTurn(messageId)}
          disabled={blocker !== null}
          title={blocker ?? 'Revert every change from this turn. Redo (Ctrl+Shift+Z) brings them back.'}
          className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded border border-theme-border-primary hover:bg-theme-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Undo2 className="w-3 h-3" />
          Revert this turn
        </button>
      </div>

      {changes.added.length > 0 && (
        <Section label={`Added (${changes.added.length})`}>
          <Listed expanded={expanded} items={changes.added} render={(t, i) => <SignedLine key={i} sign="+" text={t} tone="added" />} />
        </Section>
      )}
      {changes.removed.length > 0 && (
        <Section label={`Removed (${changes.removed.length})`}>
          <Listed expanded={expanded} items={changes.removed} render={(t, i) => <SignedLine key={i} sign="-" text={t} tone="removed" />} />
        </Section>
      )}
      {detail ? (
        <>
          {detail.changedTools.length > 0 && (
            <Section label={`Changed (${detail.changedTools.length})`}>
              <Listed
                expanded={expanded}
                items={detail.changedTools}
                render={(t, i) => (
                  <li key={i}>
                    <div className="truncate font-mono" title={t.label}>~ {t.label}</div>
                    {expanded
                      ? t.fields.map((f) => <FieldDiff key={f.key} field={f} />)
                      : t.fields.length > 0 && (
                          <div className="ml-3 text-theme-text-tertiary truncate">
                            {t.fields.map((f) => f.key).join(', ')}
                          </div>
                        )}
                  </li>
                )}
              />
            </Section>
          )}
          {detail.wiresAdded.length > 0 && (
            <Section label={`Connections added (${detail.wiresAdded.length})`}>
              <Listed expanded={expanded} items={detail.wiresAdded} render={(w, i) => <SignedLine key={i} sign="+" text={w} tone="added" />} />
            </Section>
          )}
          {detail.wiresRemoved.length > 0 && (
            <Section label={`Connections removed (${detail.wiresRemoved.length})`}>
              <Listed expanded={expanded} items={detail.wiresRemoved} render={(w, i) => <SignedLine key={i} sign="-" text={w} tone="removed" />} />
            </Section>
          )}
        </>
      ) : (
        <>
          {changes.changed.length > 0 && (
            <Section label={`Changed (${changes.changed.length})`}>
              <Listed expanded={expanded} items={changes.changed} render={(t, i) => <SignedLine key={i} sign="~" text={t} tone="changed" />} />
            </Section>
          )}
          {wireCounts.length > 0 && <div className="text-theme-text-secondary">{wireCounts.join(', ')}</div>}
        </>
      )}
    </div>
  );
};

export default TurnChangesCard;
