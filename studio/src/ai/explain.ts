/**
 * "Explain and document": ask the assistant to summarize the workflow, or
 * the selected tool and everything feeding it, and optionally to propose
 * short comments for tools that lack a clear one.
 *
 * The turn runs with edit approval on, so a proposed comment reaches the
 * canvas only after the user approves it in the chat.
 */

import type { Tool, Wire } from '@domain/workflow/entities/workflow';
import { useWorkflowStore } from '@state/workflowStore';
import { toolTitle, type AssistantRequest } from './diagnose';

export type ExplainScope = 'workflow' | 'selection';

export interface ExplainOptions {
  scope: ExplainScope;
  /** Also propose comments for tools whose comment is missing or unclear. */
  proposeComments: boolean;
}

/** The tool and every tool upstream of it, in canvas order. */
export function upstreamSubgraph(toolId: string, tools: Tool[], wires: Wire[]): Tool[] {
  const keep = new Set<string>([toolId]);
  const queue = [toolId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const w of wires) {
      if (w.to.tool === id && !keep.has(w.from.tool)) {
        keep.add(w.from.tool);
        queue.push(w.from.tool);
      }
    }
  }
  return tools.filter((t) => keep.has(t.id));
}

/** Whether there is anything for the explain action to work on. */
export function canExplain(scope: ExplainScope): boolean {
  const { tools, selectedTool } = useWorkflowStore.getState();
  return scope === 'selection' ? selectedTool !== null : tools.length > 0;
}

export function buildExplainRequest({ scope, proposeComments }: ExplainOptions): AssistantRequest {
  const { tools, wires, selectedTool } = useWorkflowStore.getState();
  const selected = scope === 'selection' && selectedTool ? tools.find((t) => t.id === selectedTool.id) : undefined;
  const inScope = selected ? upstreamSubgraph(selected.id, tools, wires) : tools;

  const subject = selected ? `${toolTitle(selected)} and the tools feeding it` : 'this workflow';
  const verb = selected ? 'do' : 'does';
  const prompt = proposeComments
    ? `Explain what ${subject} ${verb}, and propose comments where they would help.`
    : `Explain what ${subject} ${verb}.`;

  const lines = [
    selected
      ? `Scope: the selected tool and its ${inScope.length - 1} upstream tool${inScope.length === 2 ? '' : 's'}.`
      : `Scope: the whole workflow (${inScope.length} tool${inScope.length === 1 ? '' : 's'}).`,
    'Tools in scope:',
    ...inScope.map((t) => `- ${toolTitle(t)} (id ${t.id})${t.comment ? '' : ' [no comment]'}`),
    '',
    'Explain it as short numbered steps in the order data flows: where data comes from, how it is filtered, joined, reshaped or calculated, and where results go.',
    'Read tool settings with get_tool_config where the canvas summary is not enough. Mention anything that looks risky, such as a join that can drop rows or a filter on a column that may hold nulls.',
  ];
  if (proposeComments) {
    lines.push(
      'Then propose a comment of under 60 characters for each tool in scope whose comment is missing or does not say what the tool does.',
      'Apply all of them in one update_tools call that sets only comments. The user approves it in the chat. Change nothing else on the canvas.',
    );
  } else {
    lines.push('Do not change the canvas.');
  }

  return {
    prompt,
    options: {
      context: { label: 'Sent with this request: the tools in scope and what to do', text: lines.join('\n') },
      requireEditApproval: true,
    },
  };
}
