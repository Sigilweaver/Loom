/**
 * AI Chat Panel
 *
 * Right-side panel that hosts the conversational AI workflow builder.
 * Shows chat history, tool call results, and a prompt input.
 */

import React, { useRef, useEffect, useCallback } from 'react';
import { useAIStore, type ToolCallInfo, type MessageSegment, type ChatMessage as ChatMessageType } from '@state/aiStore';
import { useUIStore } from '@state/uiStore';
import { useWorkflowStore } from '@state/workflowStore';
import { sendAgentMessage, getAgentToolDescriptions } from '../../ai/agent';
import { buildWorkflowSystemPrompt } from '../../ai/prompts/system';
import ChatMessage from './ChatMessage';
import { MarkdownBlock } from './ChatMessage';
import FollowUpQuestion from './FollowUpQuestion';
import ApprovalPrompt from './ApprovalPrompt';
import PromptInput from './PromptInput';
import SuggestedPrompts from './SuggestedPrompts';
import ThreadPicker from './ThreadPicker';
import { PinMenu, PinnedToolChips } from './PinnedTools';
import { diagnoseWithAI, explainWithAI } from '../../ai/assistantActions';
import type { ExplainOptions } from '../../ai/explain';
import { downloadConversationMarkdown } from '../../ai/conversationExport';
import { Trash2, Sparkles, PlayCircle, Bot, Wrench, X, Info, Bug, Download, BookOpen, FileDown } from 'lucide-react';
import { createLogger } from '@utils/logger';

const logger = createLogger('AIChatPanel');

interface AIChatPanelProps {
  onClose: () => void;
  /** When true, panel is rendered inside DeveloperPanel (no outer chrome/header). */
  embedded?: boolean;
}

