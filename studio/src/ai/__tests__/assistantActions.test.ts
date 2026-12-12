/**
 * One-click requests (Diagnose, Explain): the context Studio sends, and
 * edit approval for every canvas change in those turns. Mock model only.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';

const current: { model: unknown } = { model: null };
vi.mock('../providers', async (orig) => ({
  ...(await orig<typeof import('../providers')>()),
  createLanguageModel: async () => current.model,
}));

import { sendAgentMessage, buildMessageHistory } from '../agent';
import { buildDiagnoseRequest, describeConfig } from '../diagnose';
import { buildExplainRequest, upstreamSubgraph } from '../explain';
import { describeEdit, withEditApproval } from '../editApproval';
import { requestApproval } from '../approval';
import { useAIStore } from '@state/aiStore';
import { useWorkflowStore } from '@state/workflowStore';
import type { Tool } from '@domain/workflow/entities/workflow';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};

function stream(chunks: unknown[]) {
  return {
    stream: new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    }),
  } as never;
}

/** First call: one tool call. Second call: a short text answer. */
function toolThenTextModel(toolName: string, input: unknown) {
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      calls++;
      if (calls === 1) {
        return stream([
          { type: 'stream-start', warnings: [] },
          { type: 'tool-call', toolCallId: 'c1', toolName, input: JSON.stringify(input) },
          { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
        ]);
      }
      return stream([
        { type: 'stream-start', warnings: [] },
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: 'Done.' },
        { type: 'text-end', id: 't' },
        { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
      ]);
    },
  });
}

function tool(id: string, type: string, config: Record<string, unknown> = {}, comment?: string): Tool {
  return { id, type, x: 0, y: 0, config, sockets: [], ...(comment ? { comment } : {}) } as unknown as Tool;
}

function loadCanvas() {
  const { workflowMeta } = useWorkflowStore.getState();
  useWorkflowStore.getState().loadWorkflow(
    [
      tool('in1', 'Input', { path: 'people.csv' }, 'Load people'),
      tool('f1', 'Filter', { expression: 'pl.col("agee") > 30', _emit: ['expression'] }),
      tool('s1', 'Sort', {}),
    ],
    [
      { from: { tool: 'in1', socket: 'output' }, to: { tool: 'f1', socket: 'input' } },
      { from: { tool: 'f1', socket: 'output-true' }, to: { tool: 's1', socket: 'input' } },
    ],
    workflowMeta,
  );
}

beforeEach(() => {
  useWorkflowStore.getState().newWorkflow();
  useAIStore.getState().clearChat();
  useAIStore.setState({
    enabled: true, provider: 'anthropic', apiKey: 'k', model: 'm', useAudit: false,
    error: null, isGenerating: false, shareSampleData: false, confirmDestructiveEdits: false, pendingApproval: null,
  });
});

describe('diagnose request', () => {
  it('sends the tool settings, input columns and error, and asks for approval of edits', async () => {
    loadCanvas();
    const reader = vi.fn(async () => ({ columns: [{ name: 'age', dtype: 'Int64' }, { name: 'name', dtype: 'String' }] }));
    const req = await buildDiagnoseRequest(
      { source: 'run', message: 'column "agee" not found; value "secret-42" rejected', toolId: 'f1' },
      reader,
    );
    expect(req.prompt).toBe('Diagnose the run error in Filter [f1] and propose a fix.');
    expect(req.options.requireEditApproval).toBe(true);
    const text = req.options.context.text;
    expect(text).toContain('pl.col(\\"agee\\") > 30');
    expect(text).not.toContain('_emit');
    expect(text).toContain('input <- Input [in1] (Load people), socket output');
    expect(text).toContain('Columns: age (Int64), name (String)');
    // Values quoted in error text stay local while sample sharing is off.
    expect(text).not.toContain('secret-42');
    expect(reader).toHaveBeenCalledWith('in1', 'output');
  });

  it('keeps quoted values when sample sharing is on, and works without a tool', async () => {
    useAIStore.setState({ shareSampleData: true });
    const req = await buildDiagnoseRequest({ source: 'validation', message: 'value "x1" is bad' }, vi.fn());
    expect(req.prompt).toBe('Diagnose this validation error and propose a fix.');
    expect(req.options.context.text).toContain('"x1"');
  });

  it('says when input columns could not be read', async () => {
    loadCanvas();
    const req = await buildDiagnoseRequest(
      { source: 'validation', message: 'bad', toolId: 'f1' },
      async () => ({ error: 'file not found' }),
    );
    expect(req.options.context.text).toContain('Columns could not be read: file not found');
  });

  it('describes settings without bookkeeping keys', () => {
    expect(describeConfig({ a: 1, _emit: ['a'] })).toBe('{\n  "a": 1\n}');
  });
});

