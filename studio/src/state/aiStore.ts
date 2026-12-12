/**
 * AI Store
 *
 * Manages AI feature state: provider settings, chat messages, agent invocation.
 * AI is off by default. Zero AI code loads unless the user enables it.
 *
 * **Tab-scoped sessions**: Chat messages, pending questions, generation state,
 * and token usage are isolated per tab. When the user switches tabs, the current
 * AI session is saved and the target tab's session is restored. Settings
 * (provider, model, API key) remain global - they apply to all tabs.
 */

import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import { useWorkflowStore } from './workflowStore';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AIProvider = 'openai' | 'anthropic' | 'google' | 'mistral' | 'openai-compatible';

export interface AISettings {
  /**
   * Built-in Studio AI (off by default): the in-app chat, expression and
   * formula assists, and the provider/API key settings below. When off,
   * Studio shows no AI chrome and makes no LLM requests.
   */
  enabled: boolean;
  /**
   * External agent access (off by default): lets an agent outside Studio
   * (Claude Code, Codex and the like) inspect, edit and run the open
   * workflow through the Loom MCP server. Independent of `enabled`; needs
   * no API key in Studio.
   */
  externalAgentAccess: boolean;
  /**
   * With external agent access on, also let the agent run whole workflows,
   * which writes their outputs (files, database tables). Previews never
   * write and are always allowed. Off by default.
   */
  externalAgentAllowRun: boolean;
  /** LLM provider */
  provider: AIProvider;
  /** Model identifier (e.g. "gpt-6.1-sol", "claude-sonnet-5-5", "gemini-3.8-flash") */
  model: string;
  /** API key (stored in localStorage) */
  apiKey: string;
  /** Base URL for openai-compatible providers (e.g. http://localhost:11434/v1 for Ollama) */
  baseUrl: string;
  /** Max agent iterations per invocation */
  maxIterations: number;
  /**
   * Send sample rows and value statistics (min/max/mean, frequent values) to
   * the provider. Off by default: column names, types and counts only.
   */
  shareSampleData: boolean;
  /** Ask before the agent removes tools or replaces the canvas */
  confirmDestructiveEdits: boolean;

  // -- Optional expression-assist model override --
  /** When true, expression/basic assists use a separate model instead of the main one */
  useExpressionModel: boolean;
  /** Provider for expression assist (falls back to main provider) */
  expressionProvider: AIProvider;
  /** Model for expression assist (falls back to main model) */
  expressionModel: string;
  /** API key for expression assist (falls back to main key) */
  expressionApiKey: string;
  /** Base URL for expression assist (falls back to main baseUrl) */
  expressionBaseUrl: string;

  // -- Optional audit model --
  /** When true, agent output is audited after each turn */
  useAudit: boolean;
  /** When true, audit uses a separate model instead of the main one */
  useAuditModel: boolean;
  /** Provider for audit (falls back to main provider) */
  auditProvider: AIProvider;
  /** Model for audit (falls back to main model) */
  auditModel: string;
  /** API key for audit (falls back to main key) */
  auditApiKey: string;
  /** Base URL for audit (falls back to main baseUrl) */
  auditBaseUrl: string;
}

export type ChatRole = 'user' | 'assistant' | 'tool';

export interface ToolCallInfo {
  toolName: string;
  args: Record<string, unknown>;
  result?: unknown;
}

/**
 * A single segment of an assistant message, enabling interleaved
 * tool-call blocks and text blocks in the order they actually occurred.
 */
export type MessageSegment =
  | { type: 'tool-calls'; toolCalls: ToolCallInfo[] }
  | { type: 'text'; content: string };

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  timestamp: number;
  toolCalls?: ToolCallInfo[];
  /** Interleaved segments (tool calls + text) in execution order */
  segments?: MessageSegment[];
  /** Token usage for this message (assistant messages only) */
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  /**
   * Facts Studio gathered for this request (user messages only), sent to the
   * model with the message and shown collapsed under it.
   */
  context?: { label: string; text: string };
  /** What this agent turn changed on the canvas (assistant messages only) */
  changes?: {
    added: string[];
    removed: string[];
    changed: string[];
    wiresAdded: number;
    wiresRemoved: number;
    /** Before/after detail. Absent on messages saved by older versions. */
    detail?: TurnChangeDetail;
  };
}

/** One setting that a turn changed on a tool. */
export interface ConfigFieldChange {
  key: string;
  /** Short JSON of the old value; absent when the key was added. */
  before?: string;
  /** Short JSON of the new value; absent when the key was removed. */
  after?: string;
}