const AIChatPanel: React.FC<AIChatPanelProps> = ({ onClose, embedded = false }) => {
  const messages = useAIStore((s) => s.messages);
  const isGenerating = useAIStore((s) => s.isGenerating);
  const error = useAIStore((s) => s.error);
  const enabled = useAIStore((s) => s.enabled);
  const sessionUsage = useAIStore((s) => s.sessionUsage);
  const clearChat = useAIStore((s) => s.clearChat);
  const cancelGeneration = useAIStore((s) => s.cancelGeneration);
  const streamingText = useAIStore((s) => s.streamingText);
  const runningTools = useAIStore((s) => s.runningTools);
  const streamingSegments = useAIStore((s) => s.streamingSegments);
  const stoppedAtLimit = useAIStore((s) => s.stoppedAtLimit);
  const pendingQuestion = useAIStore((s) => s.pendingQuestion);
  const pendingApproval = useAIStore((s) => s.pendingApproval);
  const agentTabId = useAIStore((s) => s.agentTabId);
  const queueLength = useAIStore((s) => {
    const tabId = agentTabId ?? '';
    return s.runQueues[tabId]?.length ?? 0;
  });
  const debugMode = useUIStore((s) => s.debugMode);
  const setDebugMode = useUIStore((s) => s.setDebugMode);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom on new messages or streaming updates
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isGenerating, streamingText, streamingSegments.length, pendingQuestion, pendingApproval]);

  const handleSend = useCallback(async (prompt: string) => {
    await sendAgentMessage(prompt);
  }, []);

  const handleContinue = useCallback(async () => {
    useAIStore.getState().setStoppedAtLimit(false);
    await sendAgentMessage();
  }, []);

  const docsBaseUrl = 'https://sigilweaver.app/loom/docs/user/interface/ai-assistant';

  // Not configured state
  if (!enabled) {
    return (
      <div className="flex flex-col h-full bg-theme-surface-page">
        {!embedded && <PanelHeader onClose={onClose} onClear={clearChat} />}
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
          <Sparkles className="w-10 h-10 text-theme-text-tertiary mb-3 opacity-50" />
          <h3 className="text-sm font-medium text-theme-text-primary mb-2">AI Assistant</h3>
          <p className="text-xs text-theme-text-secondary mb-4 max-w-[200px]">
            Turn on Built-in Studio AI in Settings to start building workflows with natural language.
          </p>
          <button
            onClick={() => {
              window.dispatchEvent(new CustomEvent('open-settings'));
            }}
            className="px-3 py-1.5 text-xs font-medium rounded
              bg-theme-interactive-accent text-theme-text-on-accent
              hover:opacity-90 transition-colors"
          >
            Open Settings
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-theme-surface-page">
      {!embedded && <PanelHeader onClose={onClose} onClear={clearChat} sessionUsage={sessionUsage} />}

      {/* Conversations of this tab, Explain and document, pins and export */}
      <div className="flex items-center gap-1 px-3 py-1 border-b border-theme-border-primary bg-theme-surface-page">
        <ThreadPicker />
        <ExplainMenu disabled={isGenerating} />
        <PinMenu />
        <ExportConversationButton disabled={messages.length === 0} />
      </div>
      <PinnedToolChips />

      {/* Sub-header: debug toggle, export, token usage, clear */}
      {embedded && (
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-theme-border-primary bg-theme-surface-page">
          <div className="flex items-center gap-2">
            {sessionUsage && sessionUsage.totalTokens > 0 && (
              <span className="text-[10px] text-theme-text-tertiary">
                {sessionUsage.totalTokens.toLocaleString()} tokens
              </span>
            )}
          </div>
          <div className="flex items-center gap-0.5">
            <button
              onClick={() => setDebugMode(!debugMode)}
              className={`p-1 rounded transition-colors ${
                debugMode
                  ? 'bg-theme-interactive-accent/15 text-theme-interactive-accent'
                  : 'hover:bg-theme-surface-hover text-theme-text-tertiary'
              }`}
              title={debugMode ? 'Hide tool call details' : 'Show tool call details (debug mode)'}
            >
              <Bug className="w-3 h-3" />
            </button>
            <button
              onClick={() => exportChatLog(messages)}
              className="p-1 rounded hover:bg-theme-surface-hover transition-colors"
              title="Export chat log"
            >
              <Download className="w-3 h-3 text-theme-text-tertiary" />
            </button>
            <button
              onClick={clearChat}
              className="p-1 rounded hover:bg-theme-surface-hover transition-colors"
              title="Clear chat history"
            >
              <Trash2 className="w-3 h-3 text-theme-text-tertiary" />
            </button>
          </div>
        </div>
      )}

      {/* Messages area */}
      <div className="flex-1 overflow-y-auto">
        {messages.length === 0 ? (
          <EmptyState onSend={handleSend} disabled={isGenerating} />
        ) : (
          <>
            {messages.map((msg) => (
              <ChatMessage key={msg.id} message={msg} debug={debugMode} />
            ))}

            {/* Streaming indicator - shows live segments and text as they arrive */}
            {isGenerating && (streamingSegments.length > 0 || streamingText) && (
              <StreamingMessage segments={streamingSegments} text={streamingText} />
            )}

            {/* Generating indicator (only when no streaming content yet) */}
            {isGenerating && streamingSegments.length === 0 && !streamingText && (
              <div className="flex items-center gap-2 px-4 py-3 text-xs text-theme-text-tertiary">
                <div className="flex gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-theme-text-tertiary animate-bounce" style={{ animationDelay: '0ms' }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-theme-text-tertiary animate-bounce" style={{ animationDelay: '150ms' }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-theme-text-tertiary animate-bounce" style={{ animationDelay: '300ms' }} />
                </div>
                {runningTools.length > 0 ? `Running ${formatToolNames(runningTools)}...` : 'Thinking...'}
              </div>
            )}

            {/* Tools executing inside the current step */}
            {isGenerating && (streamingSegments.length > 0 || streamingText) && runningTools.length > 0 && (
              <div className="px-4 py-1 text-xs text-theme-text-tertiary" role="status">
                Running {formatToolNames(runningTools)}...
              </div>
            )}

            {/* Continue button - shown when agent hit max iterations */}
            {!isGenerating && stoppedAtLimit && (
              <div className="flex items-center gap-2 px-4 py-3">
                <button
                  onClick={handleContinue}
                  className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded
                    bg-theme-interactive-accent text-theme-text-on-accent
                    hover:opacity-90 transition-colors"
                >
                  <PlayCircle className="w-3.5 h-3.5" />
                  Continue
                </button>
                <span className="text-xs text-theme-text-tertiary">
                  Agent reached the step limit. Click to let it continue.
                </span>
              </div>
            )}

            {/* Follow-up question from the agent */}
            {pendingQuestion && (
              <FollowUpQuestion
                question={pendingQuestion.question}
                options={pendingQuestion.options}
                multiSelect={pendingQuestion.multiSelect}
                onAnswer={pendingQuestion.resolve}
              />
            )}

            {/* Approval for a destructive edit */}
            {pendingApproval && (
              <ApprovalPrompt
                title={pendingApproval.title}
                details={pendingApproval.details}
                onDecide={pendingApproval.resolve}
              />
            )}

            {/* Error display */}
            {error && (
              <div className="mx-4 my-2 px-3 py-2 text-xs rounded bg-theme-status-error-bg border border-theme-status-error-border text-theme-status-error-text">
                {error}
              </div>
            )}

            <div ref={messagesEndRef} />
          </>
        )}
      </div>

      {/* Input */}
      <div className="bg-theme-surface-elevated">
        <PromptInput
          onSend={handleSend}
          onCancel={cancelGeneration}
          isGenerating={isGenerating}
          queueLength={queueLength}
          disabled={!enabled}
        />
        <a
          href={docsBaseUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-1.5 px-4 pb-2 text-[10px] leading-tight text-theme-text-tertiary hover:text-theme-text-secondary transition-colors"
        >
          <Info className="w-3 h-3 flex-shrink-0" />
          <span>AI-generated workflows may be inaccurate. Always review results.</span>
        </a>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Panel Header
// ---------------------------------------------------------------------------

interface PanelHeaderProps {
  onClose: () => void;
  onClear: () => void;
  sessionUsage?: { totalTokens: number };
}

const PanelHeader: React.FC<PanelHeaderProps> = ({ onClose, onClear, sessionUsage }) => (
  <div className="flex items-center justify-between px-4 py-2.5 border-b border-theme-border-primary bg-theme-surface-elevated">
    <div className="flex items-center gap-2">
      <Sparkles className="w-4 h-4 text-theme-interactive-accent" />
      <span className="text-sm font-medium text-theme-text-primary">AI Assistant</span>
      {sessionUsage && sessionUsage.totalTokens > 0 && (
        <span className="text-xs text-theme-text-tertiary">
          ({sessionUsage.totalTokens.toLocaleString()} tokens)
        </span>
      )}
    </div>
    <div className="flex items-center gap-1">
      <button
        onClick={onClear}
        className="p-1.5 rounded hover:bg-theme-surface-hover transition-colors"
        title="Clear chat history"
      >
        <Trash2 className="w-3.5 h-3.5 text-theme-text-tertiary" />
      </button>
      <button
        onClick={onClose}
        className="p-1.5 rounded hover:bg-theme-surface-hover transition-colors"
        title="Close AI panel"
      >
        <X className="w-3.5 h-3.5 text-theme-text-tertiary" />
      </button>
    </div>
  </div>
);

// ---------------------------------------------------------------------------
// Empty State with Suggested Prompts
// ---------------------------------------------------------------------------

const EmptyState: React.FC<{ onSend: (prompt: string) => void; disabled: boolean }> = ({ onSend, disabled }) => {
  return (
    <div className="flex flex-col items-center justify-center min-h-full p-6 gap-4">
      <div className="flex flex-col items-center">
        <Sparkles className="w-8 h-8 text-theme-interactive-accent mb-3 opacity-70" />
        <h3 className="text-sm font-medium text-theme-text-primary mb-1">How can I help?</h3>
        <p className="text-xs text-theme-text-secondary text-center max-w-[220px]">
          I can build workflows, add tools, write expressions, and inspect your data.
        </p>
      </div>
      <SuggestedPrompts
        onSelect={onSend}
        onDiagnose={(target) => void diagnoseWithAI(target)}
        onExplain={(options) => void explainWithAI(options)}
        disabled={disabled}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Explain and document
// ---------------------------------------------------------------------------

const EXPLAIN_CHOICES: Array<{ label: string; options: ExplainOptions; needsSelection: boolean }> = [
  { label: 'Explain this workflow', options: { scope: 'workflow', proposeComments: false }, needsSelection: false },
  { label: 'Explain and document this workflow', options: { scope: 'workflow', proposeComments: true }, needsSelection: false },
  { label: 'Explain the selected tool and what feeds it', options: { scope: 'selection', proposeComments: false }, needsSelection: true },
  { label: 'Explain and document the selection', options: { scope: 'selection', proposeComments: true }, needsSelection: true },
];

const ExplainMenu: React.FC<{ disabled: boolean }> = ({ disabled }) => {
  const [open, setOpen] = React.useState(false);
  const hasTools = useWorkflowStore((s) => s.tools.length > 0);
  const hasSelection = useWorkflowStore((s) => s.selectedTool !== null);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled || !hasTools}
        aria-haspopup="menu"
        aria-expanded={open}
        title={!hasTools ? 'Add tools to the canvas first' : 'Explain and document the workflow. Proposed comments wait for your approval.'}
        className="flex items-center gap-1 px-1.5 py-0.5 text-xs rounded hover:bg-theme-surface-hover text-theme-text-secondary disabled:opacity-50"
      >
        <BookOpen className="w-3 h-3" />
        Explain
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-64 rounded border border-theme-border-primary bg-theme-surface-elevated shadow-lg py-1">
          {EXPLAIN_CHOICES.map((c) => (
            <button
              key={c.label}
              type="button"
              role="menuitem"
              disabled={c.needsSelection && !hasSelection}
              title={c.needsSelection && !hasSelection ? 'Select a tool on the canvas first' : undefined}
              onClick={() => {
                setOpen(false);
                void explainWithAI(c.options);
              }}
              className="block w-full px-3 py-1.5 text-xs text-left text-theme-text-primary hover:bg-theme-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Export conversation as Markdown
// ---------------------------------------------------------------------------

const ExportConversationButton: React.FC<{ disabled: boolean }> = ({ disabled }) => {
  const [error, setError] = React.useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          try {
            downloadConversationMarkdown();
            setError(null);
          } catch (err) {
            logger.warn('Could not export the conversation:', err);
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
        aria-label="Export conversation as Markdown"
        title={disabled ? 'Nothing to export yet' : (error ?? 'Export conversation as Markdown')}
        className="p-1 rounded hover:bg-theme-surface-hover disabled:opacity-50"
      >
        <FileDown aria-hidden className="w-3 h-3 text-theme-text-tertiary" />
      </button>
      {error && <span role="alert" className="sr-only">{error}</span>}
    </>
  );
};

// ---------------------------------------------------------------------------
// Streaming Message - shows interleaved segments from completed steps + live text
// ---------------------------------------------------------------------------

const StreamingMessage: React.FC<{ segments: MessageSegment[]; text: string }> = ({ segments, text }) => (
  <div className="flex gap-3 px-4 py-3 bg-theme-surface-elevated">
    {/* Avatar */}
    <div className="flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center bg-theme-surface-hover">
      <Bot className="w-4 h-4 text-theme-text-primary" />
    </div>

    {/* Content */}
    <div className="flex-1 min-w-0 space-y-2">
      <div className="text-xs font-medium text-theme-text-tertiary">
        AI Assistant
      </div>

      {/* Completed step segments - interleaved text and tool calls */}
      {segments.map((seg, i) =>
        seg.type === 'tool-calls' ? (
          <div key={i} className="space-y-1">
            {seg.toolCalls.map((tc, j) => (
              <div key={j} className="flex items-center gap-2 px-2.5 py-1.5 text-xs border rounded bg-theme-surface-page border-theme-border-primary">
                <Wrench className="w-3 h-3 text-theme-text-secondary flex-shrink-0" />
                <span className="font-medium text-theme-text-secondary capitalize">
                  {tc.toolName.replace(/_/g, ' ')}
                </span>
                {tc.result != null && (
                  <span className="text-theme-text-tertiary truncate ml-1">
                    {summarizeStreamingResult(tc)}
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <MarkdownBlock key={i} content={seg.content} />
        ),
      )}

      {/* Live streaming text from the current (in-progress) step */}
      {text && (
        <div>
          <MarkdownBlock content={text} />
          <span className="inline-block w-1.5 h-4 ml-0.5 bg-theme-text-tertiary animate-pulse align-text-bottom" />
        </div>
      )}

      {/* Thinking dots when no text yet but steps have completed */}
      {!text && segments.length > 0 && segments[segments.length - 1]!.type === 'tool-calls' && (
        <div className="flex gap-1 py-1">
          <span className="w-1.5 h-1.5 rounded-full bg-theme-text-tertiary animate-bounce" style={{ animationDelay: '0ms' }} />
          <span className="w-1.5 h-1.5 rounded-full bg-theme-text-tertiary animate-bounce" style={{ animationDelay: '150ms' }} />
          <span className="w-1.5 h-1.5 rounded-full bg-theme-text-tertiary animate-bounce" style={{ animationDelay: '300ms' }} />
        </div>
      )}
    </div>
  </div>
);

/** "validate workflow, preview tool output" from tool names. */
function formatToolNames(names: string[]): string {
  return [...new Set(names)].map((n) => n.replace(/_/g, ' ')).join(', ');
}

function summarizeStreamingResult(tc: ToolCallInfo): string {
  if (!tc.result) return '';
  const r = tc.result as Record<string, unknown>;

  // Compact text format - new format from all tools
  if (typeof r.data === 'string') {
    const firstLine = (r.data as string).split('\n')[0] ?? '';
    return `-> ${firstLine.length > 80 ? firstLine.slice(0, 80) + '...' : firstLine}`;
  }

  // Success with details (legacy)
  if (r.success === true) {
    if (r.toolId) return `-> ${(r.type as string) ?? 'tool'} (${(r.toolId as string).slice(0, 8)})`;
    if (r.toolCount) return `-> ${r.toolCount} tools, ${r.wireCount} wires`;
    if (r.removedType) return `-> removed ${r.removedType}`;
    if (r.updatedFields) return `-> updated ${(r.updatedFields as string[]).join(', ')}`;
    return '-> success';
  }
  // Failures
  if (r.success === false) {
    if (r.errors) return `-> ${(r.errors as string[]).length} error(s)`;
    return `-> error: ${(r.error as string) ?? 'unknown'}`;
  }
  if (r.error) return `-> error: ${(r.error as string) ?? 'unknown'}`;

  // Data results (legacy)
  if (r.rows) return `-> ${(r.rows as unknown[]).length} rows`;
  if (r.columns) return `-> ${(r.columns as unknown[]).length} columns`;
  if (r.results) return `-> ${(r.results as unknown[]).length} results`;
  if (r.toolTypes) return `-> ${(r.toolTypes as unknown[]).length} types`;
  if (r.schema) return '-> schema';

  // Canvas state
  if (r.totalTools != null) return `-> ${r.totalTools} tools, ${r.totalWires} wires`;

  // File listing
  if (r.roots) return '-> file roots';
  if (r.files) return `-> ${r.directory}`;

  // Profiling (legacy)
  if (r.rowCount != null && r.columnCount != null) return `-> ${r.rowCount} rows, ${r.columnCount} cols`;

  return '';
}

export default AIChatPanel;

// ---------------------------------------------------------------------------
// Chat Export
// ---------------------------------------------------------------------------


function exportChatLog(messages: ChatMessageType[]): void {
  // Gather context from stores
  const aiState = useAIStore.getState();
  const { tools, wires, workflowMeta } = useWorkflowStore.getState();

  // Build the system prompt exactly as the agent receives it
  const systemPrompt = buildWorkflowSystemPrompt(tools, wires, workflowMeta, {
    auditEnabled: aiState.useAudit,
    shareSampleData: aiState.shareSampleData,
  });

  const lines: string[] = [];
  lines.push('# AI Chat Log (Debug Export)');
  lines.push('');
  lines.push(`Exported: ${new Date().toISOString()}`);
  lines.push(`Messages: ${messages.length}`);
  lines.push('');

  // -----------------------------------------------------------------------
  // 1. Session configuration
  // -----------------------------------------------------------------------
  lines.push('## Session Configuration');
  lines.push('');
  lines.push(`| Field | Value |`);
  lines.push(`|-------|-------|`);
  lines.push(`| Provider | ${aiState.provider} |`);
  lines.push(`| Model | ${aiState.model} |`);
  if (aiState.baseUrl) {
    lines.push(`| Base URL | ${aiState.baseUrl} |`);
  }
  lines.push(`| Max Iterations | ${aiState.maxIterations} |`);
  lines.push(`| Audit Enabled | ${aiState.useAudit} |`);
  if (aiState.useAudit && aiState.useAuditModel) {
    lines.push(`| Audit Model | ${aiState.auditProvider}/${aiState.auditModel} |`);
  }
  if (aiState.useExpressionModel) {
    lines.push(`| Expression Model | ${aiState.expressionProvider}/${aiState.expressionModel} |`);
  }
  if (aiState.stoppedAtLimit) {
    lines.push(`| Status | Stopped at iteration limit |`);
  }
  lines.push('');

  // Token usage summary
  const su = aiState.sessionUsage;
  if (su.totalTokens > 0) {
    lines.push('### Token Usage Summary');
    lines.push('');
    lines.push(`| Metric | Count |`);
    lines.push(`|--------|-------|`);
    lines.push(`| Prompt Tokens | ${su.promptTokens.toLocaleString()} |`);
    lines.push(`| Completion Tokens | ${su.completionTokens.toLocaleString()} |`);
    lines.push(`| **Total Tokens** | **${su.totalTokens.toLocaleString()}** |`);

    // Per-turn breakdown
    const assistantMsgs = messages.filter((m) => m.role === 'assistant' && m.usage);
    if (assistantMsgs.length > 0) {
      lines.push('');
      lines.push('#### Per-Turn Breakdown');
      lines.push('');
      lines.push('| Turn | Prompt | Completion | Total | Tool Calls |');
      lines.push('|------|--------|------------|-------|------------|');
      let turnIdx = 0;
      for (const m of assistantMsgs) {
        turnIdx++;
        const u = m.usage!;
        const tcCount = m.toolCalls?.length ?? 0;
        lines.push(`| ${turnIdx} | ${u.promptTokens.toLocaleString()} | ${u.completionTokens.toLocaleString()} | ${u.totalTokens.toLocaleString()} | ${tcCount} |`);
      }
    }
    lines.push('');
  }

  // -----------------------------------------------------------------------
  // 2. Registered tool definitions
  // -----------------------------------------------------------------------
  lines.push('## Agent Tool Definitions');
  lines.push('');
  lines.push('These are the tools available to the agent during this session:');
  lines.push('');
  for (const [name, desc] of getAgentToolDescriptions()) {
    lines.push(`- **${name}**: ${desc}`);
  }
  lines.push('');

  // -----------------------------------------------------------------------
  // 3. Full system prompt
  // -----------------------------------------------------------------------
  lines.push('## System Prompt');
  lines.push('');
  lines.push('The complete system prompt sent to the model (includes canvas state, tool reference, and rules):');
  lines.push('');
  lines.push('<details>');
  lines.push('<summary>Click to expand system prompt</summary>');
  lines.push('');
  lines.push('````');
  lines.push(systemPrompt);
  lines.push('````');
  lines.push('');
  lines.push('</details>');
  lines.push('');

  // -----------------------------------------------------------------------
  // 4. Workflow state snapshot
  // -----------------------------------------------------------------------
  lines.push('## Workflow State (at export time)');
  lines.push('');
  lines.push(`**${workflowMeta.name}** - ${tools.length} tool(s), ${wires.length} wire(s)`);
  lines.push('');
  if (tools.length > 0) {
    lines.push('```');
    for (const t of tools) {
      const configKeys = Object.keys(t.config).filter((k) => k !== '_emit' && k !== 'actions' && k !== 'conditionGroup' && k !== 'placeholder');
      const configSummary = configKeys.length > 0
        ? configKeys.map((k) => {
            const v = t.config[k];
            const s = JSON.stringify(v);
            return `${k}=${s.length > 60 ? s.slice(0, 60) + '...' : s}`;
          }).join(', ')
        : '(default)';
      lines.push(`[${t.id.slice(0, 8)}] ${t.type} - ${configSummary}`);
    }
    lines.push('');
    for (const w of wires) {
      const from = tools.find((t) => t.id === w.from.tool);
      const to = tools.find((t) => t.id === w.to.tool);
      lines.push(`${from?.type ?? '?'}[${w.from.tool.slice(0, 8)}].${w.from.socket} -> ${to?.type ?? '?'}[${w.to.tool.slice(0, 8)}].${w.to.socket}`);
    }
    lines.push('```');
    lines.push('');
  }

  lines.push('---');
  lines.push('');

  // -----------------------------------------------------------------------
  // 5. Messages (with full tool I/O and per-message token counts)
  // -----------------------------------------------------------------------
  lines.push('## Conversation');
  lines.push('');

  for (const msg of messages) {
    const time = new Date(msg.timestamp).toLocaleTimeString();
    const roleLabel = msg.role === 'user' ? 'User' : 'AI Assistant';

    // Build usage badge for assistant messages
    let usageBadge = '';
    if (msg.usage) {
      usageBadge = `  [${msg.usage.promptTokens.toLocaleString()}p + ${msg.usage.completionTokens.toLocaleString()}c = ${msg.usage.totalTokens.toLocaleString()} tokens]`;
    }
    lines.push(`### ${roleLabel}  \`${time}\`${usageBadge}`);
    lines.push('');

    // Segmented messages (interleaved text + tool calls)
    if (msg.segments && msg.segments.length > 0) {
      for (const seg of msg.segments) {
        if (seg.type === 'text') {
          lines.push(seg.content);
          lines.push('');
        } else {
          for (const tc of seg.toolCalls) {
            lines.push(`#### Tool: \`${tc.toolName}\``);
            lines.push('');
            lines.push('**Input:**');
            lines.push('```json');
            lines.push(JSON.stringify(tc.args, null, 2));
            lines.push('```');
            lines.push('');
            if (tc.result != null) {
              lines.push('**Output:**');
              const resultStr = typeof (tc.result as Record<string, unknown>)?.data === 'string'
                ? (tc.result as Record<string, unknown>).data as string
                : JSON.stringify(tc.result, null, 2);
              lines.push('```');
              lines.push(resultStr);
              lines.push('```');
              lines.push('');
            }
          }
        }
      }
    } else if (msg.toolCalls && msg.toolCalls.length > 0) {
      // Legacy format: text + separate tool calls array
      if (msg.content) {
        lines.push(msg.content);
        lines.push('');
      }
      for (const tc of msg.toolCalls) {
        lines.push(`#### Tool: \`${tc.toolName}\``);
        lines.push('');
        lines.push('**Input:**');
        lines.push('```json');
        lines.push(JSON.stringify(tc.args, null, 2));
        lines.push('```');
        lines.push('');
        if (tc.result != null) {
          lines.push('**Output:**');
          const resultStr = typeof (tc.result as Record<string, unknown>)?.data === 'string'
            ? (tc.result as Record<string, unknown>).data as string
            : JSON.stringify(tc.result, null, 2);
          lines.push('```');
          lines.push(resultStr);
          lines.push('```');
          lines.push('');
        }
      }
    } else {
      // Plain text message
      lines.push(msg.content);
      lines.push('');
    }

    lines.push('---');
    lines.push('');
  }

  const content = lines.join('\n');
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.download = `ai-chat-log-${dateStr}.md`;
  a.click();
  URL.revokeObjectURL(url);
}
