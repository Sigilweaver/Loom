/**
 * External agent access: shares the open workflow with an agent outside
 * Studio (through the Loom MCP server) and applies the agent's edits.
 *
 * While the "External agent access (MCP)" switch is on, Studio:
 * - turns the Server's agent bridge on, which writes a private connection
 *   file the MCP server reads;
 * - publishes the active tab's workflow shortly after each change;
 * - polls for edits the agent made and applies them to the canvas as one
 *   Undo step.
 *
 * Studio is the source of truth. If the canvas changed and was not yet
 * published when an agent edit arrives, Studio's version wins and the agent
 * sees it on its next read.
 *
 * Nothing here talks to an LLM; the agent runs elsewhere with its own model.
 * Saved connections stay references: credentials are never shared.
 */

import { create } from 'zustand';
import type { Tool, WorkflowMeta } from '@domain/workflow/entities/workflow';
import { WorkflowSerializer, type WorkflowJSON } from '@domain/workflow/services/WorkflowSerializer';
import { getSessionToken } from '../api/backend';
import { getApiBase } from '../api/serverUrl';
import { useAIStore } from '../state/aiStore';
import { useHistoryStore } from '../state/historyStore';
import { useTabStore } from '../state/tabStore';
import { useWorkflowStore } from '../state/workflowStore';
import { createLogger } from '../utils/logger';

const logger = createLogger('ExternalAgent');

export const PUBLISH_DEBOUNCE_MS = 300;
export const POLL_INTERVAL_MS = 1000;

// ---------------------------------------------------------------------------
// Status shown in Settings
// ---------------------------------------------------------------------------

export interface AgentBridgeStatus {
  /** The bridge is on in the Server and the workflow is shared. */
  connected: boolean;
  /** Where the MCP server finds the address and token (from the Server). */
  connectionFile: string | null;
  /** When an agent last called in (ms since epoch), if it has. */
  agentLastSeen: number | null;
  /** The last edit an agent made, for the panel. */
  lastAgentEdit: { at: number; note: string | null } | null;
  /** Why the bridge is not on, if it is not. */
  error: string | null;
}

const INITIAL_STATUS: AgentBridgeStatus = {
  connected: false,
  connectionFile: null,
  agentLastSeen: null,
  lastAgentEdit: null,
  error: null,
};

export const useAgentBridgeStatus = create<AgentBridgeStatus>()(() => ({ ...INITIAL_STATUS }));

