import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Tool } from '@domain/workflow/entities/workflow';
import { getToolDefinition } from '@data/tools';
import { useWorkflowStore } from '@state/workflowStore';
import { useHistoryStore } from '@state/historyStore';
import { useCanvasHandlers } from '../hooks/useCanvasHandlers';
import { WIRED_INSERT_STEP_X, WIRED_INSERT_STEP_Y, mainOutput, planWiredInsert } from '../wiredInsert';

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