describe('explain request', () => {
  it('covers the selected tool and everything upstream of it', () => {
    loadCanvas();
    const { tools, wires } = useWorkflowStore.getState();
    expect(upstreamSubgraph('f1', tools, wires).map((t) => t.id)).toEqual(['in1', 'f1']);
    useWorkflowStore.setState({ selectedTool: tools.find((t) => t.id === 'f1')! });
    const req = buildExplainRequest({ scope: 'selection', proposeComments: true });
    expect(req.prompt).toBe('Explain what Filter [f1] and the tools feeding it do, and propose comments where they would help.');
    expect(req.options.context.text).toContain('Input [in1] (Load people) (id in1)');
    expect(req.options.context.text).toContain('Filter [f1] (id f1) [no comment]');
    expect(req.options.context.text).not.toContain('s1');
    expect(req.options.context.text).toContain('one update_tools call');
    expect(req.options.requireEditApproval).toBe(true);
  });

  it('asks for no canvas changes when only explaining', () => {
    loadCanvas();
    const req = buildExplainRequest({ scope: 'workflow', proposeComments: false });
    expect(req.prompt).toBe('Explain what this workflow does.');
    expect(req.options.context.text).toContain('Do not change the canvas.');
  });
});

describe('edit approval', () => {
  it('describes edits in words the user can check', () => {
    loadCanvas();
    expect(describeEdit('update_tool', { toolId: 'f1', config: { expression: 'pl.col("age") > 30' } })).toEqual({
      title: 'Change Filter [f1]',
      details: ['expression = "pl.col(\\"age\\") > 30"'],
    });
    expect(describeEdit('connect_tools', { fromToolId: 'in1', toToolId: 's1' }).title).toBe(
      'Connect Input [in1] (Load people) -> Sort [s1]',
    );
    expect(describeEdit('batch_canvas_ops', { operations: [{ op: 'remove', toolId: 's1' }, { op: 'add', type: 'Sort', after: 'f1' }] })).toEqual({
      title: 'Apply 2 canvas changes',
      details: ['Remove Sort [s1]', 'Add Sort after Filter [f1]'],
    });
  });

  it('asks even when destructive-edit approval is off, and only once per edit', async () => {
    const inner = vi.fn(async () => {
      // A tool's own destructive-edit check passes without a second prompt.
      useAIStore.setState({ confirmDestructiveEdits: true });
      const ok = await requestApproval({ title: 'inner', details: [] });
      return { success: ok };
    });
    const tools = withEditApproval({
      remove_tool: { description: 'x', inputSchema: {} as never, execute: inner } as never,
      get_tool_config: { description: 'y', inputSchema: {} as never, execute: async () => ({ data: 'read' }) } as never,
    }) as Record<string, { execute: (i: unknown, o: object) => Promise<unknown> }>;

    // Reads are not wrapped.
    await expect(tools.get_tool_config!.execute({}, {})).resolves.toEqual({ data: 'read' });
    expect(useAIStore.getState().pendingApproval).toBeNull();

    const pending = tools.remove_tool!.execute({ toolId: 'zz' }, {});
    await vi.waitFor(() => expect(useAIStore.getState().pendingApproval?.title).toBe('Remove zz'));
    useAIStore.getState().pendingApproval!.resolve(true);
    await expect(pending).resolves.toEqual({ success: true });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(useAIStore.getState().pendingApproval).toBeNull();
  });
});

