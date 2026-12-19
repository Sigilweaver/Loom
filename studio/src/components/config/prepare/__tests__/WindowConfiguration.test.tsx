import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WindowConfiguration, windowOutputName } from '../WindowConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { useToolConfiguration } from '@hooks/useToolConfiguration';

vi.mock('@hooks/useToolConfiguration', () => ({
  useToolConfiguration: vi.fn(),
}));

const COLUMNS: ColumnSchema[] = [
  { name: 'store', dtype: 'String', nullable: true },
  { name: 'day', dtype: 'Date', nullable: true },
  { name: 'sales', dtype: 'Int64', nullable: true },
] as ColumnSchema[];

const DEFAULT_CONFIG: ToolConfig = {
  group_by: [],
  order_by: [],
  operations: [],
};

function mockInput(columns: ColumnSchema[] = COLUMNS, hasInput = true, loading = false) {
  vi.mocked(useToolConfiguration).mockReturnValue({
    columns,
    loading,
    error: null,
    errorToolId: null,
    hasInput,
    connectionKey: hasInput ? 'in-output' : '',
    updateField: vi.fn(),
    updateFields: vi.fn(),
    refreshMetadata: vi.fn(),
  });
}

function renderPanel(config: Partial<ToolConfig> = {}, onChange = vi.fn()) {
  const props = {
    config: { ...DEFAULT_CONFIG, ...config } as ToolConfig,
    onChange,
    toolId: 'win1',
    tools: [] as Tool[],
    wires: [] as Wire[],
    workflowMeta: {
      workflowId: 'wf',
      name: 'Test',
      description: '',
      author: '',
      created: new Date().toISOString(),
    } as WorkflowMeta,
  };
  const view = render(<WindowConfiguration {...props} />);
  return { ...view, onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.calls[onChange.mock.calls.length - 1]![0] as ToolConfig;

const runningSum = { function: 'running_sum', column: 'sales', output_name: 'sales_running_total' };

describe('WindowConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInput();
  });

  it('renders the info section', () => {
    renderPanel();
    expect(screen.getByText('Window Tool')).toBeInTheDocument();
  });

  it('asks for an input when nothing is connected', () => {
    mockInput([], false);
    renderPanel();
    expect(screen.getByText("Connect a tool to this tool's input.")).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Add group column' })).not.toBeInTheDocument();
  });

  it('shows a loading message while columns load', () => {
    mockInput([], true, true);
    renderPanel();
    expect(screen.getByText('Loading columns...')).toBeInTheDocument();
  });

  describe('group by', () => {
    it('adds a group column and marks it for saving', () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('combobox', { name: 'Add group column' }), {
        target: { value: 'store' },
      });
      const config = lastConfig(onChange);
      expect(config.group_by).toEqual(['store']);
      expect(config._emit).toMatchObject({ group_by: true });
    });

    it('removes a group column', () => {
      const { onChange } = renderPanel({ group_by: ['store'] });
      fireEvent.click(screen.getByRole('button', { name: 'Remove group store' }));
      expect(lastConfig(onChange).group_by).toEqual([]);
    });

    it('does not offer a column that is already a group', () => {
      renderPanel({ group_by: ['store'] });
      const select = screen.getByRole('combobox', { name: 'Add group column' });
      expect(select).not.toHaveTextContent('store');
    });
  });

  describe('order by', () => {
    it('says the input order is used when no order is chosen', () => {
      renderPanel();
      expect(screen.getByText(/rows are taken in their input order/)).toBeInTheDocument();
    });

    it('adds an ascending order column', () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('combobox', { name: 'Add order column' }), {
        target: { value: 'day' },
      });
      const config = lastConfig(onChange);
      expect(config.order_by).toEqual([{ column: 'day', descending: false }]);
      expect(config._emit).toMatchObject({ order_by: true });
    });

    it('switches an order column to descending', () => {
      const { onChange } = renderPanel({ order_by: [{ column: 'day', descending: false }] });
      fireEvent.change(screen.getByRole('combobox', { name: 'Direction for day' }), {
        target: { value: 'desc' },
      });
      expect(lastConfig(onChange).order_by).toEqual([{ column: 'day', descending: true }]);
      expect(screen.getByText('Empty (null) values come last.')).toBeInTheDocument();
    });

    it('removes an order column', () => {
      const { onChange } = renderPanel({ order_by: [{ column: 'day', descending: false }] });
      fireEvent.click(screen.getByRole('button', { name: 'Remove order day' }));
      expect(lastConfig(onChange).order_by).toEqual([]);
    });
  });

  describe('calculations', () => {
    it('adds a calculation and marks operations for saving', () => {
      const { onChange } = renderPanel();
      fireEvent.click(screen.getByRole('button', { name: /Add calculation/ }));
      const config = lastConfig(onChange);
      expect(config.operations).toEqual([{ function: 'running_sum', column: '', output_name: '' }]);
      expect(config._emit).toMatchObject({ operations: true });
    });

    it('suggests a name when the column is chosen', () => {
      const { onChange } = renderPanel({
        operations: [{ function: 'running_sum', column: '', output_name: '' }],
      });
      fireEvent.change(screen.getByRole('combobox', { name: 'Column 1' }), {
        target: { value: 'sales' },
      });
      expect(lastConfig(onChange).operations).toEqual([runningSum]);
    });

    it('keeps a name the user typed when the column changes', () => {
      const { onChange } = renderPanel({
        operations: [{ ...runningSum, output_name: 'total' }],
      });
      fireEvent.change(screen.getByRole('combobox', { name: 'Column 1' }), {
        target: { value: 'store' },
      });
      expect(lastConfig(onChange).operations).toEqual([
        { function: 'running_sum', column: 'store', output_name: 'total' },
      ]);
    });

    it('keeps only the keys the new function reads', () => {
      const { onChange } = renderPanel({ operations: [runningSum] });
      fireEvent.change(screen.getByRole('combobox', { name: 'Function 1' }), {
        target: { value: 'lag' },
      });
      expect(lastConfig(onChange).operations).toEqual([
        { function: 'lag', column: 'sales', output_name: 'sales_previous', offset: 1 },
      ]);
    });

    it('drops the column for row number', () => {
      const { onChange } = renderPanel({ operations: [runningSum] });
      fireEvent.change(screen.getByRole('combobox', { name: 'Function 1' }), {
        target: { value: 'row_number' },
      });
      expect(lastConfig(onChange).operations).toEqual([
        { function: 'row_number', output_name: 'row_number' },
      ]);
    });

    it('sets the lag offset', () => {
      const { onChange } = renderPanel({
        operations: [{ function: 'lag', column: 'sales', output_name: 'p', offset: 1 }],
      });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Offset 1' }), {
        target: { value: '3' },
      });
      expect(lastConfig(onChange).operations).toEqual([
        { function: 'lag', column: 'sales', output_name: 'p', offset: 3 },
      ]);
    });

    it('sets the rank method and direction', () => {
      const rank = { function: 'rank', column: 'sales', output_name: 'r', method: 'min', descending: false };
      const { onChange } = renderPanel({ operations: [rank] });
      fireEvent.change(screen.getByRole('combobox', { name: 'Rank ties 1' }), {
        target: { value: 'dense' },
      });
      expect(lastConfig(onChange).operations).toEqual([{ ...rank, method: 'dense' }]);
      fireEvent.click(screen.getByRole('checkbox', { name: 'Largest value is rank 1' }));
      expect(lastConfig(onChange).operations).toEqual([{ ...rank, descending: true }]);
    });

    it('sets the moving window and clears the minimum back to the default', () => {
      const moving = {
        function: 'moving_average',
        column: 'sales',
        output_name: 'm',
        window_size: 3,
        min_periods: 2,
      };
      const { onChange } = renderPanel({ operations: [moving] });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Window size 1' }), {
        target: { value: '7' },
      });
      expect(lastConfig(onChange).operations).toEqual([{ ...moving, window_size: 7 }]);
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum values 1' }), {
        target: { value: '' },
      });
      expect(lastConfig(onChange).operations).toEqual([{ ...moving, min_periods: null }]);
    });

    it('renames and removes a calculation', () => {
      const { onChange } = renderPanel({ operations: [runningSum] });
      fireEvent.change(screen.getByRole('textbox', { name: 'New column name 1' }), {
        target: { value: 'total' },
      });
      expect(lastConfig(onChange).operations).toEqual([{ ...runningSum, output_name: 'total' }]);
      fireEvent.click(screen.getByRole('button', { name: 'Remove calculation 1' }));
      expect(lastConfig(onChange).operations).toEqual([]);
    });
  });

  describe('problems', () => {
    it('has none for a valid config', () => {
      renderPanel({ group_by: ['store'], operations: [runningSum] });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('names a new column that already exists', () => {
      renderPanel({ operations: [{ ...runningSum, output_name: 'sales' }] });
      expect(screen.getByRole('alert')).toHaveTextContent('already has a column named sales');
    });

    it('names a duplicate new column', () => {
      renderPanel({
        operations: [
          { ...runningSum, output_name: 'x' },
          { function: 'row_number', output_name: 'x' },
        ],
      });
      expect(screen.getByRole('alert')).toHaveTextContent('x is used more than once');
    });

    it('needs a number column for totals and averages', () => {
      renderPanel({ operations: [{ ...runningSum, column: 'store' }] });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Running total needs a number column, but store is String.'
      );
    });

    it('names a column that is not in the input', () => {
      renderPanel({ group_by: ['gone'], operations: [runningSum] });
      expect(screen.getByRole('alert')).toHaveTextContent('Column "gone" is not in the input.');
    });
  });

  it('suggests output names', () => {
    expect(windowOutputName('moving_average', 'price')).toBe('price_moving_avg');
    expect(windowOutputName('row_number', 'price')).toBe('row_number');
    expect(windowOutputName('lag', '')).toBe('previous');
  });
});
