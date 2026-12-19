import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Tool, ToolContainer } from '@domain/workflow/entities/workflow';
import { getToolDefinition } from '@data/tools';
import { useWorkflowStore } from '@state/workflowStore';
import { useHistoryStore } from '@state/historyStore';
import { useCanvasHandlers } from '../hooks/useCanvasHandlers';
import {
  WIRED_INSERT_STEP_X,
  WIRED_INSERT_STEP_Y,
  applyPaletteInsert,
  insertAfterTarget,
  mainOutput,
  planPaletteInsert,
  planWiredInsert,
} from '../wiredInsert';

const frame = (id: string, toolIds: string[], x: number, y: number, width: number, height: number): ToolContainer => ({
  id,
  title: id,
  color: 'teal',
  x,
  y,
  width,
  height,
  toolIds,
});

const place = (id: string, type: string, x = 0, y = 0): Tool => ({
  id,
  type,
  x,
  y,
  config: {},
  sockets: getToolDefinition(type)!.sockets,
});

describe('mainOutput', () => {
  it("uses Join's matched rows and otherwise the first output", () => {
    expect(mainOutput(getToolDefinition('Join')!.sockets)?.id).toBe('output-match');
    expect(mainOutput(getToolDefinition('Filter')!.sockets)?.id).toBe('output-true');
    expect(mainOutput(getToolDefinition('Unique')!.sockets)?.id).toBe('output-unique');
    expect(mainOutput(getToolDefinition('Output')!.sockets)).toBeUndefined();
  });
});

describe('planWiredInsert', () => {
  it('places the new tool to the right and wires output to input', () => {
    const read = place('a', 'Input', 100, 200);
    const plan = planWiredInsert(read, getToolDefinition('Filter')!, 'b', [read]);
    expect(plan).toEqual({
      x: 100 + WIRED_INSERT_STEP_X,
      y: 200,
      wire: { from: { tool: 'a', socket: 'output' }, to: { tool: 'b', socket: 'input' } },
    });
  });

  it('wires into the first input of a tool with two', () => {
    const read = place('a', 'Input');
    const plan = planWiredInsert(read, getToolDefinition('Join')!, 'b', [read]);
    expect(plan?.wire.to.socket).toBe('input-left');
  });

  it('steps down past a tool already in that spot', () => {
    const read = place('a', 'Input', 0, 0);
    const taken = place('x', 'Sort', WIRED_INSERT_STEP_X, 0);
    const plan = planWiredInsert(read, getToolDefinition('Filter')!, 'b', [read, taken]);
    expect(plan).toMatchObject({ x: WIRED_INSERT_STEP_X, y: WIRED_INSERT_STEP_Y });
  });

  it('steps down past a container that is not the selected tool\'s', () => {
    const read = place('a', 'Input', 0, 0);
    const other = frame('c', [], WIRED_INSERT_STEP_X - 20, -40, 200, 150);
    const plan = planWiredInsert(read, getToolDefinition('Filter')!, 'b', [read], [other]);
    // The first spot clear of the frame (which ends at y = 110).
    expect(plan).toMatchObject({ x: WIRED_INSERT_STEP_X, y: WIRED_INSERT_STEP_Y * 2 });
    expect(plan?.containers).toBeUndefined();
    // Only the title bar of a collapsed container is in the way.
    const plan2 = planWiredInsert(read, getToolDefinition('Filter')!, 'b', [read], [{ ...other, y: -60, collapsed: true }]);
    expect(plan2?.y).toBe(0);
  });

  it('puts the new tool in the selected tool\'s container and grows it to fit', () => {
    const read = place('a', 'Input', 100, 100);
    const holder = frame('c', ['a'], 60, 32, 160, 200);
    const plan = planWiredInsert(read, getToolDefinition('Filter')!, 'b', [read], [holder, frame('d', [], 900, 900, 160, 100)]);
    expect(plan).toMatchObject({ x: 100 + WIRED_INSERT_STEP_X, y: 100 });
    const grown = plan!.containers!.find((c) => c.id === 'c')!;
    expect(grown.toolIds).toEqual(['a', 'b']);
    expect(grown.x).toBe(60);
    expect(grown.x + grown.width).toBeGreaterThanOrEqual(plan!.x + 60);
    expect(grown.y + grown.height).toBeGreaterThanOrEqual(plan!.y + 60);
    expect(plan!.containers!.find((c) => c.id === 'd')!.toolIds).toEqual([]);
  });

  it('returns null when there is nothing to wire', () => {
    const write = place('a', 'Output');
    expect(planWiredInsert(write, getToolDefinition('Filter')!, 'b', [write])).toBeNull();
    const read = place('c', 'Input');
    expect(planWiredInsert(read, getToolDefinition('TextInput')!, 'b', [read])).toBeNull();
  });
});