function setStatus(patch: Partial<AgentBridgeStatus>): void {
  useAgentBridgeStatus.setState(patch);
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

class BridgeHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function bridgeRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getSessionToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  // Plain fetch, never the desktop shell's credential proxy: a shared
  // workflow must keep its loom-connection:// references, so no stored
  // credential ever reaches the bridge or the agent.
  const response = await fetch(`${getApiBase()}/agent-bridge${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === 'string') message = body.detail;
    } catch {
      // keep the status line
    }
    throw new BridgeHttpError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

interface ServerStatus {
  available: boolean;
  reason?: string;
  enabled: boolean;
  allowRun: boolean;
  connectionFile: string | null;
  agentLastSeen: number | null;
}

interface ChangesResponse {
  changed: boolean;
  revision?: number;
  workflow?: WorkflowJSON;
  note?: string | null;
}

// ---------------------------------------------------------------------------
// Workflow helpers
// ---------------------------------------------------------------------------

/** JSON with object keys sorted, so equal workflows compare equal. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function currentWorkflowJSON(): WorkflowJSON {
  const { tools, wires, workflowMeta } = useWorkflowStore.getState();
  return JSON.parse(WorkflowSerializer.toJSON(tools, wires, workflowMeta)) as WorkflowJSON;
}

/**
 * Tools for the canvas from an agent's workflow. A tool the agent left as it
 * was keeps Studio's own object (with its editor state); a changed or new
 * tool is read the way a saved file is.
 */
export function mergeAgentTools(current: Tool[], currentJSON: WorkflowJSON, agent: WorkflowJSON): Tool[] {
  const loaded = WorkflowSerializer.fromJSON(JSON.stringify(agent)).tools;
  const before = new Map<string, string>();
  (currentJSON.tools as unknown as Array<{ id: string }>).forEach((tool) => {
    before.set(tool.id, stableStringify(tool));
  });
  const originals = new Map(current.map((t) => [t.id, t]));
  return loaded.map((tool, index) => {
    const raw = (agent.tools as unknown as Array<{ id: string }>)[index];
    const original = originals.get(tool.id);
    if (original && raw && before.get(tool.id) === stableStringify(raw)) return original;
    return tool;
  });
}

/**
 * Workflow meta for the canvas after an agent edit: Studio's own meta with the
 * agent's tool containers. Only containers come from the agent; the name,
 * author and other fields stay Studio's. `loaded` is the agent's workflow read
 * the way a saved file is, so malformed containers are dropped and member
 * lists are pruned to tools that exist. No containers clears them. Returns
 * `current` itself when the containers did not change.
 */
export function mergeAgentContainers(current: WorkflowMeta, loaded: WorkflowMeta): WorkflowMeta {
  const next = loaded.containers && loaded.containers.length > 0 ? loaded.containers : undefined;
  if (stableStringify(current.containers ?? []) === stableStringify(next ?? [])) return current;
  const meta: WorkflowMeta = { ...current };
  if (next) meta.containers = next;
  else delete meta.containers;
  return meta;
}

function applyAgentWorkflow(agent: WorkflowJSON): void {
  const store = useWorkflowStore.getState();
  const currentJSON = currentWorkflowJSON();
  const tools = mergeAgentTools(store.tools, currentJSON, agent);
  const workflowMeta = mergeAgentContainers(
    store.workflowMeta,
    WorkflowSerializer.fromJSON(JSON.stringify(agent)).meta,
  );

  useHistoryStore.getState().pushState(store.tools, store.wires, store.workflowMeta);
  const selectedId = store.selectedTool?.id;
  useWorkflowStore.setState({
    tools,
    wires: agent.wires,
    workflowMeta,
    selectedTool: tools.find((t) => t.id === selectedId) ?? null,
  });
  const tabId = useTabStore.getState().activeTabId;
  if (tabId) useTabStore.getState().markTabDirty(tabId);
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

interface BridgeState {
  on: boolean;
  serverEnabled: boolean;
  serverEnableSent: boolean;
  allowRun: boolean;
  docId: string | null;
  revision: number;
  publishedKey: string | null;
  publishTimer: ReturnType<typeof setTimeout> | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  pollQueued: boolean;
}

function freshState(): BridgeState {
  return {
    on: false,
    serverEnabled: false,
    serverEnableSent: false,
    allowRun: false,
    docId: null,
    revision: 0,
    publishedKey: null,
    publishTimer: null,
    pollTimer: null,
    pollQueued: false,
  };
}

let state = freshState();
let generation = 0;
let queue: Promise<void> = Promise.resolve();

/** Run bridge work one step at a time, so a poll never races a publish or turn-off. */
function serial(task: () => Promise<void>, taskGen?: number): Promise<void> {
  queue = queue
    .then(async () => {
      if (taskGen !== undefined && taskGen !== generation) return;
      await task();
    })
    .catch((error: unknown) => {
      if (taskGen !== undefined && taskGen !== generation) return;
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('External agent bridge:', message);
      if (error instanceof BridgeHttpError && error.status === 403) {
        // The Server forgot the bridge (restarted, or turned off elsewhere).
        state.serverEnabled = false;
        state.publishedKey = null;
      }
      setStatus({ connected: false, error: message });
    });
  return queue;
}

async function ensureServerEnabled(gen: number): Promise<boolean> {
  if (gen !== generation || !state.on) return false;
  if (state.serverEnabled) return true;
  state.serverEnableSent = true;
  const status = await bridgeRequest<ServerStatus>('/state', {
    method: 'PUT',
    body: JSON.stringify({ enabled: true, allowRun: state.allowRun }),
  });
  if (gen !== generation || !state.on) return false;
  if (!status.available) {
    throw new Error(status.reason ?? 'External agent access is not available on this Server');
  }
  state.serverEnabled = true;
  state.publishedKey = null;
  setStatus({ connectionFile: status.connectionFile, error: null });
  return true;
}

async function publish(gen: number): Promise<void> {
  if (gen !== generation || !state.on) return;
  if (!(await ensureServerEnabled(gen))) return;
  const tabId = useTabStore.getState().activeTabId;
  if (!tabId) return;
  const workflow = currentWorkflowJSON();
  const key = stableStringify(workflow);
  if (tabId !== state.docId) {
    if (state.docId) {
      await bridgeRequest<void>(`/documents/${encodeURIComponent(state.docId)}`, { method: 'DELETE' });
      if (gen !== generation || !state.on) return;
    }
    state.docId = tabId;
    state.publishedKey = null;
  }
  if (key === state.publishedKey) return;
  const result = await bridgeRequest<{ revision: number }>(`/documents/${encodeURIComponent(tabId)}`, {
    method: 'PUT',
    body: JSON.stringify({ name: workflow.meta.name, workflow, active: true }),
  });
  if (gen !== generation || !state.on) return;
  state.revision = result.revision;
  state.publishedKey = key;
  setStatus({ connected: true, error: null });
}

async function poll(gen: number): Promise<void> {
  if (gen !== generation || !state.on) return;
  if (!state.serverEnabled || !state.docId || state.docId !== useTabStore.getState().activeTabId) {
    await publish(gen);
    return;
  }
  const polledDocId = state.docId;
  const changes = await bridgeRequest<ChangesResponse>(
    `/documents/${encodeURIComponent(polledDocId)}/changes?since=${state.revision}`,
  );
  if (gen !== generation || !state.on) return;
  if (polledDocId !== state.docId || polledDocId !== useTabStore.getState().activeTabId) return;
  if (changes.changed && changes.workflow && typeof changes.revision === 'number') {
    const pendingLocal = stableStringify(currentWorkflowJSON()) !== state.publishedKey;
    if (pendingLocal) {
      // The canvas changed meanwhile: Studio wins, the agent rereads.
      logger.info('Canvas changed while an agent edit arrived; keeping the canvas');
      state.revision = changes.revision;
      await publish(gen);
    } else {
      applyAgentWorkflow(changes.workflow);
      state.revision = changes.revision;
      state.publishedKey = stableStringify(changes.workflow);
      setStatus({ lastAgentEdit: { at: Date.now(), note: changes.note ?? null } });
      // Publish Studio's own reading of the edit if it differs.
      await publish(gen);
    }
  }
  if (gen !== generation || !state.on) return;
  const status = await bridgeRequest<ServerStatus>('/status');
  if (gen !== generation || !state.on) return;
  setStatus({ agentLastSeen: status.agentLastSeen ? status.agentLastSeen * 1000 : null });
}

function schedulePublish(): void {
  if (!state.on) return;
  const gen = generation;
  if (state.publishTimer) clearTimeout(state.publishTimer);
  state.publishTimer = setTimeout(() => {
    state.publishTimer = null;
    if (gen === generation && state.on) void serial(() => publish(gen), gen);
  }, PUBLISH_DEBOUNCE_MS);
}

function turnOn(allowRun: boolean): void {
  if (state.on) return;
  const gen = ++generation;
  state.on = true;
  state.allowRun = allowRun;
  void serial(() => publish(gen), gen);
  state.pollTimer = setInterval(() => {
    if (gen !== generation || !state.on || state.pollQueued) return;
    state.pollQueued = true;
    void serial(async () => {
      try {
        await poll(gen);
      } finally {
        if (gen === generation) state.pollQueued = false;
      }
    }, gen);
  }, POLL_INTERVAL_MS);
}

function turnOff(): Promise<void> {
  const needsDisable = state.serverEnabled || state.serverEnableSent;
  const gen = ++generation;
  if (state.publishTimer) clearTimeout(state.publishTimer);
  if (state.pollTimer) clearInterval(state.pollTimer);
  state = freshState();
  useAgentBridgeStatus.setState({ ...INITIAL_STATUS });
  if (!needsDisable) return queue;
  return serial(async () => {
    if (gen !== generation || state.on) return;
    try {
      await bridgeRequest<ServerStatus>('/state', {
        method: 'PUT',
        body: JSON.stringify({ enabled: false }),
      });
    } catch (error) {
      logger.warn('Could not turn the external agent bridge off:', error);
    }
  }, gen);
}

function setAllowRun(allowRun: boolean): void {
  if (!state.on || state.allowRun === allowRun) return;
  const gen = generation;
  state.allowRun = allowRun;
  state.serverEnabled = false; // re-send the state with the new setting
  void serial(() => publish(gen), gen);
}

/**
 * Start following the External agent access switch. Returns a function that
 * stops following it and turns the bridge off.
 */
export function startExternalAgentBridge(): () => void {
  const sync = () => {
    const { externalAgentAccess, externalAgentAllowRun } = useAIStore.getState();
    if (externalAgentAccess) {
      turnOn(externalAgentAllowRun);
      setAllowRun(externalAgentAllowRun);
    } else if (state.on) {
      void turnOff();
    }
  };
  sync();
  const unsubscribeAI = useAIStore.subscribe(sync);
  const unsubscribeWorkflow = useWorkflowStore.subscribe((next, prev) => {
    if (next.tools !== prev.tools || next.wires !== prev.wires || next.workflowMeta !== prev.workflowMeta) {
      schedulePublish();
    }
  });
  const unsubscribeTabs = useTabStore.subscribe((next, prev) => {
    if (next.activeTabId !== prev.activeTabId) schedulePublish();
  });
  return () => {
    unsubscribeAI();
    unsubscribeWorkflow();
    unsubscribeTabs();
    void turnOff();
  };
}

/** For tests: wait until queued bridge work has finished. */
export function flushExternalAgentBridge(): Promise<void> {
  return queue;
}
