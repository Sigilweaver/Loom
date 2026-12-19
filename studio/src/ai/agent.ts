/**
 * AI Agent
 *
 * The agentic loop that powers the workflow builder.
 * Uses Vercel AI SDK's generateText with tool-use for multi-turn interaction.
 */

import { assertBuiltInAIEnabled, BuiltInAIDisabledError, createLanguageModel } from './providers';
import { buildWorkflowSystemPromptParts } from './prompts/system';
import { buildExpressionProposalPrompt, buildBasicFilterPrompt, buildBasicFormulaPrompt } from './prompts/expression';
import { runAudit } from './audit';
import { classifyError } from './errors';
import { generateStructured } from './structured';
import { useAIStore, type ChatMessage, type TokenUsage, type MessageSegment } from '@state/aiStore';
import { useWorkflowStore } from '@state/workflowStore';
import { useHistoryStore } from '@state/historyStore';
import type { Tool, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import { useTabStore } from '@state/tabStore';
import { v4 as uuid } from 'uuid';
import { z } from 'zod';

// Agent tools
import { addTool, updateTool, updateTools, patchToolConfig, insertToolBetween, removeTool, connectTools, disconnectTools, batchCanvasOps } from './tools/canvas';
import { listAvailableFiles, previewToolOutput, getColumnMetadata, searchFilesTool, profileToolData, listDatabaseConnections, describeSchema, queryDatabase } from './tools/data';
import { askUser } from './tools/interaction';
import { buildWorkflowTool } from './compilerTool';
import { getToolSchemaTool } from './tools/reference';
import { getToolConfig, validateWorkflowTool } from './tools/inspect';
import { guardTools, withAnthropicStepCache } from './loop';
import { diffWorkflows, recordTurnUndo, serializeWorkflow, type TurnChanges } from './turnChanges';
import { withEditApproval } from './editApproval';
import { buildPinnedToolsContext, getPinnedToolIds } from './pins';

// All tools available to the agent
const AGENT_TOOL_DEFS = {
  add_tool: addTool,
  update_tool: updateTool,
  update_tools: updateTools,
  patch_tool_config: patchToolConfig,
  insert_tool_between: insertToolBetween,
  remove_tool: removeTool,
  connect_tools: connectTools,
  disconnect_tools: disconnectTools,
  batch_canvas_ops: batchCanvasOps,
  list_available_files: listAvailableFiles,
  search_files: searchFilesTool,
  preview_tool_output: previewToolOutput,
  get_column_metadata: getColumnMetadata,
  profile_tool_data: profileToolData,
  list_database_connections: listDatabaseConnections,
  describe_schema: describeSchema,
  query_database: queryDatabase,
  build_workflow: buildWorkflowTool,
  get_tool_config: getToolConfig,
  get_tool_config_schema: getToolSchemaTool,
  validate_workflow: validateWorkflowTool,
  ask_user: askUser,
};

/**
 * The registry the model sees: every tool wrapped so oversized results are
 * capped and thrown errors come back as readable tool errors.
 */
const AGENT_TOOLS = guardTools(AGENT_TOOL_DEFS);

/** The same tools, with every canvas edit waiting for the user's approval. */
const AGENT_TOOLS_WITH_EDIT_APPROVAL = withEditApproval(AGENT_TOOLS);

/** Options for one agent turn started from a Studio action. */
export interface AgentTurnOptions {
  /**
   * Facts gathered by Studio for this request (tool settings, schema, error
   * text). Sent to the model with the prompt and shown, collapsed, under the
   * user's message in the chat.
   */
  context?: { label: string; text: string };
  /** Every canvas edit in this turn waits for the user's approval. */
  requireEditApproval?: boolean;
}

/**
 * Whether the turn that stopped at the step limit asked for edit approval,
 * so pressing Continue keeps asking.
 */
let continueWithEditApproval = false;

/** Name and description of every agent tool, as the model sees them. */
export function getAgentToolDescriptions(): Array<[string, string]> {
  return Object.entries(AGENT_TOOLS).map(([name, t]) => [name, typeof t.description === 'string' ? t.description : '']);
}

/**
 * Get the tab ID that currently owns the running agent.
 * Canvas tools use this to verify they're writing to the correct tab.
 * Returns null when no agent is running.
 */
export function getAgentTabId(): string | null {
  return useAIStore.getState().agentTabId;
}

/**
 * Workflow state captured at the start of the current agent turn, held until
 * the turn ends. Not pushed to history yet: pushing eagerly would clear the
 * redo stack even for turns that never touch the canvas.
 */
let pendingTurnSnapshot:
  | { tools: Tool[]; wires: Wire[]; meta: WorkflowMeta; serialized: string }
  | null = null;

/**
 * Capture workflow state at the start of an agent turn. Nothing is written to
 * history here; see {@link commitAgentTurn}.
 *
 * The captured arrays are safe to hold: the workflow store is immer-backed, so
 * store mutations produce new arrays and leave these untouched.
 */
export function beginAgentTurn(): void {
  const { tools, wires, workflowMeta } = useWorkflowStore.getState();
  pendingTurnSnapshot = {
    tools,
    wires,
    meta: workflowMeta,
    serialized: serializeWorkflow(tools, wires, workflowMeta),
  };
}

/**
 * Close out an agent turn, pushing the captured pre-turn snapshot only if the
 * turn actually changed the workflow.
 *
 * Agent tools mutate the store directly and a turn may issue many of them, so
 * one snapshot per turn makes the whole turn undo as a unit. Skipping the push
 * when nothing changed keeps a question-only turn from consuming an undo step
 * or clearing the redo stack.
 *
 * Safe to call when no turn is open, and safe to call after a failed or
 * aborted turn: a turn that mutated before failing is still recorded.
 *
 * Returns what the turn changed (null when nothing changed). When
 * `messageId` is given, the chat can undo the turn from that message.
 */
export function commitAgentTurn(messageId?: string): TurnChanges | null {
  const pending = pendingTurnSnapshot;
  pendingTurnSnapshot = null;
  if (!pending) return null;

  const { tools, wires, workflowMeta } = useWorkflowStore.getState();
  if (serializeWorkflow(tools, wires, workflowMeta) === pending.serialized) return null;

  useHistoryStore.getState().pushState(pending.tools, pending.wires, pending.meta);
  const before = { tools: pending.tools, wires: pending.wires, meta: pending.meta };
  const after = { tools, wires, meta: workflowMeta };
  if (messageId) recordTurnUndo(messageId, before, after);
  return diffWorkflows(before, after);
}

/**
 * Send a message to the AI agent and get a response.
 * Uses streamText for real-time streaming of text and tool calls.
 *
 * **Per-tab concurrency**: Only one agent run is allowed per tab at a time.
 * If the agent is already generating, the prompt is queued and will be
 * sent automatically when the current run finishes.
 *
 * @param userPrompt - The user's message, or undefined to continue from where the agent left off.
 */
export async function sendAgentMessage(userPrompt?: string, options: AgentTurnOptions = {}): Promise<void> {
  const store = useAIStore.getState();
  const tabId = useTabStore.getState().activeTabId;

  // --- Re-entrancy guard: one run per tab at a time ---
  if (store.isGenerating) {
    // Studio actions carry context and approval settings a queued string
    // cannot hold; their buttons are disabled while a turn runs.
    if (userPrompt && tabId && !options.context && !options.requireEditApproval) {
      store.enqueuePrompt(tabId, userPrompt);
    }
    return;
  }

  if (!store.enabled) {
    store.setError('AI features are not enabled. Enable them in Settings.');
    return;
  }

  if (!store.apiKey && store.provider !== 'openai-compatible') {
    store.setError('No API key configured. Add one in Settings -> AI.');
    return;
  }

  if (!store.model) {
    store.setError('No model selected. Choose one in Settings -> AI.');
    return;
  }

  // A continuation keeps the approval setting of the turn it continues.
  const requireEditApproval = userPrompt ? options.requireEditApproval === true : continueWithEditApproval;
  continueWithEditApproval = false;

  // Add user message (only if this is a new prompt, not a continuation)
  if (userPrompt) {
    const userMsg: ChatMessage = {
      id: uuid(),
      role: 'user',
      content: userPrompt,
      timestamp: Date.now(),
      ...(options.context ? { context: options.context } : {}),
    };
    store.addMessage(userMsg);
  }

  // Set up generation state
  const abortController = new AbortController();
  store.setAbortController(abortController);
  store.setIsGenerating(true);
  store.setAgentTabId(tabId);
  store.setError(null);
  store.setStreamingText('');
  store.setStreamingSegments([]);
  store.setStoppedAtLimit(false);

  // The chat message that reports this turn; changes are attached to it.
  let turnMessageId: string | undefined;
  // First error reported by the stream (the thrown one is often a wrapper).
  let streamError: unknown;

  try {
    // Create the language model
    const model = await createLanguageModel(
      store.provider,
      store.model,
      store.apiKey,
      store.baseUrl || undefined,
    );

    // Build system prompt with current canvas context
    const { tools, wires, workflowMeta } = useWorkflowStore.getState();
    const systemPrompt = buildWorkflowSystemPromptParts(tools, wires, workflowMeta, {
      auditEnabled: store.useAudit,
      shareSampleData: store.shareSampleData,
    });
    // Tools the user pinned in the chat: their settings and known columns
    // ride along on every turn (bounded; empty when nothing is pinned).
    const pinnedContext = buildPinnedToolsContext(tools, wires, workflowMeta, getPinnedToolIds(tools));

    // Build message history for the LLM
    // Re-read state to include the user message we just added
    const messages = buildMessageHistory(useAIStore.getState().messages);

    // Dynamic import of streamText to keep AI SDK lazy
    const { streamText, stepCountIs } = await import('ai');

    // Agent tools mutate the workflow store directly. Capture the pre-turn
    // state here and let the finally block decide whether it is worth
    // recording, so any number of tool calls undo as a unit while a turn that
    // changes nothing leaves history alone.
    beginAgentTurn();

    // Run the agent loop with streaming. The system prompt is passed as
    // system messages (not a string) so we can attach Anthropic
    // cacheControl. Other providers ignore providerOptions.
    const result = streamText({
      model,
      // AI SDK 7 rejects system messages inside `messages`; they go in
      // `instructions`. The stable part carries the cache breakpoint; the
      // canvas state that changes every edit follows it, uncached.
      instructions: [
        {
          role: 'system' as const,
          content: systemPrompt.stable,
          providerOptions: {
            anthropic: { cacheControl: { type: 'ephemeral' } },
          },
        },
        { role: 'system' as const, content: systemPrompt.dynamic },
        ...(pinnedContext ? [{ role: 'system' as const, content: pinnedContext }] : []),
      ],
      messages,
      tools: requireEditApproval ? AGENT_TOOLS_WITH_EDIT_APPROVAL : AGENT_TOOLS,
      stopWhen: stepCountIs(store.maxIterations),
      // One tool call at a time, in the order the model issued them. Canvas
      // tools read, mutate and re-layout the shared workflow store, and
      // ask_user (and approvals) show one prompt at a time; concurrent calls
      // in one step would race or replace each other's prompt.
      toolCallConcurrency: 1,
      abortSignal: abortController.signal,
      // Anthropic: move a cache breakpoint onto the newest message each step,
      // so a multi-step turn re-reads the growing conversation from cache.
      ...(store.provider === 'anthropic' ? { prepareStep: withAnthropicStepCache } : {}),
      // streamText reports a failed stream as a generic "No output
      // generated"; keep the underlying error so the user sees the cause.
      onError: ({ error }) => {
        streamError ??= error;
      },
      onToolExecutionStart: ({ toolCall }) => useAIStore.getState().toolStarted(toolCall.toolName),
      onToolExecutionEnd: ({ toolCall }) => useAIStore.getState().toolFinished(toolCall.toolName),
      onStepFinish: (step) => {
        // Build interleaved segments from each step as it completes
        const stepToolCalls = (step.toolCalls ?? []).map((tc) => ({
          toolName: tc.toolName,
          args: tc.input as Record<string, unknown>,
          result: (step.toolResults ?? []).find((tr) => tr.toolCallId === tc.toolCallId)?.output,
        }));
        // Push the completed step's segments (text then tool calls)
        // Reset streaming text since it was for this step - next step starts fresh
        useAIStore.getState().addStreamingStepSegments(step.text || '', stepToolCalls);
        useAIStore.getState().setStreamingText('');
      },
    });

    // Stream text deltas into the store
    for await (const delta of result.textStream) {
      if (abortController.signal.aborted) break;
      useAIStore.getState().appendStreamingText(delta);
    }

    // Wait for all steps to complete to get final data
    const [, steps, totalUsage, finishReason] = await Promise.all([
      result.text,
      result.steps,
      result.totalUsage,
      result.finishReason,
    ]);

    // Collect all tool calls from all steps
    const toolCallInfos = steps.flatMap((step) =>
      (step.toolCalls ?? []).map((tc) => ({
        toolName: tc.toolName,
        args: tc.input as Record<string, unknown>,
        result: (step.toolResults ?? []).find((tr) => tr.toolCallId === tc.toolCallId)?.output,
      })),
    );

    // Build interleaved segments from steps so tool calls appear where they happened
    const segments: MessageSegment[] = [];
    for (const step of steps) {
      const stepToolCalls = (step.toolCalls ?? []).map((tc) => ({
        toolName: tc.toolName,
        args: tc.input as Record<string, unknown>,
        result: (step.toolResults ?? []).find((tr) => tr.toolCallId === tc.toolCallId)?.output,
      }));
      // Text first (model "says" something), then tool calls (model "does" something)
      if (step.text) {
        segments.push({ type: 'text', content: step.text });
      }
      if (stepToolCalls.length > 0) {
        segments.push({ type: 'tool-calls', toolCalls: stepToolCalls });
      }
    }

    // Calculate token usage
    const usage: TokenUsage = {
      promptTokens: totalUsage.inputTokens ?? 0,
      completionTokens: totalUsage.outputTokens ?? 0,
      totalTokens: (totalUsage.inputTokens ?? 0) + (totalUsage.outputTokens ?? 0),
    };

    // Add assistant message with all tool calls and final text.
    // Collect ALL text from every step (not just the last one) so the message
    // content is meaningful even when the final step had only tool calls.
    const allStepTexts = steps.map((s) => s.text).filter(Boolean);
    const combinedText = allStepTexts.join('\n\n');
    const assistantContent = combinedText || (toolCallInfos.length > 0
      ? `Performed ${toolCallInfos.length} tool call${toolCallInfos.length > 1 ? 's' : ''}.`
      : '(No response)');
    const assistantMsg: ChatMessage = {
      id: uuid(),
      role: 'assistant',
      content: assistantContent,
      timestamp: Date.now(),
      toolCalls: toolCallInfos.length > 0 ? toolCallInfos : [],
      ...(segments.length > 0 ? { segments } : {}),
      usage,
    };
    store.addMessage(assistantMsg);
    turnMessageId = assistantMsg.id;
    store.addTokenUsage(usage);

    // Check if we stopped because we hit the iteration limit.
    // finishReason === 'tool-calls' means the model wanted to make more tool calls
    // but was stopped by our stopWhen condition. We also defensively check the
    // step count and whether the last step had tool calls, because some providers
    // may report a different finishReason even when interrupted mid-tool-calling.
    const lastStepToolCalls = steps[steps.length - 1]?.toolCalls ?? [];
    const hitIterationLimit = steps.length >= store.maxIterations;
    const stoppedEarly = finishReason === 'tool-calls' || (hitIterationLimit && lastStepToolCalls.length > 0);
    if (stoppedEarly) {
      store.setStoppedAtLimit(true);
      continueWithEditApproval = requireEditApproval;
    }

    // A provider error after the first step does not reject the result
    // promises; the stream reports it and the turn ends early. Say so.
    const failedMidTurn = !abortController.signal.aborted
      && (streamError !== undefined || finishReason === 'error');
    if (failedMidTurn) {
      const classified = classifyError(streamError ?? new Error('The provider ended the turn with an error.'));
      store.setError(`Agent error: ${classified.displayMessage}`);
      store.addMessage({
        id: uuid(),
        role: 'assistant',
        content: `Error: ${classified.displayMessage} The turn stopped before finishing.`,
        timestamp: Date.now(),
      });
    }

    // Run post-turn audit only when the agent completed its work naturally
    // (not when it was stopped at the iteration limit, failed, or was aborted)
    if (userPrompt && !abortController.signal.aborted && !stoppedEarly && !failedMidTurn) {
      await runAudit(
        options.context ? `${userPrompt}\n\n${options.context.text}` : userPrompt,
        assistantMsg,
        abortController.signal,
      );
    }

  } catch (err) {
    const cause = streamError ?? err;
    if ((err as Error).name === 'AbortError' || (cause as Error)?.name === 'AbortError') {
      store.setError('Generation cancelled.');
    } else {
      const classified = classifyError(cause);
      store.setError(`Agent error: ${classified.displayMessage}`);

      // Add error as assistant message so user sees it in chat
      const errorMsg: ChatMessage = {
        id: uuid(),
        role: 'assistant',
        content: `Error: ${classified.displayMessage}`,
        timestamp: Date.now(),
      };
      store.addMessage(errorMsg);
      turnMessageId = errorMsg.id;
    }
  } finally {
    // Close the history turn first. This must precede the auto-dequeue below,
    // which re-enters sendAgentMessage and would otherwise overwrite the
    // pending snapshot before it was recorded. A cancelled turn has no
    // message yet; give its changes one so they are visible and undoable.
    // (Skipped after a tab switch: the chat on screen belongs to another tab.)
    if (!turnMessageId && pendingTurnSnapshot && useTabStore.getState().activeTabId === tabId) {
      const { tools: t, wires: w, workflowMeta: m } = useWorkflowStore.getState();
      if (serializeWorkflow(t, w, m) !== pendingTurnSnapshot.serialized) {
        const cancelledMsg: ChatMessage = {
          id: uuid(),
          role: 'assistant',
          content: 'Stopped before finishing. These changes were made before it stopped:',
          timestamp: Date.now(),
        };
        store.addMessage(cancelledMsg);
        turnMessageId = cancelledMsg.id;
      }
    }
    const changes = commitAgentTurn(turnMessageId);
    if (changes && turnMessageId) {
      useAIStore.getState().updateMessage(turnMessageId, { changes });
    }

    // Capture the tab this agent was running on before clearing state
    const finishedTabId = useAIStore.getState().agentTabId;

    store.setIsGenerating(false);
    store.setAbortController(null);
    store.setAgentTabId(null);
    store.setStreamingText('');
    store.setStreamingSegments([]);
    useAIStore.setState({ runningTools: [] });

    // Auto-dequeue: if there's a queued prompt for this tab and the tab
    // is still active, send it automatically.
    if (finishedTabId) {
      const activeTab = useTabStore.getState().activeTabId;
      if (activeTab === finishedTabId) {
        const next = useAIStore.getState().dequeuePrompt(finishedTabId);
        if (next) {
          // Fire-and-forget - don't await to avoid recursive stack growth
          void sendAgentMessage(next);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

export { classifyError };

/** An expression the assistant proposes, waiting for the user to apply it. */
export interface ExpressionProposal {
  expression: string;
  /** One or two sentences on what the expression does. */
  explanation: string;
}

/**
 * Propose a Polars expression for a Formula or Filter tool, with a short
 * explanation. Lighter-weight than the full agent: no tool use, one request.
 * Nothing is written to the tool; the caller shows the proposal and applies
 * it only when the user says so.
 *
 * @throws BuiltInAIDisabledError when Built-in Studio AI is off, before any
 *   provider is contacted. Every other failure comes back as `error`.
 */
export async function generateExpression(
  userRequest: string,
  columns: Array<{ name: string; dtype: string; nullable?: boolean }>,
  toolType: 'Filter' | 'Formula',
  polarsFunctions?: string[],
  currentExpression?: string,
): Promise<{ proposal?: ExpressionProposal; error?: string }> {
  assertBuiltInAIEnabled();
  const store = useAIStore.getState();
  const cfg = store.getExpressionModelConfig();
  if (!cfg.model) {
    return { error: 'No model selected. Choose one in Settings -> AI.' };
  }

  try {
    const model = await createLanguageModel(
      cfg.provider,
      cfg.model,
      cfg.apiKey,
      cfg.baseUrl || undefined,
    );

    const prompt = buildExpressionProposalPrompt(columns, userRequest, toolType, polarsFunctions, currentExpression);
    const generated = await generateStructured({
      model,
      provider: cfg.provider,
      prompt,
      schema: z.object({
        expression: z.string().trim().min(1, 'empty expression'),
        explanation: z.string().trim().default(''),
      }),
      what: 'expression',
      maxOutputTokens: 800,
    });
    if (generated.error !== undefined) return { error: generated.error };
    // Models sometimes fence the expression inside the JSON string.
    const expression = generated.value.expression.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '').trim();
    if (!expression) return { error: 'The model returned an empty expression. Try again or rephrase the request.' };
    return { proposal: { expression, explanation: generated.value.explanation } };
  } catch (err) {
    if (err instanceof BuiltInAIDisabledError) throw err;
    return { error: classifyError(err).displayMessage };
  }
}

/** Parsed basic filter output. */
export interface BasicFilterResult {
  conditions: Array<{ column: string; operator: string; value: string }>;
  groups?: Array<{ conditions: Array<{ column: string; operator: string; value: string }>; combinator: string }>;
  combinator: string;
}

/**
 * Generate structured filter conditions from natural language (basic mode).
 * Returns JSON conditions - not raw Polars expressions.
 */
export async function generateBasicFilter(
  userRequest: string,
  columns: Array<{ name: string; dtype: string; nullable?: boolean }>,
): Promise<{ result?: BasicFilterResult; error?: string }> {
  const store = useAIStore.getState();

  if (!store.enabled || !store.model) {
    return { error: 'AI is not configured. Enable it in Settings.' };
  }

  try {
    const cfg = store.getExpressionModelConfig();
    const model = await createLanguageModel(
      cfg.provider,
      cfg.model,
      cfg.apiKey,
      cfg.baseUrl || undefined,
    );

    const prompt = buildBasicFilterPrompt(columns, userRequest);
    const condition = z.object({
      column: z.string(),
      operator: z.string(),
      value: z.string().optional(),
    });
    const filterSchema = z.object({
      conditions: z.array(condition),
      groups: z.array(z.object({
        conditions: z.array(condition),
        combinator: z.string().optional(),
      })).optional(),
      combinator: z.string(),
    });

    const generated = await generateStructured({
      model,
      provider: cfg.provider,
      prompt,
      schema: filterSchema,
      what: 'filter conditions',
      maxOutputTokens: 1000,
    });
    if (generated.error !== undefined) return { error: generated.error };
    return { result: generated.value as BasicFilterResult };
  } catch (err) {
    return { error: classifyError(err).displayMessage };
  }
}

/** Parsed basic formula operation output. */
export interface BasicFormulaOperation {
  operationId: string;
  sourceColumn: string;
  params: Record<string, string>;
  columnName: string;
}

/**
 * Generate structured formula operations from natural language (basic mode).
 * Returns JSON operation configs - not raw Polars expressions.
 */
export async function generateBasicFormula(
  userRequest: string,
  columns: Array<{ name: string; dtype: string; nullable?: boolean }>,
  operationCatalog: string,
): Promise<{ result?: BasicFormulaOperation[]; error?: string }> {
  const store = useAIStore.getState();

  if (!store.enabled || !store.model) {
    return { error: 'AI is not configured. Enable it in Settings.' };
  }

  try {
    const cfg = store.getExpressionModelConfig();
    const model = await createLanguageModel(
      cfg.provider,
      cfg.model,
      cfg.apiKey,
      cfg.baseUrl || undefined,
    );

    const prompt = buildBasicFormulaPrompt(columns, userRequest, operationCatalog);
    const formulaOpSchema = z.object({
      operationId: z.string(),
      sourceColumn: z.string(),
      params: z.record(z.string(), z.string()).default({}),
      columnName: z.string(),
    });

    const generated = await generateStructured({
      model,
      provider: cfg.provider,
      prompt,
      schema: z.array(formulaOpSchema),
      arrayElement: formulaOpSchema,
      what: 'formula operations',
      maxOutputTokens: 1000,
    });
    if (generated.error !== undefined) return { error: generated.error };
    return { result: generated.value as BasicFormulaOperation[] };
  } catch (err) {
    return { error: classifyError(err).displayMessage };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Convert chat messages to the format expected by the Vercel AI SDK.
 *
 * Uses **token-budgeted packing** instead of a fixed message count.
 * Estimates token usage per message and packs as many recent messages
 * as fit within the budget, ensuring the most recent context is always
 * included.
 *
 * For assistant messages that include tool calls, a summary of each tool
 * invocation and its result is appended to the content. This ensures the
 * model retains context about what actions it performed.
 *
 * @internal Exported for testing only.
 */
export function buildMessageHistory(
  messages: ChatMessage[],
): Array<{ role: 'user' | 'assistant'; content: string }> {
  // Only send user and assistant messages (skip tool messages)
  const relevant = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant');

  // Token budget for message history (approximate chars / 4 ~ tokens)
  // Reserve ~60k tokens for history, which is comfortable for most models
  const TOKEN_BUDGET = 60_000;
  // Rough estimate: 1 token ~ 4 characters (conservative for English text)
  const CHARS_PER_TOKEN = 4;
  const CHAR_BUDGET = TOKEN_BUDGET * CHARS_PER_TOKEN;

  // Build formatted messages from most recent first, stopping when budget is exhausted
  const formatted: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let charCount = 0;

  for (let i = relevant.length - 1; i >= 0; i--) {
    const m = relevant[i]!;
    let content: string;

    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      const toolSummaries = m.toolCalls.map((tc) => {
        const resultSummary = summarizeToolResult(tc.toolName, tc.result);
        return `[${tc.toolName} -> ${resultSummary}]`;
      }).join('\n');

      const textPart = m.content && m.content !== '(No response)' ? m.content : '';
      content = textPart
        ? `${textPart}\n\n${toolSummaries}`
        : toolSummaries;
    } else if (m.role === 'user' && m.context) {
      content = `${m.content}\n\n${m.context.text}`;
    } else {
      content = m.content;
    }

    const msgChars = content.length;

    // Always include the most recent message (first iteration)
    if (formatted.length > 0 && charCount + msgChars > CHAR_BUDGET) {
      break;
    }

    charCount += msgChars;
    formatted.unshift({
      role: m.role as 'user' | 'assistant',
      content,
    });
  }

  return formatted;
}

/**
 * Produce a compact summary of a tool result for message history.
 * Avoids sending raw output - extracts the key facts instead.
 *
 * Most tools now return `{ data: "compact text" }`. For those, we
 * extract the first line (or truncate) as the summary. Legacy JSON
 * result shapes are still handled for backward compat.
 * @internal Exported for testing only.
 */
export function summarizeToolResult(toolName: string, result: unknown): string {
  if (result == null) return '(no result)';
  const r = result as Record<string, unknown>;

  // Error result
  if (r.error) return `error: ${truncateStr(String(r.error), 150)}`;

  // Compact text format - used by preview, add_tool, build_workflow, profile
  if (typeof r.data === 'string') {
    // For message history, take just the first line as a summary
    const firstLine = (r.data as string).split('\n')[0] ?? '';
    return truncateStr(firstLine, 200);
  }

  // Legacy JSON result shapes (backward compat)
  switch (toolName) {
    case 'build_workflow':
      return `${r.toolCount} tools, ${r.wireCount} wires` +
        (r.inputColumns ? `, columns: ${(r.inputColumns as Array<{ name: string }>).map(c => c.name).join(', ')}` : '');
    case 'preview_tool_output':
      return `${r.rowCount ?? '?'} rows, schema: ${((r.schema as Array<{ name: string }>) ?? []).map(c => c.name).join(', ')}`;
    case 'get_column_metadata':
      return `cols: ${((r.columns as Array<{ name: string; dtype: string }>) ?? []).map(c => `${c.name}(${c.dtype})`).join(', ')}`;
    case 'search_files':
      return `${((r.results as unknown[]) ?? []).length} results` +
        ((r.results as Array<{ path: string }>) ?? []).slice(0, 3).map(f => ` ${f.path}`).join(',');
    case 'add_tool':
      return `${r.type} [${r.toolId}]${r.connected ? ' connected' : ''}`;
    case 'update_tool':
      return `updated ${(r.updatedFields as string[] ?? []).join(', ')}`;
    case 'update_tools':
      return r.summary ? String(r.summary) : `batch update: ${((r.results as unknown[]) ?? []).length} tools`;
    case 'batch_canvas_ops': {
      const opsResults = (r.results as Array<{ success: boolean }>) ?? [];
      const succeeded = opsResults.filter((o) => o.success).length;
      const mapEntries = r.idMap ? Object.keys(r.idMap as Record<string, string>).length : 0;
      return `batch: ${succeeded}/${opsResults.length} ops${mapEntries > 0 ? `, ${mapEntries} refs` : ''}`;
    }
    case 'ask_user': {
      const ans = r.answer;
      const display = Array.isArray(ans) ? (ans as string[]).join(', ') : String(ans ?? '');
      return `user answered: ${truncateStr(display, 100)}`;
    }
    case 'remove_tool':
      return `removed ${r.removedType}`;
    case 'connect_tools':
    case 'disconnect_tools':
      return r.success ? 'ok' : 'failed';
    case 'profile_tool_data':
      return `${r.rowCount} rows, ${r.columnCount} cols profiled`;
    case 'list_available_files':
      if (r.roots) return `${(r.roots as string[]).length} roots: ${(r.roots as string[]).join(', ')}`;
      return `${r.count ?? ((r.files as unknown[]) ?? []).length} files in ${r.directory ?? 'unknown'}`;
    default:
      return truncateStr(JSON.stringify(r), 200);
  }
}

/** Truncate a string to a maximum length, appending "..." if truncated. */
function truncateStr(s: string, maxLen: number): string {
  return s.length <= maxLen ? s : s.slice(0, maxLen) + '...';
}