/** Before/after detail of one agent turn's canvas changes. */
export interface TurnChangeDetail {
  changedTools: Array<{ label: string; fields: ConfigFieldChange[] }>;
  wiresAdded: string[];
  wiresRemoved: string[];
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/**
 * Serializable snapshot of a tab's AI session state.
 * Stored in tabStore's TabData when switching tabs.
 * Does NOT include non-serializable fields (abortController, pendingQuestion resolve).
 */
export interface TabAISession {
  messages: ChatMessage[];
  sessionUsage: TokenUsage;
  stoppedAtLimit: boolean;
  /** Error message from last generation, if any */
  error: string | null;
  /** Named conversations of this tab; `messages` is the active one's. */
  threads?: AIThread[];
  activeThreadId?: string;
}

/**
 * One named conversation. A workflow tab can hold several; the active one's
 * messages live in the store's `messages`, so its entry here can be stale
 * until {@link AIState.snapshotSession} or a thread switch syncs it.
 */
export interface AIThread {
  id: string;
  name: string;
  /** True once the user renamed it, so it is not named from its first message. */
  named?: boolean;
  messages: ChatMessage[];
  sessionUsage: TokenUsage;
  stoppedAtLimit: boolean;
  createdAt: number;
  updatedAt: number;
}

/**
 * A pending follow-up question from the agent.
 * The agent loop blocks until the user answers, then resumes.
 */
export interface PendingQuestionOption {
  /** Short label shown on the button */
  label: string;
  /** Optional description shown below the label */
  description?: string | undefined;
  /** When true, visually highlight this as the recommended choice */
  recommended?: boolean | undefined;
}

/** A destructive edit waiting for the user's approval. */
export interface PendingApproval {
  /** One-line description, e.g. "Remove 2 tools" */
  title: string;
  /** What exactly will be affected */
  details: string[];
  resolve: (approved: boolean) => void;
}

export interface PendingQuestion {
  /** The question text displayed to the user */
  question: string;
  /** Optional predefined options (user can always type custom input) */
  options: PendingQuestionOption[];
  /** When true, user can select multiple options */
  multiSelect: boolean;
  /** Callback to resolve the agent's tool promise with the user's answer */
  resolve: (answer: string | string[]) => void;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

export const DEFAULT_AI_SETTINGS: AISettings = {
  enabled: false,
  externalAgentAccess: false,
  externalAgentAllowRun: false,
  provider: 'openai',
  model: '',
  apiKey: '',
  baseUrl: '',
  maxIterations: 25,
  shareSampleData: false,
  confirmDestructiveEdits: true,
  useExpressionModel: false,
  expressionProvider: 'openai',
  expressionModel: '',
  expressionApiKey: '',
  expressionBaseUrl: '',
  useAudit: false,
  useAuditModel: false,
  auditProvider: 'openai',
  auditModel: '',
  auditApiKey: '',
  auditBaseUrl: '',
};

/**
 * The four AI modes, from the two independent switches.
 *
 * - `manual`: neither. Loom is a plain ETL tool.
 * - `external`: an outside agent drives Loom through MCP; no API key needed.
 * - `builtin`: the in-app assistant only.
 * - `both`: the in-app assistant and an outside agent together.
 */
export type AIMode = 'manual' | 'external' | 'builtin' | 'both';

export function getAIMode(settings: Pick<AISettings, 'enabled' | 'externalAgentAccess'>): AIMode {
  if (settings.enabled && settings.externalAgentAccess) return 'both';
  if (settings.enabled) return 'builtin';
  if (settings.externalAgentAccess) return 'external';
  return 'manual';
}

export const AI_MODE_INFO: Record<AIMode, { label: string; description: string }> = {
  manual: {
    label: 'Manual',
    description: 'No AI. Studio shows no assistant and makes no LLM requests, and no outside agent can reach your workflows.',
  },
  external: {
    label: 'External agent only',
    description: 'An agent you run yourself (Claude Code, Codex and the like) can inspect, edit and run the open workflow through the Loom MCP server. Studio needs no API key and makes no LLM requests.',
  },
  builtin: {
    label: 'Built-in AI only',
    description: 'The in-app assistant and expression helpers use the provider and API key below. No outside agent can reach your workflows.',
  },
  both: {
    label: 'Built-in AI and external agent',
    description: 'The in-app assistant works alongside an outside agent. Both edit the same canvas, and every change lands in Undo history.',
  },
};

const DEFAULT_MODELS: Record<AIProvider, string> = {
  openai: 'gpt-6.1-sol',
  anthropic: 'claude-sonnet-5-5',
  google: 'gemini-3.8-flash',
  mistral: 'mistral-large-latest',
  'openai-compatible': '',
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface AIState extends AISettings {
  /** Chat messages */
  messages: ChatMessage[];
  /** Whether the agent is currently generating */
  isGenerating: boolean;
  /** Current error (null if none) */
  error: string | null;
  /** Abort controller for cancelling generation */
  abortController: AbortController | null;
  /** Accumulated token usage for the current session */
  sessionUsage: TokenUsage;
  /** Text currently being streamed (partial, before message is finalized) */
  streamingText: string;
  /** Segments collected during current stream - interleaved tool calls and text from completed steps */
  streamingSegments: MessageSegment[];
  /** Whether the agent stopped because it hit the max iteration limit */
  stoppedAtLimit: boolean;
  /** A pending follow-up question from the agent (null when none) */
  pendingQuestion: PendingQuestion | null;
  /** Agent tools executing right now (shown while a step is in progress) */
  runningTools: string[];
  /** A destructive edit waiting for approval (null when none) */
  pendingApproval: PendingApproval | null;

  // -- Named conversations of the active tab --
  /** Every conversation of this tab. The active one's messages are in `messages`. */
  threads: AIThread[];
  activeThreadId: string;

  // -- Multi-agent / per-tab concurrency --
  /** Tab ID that owns the currently running agent (null when idle) */
  agentTabId: string | null;
  /** Per-tab queues of pending prompts, keyed by tab ID */
  runQueues: Record<string, string[]>;

  // -- Settings actions --
  loadAISettings: () => Promise<void>;
  updateEnabled: (enabled: boolean) => Promise<void>;
  updateExternalAgentAccess: (externalAgentAccess: boolean) => Promise<void>;
  updateExternalAgentAllowRun: (externalAgentAllowRun: boolean) => Promise<void>;
  updateProvider: (provider: AIProvider) => Promise<void>;
  updateModel: (model: string) => Promise<void>;
  updateApiKey: (apiKey: string) => Promise<void>;
  updateBaseUrl: (baseUrl: string) => Promise<void>;
  updateMaxIterations: (max: number) => Promise<void>;
  updateShareSampleData: (share: boolean) => Promise<void>;
  updateConfirmDestructiveEdits: (confirm: boolean) => Promise<void>;
  updateUseExpressionModel: (use: boolean) => Promise<void>;
  updateExpressionProvider: (provider: AIProvider) => Promise<void>;
  updateExpressionModel: (model: string) => Promise<void>;
  updateExpressionApiKey: (apiKey: string) => Promise<void>;
  updateExpressionBaseUrl: (baseUrl: string) => Promise<void>;
  updateUseAudit: (use: boolean) => Promise<void>;
  updateUseAuditModel: (use: boolean) => Promise<void>;
  updateAuditProvider: (provider: AIProvider) => Promise<void>;
  updateAuditModel: (model: string) => Promise<void>;
  updateAuditApiKey: (apiKey: string) => Promise<void>;
  updateAuditBaseUrl: (baseUrl: string) => Promise<void>;

  /** Resolve the effective provider/model/key/url for expression assist */
  getExpressionModelConfig: () => { provider: AIProvider; model: string; apiKey: string; baseUrl: string };

  /** Resolve the effective provider/model/key/url for audit */
  getAuditModelConfig: () => { provider: AIProvider; model: string; apiKey: string; baseUrl: string };

  // -- Chat actions --
  addMessage: (msg: ChatMessage) => void;
  updateMessage: (id: string, patch: Partial<ChatMessage>) => void;
  setMessages: (msgs: ChatMessage[]) => void;
  clearChat: () => void;
  setIsGenerating: (generating: boolean) => void;
  setError: (error: string | null) => void;
  setAbortController: (controller: AbortController | null) => void;
  cancelGeneration: () => void;
  addTokenUsage: (usage: TokenUsage) => void;
  resetSessionUsage: () => void;
  setStreamingText: (text: string) => void;
  appendStreamingText: (delta: string) => void;
  setStreamingSegments: (segments: MessageSegment[]) => void;
  addStreamingStepSegments: (text: string, toolCalls: ToolCallInfo[]) => void;
  setStoppedAtLimit: (stopped: boolean) => void;
  setPendingQuestion: (question: PendingQuestion | null) => void;
  setPendingApproval: (approval: PendingApproval | null) => void;
  toolStarted: (toolName: string) => void;
  toolFinished: (toolName: string) => void;

  // -- Multi-agent / per-tab concurrency --
  /** Set which tab owns the currently running agent. */
  setAgentTabId: (tabId: string | null) => void;
  /** Enqueue a prompt for the given tab when an agent is already running. */
  enqueuePrompt: (tabId: string, prompt: string) => void;
  /** Dequeue the next prompt for the given tab. Returns undefined if empty. */
  dequeuePrompt: (tabId: string) => string | undefined;
  /** Clear the run queue for a tab (e.g. on tab close). */
  clearRunQueue: (tabId: string) => void;
  /** Get the queue length for a tab. */
  getQueueLength: (tabId?: string) => number;

  // -- Named conversations --
  /** Start a new, empty conversation. Refused (false) while a turn runs. */
  newThread: () => boolean;
  /** Switch to another conversation of this tab. Refused (false) while a turn runs. */
  switchThread: (id: string) => boolean;
  renameThread: (id: string, name: string) => void;
  /** Delete a conversation. Refused (false) for the active one while a turn runs. */
  deleteThread: (id: string) => boolean;
  /** Every conversation with the active one up to date, newest first. */
  getThreads: () => AIThread[];

  // -- Tab session management --
  /** Snapshot the current AI session for saving to a tab. */
  snapshotSession: () => TabAISession;
  /** Restore an AI session from a tab snapshot. Cancels any in-progress generation. */
  restoreSession: (session: TabAISession | undefined) => void;
}

// ---------------------------------------------------------------------------
// Persistence helpers
// ---------------------------------------------------------------------------

const AI_SETTINGS_KEY = 'ai-settings';
const AI_CHAT_HISTORY_KEY = 'ai-chat-history';
const AI_STOPPED_AT_LIMIT_KEY = 'ai-stopped-at-limit';

function loadPersistedSettings(): AISettings {
  try {
    const raw = localStorage.getItem(AI_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AISettings>;
      return { ...DEFAULT_AI_SETTINGS, ...parsed };
    }
  } catch {
    // Ignore parse errors
  }
  return { ...DEFAULT_AI_SETTINGS };
}

function savePersistedSettings(settings: AISettings): void {
  try {
    localStorage.setItem(AI_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore save errors
  }
}

function loadPersistedChat(): ChatMessage[] {
  try {
    const raw = localStorage.getItem(AI_CHAT_HISTORY_KEY);
    if (raw) {
      return JSON.parse(raw) as ChatMessage[];
    }
  } catch {
    // Ignore parse errors
  }
  return [];
}

function savePersistedChat(messages: ChatMessage[]): void {
  try {
    // Keep only last 100 messages to avoid localStorage bloat
    const toSave = messages.slice(-100);
    localStorage.setItem(AI_CHAT_HISTORY_KEY, JSON.stringify(toSave));
  } catch {
    // Ignore save errors
  }
}

// Named conversations are kept per workflow (by meta.workflowId), so they
// come back when the same workflow is opened again.
const AI_THREADS_KEY_PREFIX = 'ai-threads:';
const AI_THREADS_INDEX_KEY = 'ai-threads-index';
const MAX_SAVED_THREADS = 10;
const MAX_SAVED_THREAD_MESSAGES = 50;
const MAX_SAVED_WORKFLOWS = 20;

interface SavedThreads {
  threads: AIThread[];
  activeThreadId: string;
}

function currentWorkflowId(): string | null {
  try {
    return useWorkflowStore.getState().workflowMeta.workflowId || null;
  } catch {
    return null;
  }
}

export function loadPersistedThreads(workflowId: string | null): SavedThreads | null {
  if (!workflowId) return null;
  try {
    const raw = localStorage.getItem(AI_THREADS_KEY_PREFIX + workflowId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedThreads;
    if (!Array.isArray(parsed.threads) || parsed.threads.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function readIndex(): string[] {
  try {
    const raw = localStorage.getItem(AI_THREADS_INDEX_KEY);
    const ids = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** The workflow whose conversations the store holds now. */
let threadsWorkflowId: string | null = null;

function savePersistedThreads(workflowId: string | null, saved: SavedThreads, allowRemove: boolean): void {
  if (!workflowId) return;
  threadsWorkflowId = workflowId;
  // Only conversations with something in them are worth keeping.
  const threads = saved.threads
    .filter((t) => t.messages.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SAVED_THREADS)
    .map((t) => ({ ...t, messages: t.messages.slice(-MAX_SAVED_THREAD_MESSAGES) }));
  try {
    const key = AI_THREADS_KEY_PREFIX + workflowId;
    let index = readIndex().filter((id) => id !== workflowId);
    if (threads.length === 0) {
      // Only an explicit clear or delete removes saved conversations, so a
      // fresh tab on the same workflow cannot wipe them by accident.
      if (!allowRemove) return;
      localStorage.removeItem(key);
      localStorage.setItem(AI_THREADS_INDEX_KEY, JSON.stringify(index));
      return;
    }
    index = [workflowId, ...index];
    for (const old of index.slice(MAX_SAVED_WORKFLOWS)) localStorage.removeItem(AI_THREADS_KEY_PREFIX + old);
    index = index.slice(0, MAX_SAVED_WORKFLOWS);
    const payload = JSON.stringify({ threads, activeThreadId: saved.activeThreadId });
    try {
      localStorage.setItem(key, payload);
    } catch {
      // Storage full: drop the oldest saved workflow and try once more.
      const oldest = index[index.length - 1];
      if (oldest && oldest !== workflowId) {
        localStorage.removeItem(AI_THREADS_KEY_PREFIX + oldest);
        index = index.slice(0, -1);
      }
      localStorage.setItem(key, payload);
    }
    localStorage.setItem(AI_THREADS_INDEX_KEY, JSON.stringify(index));
  } catch {
    // Ignore save errors
  }
}

const EMPTY_USAGE: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

export function makeThread(name: string, init: Partial<AIThread> = {}): AIThread {
  const now = Date.now();
  return {
    id: uuidv4(),
    name,
    messages: [],
    sessionUsage: { ...EMPTY_USAGE },
    stoppedAtLimit: false,
    createdAt: now,
    updatedAt: now,
    ...init,
  };
}

/** "Chat 3": the first unused number. */
function nextThreadName(threads: AIThread[]): string {
  const used = new Set(threads.map((t) => t.name));
  for (let n = threads.length + 1; ; n++) {
    if (!used.has(`Chat ${n}`)) return `Chat ${n}`;
  }
}

/** A thread name from the first message: its first line, shortened. */
export function threadNameFromPrompt(prompt: string): string {
  const line = prompt.trim().split('\n')[0]!.trim();
  return line.length > 40 ? `${line.slice(0, 37).trimEnd()}...` : line || 'Chat';
}

function loadPersistedStoppedAtLimit(): boolean {
  try {
    return localStorage.getItem(AI_STOPPED_AT_LIMIT_KEY) === 'true';
  } catch {
    return false;
  }
}

function savePersistedStoppedAtLimit(stopped: boolean): void {
  try {
    if (stopped) {
      localStorage.setItem(AI_STOPPED_AT_LIMIT_KEY, 'true');
    } else {
      localStorage.removeItem(AI_STOPPED_AT_LIMIT_KEY);
    }
  } catch {
    // Ignore save errors
  }
}

function buildAISettings(state: AIState): AISettings {
  return {
    enabled: state.enabled,
    externalAgentAccess: state.externalAgentAccess,
    externalAgentAllowRun: state.externalAgentAllowRun,
    provider: state.provider,
    model: state.model,
    apiKey: state.apiKey,
    baseUrl: state.baseUrl,
    maxIterations: state.maxIterations,
    shareSampleData: state.shareSampleData,
    confirmDestructiveEdits: state.confirmDestructiveEdits,
    useExpressionModel: state.useExpressionModel,
    expressionProvider: state.expressionProvider,
    expressionModel: state.expressionModel,
    expressionApiKey: state.expressionApiKey,
    expressionBaseUrl: state.expressionBaseUrl,
    useAudit: state.useAudit,
    useAuditModel: state.useAuditModel,
    auditProvider: state.auditProvider,
    auditModel: state.auditModel,
    auditApiKey: state.auditApiKey,
    auditBaseUrl: state.auditBaseUrl,
  };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

const INITIAL_THREAD = makeThread('Chat 1');

/** The thread list with the active thread's live state written into it. */
function syncThreads(s: Pick<AIState, 'threads' | 'activeThreadId' | 'messages' | 'sessionUsage' | 'stoppedAtLimit'>): AIThread[] {
  return s.threads.map((t) =>
    t.id === s.activeThreadId
      ? { ...t, messages: s.messages, sessionUsage: { ...s.sessionUsage }, stoppedAtLimit: s.stoppedAtLimit }
      : t,
  );
}

function persistThreads(s: AIState, allowRemove = false): void {
  savePersistedThreads(currentWorkflowId(), { threads: syncThreads(s), activeThreadId: s.activeThreadId }, allowRemove);
}

export const useAIStore = create<AIState>()((set, get) => ({
  ...DEFAULT_AI_SETTINGS,
  messages: [],
  isGenerating: false,
  error: null,
  abortController: null,
  sessionUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  streamingText: '',
  streamingSegments: [],
  stoppedAtLimit: false,
  pendingQuestion: null,
  runningTools: [],
  pendingApproval: null,
  threads: [INITIAL_THREAD],
  activeThreadId: INITIAL_THREAD.id,
  agentTabId: null,
  runQueues: {},

  loadAISettings: async () => {
    const settings = loadPersistedSettings();
    const messages = loadPersistedChat();
    const stoppedAtLimit = loadPersistedStoppedAtLimit();
    threadsWorkflowId = currentWorkflowId();
    const saved = loadPersistedThreads(threadsWorkflowId);
    const active = saved?.threads.find((t) => t.id === saved.activeThreadId) ?? saved?.threads[0];
    if (saved && active) {
      set({
        ...settings,
        threads: saved.threads,
        activeThreadId: active.id,
        messages: active.messages,
        stoppedAtLimit: active.stoppedAtLimit,
        sessionUsage: active.sessionUsage,
      });
      return;
    }
    const thread = makeThread('Chat 1', { messages, stoppedAtLimit });
    set({ ...settings, messages, stoppedAtLimit, threads: [thread], activeThreadId: thread.id });
  },

  updateEnabled: async (enabled) => {
    set({ enabled });
    savePersistedSettings(buildAISettings({ ...get(), enabled }));
    // Turning the built-in assistant off stops anything it is doing, so no
    // LLM request is left running after the switch.
    if (!enabled) get().cancelGeneration();
  },

  updateExternalAgentAccess: async (externalAgentAccess) => {
    set({ externalAgentAccess });
    savePersistedSettings(buildAISettings({ ...get(), externalAgentAccess }));
  },

  updateExternalAgentAllowRun: async (externalAgentAllowRun) => {
    set({ externalAgentAllowRun });
    savePersistedSettings(buildAISettings({ ...get(), externalAgentAllowRun }));
  },

  updateProvider: async (provider) => {
    // Auto-set a default model when switching providers
    const currentModel = get().model;
    const defaultForProvider = DEFAULT_MODELS[provider];
    const model = currentModel || defaultForProvider;
    set({ provider, model });
    savePersistedSettings(buildAISettings({ ...get(), provider, model }));
  },

  updateModel: async (model) => {
    set({ model });
    savePersistedSettings(buildAISettings({ ...get(), model }));
  },

  updateApiKey: async (apiKey) => {
    set({ apiKey });
    savePersistedSettings(buildAISettings({ ...get(), apiKey }));
  },

  updateBaseUrl: async (baseUrl) => {
    set({ baseUrl });
    savePersistedSettings(buildAISettings({ ...get(), baseUrl }));
  },

  updateMaxIterations: async (maxIterations) => {
    const clamped = Math.max(1, Math.min(100, maxIterations));
    set({ maxIterations: clamped });
    savePersistedSettings(buildAISettings({ ...get(), maxIterations: clamped }));
  },

  updateShareSampleData: async (shareSampleData) => {
    set({ shareSampleData });
    savePersistedSettings(buildAISettings({ ...get(), shareSampleData }));
  },

  updateConfirmDestructiveEdits: async (confirmDestructiveEdits) => {
    set({ confirmDestructiveEdits });
    savePersistedSettings(buildAISettings({ ...get(), confirmDestructiveEdits }));
  },

  updateUseExpressionModel: async (useExpressionModel) => {
    set({ useExpressionModel });
    savePersistedSettings(buildAISettings({ ...get(), useExpressionModel }));
  },

  updateExpressionProvider: async (expressionProvider) => {
    set({ expressionProvider });
    savePersistedSettings(buildAISettings({ ...get(), expressionProvider }));
  },

  updateExpressionModel: async (expressionModel) => {
    set({ expressionModel });
    savePersistedSettings(buildAISettings({ ...get(), expressionModel }));
  },

  updateExpressionApiKey: async (expressionApiKey) => {
    set({ expressionApiKey });
    savePersistedSettings(buildAISettings({ ...get(), expressionApiKey }));
  },

  updateExpressionBaseUrl: async (expressionBaseUrl) => {
    set({ expressionBaseUrl });
    savePersistedSettings(buildAISettings({ ...get(), expressionBaseUrl }));
  },

  updateUseAudit: async (useAudit) => {
    set({ useAudit });
    savePersistedSettings(buildAISettings({ ...get(), useAudit }));
  },

  updateUseAuditModel: async (useAuditModel) => {
    set({ useAuditModel });
    savePersistedSettings(buildAISettings({ ...get(), useAuditModel }));
  },

  updateAuditProvider: async (auditProvider) => {
    set({ auditProvider });
    savePersistedSettings(buildAISettings({ ...get(), auditProvider }));
  },

  updateAuditModel: async (auditModel) => {
    set({ auditModel });
    savePersistedSettings(buildAISettings({ ...get(), auditModel }));
  },

  updateAuditApiKey: async (auditApiKey) => {
    set({ auditApiKey });
    savePersistedSettings(buildAISettings({ ...get(), auditApiKey }));
  },

  updateAuditBaseUrl: async (auditBaseUrl) => {
    set({ auditBaseUrl });
    savePersistedSettings(buildAISettings({ ...get(), auditBaseUrl }));
  },

  getExpressionModelConfig: () => {
    const s = get();
    if (s.useExpressionModel && s.expressionModel) {
      return {
        provider: s.expressionProvider,
        model: s.expressionModel,
        apiKey: s.expressionApiKey || s.apiKey, // fall back to main key if same provider
        baseUrl: s.expressionBaseUrl || s.baseUrl,
      };
    }
    // Fall back to the main model
    return {
      provider: s.provider,
      model: s.model,
      apiKey: s.apiKey,
      baseUrl: s.baseUrl,
    };
  },

  getAuditModelConfig: () => {
    const s = get();
    if (s.useAuditModel && s.auditModel) {
      return {
        provider: s.auditProvider,
        model: s.auditModel,
        apiKey: s.auditApiKey || s.apiKey,
        baseUrl: s.auditBaseUrl || s.baseUrl,
      };
    }
    return {
      provider: s.provider,
      model: s.model,
      apiKey: s.apiKey,
      baseUrl: s.baseUrl,
    };
  },

  // -- Chat actions --

  addMessage: (msg) => {
    set((s) => {
      const messages = [...s.messages, msg];
      savePersistedChat(messages);
      const now = Date.now();
      const firstUserMessage = msg.role === 'user' && !s.messages.some((m) => m.role === 'user');
      const threads = s.threads.map((t) =>
        t.id === s.activeThreadId
          ? { ...t, updatedAt: now, ...(firstUserMessage && !t.named ? { name: threadNameFromPrompt(msg.content) } : {}) }
          : t,
      );
      return { messages, threads };
    });
    persistThreads(get());
  },


  updateMessage: (id, patch) => {
    set((s) => {
      const messages = s.messages.map((m) => (m.id === id ? { ...m, ...patch } : m));
      savePersistedChat(messages);
      return { messages };
    });
    persistThreads(get());
  },

  setMessages: (msgs) => {
    set({ messages: msgs });
    savePersistedChat(msgs);
    persistThreads(get());
  },

  clearChat: () => {
    const { pendingQuestion } = get();
    // Dismiss any pending follow-up question
    if (pendingQuestion) {
      set({ pendingQuestion: null });
    }
    set({
      messages: [],
      error: null,
      sessionUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      stoppedAtLimit: false,
      streamingText: '',
      streamingSegments: [],
    });
    savePersistedChat([]);
    savePersistedStoppedAtLimit(false);
    persistThreads(get(), true);
  },

  setIsGenerating: (isGenerating) => set({ isGenerating }),

  setError: (error) => set({ error }),

  setAbortController: (abortController) => set({ abortController }),

  cancelGeneration: () => {
    const { abortController, pendingQuestion, agentTabId } = get();
    // If a follow-up question is pending, dismiss it
    if (pendingQuestion) {
      set({ pendingQuestion: null });
    }
    if (abortController) {
      abortController.abort();
      set({ abortController: null, isGenerating: false, agentTabId: null, runningTools: [], pendingApproval: null });
    }
    // Clear the run queue for the tab that was running
    if (agentTabId) {
      get().clearRunQueue(agentTabId);
    }
  },

  addTokenUsage: (usage) => {
    set((s) => ({
      sessionUsage: {
        promptTokens: s.sessionUsage.promptTokens + usage.promptTokens,
        completionTokens: s.sessionUsage.completionTokens + usage.completionTokens,
        totalTokens: s.sessionUsage.totalTokens + usage.totalTokens,
      },
    }));
  },

  resetSessionUsage: () => {
    set({ sessionUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } });
  },

  setStreamingText: (streamingText) => set({ streamingText }),

  appendStreamingText: (delta) => {
    set((s) => ({ streamingText: s.streamingText + delta }));
  },

  setStreamingSegments: (streamingSegments) => set({ streamingSegments }),

  addStreamingStepSegments: (text, toolCalls) => {
    set((s) => {
      const newSegments = [...s.streamingSegments];
      // Text first (model "says" something), then tool calls (model "does" something)
      if (text) {
        newSegments.push({ type: 'text', content: text });
      }
      if (toolCalls.length > 0) {
        newSegments.push({ type: 'tool-calls', toolCalls });
      }
      return { streamingSegments: newSegments };
    });
  },

  setStoppedAtLimit: (stoppedAtLimit) => {
    set({ stoppedAtLimit });
    savePersistedStoppedAtLimit(stoppedAtLimit);
  },

  setPendingQuestion: (pendingQuestion) => set({ pendingQuestion }),

  setPendingApproval: (pendingApproval) => set({ pendingApproval }),

  toolStarted: (toolName) => set((s) => ({ runningTools: [...s.runningTools, toolName] })),

  toolFinished: (toolName) => set((s) => {
    const i = s.runningTools.indexOf(toolName);
    return i < 0 ? {} : { runningTools: [...s.runningTools.slice(0, i), ...s.runningTools.slice(i + 1)] };
  }),

  // -- Multi-agent / per-tab concurrency --

  setAgentTabId: (agentTabId) => set({ agentTabId }),

  enqueuePrompt: (tabId, prompt) => {
    set((s) => ({
      runQueues: {
        ...s.runQueues,
        [tabId]: [...(s.runQueues[tabId] ?? []), prompt],
      },
    }));
  },

  dequeuePrompt: (tabId) => {
    const queue = get().runQueues[tabId];
    if (!queue || queue.length === 0) return undefined;
    const [next, ...rest] = queue;
    set((s) => ({
      runQueues: { ...s.runQueues, [tabId]: rest },
    }));
    return next;
  },

  clearRunQueue: (tabId) => {
    set((s) => {
      const { [tabId]: _, ...rest } = s.runQueues;
      return { runQueues: rest };
    });
  },

  getQueueLength: (tabId) => {
    const id = tabId ?? get().agentTabId;
    if (!id) return 0;
    return get().runQueues[id]?.length ?? 0;
  },

  // -- Named conversations --

  newThread: () => {
    const s = get();
    if (s.isGenerating) return false;
    const thread = makeThread(nextThreadName(s.threads));
    set({
      threads: [...syncThreads(s), thread],
      activeThreadId: thread.id,
      messages: [],
      sessionUsage: { ...EMPTY_USAGE },
      stoppedAtLimit: false,
      error: null,
      streamingText: '',
      streamingSegments: [],
      pendingQuestion: null,
      pendingApproval: null,
    });
    savePersistedChat([]);
    savePersistedStoppedAtLimit(false);
    persistThreads(get());
    return true;
  },

  switchThread: (id) => {
    const s = get();
    if (id === s.activeThreadId) return true;
    if (s.isGenerating) return false;
    const threads = syncThreads(s);
    const target = threads.find((t) => t.id === id);
    if (!target) return false;
    set({
      threads,
      activeThreadId: target.id,
      messages: target.messages,
      sessionUsage: { ...target.sessionUsage },
      stoppedAtLimit: target.stoppedAtLimit,
      error: null,
      streamingText: '',
      streamingSegments: [],
      pendingQuestion: null,
      pendingApproval: null,
    });
    savePersistedChat(target.messages);
    savePersistedStoppedAtLimit(target.stoppedAtLimit);
    persistThreads(get());
    return true;
  },

  renameThread: (id, name) => {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) return;
    set((s) => ({ threads: s.threads.map((t) => (t.id === id ? { ...t, name: trimmed, named: true } : t)) }));
    persistThreads(get());
  },

  deleteThread: (id) => {
    const s = get();
    if (id === s.activeThreadId && s.isGenerating) return false;
    const remaining = syncThreads(s).filter((t) => t.id !== id);
    if (id !== s.activeThreadId) {
      set({ threads: remaining });
      persistThreads(get(), true);
      return true;
    }
    const next = [...remaining].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? makeThread('Chat 1');
    set({
      threads: remaining.length > 0 ? remaining : [next],
      activeThreadId: next.id,
      messages: next.messages,
      sessionUsage: { ...next.sessionUsage },
      stoppedAtLimit: next.stoppedAtLimit,
      error: null,
      streamingText: '',
      streamingSegments: [],
      pendingQuestion: null,
      pendingApproval: null,
    });
    savePersistedChat(next.messages);
    savePersistedStoppedAtLimit(next.stoppedAtLimit);
    persistThreads(get(), true);
    return true;
  },

  getThreads: () => [...syncThreads(get())].sort((a, b) => b.updatedAt - a.updatedAt),

  // -- Tab session management --

  snapshotSession: () => {
    const s = get();
    return {
      messages: s.messages,
      sessionUsage: { ...s.sessionUsage },
      stoppedAtLimit: s.stoppedAtLimit,
      error: s.error,
      threads: syncThreads(s),
      activeThreadId: s.activeThreadId,
    };
  },

  restoreSession: (session) => {
    // Cancel any in-progress generation before switching contexts
    const { abortController, pendingQuestion } = get();
    if (pendingQuestion) {
      set({ pendingQuestion: null });
    }
    if (abortController) {
      abortController.abort();
    }

    // Conversations: the tab's own, else the ones saved for this workflow,
    // else one conversation holding the session's messages.
    // A tab opened afresh on a workflow other than the one shown picks up
    // that workflow's saved conversations.
    const workflowId = currentWorkflowId();
    const saved = session?.threads?.length
      ? { threads: session.threads, activeThreadId: session.activeThreadId ?? session.threads[0]!.id }
      : !session && workflowId !== threadsWorkflowId
        ? loadPersistedThreads(workflowId)
        : null;
    const savedActive = saved && !session?.threads?.length
      ? saved.threads.find((t) => t.id === saved.activeThreadId) ?? saved.threads[0]
      : undefined;
    threadsWorkflowId = workflowId;

    if (savedActive && saved) {
      // A tab opened on a workflow with saved conversations.
      set({
        threads: saved.threads,
        activeThreadId: savedActive.id,
        messages: savedActive.messages,
        sessionUsage: { ...savedActive.sessionUsage },
        stoppedAtLimit: savedActive.stoppedAtLimit,
        error: null,
        isGenerating: false,
        abortController: null,
        agentTabId: null,
        streamingText: '',
        streamingSegments: [],
        pendingQuestion: null,
        runningTools: [],
        pendingApproval: null,
      });
    } else if (session) {
      const threads = saved?.threads ?? [makeThread('Chat 1', { messages: session.messages, stoppedAtLimit: session.stoppedAtLimit, sessionUsage: session.sessionUsage })];
      const activeThreadId = threads.some((t) => t.id === saved?.activeThreadId) ? saved!.activeThreadId : threads[0]!.id;
      set({
        threads,
        activeThreadId,
        messages: session.messages,
        sessionUsage: session.sessionUsage,
        stoppedAtLimit: session.stoppedAtLimit,
        error: session.error,
        isGenerating: false,
        abortController: null,
        agentTabId: null,
        streamingText: '',
        streamingSegments: [],
        pendingQuestion: null,
        runningTools: [],
        pendingApproval: null,
      });
    } else {
      // No session for this tab - start fresh
      const thread = makeThread('Chat 1');
      set({
        threads: [thread],
        activeThreadId: thread.id,
        messages: [],
        sessionUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        stoppedAtLimit: false,
        error: null,
        isGenerating: false,
        abortController: null,
        agentTabId: null,
        streamingText: '',
        streamingSegments: [],
        pendingQuestion: null,
        runningTools: [],
        pendingApproval: null,
      });
    }
    // Persist the new active session's chat
    savePersistedChat(get().messages);
    savePersistedStoppedAtLimit(get().stoppedAtLimit);
  },
}));
