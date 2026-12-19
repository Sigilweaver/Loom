/**
 * Where a tool inserted from the command palette goes when one tool is
 * selected: just to the right of it, wired from its main output.
 */
import type { Socket, Tool, ToolDefinition, Wire } from '@domain/workflow/entities/workflow';
import { JoinSockets } from '@domain/workflow/constants/socketIds';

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

export interface WiredInsertPlan {
  x: number;
  y: number;
  wire: Wire;
}

/**
 * Plan a wired insert of a new tool after the selected one. Returns null when
 * the selected tool has no output or the new tool has no input, in which case
 * the tool is inserted unconnected as before.
 */
export function planWiredInsert(
  selected: Tool,
  definition: Pick<ToolDefinition, 'sockets'>,
  newToolId: string,
  tools: readonly Tool[],
): WiredInsertPlan | null {
  const from = mainOutput(selected.sockets);
  const to = definition.sockets.find((s) => s.direction === 'input');
  if (!from || !to) return null;

  const x = selected.x + WIRED_INSERT_STEP_X;
  let y = selected.y;
  const overlaps = (yy: number) =>
    tools.some((t) => Math.abs(t.x - x) < NODE_SIZE && Math.abs(t.y - yy) < NODE_SIZE);
  // Step down past tools already to the right (another branch, say).
  for (let i = 0; i < MAX_TRIES && overlaps(y); i += 1) y += WIRED_INSERT_STEP_Y;

  return {
    x,
    y,
    wire: { from: { tool: selected.id, socket: from.id }, to: { tool: newToolId, socket: to.id } },
  };
}