describe('wired insert on the canvas', () => {
  beforeEach(() => {
    useWorkflowStore.getState().clear();
    useHistoryStore.getState().clear();
  });

  it('adds the tool and its wire as one undo step', () => {
    const read = place('a', 'Input');
    useWorkflowStore.getState().addTool(read);
    const { result } = renderHook(() => useCanvasHandlers());
    const def = getToolDefinition('Summarize')!;
    const plan = planWiredInsert(read, def, 'b', useWorkflowStore.getState().tools)!;
    const before = useHistoryStore.getState().past.length;

    act(() => {
      result.current.handleBatchAdd(
        [{ id: 'b', type: 'Summarize', x: plan.x, y: plan.y, config: def.defaultConfig, sockets: def.sockets }],
        [plan.wire],
      );
    });

    const { tools, wires } = useWorkflowStore.getState();
    expect(tools.map((t) => t.id)).toEqual(['a', 'b']);
    expect(wires).toEqual([plan.wire]);
    expect(useHistoryStore.getState().past.length).toBe(before + 1);
    const undone = useHistoryStore.getState().undo();
    expect(undone?.tools.map((t) => t.id)).toEqual(['a']);
    expect(undone?.wires).toEqual([]);
  });
});

describe('planPaletteInsert', () => {
  const center = () => ({ x: 500, y: 300 });
  const base = (selectedIds: string[], tools: Tool[], type = 'Filter') => ({
    type,
    definition: getToolDefinition(type),
    newToolId: 'new',
    selectedIds,
    tools,
    containers: [] as ToolContainer[],
    center,
  });

  it('wires after the one selected tool and selects the new tool', () => {
    const read = place('a', 'Input', 0, 0);
    const plan = planPaletteInsert(base(['a'], [read]));
    expect(plan).toMatchObject({
      kind: 'wired',
      tool: { id: 'new', type: 'Filter', x: WIRED_INSERT_STEP_X, y: 0 },
      wire: { from: { tool: 'a' }, to: { tool: 'new' } },
      select: 'new',
    });
  });

  it('goes to the middle of the view with no selection, several selected, or nothing to wire', () => {
    const read = place('a', 'Input');
    const other = place('b', 'Input', 0, 200);
    const write = place('w', 'Output', 0, 400);
    for (const ctx of [
      base([], [read]),
      base(['a', 'b'], [read, other]),
      base(['w'], [write]),
      base(['a'], [read], 'TextInput'),
    ]) {
      expect(planPaletteInsert(ctx)).toEqual({ kind: 'center', type: ctx.type, id: 'new', x: 500, y: 300, select: 'new' });
    }
  });

  it('only asks for the middle of the view when it is used', () => {
    let asked = 0;
    const read = place('a', 'Input');
    planPaletteInsert({ ...base(['a'], [read]), center: () => (asked += 1, { x: 0, y: 0 }) });
    expect(asked).toBe(0);
  });

  it('names the tool an insert goes after', () => {
    const read = place('a', 'Input');
    const write = place('w', 'Output');
    expect(insertAfterTarget(['a'], [read, write])).toBe(read);
    expect(insertAfterTarget(['w'], [read, write])).toBeUndefined();
    expect(insertAfterTarget(['a', 'w'], [read, write])).toBeUndefined();
  });
});

describe('palette insert on the canvas', () => {
  beforeEach(() => {
    useWorkflowStore.getState().clear();
    useWorkflowStore.getState().setContainers([]);
    useHistoryStore.getState().clear();
  });

  const run = (selectedIds: string[], type: string) => {
    const { result } = renderHook(() => useCanvasHandlers());
    const { tools, workflowMeta } = useWorkflowStore.getState();
    const plan = planPaletteInsert({
      type,
      definition: getToolDefinition(type),
      newToolId: 'new',
      selectedIds,
      tools,
      containers: workflowMeta.containers ?? [],
      center: () => ({ x: 400, y: 400 }),
    });
    act(() => {
      applyPaletteInsert(plan, {
        batchAdd: result.current.handleBatchAdd,
        addTool: result.current.handleAddTool,
        select: (id) => {
          const tool = useWorkflowStore.getState().tools.find((t) => t.id === id) ?? null;
          useWorkflowStore.getState().setSelectedTool(tool);
        },
      });
    });
    return plan;
  };

  it('adds, wires, joins the container and selects the new tool in one undo step', () => {
    const read = place('a', 'Input', 100, 100);
    useWorkflowStore.getState().addTool(read);
    useWorkflowStore.getState().setContainers([frame('c', ['a'], 60, 32, 160, 200)]);
    const before = useHistoryStore.getState().past.length;

    run(['a'], 'Summarize');

    const { tools, wires, workflowMeta, selectedTool } = useWorkflowStore.getState();
    expect(tools.map((t) => t.id)).toEqual(['a', 'new']);
    expect(wires).toHaveLength(1);
    expect(workflowMeta.containers?.[0]?.toolIds).toEqual(['a', 'new']);
    expect(selectedTool?.id).toBe('new');
    expect(useHistoryStore.getState().past.length).toBe(before + 1);
    const undone = useHistoryStore.getState().undo();
    expect(undone?.tools.map((t) => t.id)).toEqual(['a']);
    expect(undone?.wires).toEqual([]);
    expect(undone?.meta.containers?.[0]?.toolIds).toEqual(['a']);
  });

  it('adds the tool in the middle of the view and selects it with nothing selected', () => {
    run([], 'Filter');
    const { tools, selectedTool } = useWorkflowStore.getState();
    expect(tools).toMatchObject([{ id: 'new', type: 'Filter', x: 400, y: 400 }]);
    expect(selectedTool?.id).toBe('new');
  });
});
