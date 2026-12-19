import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { TopNConfiguration } from '../TopNConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { useToolConfiguration } from '@hooks/useToolConfiguration';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';

vi.mock('@hooks/useToolConfiguration', () => ({
  useToolConfiguration: vi.fn(),
}));

const COLUMNS: ColumnSchema[] = [
  { name: 'store', dtype: 'String', nullable: true },
  { name: 'sales', dtype: 'Int64', nullable: true },
  { name: 'tags', dtype: 'List', nullable: true },
] as ColumnSchema[];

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
    config: { ...TOOL_DEFAULT_CONFIGS.TopN, ...config } as ToolConfig,
    onChange,
    toolId: 'top1',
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
  const view = render(<TopNConfiguration {...props} />);
  return { ...view, onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.calls[onChange.mock.calls.length - 1]![0] as ToolConfig;

const alertText = () => screen.queryByRole('alert')?.textContent ?? '';

describe('TopNConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInput();
  });

  it('renders the info section and the default settings', () => {
    renderPanel();
    expect(screen.getByText('Top N Tool')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Rows to keep' })).toHaveValue(5);
    expect(screen.getByRole('radio', { name: /Exactly N rows/ })).toBeChecked();
    expect(screen.getByText('Choose the column that decides which rows are top.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('lists the saved order and group columns while the input cannot be read', () => {
    vi.mocked(useToolConfiguration).mockReturnValue({
      columns: [],
      loading: false,
      error: 'File not found: /data/sales.csv',
      errorToolId: null,
      hasInput: true,
      connectionKey: 'in-output',
      updateField: vi.fn(),
      updateFields: vi.fn(),
      refreshMetadata: vi.fn(),
    });
    const { onChange } = renderPanel({
      order_by: [{ column: 'sales', descending: true }],
      group_by: ['region'],
    });
    const saved = screen.getByText('Saved settings').parentElement!;
    expect(saved).toHaveTextContent('Top by:sales (descending)');
    expect(saved).toHaveTextContent('Group by:region');
    expect(screen.queryByRole('combobox', { name: 'Add order column' })).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('asks for an input when nothing is connected, but still shows N and ties', () => {
    mockInput([], false);
    renderPanel();
    expect(screen.getByText("Connect a tool to this input.")).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Add order column' })).not.toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Rows to keep' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Ties at the last place' })).toBeInTheDocument();
  });

  it('shows a loading message while columns load', () => {
    mockInput([], true, true);
    renderPanel();
    expect(screen.getByText('Loading columns...')).toBeInTheDocument();
  });

  describe('rows to keep', () => {
    it('changes N and marks it for saving', () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Rows to keep' }), {
        target: { value: '3' },
      });
      const config = lastConfig(onChange);
      expect(config.n).toBe(3);
      expect(config._emit).toMatchObject({ n: true });
    });

    it('keeps an emptied box empty and flags it', () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Rows to keep' }), {
        target: { value: '' },
      });
      expect(lastConfig(onChange).n).toBeNull();
    });

    it.each([0, -2, 1.5, null])('flags N = %s', (n) => {
      renderPanel({ n });
      expect(alertText()).toContain('Rows to keep (N) must be a whole number of 1 or more.');
    });
  });

  describe('order by', () => {
    it('adds an order column with the highest values first', () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('combobox', { name: 'Add order column' }), {
        target: { value: 'sales' },
      });
      const config = lastConfig(onChange);
      expect(config.order_by).toEqual([{ column: 'sales', descending: true }]);
      expect(config._emit).toMatchObject({ order_by: true });
    });

    it('switches an order column to lowest first', () => {
      const { onChange } = renderPanel({ order_by: [{ column: 'sales', descending: true }] });
      const direction = screen.getByRole('combobox', { name: 'Direction for sales' });
      expect(direction).toHaveValue('desc');
      fireEvent.change(direction, { target: { value: 'asc' } });
      expect(lastConfig(onChange).order_by).toEqual([{ column: 'sales', descending: false }]);
      expect(screen.getByText(/Empty \(null\) values are never top/)).toBeInTheDocument();
    });

    it('removes an order column', () => {
      const { onChange } = renderPanel({ order_by: [{ column: 'sales', descending: true }] });
      fireEvent.click(screen.getByRole('button', { name: 'Remove order sales' }));
      expect(lastConfig(onChange).order_by).toEqual([]);
    });

    it('flags a list column', () => {
      renderPanel({ order_by: [{ column: 'tags', descending: true }] });
      expect(alertText()).toContain('Cannot order by tags, which is List.');
    });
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

    it('does not offer a column already used as a group or an order column', () => {
      renderPanel({ group_by: ['store'], order_by: [{ column: 'sales', descending: true }] });
      for (const name of ['Add group column', 'Add order column']) {
        const select = screen.getByRole('combobox', { name });
        const options = within(select).getAllByRole('option').map((o) => o.textContent);
        expect(options).not.toContain('store');
        expect(options).not.toContain('sales');
        expect(options).toContain('tags');
      }
    });

    it('flags a column in both lists', () => {
      renderPanel({ group_by: ['sales'], order_by: [{ column: 'sales', descending: true }] });
      expect(alertText()).toContain('sales is both a group column and an order column.');
    });
  });

  describe('ties', () => {
    it('switches to keeping tied rows and marks it for saving', () => {
      const { onChange } = renderPanel();
      fireEvent.click(screen.getByRole('radio', { name: /Keep every row tied with the last one/ }));
      const config = lastConfig(onChange);
      expect(config.ties).toBe('include');
      expect(config._emit).toMatchObject({ ties: true });
    });

    it('shows the saved choice', () => {
      renderPanel({ ties: 'include' });
      expect(screen.getByRole('radio', { name: /Keep every row tied/ })).toBeChecked();
      expect(screen.getByRole('radio', { name: /Exactly N rows/ })).not.toBeChecked();
    });
  });

  it('flags columns that are not in the input', () => {
    renderPanel({ group_by: ['region'], order_by: [{ column: 'profit', descending: true }] });
    expect(alertText()).toContain('Column "profit" is not in the input.');
    expect(alertText()).toContain('Column "region" is not in the input.');
  });

  it('does not flag missing columns before the input columns are known', () => {
    mockInput([], false);
    renderPanel({ order_by: [{ column: 'profit', descending: true }] });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
