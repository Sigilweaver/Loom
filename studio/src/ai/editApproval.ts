/**
 * Approval for every canvas edit in a turn.
 *
 * "Diagnose with AI" and "Explain and document" ask the assistant to propose
 * changes, not to make them. For those turns every canvas-editing tool is
 * wrapped so the edit waits in the chat's approval prompt, which lists what
 * the edit would do. Declining leaves the canvas as it was and tells the
 * model not to retry.
 */

import type { Tool as AgentTool } from 'ai';
import { useWorkflowStore } from '@state/workflowStore';
import { declinedResult, requestApproval, runPreApproved } from './approval';

/** Agent tools that change the canvas. */
export const CANVAS_EDIT_TOOLS = new Set([
  'add_tool',
  'update_tool',
  'update_tools',
  'patch_tool_config',
  'insert_tool_between',
  'remove_tool',
  'connect_tools',
  'disconnect_tools',
  'batch_canvas_ops',
  'build_workflow',
]);

const MAX_VALUE_CHARS = 80;
const MAX_DETAILS = 12;

type Args = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** One value, as short JSON. */
export function formatValue(value: unknown): string {
  const text = value === undefined ? 'undefined' : JSON.stringify(value) ?? String(value);
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS - 3)}...` : text;
}

/** "Filter [1a2b3c4d] (Keep adults)" for a tool on the canvas, else the raw id. */
export function toolLabel(id: string): string {
  const tool = useWorkflowStore.getState().tools.find((t) => t.id === id);
  if (!tool) return id;
  return `${tool.type} [${id.slice(0, 8)}]${tool.comment ? ` (${tool.comment})` : ''}`;
}

function configLines(config: unknown, prefix = ''): string[] {
  if (!config || typeof config !== 'object') return [];
  return Object.entries(config as Args).map(([k, v]) => `${prefix}${k} = ${formatValue(v)}`);
}

function commentLine(args: Args, prefix = ''): string[] {
  return typeof args.comment === 'string' ? [`${prefix}comment = ${formatValue(args.comment)}`] : [];
}

function wireText(from: string, to: string, fromSocket?: unknown, toSocket?: unknown): string {
  const f = `${toolLabel(from)}${typeof fromSocket === 'string' ? `.${fromSocket}` : ''}`;
  const t = `${toolLabel(to)}${typeof toSocket === 'string' ? `.${toSocket}` : ''}`;
  return `${f} -> ${t}`;
}

function batchOpLine(op: Args): string {
  switch (op.op) {
    case 'add':
      return `Add ${str(op.type)}${op.refId ? ` as ${str(op.refId)}` : ''}${op.after ? ` after ${toolLabel(str(op.after))}` : ''}`;
    case 'connect':
      return `Connect ${wireText(str(op.from), str(op.to), op.fromSocket, op.toSocket)}`;
    case 'update': {
      const keys = Object.keys((op.config as Args | undefined) ?? {});
      if (typeof op.comment === 'string') keys.push('comment');
      return `Change ${toolLabel(str(op.toolId))}: ${keys.join(', ') || 'nothing'}`;
    }
    case 'remove':
      return `Remove ${toolLabel(str(op.toolId))}`;
    default:
      return `${str(op.op) || 'Unknown'} operation`;
  }
}

/** What a canvas edit would do, for the approval prompt. */
export function describeEdit(toolName: string, args: Args): { title: string; details: string[] } {
  let title: string;
  let details: string[] = [];
  switch (toolName) {
    case 'add_tool':
      title = `Add a ${str(args.type)} tool${args.after ? ` after ${toolLabel(str(args.after))}` : ''}`;
      details = [...commentLine(args), ...configLines(args.config)];
      break;
    case 'update_tool':
      title = `Change ${toolLabel(str(args.toolId))}`;
      details = [...configLines(args.config), ...commentLine(args)];
      break;
    case 'update_tools': {
      const updates = Array.isArray(args.updates) ? (args.updates as Args[]) : [];
      title = `Change ${updates.length} tool${updates.length === 1 ? '' : 's'}`;
      details = updates.flatMap((u) => [
        toolLabel(str(u.toolId)),
        ...configLines(u.config, '  '),
        ...commentLine(u, '  '),
      ]);
      break;
    }
    case 'patch_tool_config': {
      title = `Change settings of ${toolLabel(str(args.toolId))}`;
      const patches = Array.isArray(args.patches) ? (args.patches as Args[]) : [];
      details = [
        ...patches.map((p) => (p.op === 'remove' ? `remove ${str(p.path)}` : `${str(p.path)} = ${formatValue(p.value)}`)),
        ...commentLine(args),
      ];
      break;
    }
    case 'insert_tool_between':
      title = `Insert a ${str(args.type)} tool between ${toolLabel(str(args.fromToolId))} and ${toolLabel(str(args.toToolId))}`;
      details = [...commentLine(args), ...configLines(args.config)];
      break;
    case 'remove_tool':
      title = `Remove ${toolLabel(str(args.toolId))}`;
      break;
    case 'connect_tools':
      title = `Connect ${wireText(str(args.fromToolId), str(args.toToolId), args.fromSocket, args.toSocket)}`;
      break;
    case 'disconnect_tools':
      title = `Disconnect ${wireText(str(args.fromToolId), str(args.toToolId), args.fromSocket, args.toSocket)}`;
      break;
    case 'batch_canvas_ops': {
      const ops = Array.isArray(args.operations) ? (args.operations as Args[]) : [];
      title = `Apply ${ops.length} canvas change${ops.length === 1 ? '' : 's'}`;
      details = ops.map(batchOpLine);
      break;
    }
    case 'build_workflow': {
      const steps = Array.isArray(args.steps) ? (args.steps as Args[]) : [];
      title = `Build a workflow with ${steps.length} step${steps.length === 1 ? '' : 's'}`;
      details = steps.map((s) => `${str(s.type)}${s.comment ? `: ${str(s.comment)}` : ''}`);
      break;
    }
    default:
      title = toolName.replace(/_/g, ' ');
  }
  if (details.length > MAX_DETAILS) {
    details = [...details.slice(0, MAX_DETAILS), `and ${details.length - MAX_DETAILS} more`];
  }
  return { title, details };
}

type AnyExecute = (input: unknown, options: { abortSignal?: AbortSignal }) => unknown;

/**
 * Wrap the canvas-editing tools so each call waits for the user's approval.
 * Other tools pass through unchanged. Wrap the guarded registry, so a decline
 * reads to the model like any other tool result.
 */
export function withEditApproval<T extends Record<string, AgentTool>>(tools: T): T {
  const wrapped: Record<string, AgentTool> = {};
  for (const [name, t] of Object.entries(tools)) {
    const execute = t.execute as AnyExecute | undefined;
    if (!execute || !CANVAS_EDIT_TOOLS.has(name)) {
      wrapped[name] = t;
      continue;
    }
    wrapped[name] = {
      ...t,
      execute: (async (input: unknown, options: { abortSignal?: AbortSignal }) => {
        const request = describeEdit(name, (input ?? {}) as Args);
        const approved = await requestApproval(request, options?.abortSignal, { force: true });
        if (!approved) return declinedResult(request.title);
        return runPreApproved(() => execute(input, options));
      }) as unknown as AgentTool['execute'],
    } as AgentTool;
  }
  return wrapped as T;
}
