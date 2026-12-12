/**
 * Built-in AI features in the UI: the inline "Ask AI" expression proposal
 * (with Apply, Discard and Try again), pinned tools in the chat panel and
 * Export conversation as Markdown. Each is hidden while Built-in Studio AI is
 * off, whatever the external agent switch says.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tool, ToolConfig, WorkflowMeta } from '@domain/workflow/entities/workflow';
import { useAIStore } from '@state/aiStore';
import { useWorkflowStore } from '@state/workflowStore';
import { useTabStore } from '@state/tabStore';
import * as hooks from '@api/hooks';
import { ThemeProvider } from '@contexts/ThemeContext';

// The shared icon stub does not list every icon these components use.
vi.mock('lucide-react', async () => await vi.importActual('lucide-react'));
vi.mock('@xyflow/react', () => ({ useReactFlow: () => ({ setNodes: vi.fn(), fitView: vi.fn() }) }));
vi.mock('@api/hooks', () => ({ useMetadata: vi.fn(), usePolarsFunctions: vi.fn() }));

const generateExpression = vi.fn();
vi.mock('../../../ai/agent', async (orig) => ({
  ...(await orig<typeof import('../../../ai/agent')>()),
  generateExpression: (...a: unknown[]) => generateExpression(...a),
}));

import ExpressionAssist from '../ExpressionAssist';
import AIChatPanel from '../AIChatPanel';
import { FilterConfiguration } from '../../config/prepare/FilterConfiguration';
import { FormulaConfiguration } from '../../config/prepare/FormulaConfiguration';
import { BuiltInAIDisabledError } from '../../../ai/providers';
import { getPinnedToolIds, usePinStore } from '../../../ai/pins';

const columns = [{ name: 'Age', dtype: 'Int64', nullable: true }];
const MODES = [
  { enabled: false, externalAgentAccess: false },
  { enabled: false, externalAgentAccess: true },
  { enabled: true, externalAgentAccess: false },
  { enabled: true, externalAgentAccess: true },
];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  useAIStore.setState({ enabled: false, externalAgentAccess: false, isGenerating: false });
  vi.mocked(hooks.useMetadata).mockReturnValue({ metadata: null, columns: [], loading: false, error: null, fetchMetadata: vi.fn() });
  vi.mocked(hooks.usePolarsFunctions).mockReturnValue({ functions: null, loading: false, error: null, fetchFunctions: vi.fn() });
});

afterEach(() => useAIStore.setState({ enabled: false, externalAgentAccess: false }));

function openAssist() {
  fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }));
}

function ask(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Describe the expression' }), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Propose an expression' }));
}

describe('Ask AI expression helper', () => {
  it.each(MODES)('is shown only with Built-in AI on (%o)', (mode) => {
    useAIStore.setState(mode);
    render(<ExpressionAssist columns={columns} toolType="Filter" onExpressionGenerated={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Ask AI' }) !== null).toBe(mode.enabled);
  });

  it('shows a proposal with its explanation and writes nothing until Apply', async () => {
    useAIStore.setState({ enabled: true });
    generateExpression.mockResolvedValue({ proposal: { expression: 'pl.col("Age") > 18', explanation: 'Keeps adults.' } });
    const onApply = vi.fn();
    render(<ExpressionAssist columns={columns} toolType="Filter" onExpressionGenerated={onApply} currentExpression="pl.col('Age') > 1" />);
    openAssist();
    ask('adults only');

    const proposal = await screen.findByRole('region', { name: 'Proposed expression' });
    expect(within(proposal).getByText('Keeps adults.')).toBeTruthy();
    expect(within(proposal).getByLabelText('Proposed expression code').textContent).toBe('pl.col("Age") > 18');
    expect(generateExpression).toHaveBeenCalledWith('adults only', columns, 'Filter', undefined, "pl.col('Age') > 1");
    expect(onApply).not.toHaveBeenCalled();

    fireEvent.click(within(proposal).getByRole('button', { name: /Apply/ }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith('pl.col("Age") > 18');
    expect(screen.queryByRole('region', { name: 'Proposed expression' })).toBeNull();
    expect(screen.getByText(/Use Undo/)).toBeTruthy();
  });

  it('discards a proposal without writing it', async () => {
    useAIStore.setState({ enabled: true });
    generateExpression.mockResolvedValue({ proposal: { expression: 'pl.lit(True)', explanation: '' } });
    const onApply = vi.fn();
    render(<ExpressionAssist columns={columns} toolType="Filter" onExpressionGenerated={onApply} />);
    openAssist();
    ask('everything');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('region', { name: 'Proposed expression' })).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('tries again with the same request', async () => {
    useAIStore.setState({ enabled: true });
    generateExpression
      .mockResolvedValueOnce({ proposal: { expression: 'pl.col("Age") > 18', explanation: 'First.' } })
      .mockResolvedValueOnce({ proposal: { expression: 'pl.col("Age") >= 18', explanation: 'Second.' } });
    render(<ExpressionAssist columns={columns} toolType="Formula" onExpressionGenerated={vi.fn()} />);
    openAssist();
    ask('adults');
    fireEvent.click(await screen.findByRole('button', { name: /Try again/ }));
    expect(await screen.findByText('Second.')).toBeTruthy();
    expect(generateExpression).toHaveBeenCalledTimes(2);
    expect(generateExpression.mock.calls[1]![0]).toBe('adults');
  });

  it('shows errors, including the Built-in AI switch being off', async () => {
    useAIStore.setState({ enabled: true });
    generateExpression.mockResolvedValueOnce({ error: 'Invalid API key' });
    generateExpression.mockRejectedValueOnce(new BuiltInAIDisabledError());
    render(<ExpressionAssist columns={columns} toolType="Filter" onExpressionGenerated={vi.fn()} />);
    openAssist();
    ask('adults');
    expect((await screen.findByRole('alert')).textContent).toBe('Invalid API key');
    ask('adults');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Built-in Studio AI is off/);
  });

  it('disappears and drops a pending proposal when Built-in AI is turned off', async () => {
    useAIStore.setState({ enabled: true, externalAgentAccess: true });
    generateExpression.mockResolvedValue({ proposal: { expression: 'pl.lit(1)', explanation: '' } });
    render(<ExpressionAssist columns={columns} toolType="Formula" onExpressionGenerated={vi.fn()} />);
    openAssist();
    ask('one');
    await screen.findByRole('region', { name: 'Proposed expression' });
    act(() => useAIStore.setState({ enabled: false }));
    expect(screen.queryByRole('group', { name: 'Ask AI for an expression' })).toBeNull();
    act(() => useAIStore.setState({ enabled: true }));
    openAssist();
    expect(screen.queryByRole('region', { name: 'Proposed expression' })).toBeNull();
  });
});

describe('Ask AI in the Filter and Formula panels', () => {
  const meta: WorkflowMeta = { name: 'W', description: '', author: 't', workflowId: 'w', created: '2026-12-01T00:00:00.000Z' };

  it('applies to a Filter as a single config change', async () => {
    useAIStore.setState({ enabled: true });
    generateExpression.mockResolvedValue({ proposal: { expression: 'pl.col("Age") > 18', explanation: 'Adults.' } });
    const onChange = vi.fn();
    const config: ToolConfig = { expression: 'pl.col("Age") > 1', mode: 'Custom', _emit: {} };
    const tool: Tool = { id: 'f1', type: 'Filter', x: 0, y: 0, config, sockets: [] };
    render(<ThemeProvider><FilterConfiguration config={config} onChange={onChange} toolId="f1" tools={[tool]} wires={[]} workflowMeta={meta} /></ThemeProvider>);
    openAssist();
    ask('adults');
    await screen.findByRole('region', { name: 'Proposed expression' });
    expect(generateExpression.mock.calls[0]![4]).toBe('pl.col("Age") > 1');
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0]![0] as ToolConfig).expression).toBe('pl.col("Age") > 18');
  });

  it('applies to a Formula operation as a single config change', async () => {
    useAIStore.setState({ enabled: true });
    generateExpression.mockResolvedValue({ proposal: { expression: 'pl.col("Fare") * 2', explanation: 'Doubles.' } });
    const onChange = vi.fn();
    const config: ToolConfig = {
      operations: [{ id: 'op-1', operationId: '', sourceColumn: '', params: {}, columnName: 'fare2', columnNameEdited: true, mode: 'advanced', expression: 'pl.col("Fare")' }],
      _emit: {},
    };
    const tool: Tool = { id: 'fm', type: 'Formula', x: 0, y: 0, config, sockets: [] };
    render(<ThemeProvider><FormulaConfiguration config={config} onChange={onChange} toolId="fm" tools={[tool]} wires={[]} workflowMeta={meta} /></ThemeProvider>);
    openAssist();
    ask('double the fare');
    await screen.findByRole('region', { name: 'Proposed expression' });
    expect(generateExpression.mock.calls[0]![4]).toBe('pl.col("Fare")');
    fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const ops = (onChange.mock.calls[0]![0] as ToolConfig).operations as Array<{ expression: string }>;
    expect(ops[0]!.expression).toBe('pl.col("Fare") * 2');
  });

  it.each([MODES[0]!, MODES[1]!])('has no Ask AI button with Built-in AI off (%o)', (mode) => {
    useAIStore.setState(mode);
    const config: ToolConfig = { expression: '', mode: 'Custom', _emit: {} };
    const tool: Tool = { id: 'f1', type: 'Filter', x: 0, y: 0, config, sockets: [] };
    render(<ThemeProvider><FilterConfiguration config={config} onChange={vi.fn()} toolId="f1" tools={[tool]} wires={[]} workflowMeta={meta} /></ThemeProvider>);
    expect(screen.queryByRole('button', { name: 'Ask AI' })).toBeNull();
  });
});

describe('chat panel: pinned tools and export', () => {
  const tools: Tool[] = [
    { id: 'in1', type: 'Input', x: 0, y: 0, config: {}, sockets: [{ id: 'output', direction: 'output' }] },
    { id: 'f1', type: 'Filter', x: 0, y: 0, config: { expression: 'a' }, comment: 'Adults', sockets: [] } as Tool,
  ];

  beforeEach(() => {
    usePinStore.setState({ pinsByTab: {} });
    useTabStore.setState({ tabs: [], activeTabId: null, tabData: {} });
    useWorkflowStore.getState().loadWorkflow(tools, [], { name: 'W', description: '', author: 't', workflowId: 'w-panel', created: '2026-12-01T00:00:00.000Z' });
    useWorkflowStore.setState({ selectedTool: null });
    useAIStore.getState().restoreSession(undefined);
  });

  it.each([MODES[0]!, MODES[1]!])('shows no pin or export controls with Built-in AI off (%o)', (mode) => {
    useAIStore.setState(mode);
    render(<AIChatPanel onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Pin tools to the conversation' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export conversation as Markdown' })).toBeNull();
  });

  it.each([MODES[2]!, MODES[3]!])('pins from the menu, shows chips and unpins (%o)', (mode) => {
    useAIStore.setState(mode);
    useWorkflowStore.setState({ selectedTool: tools[1]! });
    render(<AIChatPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pin tools to the conversation' }));
    const menu = screen.getByRole('menu', { name: 'Tools to pin' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Pin the selected tool: Filter \(Adults\)/ }));
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /Input \[in1\]/ }));
    expect(getPinnedToolIds()).toEqual(['f1', 'in1']);
    expect(within(menu).getByRole('menuitemcheckbox', { name: /Input \[in1\]/ }).getAttribute('aria-checked')).toBe('true');

    const chips = screen.getByRole('list', { name: 'Pinned tools' });
    expect(within(chips).getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(within(chips).getByRole('button', { name: 'Unpin Input [in1]' }));
    expect(getPinnedToolIds()).toEqual(['f1']);
  });

  it('drops the chip when the pinned tool is deleted', () => {
    useAIStore.setState({ enabled: true });
    render(<AIChatPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pin tools to the conversation' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Filter \(Adults\)/ }));
    expect(screen.getByRole('list', { name: 'Pinned tools' })).toBeTruthy();
    act(() => useWorkflowStore.getState().removeTool('f1'));
    expect(screen.queryByRole('list', { name: 'Pinned tools' })).toBeNull();
    expect(getPinnedToolIds()).toEqual([]);
  });

  it('exports the conversation as a Markdown file', async () => {
    useAIStore.setState({ enabled: true, externalAgentAccess: true });
    const blobs: Blob[] = [];
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blobs.push(b as Blob);
      return 'blob:x';
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<AIChatPanel onClose={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Export conversation as Markdown' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    act(() => useAIStore.getState().addMessage({ id: 'u', role: 'user', content: 'Build a join', timestamp: Date.now() }));
    fireEvent.click(button);
    expect(click).toHaveBeenCalledOnce();
    await waitFor(() => expect(blobs).toHaveLength(1));
    expect(await blobs[0]!.text()).toContain('Build a join');
    create.mockRestore();
    revoke.mockRestore();
    click.mockRestore();
  });
});
