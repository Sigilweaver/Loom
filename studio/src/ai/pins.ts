/**
 * Pinned tools for the AI assistant chat.
 *
 * The user can pin tools of the current workflow so their settings and the
 * columns Studio already knows for them stay in the assistant's context on
 * every turn, instead of relying on the truncated canvas summary.
 *
 * Pins belong to a workflow tab (like the tab's conversations) and live in
 * memory for the session. They are capped at {@link MAX_PINNED_TOOLS}, the
 * context they add is bounded by {@link PINNED_CONTEXT_CHAR_BUDGET}, and a pin
 * drops automatically when its tool is deleted from the canvas.
 *
 * Columns come only from what Studio has cached (config panels' input
 * metadata and previews); building the context never calls the Server or a
 * provider.
 */

import { create } from 'zustand';
import type { Tool, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import { WorkflowSerializer, type WorkflowJSON } from '@domain/workflow/services/WorkflowSerializer';
import { getCachedMetadata, getCachedPreview } from '@api/cache';
import { useSettingsStore } from '@state/settingsStore';
import { useTabStore } from '@state/tabStore';
import { useWorkflowStore } from '@state/workflowStore';
import { createLogger } from '@utils/logger';
import { stripInternalIds } from './prompts/system';

const logger = createLogger('AIPins');

/** Most tools that can be pinned in one workflow tab. */
export const MAX_PINNED_TOOLS = 5;
/** Upper bound on the pinned-tools section added to the prompt. */
export const PINNED_CONTEXT_CHAR_BUDGET = 8000;
/** Longest settings JSON shown for one pinned tool. */
const MAX_CONFIG_CHARS = 1500;
/** Most columns listed for one socket. */
const MAX_COLUMNS = 40;
/** Key for pins when no tab is open (tests, first launch). */
const NO_TAB_KEY = '__no-tab__';

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

interface PinState {
  /** Pinned tool ids per workflow tab, in pin order. */
  pinsByTab: Record<string, string[]>;
}

export const usePinStore = create<PinState>()(() => ({ pinsByTab: {} }));

/** The tab whose pins apply now. */
export function currentPinKey(): string {
  return useTabStore.getState().activeTabId ?? NO_TAB_KEY;
}

const EMPTY: readonly string[] = Object.freeze([]);

function rawPins(key: string): readonly string[] {
  return usePinStore.getState().pinsByTab[key] ?? EMPTY;
}

function setPins(key: string, ids: readonly string[]): void {
  usePinStore.setState((s) => {
    const next = { ...s.pinsByTab };
    if (ids.length > 0) next[key] = [...ids];
    else delete next[key];
    return { pinsByTab: next };
  });
}

/**
 * Pinned tool ids of the current tab that still exist on the canvas, in pin
 * order. A pin whose tool is gone is never reported, even before pruning.
 */
export function getPinnedToolIds(
  tools: readonly Tool[] = useWorkflowStore.getState().tools,
  key: string = currentPinKey(),
): string[] {
  const existing = new Set(tools.map((t) => t.id));
  return rawPins(key).filter((id) => existing.has(id));
}

export type PinResult = { ok: true } | { ok: false; reason: string };

/** Pin a tool of the current tab. Refused for unknown tools and past the cap. */
export function pinTool(toolId: string): PinResult {
  const { tools } = useWorkflowStore.getState();
  if (!tools.some((t) => t.id === toolId)) {
    return { ok: false, reason: 'That tool is not on the canvas.' };
  }
  const key = currentPinKey();
  const pinned = getPinnedToolIds(tools, key);
  if (pinned.includes(toolId)) return { ok: true };
  if (pinned.length >= MAX_PINNED_TOOLS) {
    return { ok: false, reason: `You can pin up to ${MAX_PINNED_TOOLS} tools. Unpin one first.` };
  }
  setPins(key, [...pinned, toolId]);
  return { ok: true };
}

export function unpinTool(toolId: string): void {
  const key = currentPinKey();
  setPins(key, rawPins(key).filter((id) => id !== toolId));
}

export function clearPins(key: string = currentPinKey()): void {
  setPins(key, []);
}

/** React hook: pinned tools of the current tab, in pin order. */
export function usePinnedTools(): Tool[] {
  const tools = useWorkflowStore((s) => s.tools);
  const key = useTabStore((s) => s.activeTabId) ?? NO_TAB_KEY;
  const ids = usePinStore((s) => s.pinsByTab[key] ?? EMPTY);
  const byId = new Map(tools.map((t) => [t.id, t]));
  return ids.map((id) => byId.get(id)).filter((t): t is Tool => t !== undefined);
}

// ---------------------------------------------------------------------------
// Pruning
// ---------------------------------------------------------------------------

let pruningStarted = false;

/**
 * Drop pins when their tools are deleted, and forget pins of closed tabs.
 *
 * A removal only counts when the tab and workflow stayed the same, so
 * switching tabs or opening another file (which swaps the whole tool list)
 * never prunes the pins of the tab being left. Started once on first import.
 */
export function startPinPruning(): void {
  if (pruningStarted) return;
  pruningStarted = true;

  let last = {
    tabKey: currentPinKey(),
    workflowId: useWorkflowStore.getState().workflowMeta.workflowId,
    tools: useWorkflowStore.getState().tools,
  };

  useWorkflowStore.subscribe((next) => {
    const tabKey = currentPinKey();
    const workflowId = next.workflowMeta.workflowId;
    if (next.tools !== last.tools && tabKey === last.tabKey && workflowId === last.workflowId) {
      const remaining = new Set(next.tools.map((t) => t.id));
      const removed = new Set(last.tools.map((t) => t.id).filter((id) => !remaining.has(id)));
      const pins = rawPins(tabKey);
      if (removed.size > 0 && pins.some((id) => removed.has(id))) {
        setPins(tabKey, pins.filter((id) => !removed.has(id)));
      }
    }
    last = { tabKey, workflowId, tools: next.tools };
  });

  useTabStore.subscribe((next, prev) => {
    if (next.tabs === prev.tabs) return;
    const open = new Set(next.tabs.map((t) => t.id));
    const stale = Object.keys(usePinStore.getState().pinsByTab).filter((k) => k !== NO_TAB_KEY && !open.has(k));
    for (const key of stale) setPins(key, []);
  });
}

startPinPruning();

// ---------------------------------------------------------------------------
// Prompt context
// ---------------------------------------------------------------------------

export interface KnownColumn {
  name: string;
  dtype: string;
}

/**
 * Columns Studio already knows for one socket of a tool, or null when none
 * are cached. `input` sockets report what arrives; `output` what leaves.
 */
export type KnownColumnsReader = (
  toolId: string,
  direction: 'input' | 'output',
  socketId: string,
  workflow: { tools: Tool[]; wires: Wire[]; meta: WorkflowMeta },
) => KnownColumn[] | null;

function upstreamJSON(toolId: string, tools: Tool[], wires: Wire[], meta: WorkflowMeta): WorkflowJSON {
  const sub = WorkflowSerializer.extractUpstreamSubgraph(tools, wires, toolId);
  return JSON.parse(WorkflowSerializer.toJSON(sub.tools, sub.wires, meta)) as WorkflowJSON;
}

/** Reads the caches the config panels and previews fill. Never fetches. */
export const readCachedColumns: KnownColumnsReader = (toolId, direction, socketId, { tools, wires, meta }) => {
  try {
    const workflow = upstreamJSON(toolId, tools, wires, meta);
    if (direction === 'input') {
      const cached = getCachedMetadata(toolId, workflow, socketId);
      return cached?.columns ?? null;
    }
    const rows = useSettingsStore.getState().backend.previewRows;
    const cached = getCachedPreview(toolId, workflow, rows, socketId);
    return cached?.data_schema?.columns ?? null;
  } catch (err) {
    // A workflow the serializer rejects just means no known columns.
    logger.debug('Could not read cached columns for a pinned tool:', err);
    return null;
  }
};

function describeTool(t: Pick<Tool, 'id' | 'type' | 'comment'>): string {
  return `${t.type} [${t.id}]${t.comment ? ` // ${t.comment}` : ''}`;
}

function describeColumns(columns: KnownColumn[] | null): string {
  if (columns === null) return 'columns not known yet (preview the tool or open its settings to load them)';
  if (columns.length === 0) return 'no columns';
  const shown = columns.slice(0, MAX_COLUMNS).map((c) => `${c.name} (${c.dtype})`).join(', ');
  return columns.length > MAX_COLUMNS ? `${shown}, and ${columns.length - MAX_COLUMNS} more` : shown;
}

function describeConfig(config: Record<string, unknown>): string {
  const visible = Object.fromEntries(Object.entries(config).filter(([k]) => !k.startsWith('_')));
  const text = JSON.stringify(stripInternalIds(visible));
  return text.length > MAX_CONFIG_CHARS ? `${text.slice(0, MAX_CONFIG_CHARS)}... [truncated; use get_tool_config]` : text;
}

function outputSocketIds(tool: Tool, wires: Wire[]): string[] {
  const ids = new Set<string>();
  for (const s of tool.sockets ?? []) if (s.direction === 'output') ids.add(s.id);
  for (const w of wires) if (w.from.tool === tool.id) ids.add(w.from.socket);
  return [...ids];
}

function describePinnedTool(
  tool: Tool,
  tools: Tool[],
  wires: Wire[],
  meta: WorkflowMeta,
  readColumns: KnownColumnsReader,
): string {
  const workflow = { tools, wires, meta };
  const lines = [`### ${describeTool(tool)}`, `Settings: ${describeConfig(tool.config as Record<string, unknown>)}`];

  const incoming = wires.filter((w) => w.to.tool === tool.id);
  if (incoming.length === 0) {
    lines.push('Inputs: none connected');
  } else {
    lines.push('Inputs:');
    const seenSockets = new Set<string>();
    for (const w of incoming) {
      const from = tools.find((t) => t.id === w.from.tool);
      const source = from ? `${from.type} [${from.id}].${w.from.socket}` : `${w.from.tool}.${w.from.socket}`;
      const first = !seenSockets.has(w.to.socket);
      seenSockets.add(w.to.socket);
      const columns = first ? describeColumns(readColumns(tool.id, 'input', w.to.socket, workflow)) : 'see above';
      lines.push(`- ${w.to.socket} <- ${source}: ${columns}`);
    }
  }

  const outputs = outputSocketIds(tool, wires);
  if (outputs.length > 0) {
    lines.push('Outputs:');
    for (const socket of outputs) {
      lines.push(`- ${socket}: ${describeColumns(readColumns(tool.id, 'output', socket, workflow))}`);
    }
  }
  return lines.join('\n');
}

/**
 * The prompt section for pinned tools, or '' when nothing is pinned. Pins of
 * deleted tools are skipped, at most {@link MAX_PINNED_TOOLS} are included
 * and the whole section stays within {@link PINNED_CONTEXT_CHAR_BUDGET}.
 */
export function buildPinnedToolsContext(
  tools: Tool[],
  wires: Wire[],
  meta: WorkflowMeta,
  pinnedIds: readonly string[],
  readColumns: KnownColumnsReader = readCachedColumns,
): string {
  const byId = new Map(tools.map((t) => [t.id, t]));
  const pinned = pinnedIds
    .map((id) => byId.get(id))
    .filter((t): t is Tool => t !== undefined)
    .slice(0, MAX_PINNED_TOOLS);
  if (pinned.length === 0) return '';

  const header = '\n## Pinned Tools\n\nThe user pinned these tools so you keep them in mind. Their settings and known columns below are current for this turn and take precedence over the canvas summary.';
  const blocks: string[] = [];
  let used = header.length;
  let omitted = 0;
  for (const tool of pinned) {
    const block = `\n\n${describePinnedTool(tool, tools, wires, meta, readColumns)}`;
    if (used + block.length > PINNED_CONTEXT_CHAR_BUDGET) {
      if (blocks.length === 0) {
        // Always keep the first pin, cut to fit.
        const room = PINNED_CONTEXT_CHAR_BUDGET - used - 40;
        blocks.push(`${block.slice(0, Math.max(room, 0))}\n... [truncated]`);
        used = PINNED_CONTEXT_CHAR_BUDGET;
      } else {
        omitted++;
      }
      continue;
    }
    blocks.push(block);
    used += block.length;
  }
  const note = omitted > 0
    ? `\n\n(${omitted} more pinned tool(s) left out to keep the prompt short; use get_tool_config to read them.)`
    : '';
  return `${header}${blocks.join('')}${note}`;
}

/** The pinned-tools section for the current tab and canvas. */
export function buildCurrentPinnedToolsContext(readColumns: KnownColumnsReader = readCachedColumns): string {
  const { tools, wires, workflowMeta } = useWorkflowStore.getState();
  return buildPinnedToolsContext(tools, wires, workflowMeta, getPinnedToolIds(tools), readColumns);
}
