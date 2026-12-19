/**
 * Expression Assist Component
 *
 * Inline "Ask AI" helper for writing Polars expressions in the Formula and
 * Filter config panels. The assistant proposes an expression with a short
 * explanation; nothing is written to the tool until the user presses Apply.
 * Apply goes through the panel's normal change handler, so it is one Undo
 * step. Hidden, and unable to call a provider, while Built-in Studio AI is off.
 */

import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useAIStore } from '@state/aiStore';
import { generateExpression, type ExpressionProposal } from '../../ai/agent';
import { createLogger } from '@utils/logger';
import { Sparkles, Send, Loader2, X, Check, RotateCcw } from 'lucide-react';

const logger = createLogger('ExpressionAssist');

interface ExpressionAssistProps {
  /** Current columns available for expression writing */
  columns: Array<{ name: string; dtype: string; nullable?: boolean }>;
  /** Tool type context */
  toolType: 'Filter' | 'Formula';
  /**
   * Called with the proposed expression when the user presses Apply (never
   * before). The config panel writes it to the tool.
   */
  onExpressionGenerated: (expression: string) => void;
  /** Available Polars functions for context */
  polarsFunctions?: string[] | undefined;
  /** The expression in the editor now, so a request can refine it. */
  currentExpression?: string | undefined;
}

