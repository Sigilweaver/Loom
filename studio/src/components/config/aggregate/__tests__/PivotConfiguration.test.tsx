import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { PivotConfiguration } from '../PivotConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema, ProfileResponse } from '@api/backend';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';
import * as hooks from '@api/hooks';
import { profileColumns } from '@api/execution';

vi.mock('@api/hooks', () => ({
  useMetadata: vi.fn(),
}));

vi.mock('@api/execution', () => ({
  profileColumns: vi.fn(),
}));

vi.mock('@api/connectionResolver', () => ({
  resolveWorkflowConnections: vi.fn(async (workflow: unknown) => workflow),
}));

const COLUMNS = [
  { name: 'region', dtype: 'String' },
  { name: 'month', dtype: 'String' },
  { name: 'sales', dtype: 'Int64' },
] as ColumnSchema[];

const WIRED: Wire[] = [
  { from: { tool: 'in1', socket: 'output' }, to: { tool: 'p1', socket: 'input' } },
];

const PIVOT_TOOL: Tool = {
  id: 'p1',
  type: 'Pivot',
  x: 0,
  y: 0,
  config: {},
  sockets: [],
};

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

function profile(counts: Record<string, number>, sampled = false): ProfileResponse {
  return {
    columns: Object.fromEntries(
      Object.entries(counts).map(([name, unique_count]) => [name, { unique_count }])
    ),
    row_count: 5000,
    sampled,
  } as unknown as ProfileResponse;
}

