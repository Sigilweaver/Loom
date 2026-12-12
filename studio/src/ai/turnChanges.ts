/**
 * Per-turn change summaries and turn-level undo.
 *
 * Each agent turn records the workflow before it ran. When the turn changed
 * the workflow, the pre-turn snapshot is pushed to history (so Ctrl+Z undoes
 * the whole turn) and a summary of what changed is attached to the turn's
 * chat message. The chat offers "Revert this turn" only while the canvas
 * still matches the state the turn left behind, the turn's snapshot is the
 * next undo step and no turn is running, so the button never reverts edits
 * made after the turn. Edits the user made on the canvas while the turn was
 * running are part of that turn's history step, as with Ctrl+Z.
 */

import type { Tool, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import { useWorkflowStore } from '@state/workflowStore';
import { useHistoryStore } from '@state/historyStore';
import { useAIStore, type ConfigFieldChange, type TurnChangeDetail } from '@state/aiStore';
import { formatValue } from './editApproval';

export interface TurnChanges {
  added: string[];
  removed: string[];
  changed: string[];
  wiresAdded: number;
  wiresRemoved: number;
  detail: TurnChangeDetail;
}

interface WorkflowState {
  tools: Tool[];
  wires: Wire[];
  meta: WorkflowMeta;
}

export function serializeWorkflow(tools: Tool[], wires: Wire[], meta: WorkflowMeta): string {
  return JSON.stringify({ tools, wires, meta });
}

function label(t: Tool): string {
  return `${t.type} [${t.id}]${t.comment ? ` (${t.comment})` : ''}`;
}

/** Positions are layout, not content; ignore them when comparing. */
function content(t: Tool): string {
  return JSON.stringify({ type: t.type, config: t.config, comment: t.comment ?? null });
}

function wireKey(w: Wire): string {
  return `${w.from.tool}.${w.from.socket}>${w.to.tool}.${w.to.socket}`;
}

/** Setting keys that are bookkeeping, not something the user set. */
function isInternalKey(key: string): boolean {
  return key.startsWith('_');
}

/** Which settings (and the comment) differ between two versions of a tool. */
export function diffToolFields(before: Tool, after: Tool): ConfigFieldChange[] {
  const fields: ConfigFieldChange[] = [];
  const b = (before.config ?? {}) as Record<string, unknown>;
  const a = (after.config ?? {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !isInternalKey(k));
  for (const key of keys) {
    const inBefore = key in b && b[key] !== undefined;
    const inAfter = key in a && a[key] !== undefined;
    if (inBefore && inAfter && JSON.stringify(b[key]) === JSON.stringify(a[key])) continue;
    if (!inBefore && !inAfter) continue;
    fields.push({
      key,
      ...(inBefore ? { before: formatValue(b[key]) } : {}),
      ...(inAfter ? { after: formatValue(a[key]) } : {}),
    });
  }
  if ((before.comment ?? '') !== (after.comment ?? '')) {
    fields.push({
      key: 'comment',
      ...(before.comment ? { before: formatValue(before.comment) } : {}),
      ...(after.comment ? { after: formatValue(after.comment) } : {}),
    });
  }
  if (before.type !== after.type) {
    fields.unshift({ key: 'type', before: before.type, after: after.type });
  }
  return fields;
}

function shortLabel(t: Tool | undefined, id: string): string {
  return t ? `${t.type} [${id.slice(0, 8)}]` : `[${id.slice(0, 8)}]`;
}

export function diffWorkflows(before: WorkflowState, after: WorkflowState): TurnChanges {
  const beforeById = new Map(before.tools.map((t) => [t.id, t]));
  const afterById = new Map(after.tools.map((t) => [t.id, t]));
  const beforeWires = new Map(before.wires.map((w) => [wireKey(w), w]));
  const afterWires = new Map(after.wires.map((w) => [wireKey(w), w]));
  const wireText = (w: Wire) => {
    const from = afterById.get(w.from.tool) ?? beforeById.get(w.from.tool);
    const to = afterById.get(w.to.tool) ?? beforeById.get(w.to.tool);
    return `${shortLabel(from, w.from.tool)}.${w.from.socket} -> ${shortLabel(to, w.to.tool)}.${w.to.socket}`;
  };
  const changedTools = after.tools.filter(
    (t) => beforeById.has(t.id) && content(beforeById.get(t.id)!) !== content(t),
  );
  const added = [...afterWires].filter(([k]) => !beforeWires.has(k)).map(([, w]) => w);
  const removed = [...beforeWires].filter(([k]) => !afterWires.has(k)).map(([, w]) => w);
  return {
    added: after.tools.filter((t) => !beforeById.has(t.id)).map(label),
    removed: before.tools.filter((t) => !afterById.has(t.id)).map(label),
    changed: changedTools.map(label),
    wiresAdded: added.length,
    wiresRemoved: removed.length,
    detail: {
      changedTools: changedTools.map((t) => ({ label: label(t), fields: diffToolFields(beforeById.get(t.id)!, t) })),
      wiresAdded: added.map(wireText),
      wiresRemoved: removed.map(wireText),
    },
  };
}

export function hasChanges(c: TurnChanges): boolean {
  return c.added.length + c.removed.length + c.changed.length + c.wiresAdded + c.wiresRemoved > 0;
}

/** Undo bookkeeping for turns of this session, keyed by chat message id. */
interface TurnUndoRecord {
  before: string;
  after: string;
}
const undoRecords = new Map<string, TurnUndoRecord>();

export function recordTurnUndo(messageId: string, before: WorkflowState, after: WorkflowState): void {
  undoRecords.set(messageId, {
    before: serializeWorkflow(before.tools, before.wires, before.meta),
    after: serializeWorkflow(after.tools, after.wires, after.meta),
  });
}

/** Why a turn cannot be undone from the chat, or null when it can. */
export function turnUndoBlocker(messageId: string): string | null {
  const record = undoRecords.get(messageId);
  if (!record) return 'Revert from the chat is available for changes made since Studio started. Use Undo (Ctrl+Z) instead.';
  // A running turn has captured the current canvas as its starting point;
  // reverting under it would make it record the revert as its own change.
  if (useAIStore.getState().isGenerating) return 'Wait for the assistant to finish, or stop it, before reverting a turn.';
  const { tools, wires, workflowMeta } = useWorkflowStore.getState();
  const now = serializeWorkflow(tools, wires, workflowMeta);
  if (now === record.before) return 'Reverted. Use Redo (Ctrl+Shift+Z) to restore these changes.';
  if (now !== record.after) {
    return 'The workflow changed after this turn. Use Undo (Ctrl+Z) to step back.';
  }
  const past = useHistoryStore.getState().past;
  const top = past[past.length - 1];
  if (!top || serializeWorkflow(top.tools, top.wires, top.meta) !== record.before) {
    return 'This turn is no longer the latest undo step. Use Undo (Ctrl+Z) to step back.';
  }
  return null;
}

/** Undo one turn's changes through history (so Redo restores them). */
export function undoTurn(messageId: string): boolean {
  if (turnUndoBlocker(messageId)) return false;
  const snapshot = useHistoryStore.getState().undo();
  if (!snapshot) return false;
  useWorkflowStore.getState().loadWorkflow(snapshot.tools, snapshot.wires, snapshot.meta);
  // The record stays: after Redo the canvas matches it again and the turn
  // can be undone from the chat once more.
  return true;
}

/** @internal Test helper. */
export function clearTurnUndoRecords(): void {
  undoRecords.clear();
}