const ExpressionAssist: React.FC<ExpressionAssistProps> = ({
  columns,
  toolType,
  onExpressionGenerated,
  polarsFunctions,
  currentExpression,
}) => {
  const enabled = useAIStore((s) => s.enabled);
  const [isOpen, setIsOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<(ExpressionProposal & { request: string }) | null>(null);
  const [applied, setApplied] = useState(false);
  // Only the newest request may update the panel; closing it or turning
  // Built-in AI off makes any request in flight stale.
  const requestId = useRef(0);

  useEffect(() => {
    if (!enabled) {
      requestId.current++;
      setLoading(false);
      setProposal(null);
      setError(null);
      setApplied(false);
      setIsOpen(false);
    }
  }, [enabled]);

  const runRequest = useCallback(async (request: string) => {
    if (!request || loading) return;
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    setApplied(false);
    setProposal(null);

    let result: Awaited<ReturnType<typeof generateExpression>>;
    try {
      result = await generateExpression(request, columns, toolType, polarsFunctions, currentExpression);
    } catch (err) {
      // BuiltInAIDisabledError and anything unexpected: say why, never swallow.
      if (id !== requestId.current) return;
      logger.warn('Expression proposal failed:', err);
      setLoading(false);
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    if (id !== requestId.current) return;
    setLoading(false);
    if (result.error) {
      setError(result.error);
    } else if (result.proposal) {
      setProposal({ ...result.proposal, request });
    } else {
      setError('The assistant returned no expression. Try again or rephrase the request.');
    }
  }, [loading, columns, toolType, polarsFunctions, currentExpression]);

  const handleGenerate = useCallback(() => {
    void runRequest(prompt.trim());
  }, [runRequest, prompt]);

  const handleApply = useCallback(() => {
    if (!proposal) return;
    onExpressionGenerated(proposal.expression);
    setProposal(null);
    setPrompt('');
    setApplied(true);
  }, [proposal, onExpressionGenerated]);

  const handleClose = useCallback(() => {
    requestId.current++;
    setLoading(false);
    setProposal(null);
    setError(null);
    setApplied(false);
    setIsOpen(false);
  }, []);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleGenerate();
    }
    if (e.key === 'Escape') {
      handleClose();
    }
  }, [handleGenerate, handleClose]);

  if (!enabled) return null;

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="flex items-center gap-1.5 px-2 py-1 text-xs rounded
          border border-theme-border-primary bg-theme-surface-page
          hover:bg-theme-surface-hover hover:border-theme-interactive-accent
          transition-colors text-theme-text-secondary"
        title="Ask AI to propose an expression"
      >
        <Sparkles aria-hidden className="w-3 h-3" />
        Ask AI
      </button>
    );
  }

  const inputId = `expression-assist-${toolType.toLowerCase()}`;

  return (
    <div
      role="group"
      aria-label="Ask AI for an expression"
      className="mt-2 space-y-2 p-2.5 rounded border border-theme-interactive-accent bg-theme-surface-elevated"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-medium text-theme-text-primary">
          <Sparkles aria-hidden className="w-3 h-3 text-theme-interactive-accent" />
          Ask AI
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close the AI expression helper"
          title="Close the AI expression helper"
          className="p-0.5 rounded hover:bg-theme-surface-hover transition-colors"
        >
          <X aria-hidden className="w-3.5 h-3.5 text-theme-text-tertiary" />
        </button>
      </div>

      {/* Prompt input */}
      <div className="flex items-center gap-1.5">
        <label htmlFor={inputId} className="sr-only">Describe the expression</label>
        <input
          id={inputId}
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={toolType === 'Filter' ? 'e.g. "keep rows where age > 18"' : 'e.g. "calculate fare per person"'}
          disabled={loading}
          className="flex-1 px-2.5 py-1.5 text-xs border rounded
            bg-theme-bg-input border-theme-border-primary text-theme-text-primary
            placeholder:text-theme-text-tertiary
            focus:outline-none focus:ring-1 focus:ring-theme-border-focus
            disabled:opacity-50"
          autoFocus
        />
        <button
          type="button"
          onClick={handleGenerate}
          disabled={!prompt.trim() || loading}
          aria-label="Propose an expression"
          title="Propose an expression"
          className="flex items-center justify-center w-7 h-7 rounded
            bg-theme-interactive-accent text-theme-text-on-accent
            hover:opacity-90 transition-colors
            disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
        >
          {loading ? (
            <Loader2 aria-hidden className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Send aria-hidden className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {loading && (
        <div role="status" className="text-[11px] text-theme-text-tertiary">
          Writing a proposal...
        </div>
      )}

      {/* Error */}
      {error && (
        <div role="alert" className="text-xs text-theme-status-error-text px-2 py-1 rounded bg-theme-status-error-bg">
          {error}
        </div>
      )}

      {/* Proposal: nothing is written until Apply */}
      {proposal && (
        <section
          aria-label="Proposed expression"
          className="space-y-1.5 p-2 rounded border border-theme-border-primary bg-theme-surface-page"
        >
          <div className="text-[10px] uppercase tracking-wide text-theme-text-tertiary">Proposal</div>
          {proposal.explanation && (
            <p className="text-xs text-theme-text-secondary">{proposal.explanation}</p>
          )}
          <pre
            aria-label="Proposed expression code"
            className="text-xs font-mono whitespace-pre-wrap break-words p-1.5 rounded bg-theme-bg-input text-theme-text-primary max-h-40 overflow-y-auto"
          >
            {proposal.expression}
          </pre>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleApply}
              className="flex items-center gap-1 px-2 py-1 text-xs font-medium rounded
                bg-theme-interactive-accent text-theme-text-on-accent hover:opacity-90 transition-colors"
              title="Replace the expression with this proposal (can be undone)"
            >
              <Check aria-hidden className="w-3 h-3" />
              Apply
            </button>
            <button
              type="button"
              onClick={() => void runRequest(proposal.request)}
              className="flex items-center gap-1 px-2 py-1 text-xs rounded border border-theme-border-primary
                text-theme-text-secondary hover:bg-theme-surface-hover transition-colors"
              title="Ask again with the same request"
            >
              <RotateCcw aria-hidden className="w-3 h-3" />
              Try again
            </button>
            <button
              type="button"
              onClick={() => setProposal(null)}
              className="px-2 py-1 text-xs rounded text-theme-text-tertiary hover:bg-theme-surface-hover transition-colors"
            >
              Discard
            </button>
          </div>
        </section>
      )}

      {applied && !proposal && !loading && (
        <div role="status" className="text-[11px] text-theme-text-tertiary">
          Applied. Use Undo to go back to the previous expression.
        </div>
      )}
    </div>
  );
};

export default ExpressionAssist;
