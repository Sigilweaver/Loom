/**
 * Pinned tools: per-tab pins with a cap, automatic removal when a tool is
 * deleted, the bounded prompt section, and the agent turn carrying it.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import type { Tool, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import { WorkflowSerializer } from '@domain/workflow/services/WorkflowSerializer';
import { cacheMetadata, cachePreview, clearAllCaches } from '@api/cache';
import { useAIStore } from '@state/aiStore';
import { useSettingsStore } from '@state/settingsStore';
import { useTabStore } from '@state/tabStore';
import { useWorkflowStore } from '@state/workflowStore';

const current: { model: unknown } = { model: null };
const createModel = vi.fn(async () => current.model);
vi.mock('../providers', async (orig) => ({
  ...(await orig<typeof import('../providers')>()),
  createLanguageModel: (...args: unknown[]) => createModel(...(args as [])),
}));

import {
  MAX_PINNED_TOOLS,
  PINNED_CONTEXT_CHAR_BUDGET,
  buildPinnedToolsContext,
  getPinnedToolIds,
  pinTool,
  readCachedColumns,
  unpinTool,
  usePinStore,
  type KnownColumnsReader,
} from '../pins';
import { sendAgentMessage } from '../agent';

const meta: WorkflowMeta = { name: 'Titanic', description: '', author: 'T', workflowId: 'wf-pins', created: '2026-12-01T00:00:00.000Z' };

const input: Tool = {
  id: 'in1', type: 'Input', x: 0, y: 0,
  config: { source: 'titanic.csv' },
  sockets: [{ id: 'output', direction: 'output' }],
};
const filter = (id: string, expression = 'pl.col("Age") > 18'): Tool => ({
  id, type: 'Filter', x: 100, y: 0,
  config: { expression, mode: 'Custom' },
  comment: id === 'f1' ? 'Adults' : undefined,
  sockets: [
    { id: 'input', direction: 'input' },
    { id: 'output-true', direction: 'output' },
    { id: 'output-false', direction: 'output' },
  ],
} as Tool);
const wire: Wire = { from: { tool: 'in1', socket: 'output' }, to: { tool: 'f1', socket: 'input' } };

function load(tools: Tool[] = [input, filter('f1')], wires: Wire[] = [wire]) {
  useWorkflowStore.getState().loadWorkflow(tools, wires, meta);
}

beforeEach(() => {
  usePinStore.setState({ pinsByTab: {} });
  useTabStore.setState({ tabs: [], activeTabId: null, tabData: {} });
  load();
  createModel.mockClear();
  clearAllCaches();
});

describe('pinning', () => {
  it('pins and unpins tools of the current workflow, in pin order', () => {
    expect(pinTool('f1')).toEqual({ ok: true });
    expect(pinTool('in1')).toEqual({ ok: true });
    expect(pinTool('f1')).toEqual({ ok: true }); // already pinned
    expect(getPinnedToolIds()).toEqual(['f1', 'in1']);
    unpinTool('f1');
    expect(getPinnedToolIds()).toEqual(['in1']);
  });

  it('refuses a tool that is not on the canvas', () => {
    expect(pinTool('ghost')).toMatchObject({ ok: false });
    expect(getPinnedToolIds()).toEqual([]);
  });

  it(`stops at ${MAX_PINNED_TOOLS} pins`, () => {
    const many = Array.from({ length: MAX_PINNED_TOOLS + 1 }, (_, i) => filter(`f${i + 1}`));
    load(many, []);
    for (const t of many.slice(0, MAX_PINNED_TOOLS)) expect(pinTool(t.id).ok).toBe(true);
    const refused = pinTool(many[MAX_PINNED_TOOLS]!.id);
    expect(refused.ok).toBe(false);
    expect(getPinnedToolIds()).toHaveLength(MAX_PINNED_TOOLS);
  });

  it('drops a pin when its tool is deleted, and Undo does not bring the pin back', () => {
    pinTool('f1');
    pinTool('in1');
    useWorkflowStore.getState().removeTool('f1');
    expect(getPinnedToolIds()).toEqual(['in1']);
    // Re-adding the same tool (as Undo does) leaves it unpinned.
    useWorkflowStore.getState().addTool(filter('f1'));
    expect(getPinnedToolIds()).toEqual(['in1']);
  });

  it('keeps each tab\'s pins when switching tabs', () => {
    const a = useTabStore.getState().createTab('A', { tools: [input, filter('f1')], wires: [wire], workflowMeta: { ...meta, workflowId: 'wf-a' } });
    pinTool('f1');
    const b = useTabStore.getState().createTab('B', { tools: [filter('other')], wires: [], workflowMeta: { ...meta, workflowId: 'wf-b' } });
    expect(useTabStore.getState().activeTabId).toBe(b);
    expect(getPinnedToolIds()).toEqual([]);
    pinTool('other');
    useTabStore.getState().switchTab(a);
    expect(getPinnedToolIds()).toEqual(['f1']);
    useTabStore.getState().switchTab(b);
    expect(getPinnedToolIds()).toEqual(['other']);
  });

  it('forgets the pins of a closed tab', () => {
    const a = useTabStore.getState().createTab('A', { tools: [input, filter('f1')], wires: [wire], workflowMeta: { ...meta, workflowId: 'wf-a' } });
    pinTool('f1');
    useTabStore.getState().createTab('B');
    useTabStore.getState().closeTab(a, { force: true });
    expect(usePinStore.getState().pinsByTab[a]).toBeUndefined();
  });
});

describe('pinned tools prompt section', () => {
  const reader: KnownColumnsReader = (toolId, direction, socket) => {
    if (toolId === 'f1' && direction === 'input') return [{ name: 'Age', dtype: 'Int64' }, { name: 'Name', dtype: 'String' }];
    if (toolId === 'f1' && socket === 'output-true') return [{ name: 'Age', dtype: 'Int64' }];
    return null;
  };

  it('is empty with no pins', () => {
    expect(buildPinnedToolsContext([input, filter('f1')], [wire], meta, [], reader)).toBe('');
  });

  it('carries the settings and the known input and output columns of each pinned tool', () => {
    const text = buildPinnedToolsContext([input, filter('f1')], [wire], meta, ['f1'], reader);
    expect(text).toContain('## Pinned Tools');
    expect(text).toContain('### Filter [f1] // Adults');
    expect(text).toContain('"expression":"pl.col(\\"Age\\") > 18"');
    expect(text).toContain('- input <- Input [in1].output: Age (Int64), Name (String)');
    expect(text).toContain('- output-true: Age (Int64)');
    expect(text).toMatch(/- output-false: columns not known yet/);
  });

  it('skips pins of deleted tools', () => {
    expect(buildPinnedToolsContext([input], [], meta, ['f1'], reader)).toBe('');
  });

  it('stays within its budget however large the tools are', () => {
    const huge = Array.from({ length: MAX_PINNED_TOOLS }, (_, i) => filter(`f${i}`, 'x'.repeat(50_000)));
    const wide: KnownColumnsReader = () => Array.from({ length: 500 }, (_, i) => ({ name: `column_${i}`, dtype: 'Float64' }));
    const text = buildPinnedToolsContext(huge, [], meta, huge.map((t) => t.id), wide);
    expect(text.length).toBeLessThanOrEqual(PINNED_CONTEXT_CHAR_BUDGET + 200);
    expect(text).toContain('[truncated');
    expect(text).toContain('and 460 more');
  });

  it('reads columns only from what Studio cached for the config panel and previews', () => {
    const tools = [input, filter('f1')];
    expect(readCachedColumns('f1', 'input', 'input', { tools, wires: [wire], meta })).toBeNull();

    // As the config panel and the socket preview cache them.
    const sub = WorkflowSerializer.extractUpstreamSubgraph(tools, [wire], 'f1');
    const workflow = JSON.parse(WorkflowSerializer.toJSON(sub.tools, sub.wires, meta));
    const age = { name: 'Age', dtype: 'Int64', nullable: true };
    cacheMetadata('f1', workflow, { tool_id: 'f1', socket_id: 'input', columns: [age], inputs: {} }, 'input');
    const rows = useSettingsStore.getState().backend.previewRows;
    cachePreview('f1', workflow, rows, 'output-true', { tool_id: 'f1', socket_id: 'output-true', data_schema: { columns: [age] } });

    expect(readCachedColumns('f1', 'input', 'input', { tools, wires: [wire], meta })).toEqual([age]);
    expect(readCachedColumns('f1', 'output', 'output-true', { tools, wires: [wire], meta })).toEqual([age]);
    expect(readCachedColumns('f1', 'output', 'output-false', { tools, wires: [wire], meta })).toBeNull();
  });
});

function textModel(text: string) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          for (const chunk of [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: text },
            { type: 'text-end', id: 't' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: undefined },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            },
          ]) controller.enqueue(chunk);
          controller.close();
        },
      }),
    }) as never,
  });
}

describe('pinned tools in an agent turn', () => {
  beforeEach(() => {
    useAIStore.getState().clearChat();
    useAIStore.setState({ enabled: true, externalAgentAccess: false, provider: 'anthropic', apiKey: 'k', model: 'm', useAudit: false, error: null, isGenerating: false });
  });

  function systemMessages(model: MockLanguageModelV4): string[] {
    const prompt = model.doStreamCalls[0]!.prompt as Array<{ role: string; content: unknown }>;
    return prompt.filter((m) => m.role === 'system').map((m) => String(m.content));
  }

  it.each([false, true])('sends the pinned tools on every turn (external access %s)', async (external) => {
    useAIStore.setState({ externalAgentAccess: external });
    pinTool('f1');
    const model = textModel('Done.');
    current.model = model;
    await sendAgentMessage('what does the filter do?');
    const system = systemMessages(model);
    expect(system).toHaveLength(3);
    expect(system[2]).toContain('### Filter [f1] // Adults');

    const second = textModel('Again.');
    current.model = second;
    await sendAgentMessage('and now?');
    expect(systemMessages(second)[2]).toContain('### Filter [f1]');
  });

  it('adds nothing when no tool is pinned', async () => {
    const model = textModel('Done.');
    current.model = model;
    await sendAgentMessage('hi');
    expect(systemMessages(model)).toHaveLength(2);
    expect(systemMessages(model).join('\n')).not.toContain('Pinned Tools');
  });

  it.each([false, true])('makes no provider call with Built-in AI off, pins or not (external access %s)', async (external) => {
    pinTool('f1');
    useAIStore.setState({ enabled: false, externalAgentAccess: external });
    current.model = textModel('should not run');
    await sendAgentMessage('hi');
    expect(createModel).not.toHaveBeenCalled();
    expect(useAIStore.getState().error).toMatch(/not enabled/);
  });
});
