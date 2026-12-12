/**
 * "Diagnose with AI": turn a validation or run error into a chat request.
 *
 * Studio gathers what the assistant needs to find the cause (the tool's
 * settings, the columns arriving on each of its inputs, the error text) and
 * sends it with a short request. The assistant proposes the smallest fix and
 * every canvas edit in that turn waits for the user's approval.
 *
 * What is sent follows the same rules as the rest of the assistant: column
 * names and types always, data values only when "Share sample data" is on.
 * Values quoted in error text are withheld when sharing is off.
 */

import type { Tool, Wire } from '@domain/workflow/entities/workflow';
import { useWorkflowStore } from '@state/workflowStore';
import { getToolSchema } from '@api';
import { redactErrorValues, sampleDataAllowed } from './dataSharing';
import type { AgentTurnOptions } from './agent';

/** Where the error was shown. */
export type DiagnoseSource = 'validation' | 'run';

export interface DiagnoseTarget {
  source: DiagnoseSource;
  /** The error text as Studio showed it. */
  message: string;
  /** The tool the error belongs to, when there is one. */
  toolId?: string | undefined;
}

export interface AssistantRequest {
  /** What the chat shows as the user's message. */
  prompt: string;
  options: AgentTurnOptions & { context: { label: string; text: string } };
}

const MAX_CONFIG_CHARS = 4000;
const MAX_COLUMNS = 60;

/** Columns arriving on one input, or why they could not be read. */
export type InputColumns = { columns: Array<{ name: string; dtype: string }> } | { error: string };

/** Reads the columns a tool's output socket produces. Swappable in tests. */
export type ColumnReader = (toolId: string, socketId: string) => Promise<InputColumns>;

export function toolTitle(tool: Pick<Tool, 'id' | 'type' | 'comment'>): string {
  return `${tool.type} [${tool.id.slice(0, 8)}]${tool.comment ? ` (${tool.comment})` : ''}`;
}

/** Tool settings without Studio's bookkeeping keys, as indented JSON. */
export function describeConfig(config: Record<string, unknown> | undefined): string {
  const visible = Object.fromEntries(Object.entries(config ?? {}).filter(([k]) => !k.startsWith('_')));
  const text = JSON.stringify(visible, null, 2);
  return text.length > MAX_CONFIG_CHARS ? `${text.slice(0, MAX_CONFIG_CHARS)}\n... [settings truncated]` : text;
}

export const readColumnsFromServer: ColumnReader = async (toolId, socketId) => {
  const { tools, wires, workflowMeta } = useWorkflowStore.getState();
  try {
    const result = await getToolSchema(toolId, { version: '1.0', tools, wires, meta: workflowMeta }, socketId);
    return {
      columns: (result.data_schema?.columns ?? []).map((c) => ({ name: c.name, dtype: c.dtype })),
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
};

function formatColumns(read: InputColumns): string {
  if ('error' in read) {
    const text = sampleDataAllowed() ? read.error : redactErrorValues(read.error);
    return `  Columns could not be read: ${text}`;
  }
  if (read.columns.length === 0) return '  Columns: (none)';
  const shown = read.columns.slice(0, MAX_COLUMNS).map((c) => `${c.name} (${c.dtype})`);
  const more = read.columns.length > MAX_COLUMNS ? `, and ${read.columns.length - MAX_COLUMNS} more` : '';
  return `  Columns: ${shown.join(', ')}${more}`;
}

async function describeInputs(tool: Tool, tools: Tool[], wires: Wire[], readColumns: ColumnReader): Promise<string[]> {
  const incoming = wires.filter((w) => w.to.tool === tool.id);
  if (incoming.length === 0) return ['Inputs: none connected'];
  const lines = ['Inputs:'];
  for (const wire of incoming) {
    const from = tools.find((t) => t.id === wire.from.tool);
    lines.push(`- ${wire.to.socket} <- ${from ? toolTitle(from) : wire.from.tool}, socket ${wire.from.socket}`);
    lines.push(formatColumns(await readColumns(wire.from.tool, wire.from.socket)));
  }
  return lines;
}

const DIAGNOSE_INSTRUCTIONS = [
  'Find the cause of this error and propose the smallest fix.',
  'First explain the cause and the fix in one or two sentences, naming the setting or connection involved.',
  'Check column names and types before you change an expression. Use the tools to look further if the details above are not enough.',
  'Then make the fix in as few edits as you can. Each edit waits for the user to approve it in the chat; if they decline, do not retry it.',
  'If the fix needs a decision only the user can make, ask instead of guessing.',
].join(' ');

/** Build the chat request for one error. */
export async function buildDiagnoseRequest(
  target: DiagnoseTarget,
  readColumns: ColumnReader = readColumnsFromServer,
): Promise<AssistantRequest> {
  const { tools, wires } = useWorkflowStore.getState();
  const tool = target.toolId ? tools.find((t) => t.id === target.toolId) : undefined;
  const where = target.source === 'run' ? 'run' : 'validation';
  const errorText = sampleDataAllowed() ? target.message : redactErrorValues(target.message);

  const lines = [`Error (${where}): ${errorText}`];
  if (tool) {
    lines.push(`Tool: ${toolTitle(tool)}`);
    lines.push(`Tool id: ${tool.id}`);
    lines.push('Settings:', describeConfig(tool.config as Record<string, unknown>));
    lines.push(...(await describeInputs(tool, tools, wires, readColumns)));
  }
  lines.push('', DIAGNOSE_INSTRUCTIONS);

  const prompt = tool
    ? `Diagnose the ${where} error in ${toolTitle(tool)} and propose a fix.`
    : `Diagnose this ${where} error and propose a fix.`;
  return {
    prompt,
    options: {
      context: {
        label: tool ? 'Sent with this request: the error, the tool settings and its input columns' : 'Sent with this request: the error',
        text: lines.join('\n'),
      },
      requireEditApproval: true,
    },
  };
}
