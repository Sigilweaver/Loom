/**
 * Built-in AI upgrades in the UI: Diagnose buttons on errors (only with
 * Built-in Studio AI on), the before/after turn card with Revert, adaptive
 * suggestions and the conversation picker.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tool } from '@domain/workflow/entities/workflow';
import { useAIStore } from '@state/aiStore';
import { useWorkflowStore } from '@state/workflowStore';
import { useValidationStore } from '@state/validationStore';
import { useExecutionStore } from '@state/executionStore';

// The shared icon stub does not list every icon these components use.
vi.mock('lucide-react', async () => await vi.importActual('lucide-react'));
vi.mock('@xyflow/react', () => ({ useReactFlow: () => ({ setNodes: vi.fn(), fitView: vi.fn() }) }));
const diagnose = vi.fn(async () => true);
const explain = vi.fn(async () => true);
vi.mock('../../../ai/assistantActions', () => ({
  diagnoseWithAI: (...a: unknown[]) => diagnose(...(a as [])),
  explainWithAI: (...a: unknown[]) => explain(...(a as [])),
}));

import ProblemsViewer from '../../viewer/ProblemsViewer';
import LogViewer from '../../viewer/LogViewer';
import TurnChangesCard from '../TurnChangesCard';
import SuggestedPrompts, { buildSuggestions, canvasState, type CanvasContext } from '../SuggestedPrompts';
import ThreadPicker from '../ThreadPicker';
import { beginAgentTurn, commitAgentTurn } from '../../../ai/agent';

const reader: Tool = {
  id: 'in', type: 'Input', x: 0, y: 0,
  config: { category: 'file', source: '' },
  sockets: [{ id: 'output', direction: 'output' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAIStore.setState({ enabled: false, isGenerating: false });
  useValidationStore.getState().dismiss();
  useExecutionStore.getState().clearExecution();
  useExecutionStore.getState().clearLogs();
  useWorkflowStore.setState({ tools: [], wires: [], selectedTool: null });
});

afterEach(() => useAIStore.setState({ enabled: false }));

describe('Diagnose with AI on errors', () => {
  it('is hidden in the Problems list while Built-in Studio AI is off', () => {
    useWorkflowStore.setState({ tools: [reader], wires: [] });
    useValidationStore.getState().run();
    render(<ProblemsViewer onValidate={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Diagnose with AI' })).toBeNull();
  });

  it('diagnoses a validation problem with its tool', () => {
    useAIStore.setState({ enabled: true });
    useWorkflowStore.setState({ tools: [reader], wires: [] });
    useValidationStore.getState().run();
    render(<ProblemsViewer onValidate={() => {}} />);
    const row = screen.getByText(/Choose a file to read/).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Diagnose with AI' }));
    expect(diagnose).toHaveBeenCalledWith(expect.objectContaining({ source: 'validation', toolId: 'in' }));
    // Diagnosing does not also select the tool.
    expect(useWorkflowStore.getState().selectedTool).toBeNull();
  });

  it('diagnoses a failed run from the log, and only failures', () => {
    useAIStore.setState({ enabled: true });
    const { addLog } = useExecutionStore.getState();
    addLog({ level: 'info', message: 'Starting' });
    addLog({ level: 'error', message: 'Execution failed: column "x" not found', toolId: 'in' });
    render(<LogViewer />);
    const buttons = screen.getAllByRole('button', { name: 'Diagnose with AI' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(diagnose).toHaveBeenCalledWith({ source: 'run', message: 'Execution failed: column "x" not found', toolId: 'in' });
  });

  it('is disabled while the assistant is working', () => {
    useAIStore.setState({ enabled: true, isGenerating: true });
    useExecutionStore.getState().addLog({ level: 'error', message: 'Execution failed: boom' });
    render(<LogViewer />);
    expect((screen.getByRole('button', { name: 'Diagnose with AI' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('turn changes card', () => {
  function makeTurn() {
    const meta = useWorkflowStore.getState().workflowMeta;
    useWorkflowStore.getState().loadWorkflow(
      [
        { ...reader, config: { source: 'a.csv' } },
        { id: 'f1', type: 'Filter', x: 0, y: 0, config: { expression: 'a > 1' }, sockets: [] } as unknown as Tool,
      ],
      [{ from: { tool: 'in', socket: 'output' }, to: { tool: 'f1', socket: 'input' } }],
      meta,
    );
    beginAgentTurn();
    useWorkflowStore.getState().updateToolConfiguration('f1', { expression: 'a > 2' });
    useWorkflowStore.getState().removeWire({ tool: 'in', socket: 'output' }, { tool: 'f1', socket: 'input' });
    return commitAgentTurn('turn-1')!;
  }

  it('shows each changed setting before and after, and reverts the turn', () => {
    const changes = makeTurn();
    expect(changes.detail.wiresRemoved).toEqual(['Input [in].output -> Filter [f1].input']);
    render(<TurnChangesCard messageId="turn-1" changes={changes} />);
    expect(screen.getByText('Connections removed (1)')).toBeTruthy();
    expect(screen.getByText('expression')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show before and after' }));
    expect(screen.getByTitle('Before').textContent).toBe('"a > 1"');
    expect(screen.getByTitle('After').textContent).toBe('"a > 2"');

    fireEvent.click(screen.getByRole('button', { name: /Revert this turn/ }));
    const f1 = useWorkflowStore.getState().tools.find((t) => t.id === 'f1')!;
    expect(f1.config.expression).toBe('a > 1');
    expect(useWorkflowStore.getState().wires).toHaveLength(1);
    expect((screen.getByRole('button', { name: /Revert this turn/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('still shows counts for turns saved before the detail existed', () => {
    render(
      <TurnChangesCard
        messageId="old"
        changes={{ added: ['Sort [s]'], removed: [], changed: ['Filter [f]'], wiresAdded: 2, wiresRemoved: 0 }}
      />,
    );
    expect(screen.getByText('2 connections added')).toBeTruthy();
    expect(screen.getByText('~ Filter [f]')).toBeTruthy();
  });
});

describe('suggested prompts follow the canvas', () => {
  const base: CanvasContext = { toolTypes: ['Input', 'Filter'], wireCount: 1, selected: null, error: null, ranSuccessfully: false };

  it.each([
    [{ toolTypes: [] }, 'empty'],
    [{ error: { source: 'run' as const, message: 'boom', toolId: 'f1' }, selected: { id: 'f1', type: 'Filter' }, ranSuccessfully: true }, 'error'],
    [{ selected: { id: 'f1', type: 'Filter' }, ranSuccessfully: true }, 'selected'],
    [{ ranSuccessfully: true }, 'after-run'],
    [{}, 'default'],
  ])('%o is %s', (patch, state) => {
    expect(canvasState({ ...base, ...patch })).toBe(state);
  });

  it('offers a diagnosis first when there is an error', () => {
    const [first] = buildSuggestions({ ...base, error: { source: 'validation', message: 'bad', toolId: 'f1', toolLabel: 'Filter (Adults)' } });
    expect(first).toEqual({ kind: 'diagnose', label: 'Diagnose the error in Filter (Adults)', target: { source: 'validation', message: 'bad', toolId: 'f1' } });
  });

  it('talks about the selected tool', () => {
    const labels = buildSuggestions({ ...base, selected: { id: 'f1234567890', type: 'Filter' } }).map((s) => s.label);
    expect(labels).toContain('Preview the output of Filter [f1234567]');
  });

  it('runs the diagnosis from the empty chat when the last run failed', () => {
    useAIStore.setState({ enabled: true });
    useWorkflowStore.setState({ tools: [reader], wires: [] });
    useExecutionStore.getState().failExecution('column missing', undefined, 'in');
    const onSelect = vi.fn();
    const onDiagnose = vi.fn();
    render(<SuggestedPrompts onSelect={onSelect} onDiagnose={onDiagnose} onExplain={vi.fn()} />);
    expect(screen.getByText('Something needs fixing')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Diagnose the error in Input/ }));
    expect(onDiagnose).toHaveBeenCalledWith({ source: 'run', message: 'column missing', toolId: 'in' });
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('conversation picker', () => {
  it('starts, switches and renames conversations', () => {
    useWorkflowStore.getState().newWorkflow();
    useAIStore.getState().restoreSession(undefined);
    useAIStore.getState().addMessage({ id: '1', role: 'user', content: 'First topic', timestamp: 1 });
    render(<ThreadPicker />);
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    expect(useAIStore.getState().threads).toHaveLength(2);
    const select = screen.getByRole('combobox', { name: 'Conversation' }) as HTMLSelectElement;
    const first = useAIStore.getState().threads.find((t) => t.name === 'First topic')!;
    fireEvent.change(select, { target: { value: first.id } });
    expect(useAIStore.getState().messages.map((m) => m.content)).toEqual(['First topic']);

    fireEvent.click(screen.getByRole('button', { name: 'Rename conversation' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Conversation name' }), { target: { value: 'Joins' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(useAIStore.getState().threads.find((t) => t.id === first.id)!.name).toBe('Joins');
  });
});
