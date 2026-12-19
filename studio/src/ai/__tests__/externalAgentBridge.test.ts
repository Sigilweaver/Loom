import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tool, ToolContainer, WorkflowMeta } from '@domain/workflow/entities/workflow';
import { WorkflowSerializer, type WorkflowJSON } from '@domain/workflow/services/WorkflowSerializer';
import { useAIStore } from '@state/aiStore';
import { useHistoryStore } from '@state/historyStore';
import { useTabStore } from '@state/tabStore';
import { useWorkflowStore } from '@state/workflowStore';
import {
  POLL_INTERVAL_MS,
  PUBLISH_DEBOUNCE_MS,
  flushExternalAgentBridge,
  mergeAgentContainers,
  mergeAgentTools,
  startExternalAgentBridge,
  stableStringify,
  useAgentBridgeStatus,
} from '../externalAgentBridge';

const filter = (id: string, expression = 'pl.col("a") > 1'): Tool => ({
  id,
  type: 'Filter',
  x: 10,
  y: 20,
  config: { expression, mode: 'Custom' },
  sockets: [
    { id: 'input', direction: 'input' },
    { id: 'output-true', direction: 'output' },
    { id: 'output-false', direction: 'output' },
  ],
});

/** A stand-in for the Server's /api/agent-bridge routes. */
class FakeBridgeServer {
  enabled = false;
  allowRun = false;
  revision = 0;
  docs = new Map<string, { workflow: WorkflowJSON; revision: number; by: 'studio' | 'agent'; note?: string }>();
  calls: Array<{ method: string; path: string; body?: unknown }> = [];

  fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace(/^\/api\/agent-bridge/, '');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    this.calls.push({ method, path, body });
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

    if (path === '/state' && method === 'PUT') {
      this.enabled = Boolean(body?.enabled);
      this.allowRun = Boolean(body?.allowRun);
      if (!this.enabled) this.docs.clear();
      return json({ available: true, enabled: this.enabled, allowRun: this.allowRun, connectionFile: '/run/agent-bridge.json', agentLastSeen: null });
    }
    if (path === '/status') {
      return json({ available: true, enabled: this.enabled, allowRun: this.allowRun, connectionFile: null, agentLastSeen: 1700000000 });
    }
    if (!this.enabled) return json({ detail: 'External agent access is off in Studio' }, 403);
    const docMatch = /^\/documents\/([^/]+)(\/changes)?$/.exec(path);
    if (docMatch) {
      const id = decodeURIComponent(docMatch[1]!);
      if (docMatch[2]) {
        const since = Number(searchParams.get('since'));
        const doc = this.docs.get(id);
        if (doc && doc.by === 'agent' && doc.revision > since) {
          return json({ changed: true, revision: doc.revision, workflow: doc.workflow, note: doc.note ?? null });
        }
        return json({ changed: false });
      }
      if (method === 'DELETE') {
        this.docs.delete(id);
        return new Response(null, { status: 204 });
      }
      const existing = this.docs.get(id);
      const workflow = body?.workflow as WorkflowJSON;
      if (existing && stableStringify(existing.workflow) === stableStringify(workflow)) {
        return json({ revision: existing.revision });
      }
      this.revision += 1;
      this.docs.set(id, { workflow, revision: this.revision, by: 'studio' });
      return json({ revision: this.revision });
    }
    return json({ detail: 'not found' }, 404);
  });

  /** What an agent edit through the MCP server does. */
  agentEdit(id: string, change: (wf: WorkflowJSON) => void, note = 'agent edit') {
    const doc = this.docs.get(id)!;
    const workflow = JSON.parse(JSON.stringify(doc.workflow)) as WorkflowJSON;
    change(workflow);
    this.revision += 1;
    this.docs.set(id, { workflow, revision: this.revision, by: 'agent', note });
  }
}

let server: FakeBridgeServer;
let stop: (() => void) | null = null;
let tabId: string;

async function settle(ms = POLL_INTERVAL_MS) {
  await vi.advanceTimersByTimeAsync(ms);
  await flushExternalAgentBridge();
}

beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeBridgeServer();
  vi.stubGlobal('fetch', server.fetch);
  useTabStore.setState({ tabs: [], activeTabId: null, tabData: {} });
  useWorkflowStore.setState({ tools: [], wires: [], selectedTool: null });
  useHistoryStore.setState({ past: [], future: [] });
  tabId = useTabStore.getState().createTab('Sales', {
    tools: [filter('f1')],
    wires: [],
    workflowMeta: { name: 'Sales', description: '', author: 'Tester', workflowId: 'wf-1', created: '2026-12-01T00:00:00.000Z' },
  });
  useAIStore.setState({ externalAgentAccess: false, externalAgentAllowRun: false });
});

