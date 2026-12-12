/**
 * Suggested Prompts
 *
 * Prompt suggestions that follow the canvas: starters on an empty canvas, a
 * one-click diagnosis when validation or the last run found an error, prompts
 * about the selected tool, and follow-ups after a successful run. Shown in
 * the empty state of a conversation.
 */

import React, { useMemo } from 'react';
import { MessageSquare, Sparkles } from 'lucide-react';
import { useToolTypesDigest, useWireCount, useWorkflowStore } from '@state/workflowStore';
import { useValidationStore } from '@state/validationStore';
import { useExecutionStore } from '@state/executionStore';
import type { DiagnoseTarget } from '../../ai/diagnose';
import type { ExplainOptions } from '../../ai/explain';

/** What the suggestions depend on. */
export interface CanvasContext {
  toolTypes: string[];
  wireCount: number;
  /** The selected tool, if any. */
  selected: { id: string; type: string; comment?: string | undefined } | null;
  /** The first error to diagnose: a failed run first, then validation. */
  error: DiagnoseTarget & { toolLabel?: string | undefined } | null;
  /** The last run of this tab finished without an error. */
  ranSuccessfully: boolean;
}

export type Suggestion =
  | { kind: 'prompt'; label: string; prompt: string }
  | { kind: 'diagnose'; label: string; target: DiagnoseTarget }
  | { kind: 'explain'; label: string; options: ExplainOptions };

export type CanvasState = 'empty' | 'error' | 'selected' | 'after-run' | 'default';

/** Capability descriptions shown in the empty state */
const CAPABILITIES = [
  { label: 'Build workflows', description: 'Create data pipelines from natural language descriptions' },
  { label: 'Add & configure tools', description: 'Insert reads, filters, joins, calculations, and more' },
  { label: 'Write expressions', description: 'Generate Polars expressions for calculations and filters' },
  { label: 'Explain workflows', description: 'Describe what a workflow does step by step' },
  { label: 'Inspect data', description: 'Preview schemas, profiles, and sample rows' },
];

const prompt = (text: string): Suggestion => ({ kind: 'prompt', label: text, prompt: text });

export function canvasState(ctx: CanvasContext): CanvasState {
  if (ctx.toolTypes.length === 0) return 'empty';
  if (ctx.error) return 'error';
  if (ctx.selected) return 'selected';
  if (ctx.ranSuccessfully) return 'after-run';
  return 'default';
}

function shortName(t: { id: string; type: string; comment?: string | undefined }): string {
  return t.comment ? `${t.type} (${t.comment})` : `${t.type} [${t.id.slice(0, 8)}]`;
}

/** Up to four suggestions for the current canvas. */
export function buildSuggestions(ctx: CanvasContext): Suggestion[] {
  switch (canvasState(ctx)) {
    case 'empty':
      return [
        prompt('Build a workflow that filters and sorts a CSV'),
        prompt('Find the data files I can use'),
        prompt('Add a calculation for a new column'),
      ];
    case 'error': {
      const err = ctx.error!;
      return [
        {
          kind: 'diagnose',
          label: err.toolLabel ? `Diagnose the error in ${err.toolLabel}` : 'Diagnose this error',
          target: { source: err.source, message: err.message, toolId: err.toolId },
        },
        prompt('Check the column names and types each tool receives'),
        { kind: 'explain', label: 'Explain this workflow', options: { scope: 'workflow', proposeComments: false } },
      ];
    }
    case 'selected': {
      const sel = ctx.selected!;
      const name = shortName(sel);
      return [
        { kind: 'explain', label: `Explain ${name} and what feeds it`, options: { scope: 'selection', proposeComments: false } },
        prompt(`Preview the output of ${sel.type} [${sel.id.slice(0, 8)}]`),
        prompt(`Add a step after ${sel.type} [${sel.id.slice(0, 8)}]`),
        { kind: 'explain', label: `Document ${name} and its upstream tools`, options: { scope: 'selection', proposeComments: true } },
      ];
    }
    case 'after-run':
      return [
        prompt('Summarize what the last run produced'),
        prompt('Check the output for nulls and duplicate rows'),
        { kind: 'explain', label: 'Explain and document this workflow', options: { scope: 'workflow', proposeComments: true } },
      ];
    default: {
      const out: Suggestion[] = [];
      if (ctx.toolTypes.length > 1 && ctx.wireCount === 0) out.push(prompt('Connect the tools on my canvas'));
      if (ctx.toolTypes.includes('Input')) out.push(prompt('Add a filter to keep only certain rows'));
      if (!ctx.toolTypes.includes('Output')) out.push(prompt('Add a write tool to save the results'));
      out.push({ kind: 'explain', label: 'Explain and document this workflow', options: { scope: 'workflow', proposeComments: true } });
      return out.slice(0, 4);
    }
  }
}

