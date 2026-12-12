import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SummarizeConfiguration } from '../SummarizeConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';
import * as hooks from '@api/hooks';

vi.mock('@api/hooks', () => ({
  useMetadata: vi.fn(),
}));

const COLUMNS = [
  { name: 'region', dtype: 'String' },
  { name: 'sales', dtype: 'Int64' },
  { name: 'price', dtype: 'Float64' },
] as ColumnSchema[];

const WIRED: Wire[] = [
  { from: { tool: 'in1', socket: 'output' }, to: { tool: 's1', socket: 'input' } },
];

const meta: WorkflowMeta = {
  workflowId: 'wf',
  name: 'Test',
  description: '',
  author: '',
  created: new Date().toISOString(),
};

function mockColumns(columns: ColumnSchema[] = COLUMNS, loading = false) {
  vi.mocked(hooks.useMetadata).mockReturnValue({
    metadata: null,
    columns,
    loading,
    error: null,
    fetchMetadata: vi.fn(),
  } as unknown as ReturnType<typeof hooks.useMetadata>);
}

function renderPanel(config: Partial<ToolConfig> = {}, wires: Wire[] = WIRED) {
  const onChange = vi.fn();
  render(
    <SummarizeConfiguration
      config={{ ...TOOL_DEFAULT_CONFIGS.Summarize, ...config } as ToolConfig}
      onChange={onChange}
      toolId="s1"
      tools={[] as Tool[]}
      wires={wires}
      workflowMeta={meta}
    />
  );
  return { onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.lastCall![0] as ToolConfig;

/** The two lists: source columns on top, configured actions below */
function lists() {
  const [columns, actions] = screen.getAllByRole('listbox');
  return { columns: columns!, actions: actions! };
}

function columnRow(name: string) {
  return within(lists().columns)
    .getAllByRole('option')
    .find((o) => o.textContent?.startsWith(name))!;
}

/** Action rows (each row holds native <option>s too, so match the rows by index) */
function actionRows(): HTMLElement[] {
  return Array.from(lists().actions.querySelectorAll<HTMLElement>('[role="option"][data-index]'));
}

const ACTIONS = [
  { _id: 'a1', column: 'region', action: 'GroupBy', outputName: 'region' },
  { _id: 'a2', column: 'sales', action: 'Sum', outputName: 'Sum_sales' },
];

describe('SummarizeConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockColumns();
  });

  it('asks for an input when nothing is connected', () => {
    renderPanel({}, []);
    expect(screen.getByText('Connect an input to configure summarize')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('shows a loading message while the schema loads', () => {
    mockColumns([], true);
    renderPanel();
    expect(screen.getByText('Loading schema...')).toBeInTheDocument();
  });

  it('renders the default config: every upstream column and no actions', () => {
    renderPanel();
    const names = within(lists().columns)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(names).toEqual(['regionString', 'salesInt64', 'priceFloat64']);
    // The default's blank aggregation is not shown as an action
    expect(actionRows()).toHaveLength(0);
    expect(
      screen.getByText('No actions configured. Select columns above and click Add.')
    ).toBeInTheDocument();
    expect(screen.getByText('Select columns above, then add an action')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add/ })).toBeDisabled();
  });

  it('adds an aggregation for the selected column with a default output name', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(columnRow('sales'));
    expect(screen.getByText('1 column selected')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Add/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sum' }));

    const next = lastConfig(onChange);
    expect(next.actions).toEqual([
      expect.objectContaining({ column: 'sales', action: 'Sum', outputName: 'Sum_sales' }),
    ]);
    expect(next.aggregations).toEqual([
      expect.objectContaining({ column: 'sales', operation: 'Sum', outputName: 'Sum_sales' }),
    ]);
    expect(next.groupByColumns).toEqual([]);
    expect(next._emit).toMatchObject({ actions: true, groupByColumns: true, aggregations: true });
  });

  it('adds a group-by for each selected column', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(columnRow('region'));
    // Shift+Click selects the range
    fireEvent.click(columnRow('price'), { shiftKey: true });
    expect(screen.getByText('3 columns selected')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Add/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Group By' }));

    const next = lastConfig(onChange);
    expect(next.groupByColumns).toEqual([
      expect.objectContaining({ column: 'region' }),
      expect.objectContaining({ column: 'sales' }),
      expect.objectContaining({ column: 'price' }),
    ]);
    expect(next.aggregations).toEqual([]);
  });

  it('offers numeric actions only when every selected column is a number', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(columnRow('sales'));
    await user.click(screen.getByRole('button', { name: /Add/ }));
    const numeric = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    expect(numeric).toEqual(expect.arrayContaining(['Sum', 'Mean', 'Median', 'Std Dev', 'Variance']));
    expect(numeric).not.toContain('Concat');
  });

  it('offers Concat but no numeric actions for a text column', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(columnRow('region'));
    await user.click(screen.getByRole('button', { name: /Add/ }));
    const text = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    expect(text).toContain('Concat');
    expect(text).not.toContain('Sum');
    expect(text).toContain('Count Distinct');
  });

  it('shows saved actions with a count badge on their columns', () => {
    renderPanel({ actions: ACTIONS });
    const rows = actionRows();
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole('combobox')).toHaveValue('GroupBy');
    expect(within(rows[1]!).getByRole('combobox')).toHaveValue('Sum');
    expect(within(rows[1]!).getByRole('textbox')).toHaveValue('Sum_sales');
    expect(columnRow('sales').textContent).toBe('sales1Int64');
    expect(columnRow('price').textContent).toBe('priceFloat64');
  });

  it('reads the older groupByColumns and aggregations format', () => {
    renderPanel({
      groupByColumns: ['region'],
      aggregations: [{ column: 'sales', operation: 'Mean', outputName: '' }],
    });
    const rows = actionRows();
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole('combobox')).toHaveValue('GroupBy');
    expect(within(rows[1]!).getByRole('combobox')).toHaveValue('Mean');
    expect(within(rows[1]!).getByRole('textbox')).toHaveValue('Mean_sales');
  });

  it('changes an action and renames a default output name with it', () => {
    const { onChange } = renderPanel({ actions: ACTIONS });
    fireEvent.change(within(actionRows()[1]!).getByRole('combobox'), {
      target: { value: 'Max' },
    });
    expect(lastConfig(onChange).aggregations).toEqual([
      expect.objectContaining({ column: 'sales', operation: 'Max', outputName: 'Max_sales' }),
    ]);
  });

  it('keeps a custom output name when the action changes', () => {
    const { onChange } = renderPanel({
      actions: [{ _id: 'a2', column: 'sales', action: 'Sum', outputName: 'total' }],
    });
    fireEvent.change(within(actionRows()[0]!).getByRole('combobox'), {
      target: { value: 'Mean' },
    });
    expect(lastConfig(onChange).aggregations).toEqual([
      expect.objectContaining({ operation: 'Mean', outputName: 'total' }),
    ]);
  });

  it('edits an output name', () => {
    const { onChange } = renderPanel({ actions: ACTIONS });
    fireEvent.change(within(actionRows()[1]!).getByRole('textbox'), {
      target: { value: 'total_sales' },
    });
    expect(lastConfig(onChange).aggregations).toEqual([
      expect.objectContaining({ column: 'sales', operation: 'Sum', outputName: 'total_sales' }),
    ]);
  });

  it('limits each action row to the actions its column type allows', () => {
    renderPanel({ actions: ACTIONS });
    const textActions = within(within(actionRows()[0]!).getByRole('combobox'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(textActions).toContain('Concat');
    expect(textActions).not.toContain('Sum');
  });

  it('removes the selected actions', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel({ actions: ACTIONS });
    await user.click(actionRows()[0]!);
    await user.click(screen.getByRole('button', { name: 'Delete 1 selected items' }));
    const next = lastConfig(onChange);
    expect(next.actions).toEqual([expect.objectContaining({ _id: 'a2', column: 'sales' })]);
    expect(next.groupByColumns).toEqual([]);
  });
});