afterEach(async () => {
  stop?.();
  stop = null;
  await flushExternalAgentBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('external agent bridge', () => {
  it('does nothing while the switch is off', async () => {
    stop = startExternalAgentBridge();
    await settle(POLL_INTERVAL_MS * 3);
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('turns the bridge on and publishes the active tab', async () => {
    stop = startExternalAgentBridge();
    useAIStore.setState({ externalAgentAccess: true });
    await settle(0);
    expect(server.enabled).toBe(true);
    const doc = server.docs.get(tabId);
    expect(doc?.workflow.tools.map((t) => t.id)).toEqual(['f1']);
    expect(useAgentBridgeStatus.getState().connected).toBe(true);
    expect(useAgentBridgeStatus.getState().connectionFile).toBe('/run/agent-bridge.json');
  });

  it('publishes canvas edits after a short pause', async () => {
    useAIStore.setState({ externalAgentAccess: true });
    stop = startExternalAgentBridge();
    await settle(0);
    useWorkflowStore.getState().addTool(filter('f2'));
    await settle(PUBLISH_DEBOUNCE_MS);
    expect(server.docs.get(tabId)?.workflow.tools.map((t) => t.id)).toEqual(['f1', 'f2']);
  });

  it('applies an agent edit as one undo step and keeps the selection', async () => {
    useAIStore.setState({ externalAgentAccess: true });
    stop = startExternalAgentBridge();
    await settle(0);
    const original = useWorkflowStore.getState().tools[0]!;
    useWorkflowStore.setState({ selectedTool: original });

    server.agentEdit(tabId, (wf) => {
      (wf.tools as unknown as Array<Record<string, unknown>>).push({
        ...(JSON.parse(JSON.stringify(wf.tools[0])) as Record<string, unknown>),
        id: 'f2',
        x: 300,
        comment: 'Added by agent',
      });
      wf.wires.push({ from: { tool: 'f1', socket: 'output-true' }, to: { tool: 'f2', socket: 'input' } });
    }, 'Added a filter');
    await settle();

    const { tools, wires, selectedTool } = useWorkflowStore.getState();
    expect(tools.map((t) => t.id)).toEqual(['f1', 'f2']);
    expect(tools[0]).toBe(original);
    expect(tools[1]!.comment).toBe('Added by agent');
    expect(wires).toHaveLength(1);
    expect(selectedTool?.id).toBe('f1');
    expect(useHistoryStore.getState().past).toHaveLength(1);
    expect(useTabStore.getState().tabs[0]!.isDirty).toBe(true);
    expect(useAgentBridgeStatus.getState().lastAgentEdit?.note).toBe('Added a filter');

    const undone = useHistoryStore.getState().undo();
    expect(undone?.tools.map((t) => t.id)).toEqual(['f1']);
  });

  it('keeps an unpublished canvas edit over a simultaneous agent edit', async () => {
    useAIStore.setState({ externalAgentAccess: true });
    stop = startExternalAgentBridge();
    await settle(0);
    server.agentEdit(tabId, (wf) => {
      wf.tools = [];
    });
    useWorkflowStore.getState().addTool(filter('mine'));
    await settle(POLL_INTERVAL_MS - PUBLISH_DEBOUNCE_MS);

    expect(useWorkflowStore.getState().tools.map((t) => t.id)).toEqual(['f1', 'mine']);
    await settle(PUBLISH_DEBOUNCE_MS);
    expect(server.docs.get(tabId)?.workflow.tools.map((t) => t.id)).toEqual(['f1', 'mine']);
  });

  it('sends the run permission and turns the bridge off with the switch', async () => {
    useAIStore.setState({ externalAgentAccess: true });
    stop = startExternalAgentBridge();
    await settle(0);
    expect(server.allowRun).toBe(false);
    useAIStore.setState({ externalAgentAllowRun: true });
    await settle(0);
    expect(server.allowRun).toBe(true);

    useAIStore.setState({ externalAgentAccess: false });
    await settle(0);
    expect(server.enabled).toBe(false);
    expect(useAgentBridgeStatus.getState().connected).toBe(false);
    const calls = server.calls.length;
    await settle(POLL_INTERVAL_MS * 3);
    expect(server.calls.length).toBe(calls);
  });

  it('re-enables the bridge when the Server forgot it', async () => {
    useAIStore.setState({ externalAgentAccess: true });
    stop = startExternalAgentBridge();
    await settle(0);
    server.enabled = false;
    server.docs.clear();
    await settle();
    await settle();
    expect(server.enabled).toBe(true);
    expect(server.docs.has(tabId)).toBe(true);
  });

  it('shares only the active tab', async () => {
    useAIStore.setState({ externalAgentAccess: true });
    stop = startExternalAgentBridge();
    await settle(0);
    const second = useTabStore.getState().createTab('Other');
    await settle(PUBLISH_DEBOUNCE_MS);
    expect(useTabStore.getState().activeTabId).toBe(second);
    expect([...server.docs.keys()]).toEqual([second]);
  });

  it('never routes shares through the credential proxy', async () => {
    useWorkflowStore.setState({
      tools: [{ ...filter('db'), type: 'Input', config: { connectionId: 'loom-connection://abc' } }],
    });
    useAIStore.setState({ externalAgentAccess: true });
    stop = startExternalAgentBridge();
    await settle(0);
    const put = server.calls.find((c) => c.method === 'PUT' && c.path.startsWith('/documents/'));
    expect(JSON.stringify(put?.body)).toContain('loom-connection://abc');
  });
});

describe('mergeAgentTools', () => {
  it('keeps unchanged tools and reads changed ones like a saved file', () => {
    const a = filter('a');
    const b = filter('b');
    const currentJSON = JSON.parse(WorkflowSerializer.toJSON([a, b], [], {
      name: 'W', description: '', author: 'T', workflowId: 'w', created: '2026-12-01T00:00:00.000Z',
    })) as WorkflowJSON;
    const agent = JSON.parse(JSON.stringify(currentJSON)) as WorkflowJSON;
    (agent.tools[1]!.config as Record<string, unknown>).expression = 'pl.col("b") < 2';
    const merged = mergeAgentTools([a, b], currentJSON, agent);
    expect(merged[0]).toBe(a);
    expect(merged[1]).not.toBe(b);
    expect(merged[1]!.config.expression).toBe('pl.col("b") < 2');
    expect(merged[1]!.config._emit).toBeTruthy();
  });
});

const container = (id: string, toolIds: string[], extra: Partial<ToolContainer> = {}): ToolContainer => ({
  id,
  title: `Group ${id}`,
  color: 'blue',
  x: 0,
  y: 0,
  width: 400,
  height: 300,
  toolIds,
  ...extra,
});

/** The agent's container list, as the MCP server writes it into meta. */
function setAgentContainers(wf: WorkflowJSON, containers: unknown): void {
  (wf.meta as unknown as Record<string, unknown>).containers = containers;
}

describe('external agent bridge: containers', () => {
  async function connect() {
    useAIStore.setState({ externalAgentAccess: true });
    stop = startExternalAgentBridge();
    await settle(0);
  }

  it.each([
    ['off', false],
    ['on', true],
  ])('applies an agent-created container as one undo step (Built-in AI %s)', async (_label, builtIn) => {
    useAIStore.setState({ enabled: builtIn });
    useWorkflowStore.getState().addTool(filter('f2'));
    await connect();
    const metaBefore = useWorkflowStore.getState().workflowMeta;
    const pastBefore = useHistoryStore.getState().past.length;

    server.agentEdit(tabId, (wf) => {
      setAgentContainers(wf, [container('c1', ['f1', 'f2'], { title: 'Cleaning', color: 'green' })]);
      // Only containers come from the agent's meta.
      wf.meta.name = 'Renamed by agent';
    }, 'Grouped two filters');
    await settle();

    const { workflowMeta } = useWorkflowStore.getState();
    expect(workflowMeta.containers).toEqual([container('c1', ['f1', 'f2'], { title: 'Cleaning', color: 'green' })]);
    expect(workflowMeta.name).toBe(metaBefore.name);
    expect(workflowMeta.author).toBe('Tester');
    expect(useHistoryStore.getState().past).toHaveLength(pastBefore + 1);

    // Studio does not overwrite the agent's containers on its next publish.
    await settle(PUBLISH_DEBOUNCE_MS);
    expect(server.docs.get(tabId)?.workflow.meta.containers?.map((c) => c.id)).toEqual(['c1']);

    const undone = useHistoryStore.getState().undo();
    expect(undone?.meta.containers).toBeUndefined();
    useAIStore.setState({ enabled: false });
  });

  it('applies moved tools and a resized container together (auto layout)', async () => {
    useWorkflowStore.getState().setContainers([container('c1', ['f1'])]);
    await connect();
    const pastBefore = useHistoryStore.getState().past.length;

    server.agentEdit(tabId, (wf) => {
      (wf.tools[0] as unknown as { x: number; y: number }).x = 500;
      (wf.tools[0] as unknown as { x: number; y: number }).y = 250;
      setAgentContainers(wf, [container('c1', ['f1'], { x: 460, y: 180, width: 300 })]);
    });
    await settle();

    const { tools, workflowMeta } = useWorkflowStore.getState();
    expect(tools[0]).toMatchObject({ id: 'f1', x: 500, y: 250 });
    expect(workflowMeta.containers).toEqual([container('c1', ['f1'], { x: 460, y: 180, width: 300 })]);
    expect(useHistoryStore.getState().past).toHaveLength(pastBefore + 1);
  });

  it('normalizes agent containers and prunes unknown tools like a loaded file', async () => {
    await connect();
    server.agentEdit(tabId, (wf) => {
      setAgentContainers(wf, [
        { ...container('c1', ['f1', 'ghost']), color: 'not-a-color', width: 1 },
        { id: '', title: 'broken' },
      ]);
    });
    await settle();

    const containers = useWorkflowStore.getState().workflowMeta.containers!;
    expect(containers).toHaveLength(1);
    expect(containers[0]!.id).toBe('c1');
    expect(containers[0]!.toolIds).toEqual(['f1']);
    expect(containers[0]!.color).toBe('gray');
    expect(containers[0]!.width).toBeGreaterThan(1);
  });

  it('clears the containers when the agent removes them all', async () => {
    useWorkflowStore.getState().setContainers([container('c1', ['f1'])]);
    await connect();
    expect(server.docs.get(tabId)?.workflow.meta.containers).toHaveLength(1);

    server.agentEdit(tabId, (wf) => {
      delete (wf.meta as unknown as Record<string, unknown>).containers;
    }, 'Ungrouped');
    await settle();

    expect(useWorkflowStore.getState().workflowMeta.containers).toBeUndefined();
    expect('containers' in useWorkflowStore.getState().workflowMeta).toBe(false);
    await settle(PUBLISH_DEBOUNCE_MS);
    expect(server.docs.get(tabId)?.workflow.meta.containers).toBeUndefined();

    const undone = useHistoryStore.getState().undo();
    expect(undone?.meta.containers?.map((c) => c.id)).toEqual(['c1']);
  });

  it('clears the containers when the agent leaves an empty list', async () => {
    useWorkflowStore.getState().setContainers([container('c1', ['f1'])]);
    await connect();
    server.agentEdit(tabId, (wf) => setAgentContainers(wf, []));
    await settle();
    expect(useWorkflowStore.getState().workflowMeta.containers).toBeUndefined();
  });

  it('drops a container member whose tool the agent deleted in the same edit', async () => {
    useWorkflowStore.getState().addTool(filter('f2'));
    useWorkflowStore.getState().setContainers([container('c1', ['f1', 'f2'])]);
    await connect();
    server.agentEdit(tabId, (wf) => {
      wf.tools = wf.tools.filter((t) => t.id !== 'f2');
    });
    await settle();
    expect(useWorkflowStore.getState().tools.map((t) => t.id)).toEqual(['f1']);
    expect(useWorkflowStore.getState().workflowMeta.containers?.[0]!.toolIds).toEqual(['f1']);
  });
});

describe('mergeAgentContainers', () => {
  const meta: WorkflowMeta = { name: 'W', description: 'd', author: 'T', workflowId: 'w', created: '2026-12-01T00:00:00.000Z' };

  it('keeps the same meta object when the containers did not change', () => {
    const withContainers = { ...meta, containers: [container('c1', ['a'])] };
    expect(mergeAgentContainers(withContainers, { ...meta, name: 'Other', containers: [container('c1', ['a'])] })).toBe(withContainers);
    expect(mergeAgentContainers(meta, { ...meta, name: 'Other' })).toBe(meta);
  });

  it('takes only the containers from the agent', () => {
    const merged = mergeAgentContainers(meta, { ...meta, name: 'Other', description: 'x', containers: [container('c1', ['a'])] });
    expect(merged).toEqual({ ...meta, containers: [container('c1', ['a'])] });
  });
});