function renderPanel(
  config: Partial<ToolConfig> = {},
  { wires = WIRED, tools = [PIVOT_TOOL] }: { wires?: Wire[]; tools?: Tool[] } = {}
) {
  const onChange = vi.fn();
  render(
    <PivotConfiguration
      config={{ ...TOOL_DEFAULT_CONFIGS.Pivot, ...config } as ToolConfig}
      onChange={onChange}
      toolId="p1"
      tools={tools}
      wires={wires}
      workflowMeta={meta}
    />
  );
  return { onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.lastCall![0] as ToolConfig;

/** The panel's three selects, in order: pivot column, values column, aggregate */
function selects() {
  const [on, values, aggregate] = screen.getAllByRole('combobox') as HTMLSelectElement[];
  return { on: on!, values: values!, aggregate: aggregate! };
}

const optionTexts = (select: HTMLElement) =>
  within(select)
    .getAllByRole('option')
    .map((o) => o.textContent);

describe('PivotConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockColumns();
    vi.mocked(profileColumns).mockResolvedValue(profile({}));
  });

  it('asks for an input when nothing is connected', () => {
    renderPanel({}, { wires: [] });
    expect(screen.getByText('Pivot Tool')).toBeInTheDocument();
    expect(screen.getByText('Connect an input to configure pivot settings.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(profileColumns).not.toHaveBeenCalled();
  });

  it('shows loading and empty-schema messages', () => {
    mockColumns([], true);
    const { unmount } = render(
      <PivotConfiguration
        config={TOOL_DEFAULT_CONFIGS.Pivot as ToolConfig}
        onChange={vi.fn()}
        toolId="p1"
        tools={[PIVOT_TOOL]}
        wires={WIRED}
        workflowMeta={meta}
      />
    );
    expect(screen.getByText('Loading columns...')).toBeInTheDocument();
    unmount();

    mockColumns([]);
    renderPanel();
    expect(screen.getByText('No columns available from input.')).toBeInTheDocument();
  });

  it('renders the default config with a prompt to pick both columns', async () => {
    renderPanel();
    const { on, values, aggregate } = selects();
    expect(on).toHaveValue('');
    expect(values).toHaveValue('');
    expect(aggregate).toHaveValue('first');
    expect(screen.getByText('Select both a pivot column and a values column.')).toBeInTheDocument();
    expect(
      screen.getByText('No columns selected (will use all non-pivot/value columns)')
    ).toBeInTheDocument();
    expect(screen.queryByText('Result Preview')).not.toBeInTheDocument();
    await waitFor(() => expect(profileColumns).toHaveBeenCalled());
  });

  it('lists the upstream columns in the pickers, leaving out the other picker\'s column', () => {
    renderPanel({ values: 'sales' });
    const { on, values } = selects();
    expect(optionTexts(on)).toEqual(['Select column...', 'region - String', 'month - String']);
    expect(optionTexts(values)).toEqual([
      'Select column...',
      'region (String)',
      'month (String)',
      'sales (Int64)',
    ]);
    expect(screen.getByText('Select a pivot column.')).toBeInTheDocument();
  });

  it('sets the pivot column, takes it out of the group-by list and marks the change', () => {
    const { onChange } = renderPanel({ index: ['region', 'month'] });
    fireEvent.change(selects().on, { target: { value: 'month' } });
    const next = lastConfig(onChange);
    expect(next.on).toBe('month');
    expect(next.index).toEqual(['region']);
    expect(next._emit).toMatchObject({ on: true, index: true, values: true });
  });

  it('sets the values column and takes it out of the group-by list', () => {
    const { onChange } = renderPanel({ on: 'month', index: ['region', 'sales'] });
    fireEvent.change(selects().values, { target: { value: 'sales' } });
    const next = lastConfig(onChange);
    expect(next.values).toBe('sales');
    expect(next.index).toEqual(['region']);
    expect(next._emit).toMatchObject({ values: true, index: true });
  });

  it('adds a group-by column and marks it', () => {
    const { onChange } = renderPanel({ on: 'month', values: 'sales' });
    fireEvent.click(screen.getByRole('checkbox', { name: /^region/ }));
    expect(lastConfig(onChange).index).toEqual(['region']);
    expect(lastConfig(onChange)._emit).toMatchObject({ index: true });
  });

  it('removes a group-by column that is already checked', () => {
    const { onChange } = renderPanel({ on: 'month', values: 'sales', index: ['region'] });
    expect(screen.getByText('1 column selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /^region/ }));
    expect(lastConfig(onChange).index).toEqual([]);
  });

  it('disables the pivot and values columns in the group-by list and says why', () => {
    renderPanel({ on: 'month', values: 'sales' });
    expect(screen.getByRole('checkbox', { name: /month.*\(pivot column\)/ })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /sales.*\(values column\)/ })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /^region/ })).toBeEnabled();
  });

  it('offers numeric aggregates only for a numeric values column', () => {
    renderPanel({ on: 'month', values: 'sales' });
    expect(optionTexts(selects().aggregate)).toEqual([
      'First', 'Last', 'Sum', 'Mean', 'Median', 'Min', 'Max', 'Count',
    ]);
  });

  it('hides numeric aggregates for a text values column', () => {
    renderPanel({ on: 'month', values: 'region' });
    expect(optionTexts(selects().aggregate)).toEqual(['First', 'Last', 'Min', 'Max', 'Count']);
  });

  it('falls back to First when the new values column cannot use the chosen aggregate', () => {
    const { onChange } = renderPanel({ on: 'month', values: 'sales', aggregateFunction: 'sum' });
    fireEvent.change(selects().values, { target: { value: 'region' } });
    const next = lastConfig(onChange);
    expect(next.values).toBe('region');
    // The menu can only show First now, so the saved setting must match it
    expect(next.aggregateFunction).toBe('first');
    expect(next._emit).toMatchObject({ aggregateFunction: true });
  });

  it('keeps an aggregate that the new values column can use', () => {
    const { onChange } = renderPanel({ on: 'month', values: 'sales', aggregateFunction: 'max' });
    fireEvent.change(selects().values, { target: { value: 'region' } });
    expect(lastConfig(onChange).aggregateFunction).toBe('max');
  });

  it('changes the aggregate function and marks it', () => {
    const { onChange } = renderPanel({ on: 'month', values: 'sales' });
    fireEvent.change(selects().aggregate, { target: { value: 'mean' } });
    expect(lastConfig(onChange).aggregateFunction).toBe('mean');
    expect(lastConfig(onChange)._emit).toMatchObject({ aggregateFunction: true });
  });

  it('describes the result once both columns are set', () => {
    renderPanel({ on: 'month', values: 'sales', index: ['region'], aggregateFunction: 'sum' });
    const preview = screen.getByText('Result Preview').parentElement!;
    expect(preview).toHaveTextContent(
      'New columns will be created for each unique value in month, filled with sum of sales. Grouped by region.'
    );
    expect(screen.queryByText(/Select both|Select a pivot|Select a values/)).not.toBeInTheDocument();
  });

  describe('pivot column cardinality', () => {
    it('warns about a column with many unique values', async () => {
      vi.mocked(profileColumns).mockResolvedValue(profile({ month: 250, region: 3 }));
      renderPanel({ on: 'month' });
      expect(await screen.findByText('Moderate cardinality')).toBeInTheDocument();
      expect(screen.getByText(/This will create 250 new columns/)).toBeInTheDocument();
    });

    it('flags a column with very many unique values', async () => {
      vi.mocked(profileColumns).mockResolvedValue(profile({ month: 5000 }));
      renderPanel({ on: 'month' });
      expect(await screen.findByText('High cardinality warning')).toBeInTheDocument();
    });

    it('lists low-cardinality columns first, with their counts', async () => {
      vi.mocked(profileColumns).mockResolvedValue(profile({ region: 4000, month: 12 }));
      renderPanel();
      await waitFor(() =>
        expect(optionTexts(selects().on)[1]).toMatch(/month - String \(12 unique\)$/)
      );
      expect(optionTexts(selects().on)[2]).toMatch(/region - String \(4,000 unique\)$/);
    });

    it('says when counts come from a sample', async () => {
      vi.mocked(profileColumns).mockResolvedValue(profile({ month: 150 }, true));
      renderPanel({ on: 'month' });
      expect(
        await screen.findByText(/Counts cover the first 5,000 rows only/)
      ).toBeInTheDocument();
      expect(screen.getByText(/This will create at least 150 new columns/)).toBeInTheDocument();
    });

    it('notes when the statistics could not be loaded', async () => {
      vi.mocked(profileColumns).mockRejectedValue(new Error('server down'));
      renderPanel();
      expect(await screen.findByText('Could not load statistics')).toBeInTheDocument();
    });
  });
});