interface SuggestedPromptsProps {
  onSelect: (prompt: string) => void;
  onDiagnose: (target: DiagnoseTarget) => void;
  onExplain: (options: ExplainOptions) => void;
  disabled?: boolean;
}

/** The canvas context, read from the stores. */
function useCanvasContext(): CanvasContext {
  // Compact digests so this panel re-renders only when the set of tool types
  // or the wire count changes, not on every position/config edit.
  const toolTypesDigest = useToolTypesDigest();
  const wireCount = useWireCount();
  const selectedTool = useWorkflowStore((s) => s.selectedTool);
  const issues = useValidationStore((s) => s.issues);
  const runError = useExecutionStore((s) => s.error);
  const failedToolId = useExecutionStore((s) => s.failedToolId);
  const ranSuccessfully = useExecutionStore((s) => s.result !== null && !s.isExecuting);

  return useMemo(() => {
    const tools = useWorkflowStore.getState().tools;
    const labelOf = (id?: string) => {
      const t = id ? tools.find((x) => x.id === id) : undefined;
      return t ? shortName(t) : undefined;
    };
    const firstIssue = issues.find((i) => i.severity === 'error');
    let error: CanvasContext['error'] = null;
    if (runError) {
      error = { source: 'run', message: runError, toolId: failedToolId ?? undefined, toolLabel: labelOf(failedToolId ?? undefined) };
    } else if (firstIssue) {
      error = { source: 'validation', message: firstIssue.message, toolId: firstIssue.toolId, toolLabel: labelOf(firstIssue.toolId) };
    }
    return {
      toolTypes: toolTypesDigest.split('|').filter(Boolean),
      wireCount,
      selected: selectedTool ? { id: selectedTool.id, type: selectedTool.type, comment: selectedTool.comment } : null,
      error,
      ranSuccessfully,
    };
  }, [toolTypesDigest, wireCount, selectedTool, issues, runError, failedToolId, ranSuccessfully]);
}

const SuggestedPrompts: React.FC<SuggestedPromptsProps> = ({ onSelect, onDiagnose, onExplain, disabled = false }) => {
  const ctx = useCanvasContext();
  const state = canvasState(ctx);
  const suggestions = useMemo(() => buildSuggestions(ctx), [ctx]);

  const run = (s: Suggestion) => {
    if (s.kind === 'prompt') onSelect(s.prompt);
    else if (s.kind === 'diagnose') onDiagnose(s.target);
    else onExplain(s.options);
  };

  return (
    <div className="w-full space-y-4" data-canvas-state={state}>
      {state === 'empty' && (
        <div className="space-y-1.5">
          {CAPABILITIES.map((cap) => (
            <div key={cap.label} className="flex items-start gap-2 px-2 py-1 text-xs text-theme-text-secondary">
              <span className="text-theme-interactive-accent mt-0.5">-</span>
              <div>
                <span className="font-medium text-theme-text-primary">{cap.label}</span>
                <span className="text-theme-text-tertiary"> - {cap.description}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-1.5">
        <p className="text-[10px] font-medium text-theme-text-tertiary uppercase tracking-wider px-2">
          {state === 'error' ? 'Something needs fixing' : 'Try asking'}
        </p>
        {suggestions.map((s) => (
          <button
            key={s.label}
            type="button"
            disabled={disabled}
            onClick={() => run(s)}
            title={s.kind === 'prompt' ? s.prompt : s.kind === 'diagnose' ? 'You approve each change' : 'Any comments it proposes wait for your approval'}
            className="flex items-center gap-2 w-full px-3 py-2 text-xs text-left rounded
              border border-theme-border-primary bg-theme-surface-page
              hover:bg-theme-surface-hover hover:border-theme-border-focus
              transition-colors text-theme-text-secondary disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {s.kind === 'prompt' ? (
              <MessageSquare className="w-3.5 h-3.5 text-theme-text-tertiary flex-shrink-0" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-theme-interactive-accent flex-shrink-0" />
            )}
            <span className="truncate">{s.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
};

export default SuggestedPrompts;