describe('one-click turns', () => {
  it('sends the context with the prompt and shows it under the message', async () => {
    current.model = toolThenTextModel('get_tool_config', { toolId: 'f1' });
    loadCanvas();
    await sendAgentMessage('Diagnose this', { context: { label: 'Sent', text: 'Error (run): boom' }, requireEditApproval: true });
    const user = useAIStore.getState().messages.find((m) => m.role === 'user')!;
    expect(user.content).toBe('Diagnose this');
    expect(user.context?.text).toBe('Error (run): boom');
    const history = buildMessageHistory(useAIStore.getState().messages);
    expect(history[0]!.content).toBe('Diagnose this\n\nError (run): boom');
    const prompt = (current.model as MockLanguageModelV4).doStreamCalls[0]!.prompt as Array<{ role: string; content: unknown }>;
    expect(JSON.stringify(prompt[prompt.length - 1])).toContain('Error (run): boom');
  });

  it('leaves the canvas alone when the user declines the proposed edit', async () => {
    loadCanvas();
    current.model = toolThenTextModel('update_tool', { toolId: 'f1', config: { expression: 'pl.col("age") > 30' } });
    const turn = sendAgentMessage('Fix it', { context: { label: 'Sent', text: 'ctx' }, requireEditApproval: true });
    await vi.waitFor(() => expect(useAIStore.getState().pendingApproval?.title).toBe('Change Filter [f1]'));
    useAIStore.getState().pendingApproval!.resolve(false);
    await turn;
    const f1 = useWorkflowStore.getState().tools.find((t) => t.id === 'f1')!;
    expect(f1.config.expression).toBe('pl.col("agee") > 30');
    const msgs = useAIStore.getState().messages;
    const last = msgs[msgs.length - 1]!;
    expect(last.changes).toBeUndefined();
    const result = JSON.stringify(last.toolCalls?.[0]?.result);
    expect(result).toContain('The user declined: Change Filter [f1]');
  });

  it('applies the edit once approved, and records a before/after diff', async () => {
    loadCanvas();
    current.model = toolThenTextModel('update_tool', { toolId: 'f1', config: { expression: 'pl.col("age") > 30' } });
    const turn = sendAgentMessage('Fix it', { context: { label: 'Sent', text: 'ctx' }, requireEditApproval: true });
    await vi.waitFor(() => expect(useAIStore.getState().pendingApproval).not.toBeNull());
    useAIStore.getState().pendingApproval!.resolve(true);
    await turn;
    const f1 = useWorkflowStore.getState().tools.find((t) => t.id === 'f1')!;
    expect(String(f1.config.expression)).toContain('"age"');
    const msgs = useAIStore.getState().messages;
    const changes = msgs[msgs.length - 1]!.changes!;
    const field = changes.detail!.changedTools[0]!.fields.find((f) => f.key === 'expression')!;
    expect(field.before).toBe('"pl.col(\\"agee\\") > 30"');
    expect(field.after).toContain('age');
  });

  it('applies edits without asking in an ordinary turn', async () => {
    loadCanvas();
    current.model = toolThenTextModel('update_tool', { toolId: 'f1', comment: 'Adults' });
    await sendAgentMessage('Comment it');
    expect(useAIStore.getState().pendingApproval).toBeNull();
    expect(useWorkflowStore.getState().tools.find((t) => t.id === 'f1')!.comment).toBe('Adults');
  });

  it('does nothing when Built-in Studio AI is off', async () => {
    useAIStore.setState({ enabled: false });
    const { runAssistantRequest } = await import('../assistantActions');
    const model = toolThenTextModel('get_tool_config', {});
    current.model = model;
    expect(await runAssistantRequest({ prompt: 'x', options: { context: { label: 'l', text: 't' } } })).toBe(false);
    expect(model.doStreamCalls).toHaveLength(0);
  });
});
