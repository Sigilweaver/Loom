/**
 * Where a tool inserted from the command palette goes. With one tool
 * selected, the new tool goes just to the right of it, wired from its main
 * output; otherwise it goes in the middle of the view.
 */
import type { Socket, Tool, ToolConfig, ToolContainer, ToolDefinition, Wire } from '@domain/workflow/entities/workflow';
import { JoinSockets } from '@domain/workflow/constants/socketIds';
import {
  CONTAINER_HEADER_HEIGHT,
  CONTAINER_LABEL_ALLOWANCE,
  CONTAINER_PADDING,
  containerOfTool,
} from '@domain/workflow/services/containers';

/** Horizontal step from the selected tool: a 60px node plus a gap. */
export const WIRED_INSERT_STEP_X = 140;
/** Vertical step when that spot is taken. */
export const WIRED_INSERT_STEP_Y = 80;
const NODE_SIZE = 60;
const MAX_TRIES = 25;

/**
 * The output a new tool hangs off: Join's matched rows (J), otherwise the
 * first output (T for Filter, U for Unique).
 */
export function mainOutput(sockets: readonly Socket[]): Socket | undefined {
  const outputs = sockets.filter((s) => s.direction === 'output');
  return outputs.find((s) => s.id === JoinSockets.OUTPUT_MATCH) ?? outputs[0];
}

/** The tool a palette insert goes after: the one selected tool, if it has an output. */
export function insertAfterTarget(selectedIds: readonly string[], tools: readonly Tool[]): Tool | undefined {
  if (selectedIds.length !== 1) return undefined;
  const tool = tools.find((t) => t.id === selectedIds[0]);
  return tool && mainOutput(tool.sockets) ? tool : undefined;
}

export interface WiredInsertPlan {
  x: number;
  y: number;
  wire: Wire;
  /**
   * The containers with the new tool added to the selected tool's container,
   * which grows to fit it. Absent when the selected tool is in no container.
   */
  containers?: ToolContainer[];
}

/** The rectangle a container covers on the canvas; a collapsed one shows only its title bar. */
function containerRect(c: ToolContainer) {
  return { x: c.x, y: c.y, width: c.width, height: c.collapsed ? CONTAINER_HEADER_HEIGHT : c.height };
}

/** Add a tool at (x, y) to a container, growing the frame to hold it. */
function addToContainer(
  containers: readonly ToolContainer[],
  id: string,
  toolId: string,
  x: number,
  y: number,
): ToolContainer[] {
  return containers.map((c) => {
    if (c.id !== id) return c;
    const right = Math.max(c.x + c.width, x + NODE_SIZE + CONTAINER_PADDING);
    const bottom = Math.max(c.y + c.height, y + NODE_SIZE + CONTAINER_PADDING + CONTAINER_LABEL_ALLOWANCE);
    return { ...c, toolIds: [...c.toolIds, toolId], width: right - c.x, height: bottom - c.y };
  });
}

/**
 * Plan a wired insert of a new tool after the selected one. Returns null when
 * the selected tool has no output or the new tool has no input, in which case
 * the tool is inserted unconnected as before. The new tool steps down past
 * other tools and past containers other than the selected tool's, and joins
 * the selected tool's container.
 */
export function planWiredInsert(
  selected: Tool,
  definition: Pick<ToolDefinition, 'sockets'>,
  newToolId: string,
  tools: readonly Tool[],
  containers: readonly ToolContainer[] = [],
): WiredInsertPlan | null {
  const from = mainOutput(selected.sockets);
  const to = definition.sockets.find((s) => s.direction === 'input');
  if (!from || !to) return null;

  const holder = containerOfTool(containers, selected.id);
  const others = containers.filter((c) => c.id !== holder?.id).map(containerRect);
  const x = selected.x + WIRED_INSERT_STEP_X;
  let y = selected.y;
  const overlaps = (yy: number) =>
    tools.some((t) => Math.abs(t.x - x) < NODE_SIZE && Math.abs(t.y - yy) < NODE_SIZE) ||
    others.some((r) => x < r.x + r.width && x + NODE_SIZE > r.x && yy < r.y + r.height && yy + NODE_SIZE > r.y);
  // Step down past tools and containers already to the right (another branch, say).
  for (let i = 0; i < MAX_TRIES && overlaps(y); i += 1) y += WIRED_INSERT_STEP_Y;

  const plan: WiredInsertPlan = {
    x,
    y,
    wire: { from: { tool: selected.id, socket: from.id }, to: { tool: newToolId, socket: to.id } },
  };
  if (holder) plan.containers = addToContainer(containers, holder.id, newToolId, x, y);
  return plan;
}

export interface NewTool {
  id: string;
  type: string;
  x: number;
  y: number;
  config: ToolConfig;
  sockets: Socket[];
}

/** How a palette insert lands on the canvas; `select` is the tool to select afterwards. */
export type PaletteInsert =
  | { kind: 'wired'; tool: NewTool; wire: Wire; containers?: ToolContainer[]; select: string }
  | { kind: 'center'; type: string; id: string; x: number; y: number; select: string };

export interface PaletteInsertContext {
  /** The tool type to insert. */
  type: string;
  definition: Pick<ToolDefinition, 'sockets' | 'defaultConfig'> | undefined;
  newToolId: string;
  selectedIds: readonly string[];
  tools: readonly Tool[];
  containers: readonly ToolContainer[];
  /** Snapped top-left for a tool in the middle of the view; called only when needed. */
  center: () => { x: number; y: number };
}

/**
 * Choose between a wired insert after the one selected tool and a plain
 * insert in the middle of the view. Either way the new tool is selected.
 */
export function planPaletteInsert(ctx: PaletteInsertContext): PaletteInsert {
  const { type, definition, newToolId: id } = ctx;
  const after = insertAfterTarget(ctx.selectedIds, ctx.tools);
  const plan = after && definition ? planWiredInsert(after, definition, id, ctx.tools, ctx.containers) : null;
  if (definition && plan) {
    const wired: PaletteInsert = {
      kind: 'wired',
      tool: { id, type, x: plan.x, y: plan.y, config: definition.defaultConfig, sockets: definition.sockets },
      wire: plan.wire,
      select: id,
    };
    if (plan.containers) wired.containers = plan.containers;
    return wired;
  }
  const pos = ctx.center();
  return { kind: 'center', type, id, x: pos.x, y: pos.y, select: id };
}

export interface PaletteInsertActions {
  /** Add tools and wires (and replace the containers) as one undo step. */
  batchAdd: (tools: NewTool[], wires: Wire[], containers?: ToolContainer[]) => void;
  /** Add one tool, with auto-connect, as one undo step. */
  addTool: (type: string, x: number, y: number, id: string) => void;
  /** Select the new tool and bring it into view. */
  select: (id: string) => void;
}

/** Carry out a planned palette insert, then select the new tool. */
export function applyPaletteInsert(plan: PaletteInsert, actions: PaletteInsertActions): void {
  if (plan.kind === 'wired') {
    // Tool, wire and container membership in one step, so a single undo removes them.
    actions.batchAdd([plan.tool], [plan.wire], plan.containers);
  } else {
    actions.addTool(plan.type, plan.x, plan.y, plan.id);
  }
  actions.select(plan.select);
}
