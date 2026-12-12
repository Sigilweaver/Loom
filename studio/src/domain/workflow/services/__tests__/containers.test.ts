import { describe, expect, it } from 'vitest';
import type { Tool, ToolContainer, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import {
  CONTAINER_HEADER_HEIGHT,
  CONTAINER_PADDING,
  collapsedToolIds,
  containerBoundsFor,
  excludeMutedTools,
  groupIntoContainer,
  mutedToolIds,
  normalizeContainers,
  pruneContainers,
  reassignDroppedTools,
  refitMembership,
  removeToolsFromContainers,
  ungroupContainer,
  updateContainer,
  validateContainers,
} from '../containers';
import { WorkflowSerializer } from '../WorkflowSerializer';
import type { NodeRect } from '../alignment';

const rect = (id: string, x: number, y: number): NodeRect => ({ id, x, y, width: 60, height: 60 });

const box = (over: Partial<ToolContainer> = {}): ToolContainer => ({
  id: 'c1',
  title: 'Inputs',
  color: 'blue',
  x: 0,
  y: 0,
  width: 400,
  height: 300,
  toolIds: [],
  ...over,
});

describe('grouping', () => {
  it('wraps the tools with padding and room for the title bar', () => {
    const bounds = containerBoundsFor([rect('a', 100, 100), rect('b', 300, 200)]);
    expect(bounds.x).toBe(100 - CONTAINER_PADDING);
    expect(bounds.y).toBe(100 - CONTAINER_PADDING - CONTAINER_HEADER_HEIGHT);
    expect(bounds.width).toBe(260 + CONTAINER_PADDING * 2);
    expect(bounds.height).toBeGreaterThan(160 + CONTAINER_PADDING * 2);
  });

  it('creates a titled container and moves tools out of other containers', () => {
    const existing = [box({ id: 'old', title: 'Container 1', toolIds: ['a', 'z'] })];
    const { containers, container } = groupIntoContainer(existing, [rect('a', 0, 0), rect('b', 100, 0)], { id: 'new' });
    expect(container?.title).toBe('Container 2');
    expect(container?.toolIds).toEqual(['a', 'b']);
    expect(containers.find((c) => c.id === 'old')?.toolIds).toEqual(['z']);
    expect(containers).toHaveLength(2);
  });

  it('does nothing for an empty selection', () => {
    expect(groupIntoContainer([box()], []).container).toBeNull();
  });

  it('ungroups, removes tools and updates fields', () => {
    const list = [box({ toolIds: ['a', 'b'] }), box({ id: 'c2', toolIds: ['c'] })];
    expect(ungroupContainer(list, 'c1').map((c) => c.id)).toEqual(['c2']);
    expect(removeToolsFromContainers(list, ['b', 'c']).map((c) => c.toolIds)).toEqual([['a'], []]);
    expect(updateContainer(list, 'c2', { title: 'Joins', color: 'green' })[1]).toMatchObject({ title: 'Joins', color: 'green' });
  });
});

describe('membership', () => {
  it('adds a dropped tool to the container it lands in and removes it when dragged out', () => {
    const list = [box({ toolIds: ['a'] }), box({ id: 'c2', x: 500, toolIds: [] })];
    // a dragged into c2
    let next = reassignDroppedTools(list, [rect('a', 600, 100)]);
    expect(next.map((c) => c.toolIds)).toEqual([[], ['a']]);
    // a dragged onto empty canvas
    next = reassignDroppedTools(next, [rect('a', 2000, 2000)]);
    expect(next.map((c) => c.toolIds)).toEqual([[], []]);
  });

  it('ignores the title bar and collapsed containers when placing tools', () => {
    const list = [box({ toolIds: [] }), box({ id: 'c2', x: 1000, collapsed: true })];
    // center on the title bar: y + 30 = 0..28 header -> not inside body
    expect(reassignDroppedTools(list, [rect('a', 100, -20)])[0]!.toolIds).toEqual([]);
    expect(reassignDroppedTools(list, [rect('a', 1100, 100)])[1]!.toolIds).toEqual([]);
  });

  it('keeps a tool in its container when it moves within it', () => {
    const list = [box({ toolIds: ['a'] })];
    expect(reassignDroppedTools(list, [rect('a', 200, 150)])).toEqual(list);
  });

  it('recomputes members after a resize', () => {
    const list = [box({ toolIds: ['a'], width: 200 }), box({ id: 'c2', x: 300, toolIds: ['b'] })];
    const rects = [rect('a', 50, 100), rect('b', 320, 100), rect('c', 1000, 1000)];
    const grown = updateContainer(list, 'c1', { width: 500 });
    expect(refitMembership(grown, 'c1', rects).map((c) => c.toolIds)).toEqual([['a', 'b'], []]);
  });

  it('clears optional flags with undefined', () => {
    const list = [box({ collapsed: true, muted: true })];
    const next = updateContainer(list, 'c1', { collapsed: undefined });
    expect(next[0]).not.toHaveProperty('collapsed');
    expect(next[0]!.muted).toBe(true);
  });

  it('prunes deleted tools', () => {
    const list = [box({ toolIds: ['a', 'b'] })];
    expect(pruneContainers(list, new Set(['a']))[0]!.toolIds).toEqual(['a']);
    expect(pruneContainers(list, new Set(['a', 'b']))).toBe(list);
  });
});

describe('collapse and mute', () => {
  const tool = (id: string): Tool => ({ id, type: 'Filter', x: 0, y: 0, config: {}, sockets: [] });
  const wire = (from: string, to: string): Wire => ({
    from: { tool: from, socket: 'out' },
    to: { tool: to, socket: 'in' },
  });

  it('lists hidden and muted tools', () => {
    const list = [box({ toolIds: ['a'], collapsed: true }), box({ id: 'c2', toolIds: ['b'], muted: true })];
    expect([...collapsedToolIds(list)]).toEqual(['a']);
    expect([...mutedToolIds(list)]).toEqual(['b']);
    expect(collapsedToolIds(undefined).size).toBe(0);
  });

  it('leaves muted tools and their wires out of a run', () => {
    const tools = ['a', 'b', 'c'].map(tool);
    const wires = [wire('a', 'b'), wire('b', 'c'), wire('a', 'c')];
    const result = excludeMutedTools(tools, wires, [box({ toolIds: ['b'], muted: true })]);
    expect(result.tools.map((t) => t.id)).toEqual(['a', 'c']);
    expect(result.wires.map((w) => `${w.from.tool}-${w.to.tool}`)).toEqual(['a-c']);
    expect(result.mutedCount).toBe(1);
  });

  it('passes everything through without muted containers', () => {
    const tools = [tool('a')];
    expect(excludeMutedTools(tools, [], [box({ toolIds: ['a'] })]).tools).toEqual(tools);
  });
});

describe('validation and serialization', () => {
  it('reports malformed container entries', () => {
    expect(validateContainers(undefined)).toEqual([]);
    expect(validateContainers('x')).toHaveLength(1);
    expect(validateContainers([{ id: 'a', title: 't', x: 0, y: 0, width: 1, height: 1, toolIds: [] }])).toEqual([]);
    expect(validateContainers([{ id: '', title: 1, x: 'a', toolIds: [3] }]).length).toBeGreaterThan(3);
  });

  it('normalizes loaded containers', () => {
    const out = normalizeContainers([
      { id: 'a', title: 'A', color: 'neon', x: 0, y: 0, width: 10, height: 10, toolIds: ['t', 't'], muted: true },
      { id: 'bad' },
    ]);
    expect(out).toHaveLength(1);
    expect(out![0]).toMatchObject({ color: 'gray', width: 160, height: 100, toolIds: ['t'], muted: true });
    expect(out![0]!.collapsed).toBeUndefined();
  });

  const meta = (containers?: ToolContainer[]): WorkflowMeta => ({
    name: 'W',
    description: '',
    author: '',
    workflowId: 'wf-1',
    created: '2026-01-01',
    ...(containers ? { containers } : {}),
  });

  it('round-trips containers through the workflow file', () => {
    const containers = [box({ toolIds: ['a'], collapsed: true })];
    const tools = [{ id: 'a', type: 'Select', x: 10, y: 10, config: {}, sockets: [] }];
    const json = WorkflowSerializer.toJSON(tools, [], meta(containers));
    expect(WorkflowSerializer.fromJSON(json).meta.containers).toEqual(containers);
  });

  it('prunes dangling toolIds and deduplicates container ids on load', () => {
    const containers = [
      box({ id: 'c1', toolIds: ['a', 'missing'] }),
      box({ id: 'c1', title: 'Duplicate id', toolIds: ['b'] }),
      box({ id: 'c2', toolIds: ['a', 'b'] }),
    ];
    const tools = [
      { id: 'a', type: 'Select', x: 10, y: 10, config: {}, sockets: [] },
      { id: 'b', type: 'Select', x: 100, y: 10, config: {}, sockets: [] },
    ];
    const json = WorkflowSerializer.toJSON(tools, [], meta(containers));
    const loaded = WorkflowSerializer.fromJSON(json).meta.containers;
    expect(loaded).toHaveLength(2);
    expect(loaded![0]).toMatchObject({ id: 'c1', toolIds: ['a'] });
    expect(loaded![1]).toMatchObject({ id: 'c2', toolIds: ['b'] });
  });

  it('omits an empty container list and loads files without containers unchanged', () => {
    const json = WorkflowSerializer.toJSON([], [], meta([]));
    expect(JSON.parse(json).meta).not.toHaveProperty('containers');
    expect(WorkflowSerializer.fromJSON(json).meta).not.toHaveProperty('containers');
  });

  it('opens a file whose containers block is malformed', () => {
    const json = JSON.stringify({ version: '2.0', meta: { ...meta(), containers: [{ id: 3 }] }, tools: [], wires: [] });
    expect(WorkflowSerializer.fromJSON(json).meta).not.toHaveProperty('containers');
  });
});
