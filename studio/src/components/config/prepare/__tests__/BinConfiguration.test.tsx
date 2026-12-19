import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { BinConfiguration } from '../BinConfiguration';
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
  { name: 'price', dtype: 'Float64', nullable: true },
  { name: 'day', dtype: 'Date', nullable: true },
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
    config: { ...TOOL_DEFAULT_CONFIGS.Bin, ...config } as ToolConfig,
    onChange,
    toolId: 'bin1',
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
  const view = render(<BinConfiguration {...props} />);
  return { ...view, onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.calls[onChange.mock.calls.length - 1]![0] as ToolConfig;

const alertText = () => screen.queryByRole('alert')?.textContent ?? '';

describe('BinConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInput();
  });

  it('renders the info section and the default settings without problems', () => {
    renderPanel();
    expect(screen.getByText('Bin Tool')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Equal width/ })).toBeChecked();
    expect(screen.getByRole('spinbutton', { name: 'Number of bins' })).toHaveValue(4);
    expect(screen.getByRole('combobox', { name: 'New column holds' })).toHaveValue('number');
    expect(screen.getByRole('textbox', { name: 'New column name' })).toHaveValue('Bin');
    expect(screen.getByRole('checkbox', { name: 'Include the left edge' })).not.toBeChecked();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks for an input when nothing is connected, but still shows the method', () => {
    mockInput([], false);
    renderPanel();
    expect(screen.getByText("Connect a tool to this tool's input.")).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Column to bin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Add group column' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Method' })).toBeInTheDocument();
  });

  it('shows a loading message while columns load', () => {
    mockInput([], true, true);
    renderPanel();
    expect(screen.getByText('Loading columns...')).toBeInTheDocument();
  });

  describe('column', () => {
    it('offers only number columns', () => {
      renderPanel();
      const select = screen.getByRole('combobox', { name: 'Column to bin' });
      const options = within(select).getAllByRole('option').map((o) => o.getAttribute('value'));
      expect(options).toEqual(['', 'sales', 'price']);
    });

    it('chooses a column and marks it for saving', () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('combobox', { name: 'Column to bin' }), {
        target: { value: 'price' },
      });
      const config = lastConfig(onChange);
      expect(config.column).toBe('price');
      expect(config._emit).toMatchObject({ column: true });
    });

    it('flags a column that is not a number', () => {
      renderPanel({ column: 'store' });
      expect(alertText()).toContain('store holds String, not numbers. Choose a number column.');
      expect(screen.getByRole('combobox', { name: 'Column to bin' })).toHaveValue('store');
    });

    it('flags a column that is not in the input', () => {
      renderPanel({ column: 'profit' });
      expect(alertText()).toContain('Column "profit" is not in the input.');
    });

    it('does not flag missing columns before the input columns are known', () => {
      mockInput([], false);
      renderPanel({ column: 'profit', groupBy: ['region'] });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('method and count', () => {
    it('switches to quantile and names tiles', () => {
      const { onChange } = renderPanel();
      fireEvent.click(screen.getByRole('radio', { name: /Quantile/ }));
      const config = lastConfig(onChange);
      expect(config.method).toBe('quantile');
      expect(config._emit).toMatchObject({ method: true });
    });

    it('shows the count as tiles for quantile', () => {
      renderPanel({ method: 'quantile', count: 10 });
      expect(screen.getByRole('spinbutton', { name: 'Number of tiles' })).toHaveValue(10);
    });

    it('changes the count and keeps an emptied box empty', () => {
      const { onChange } = renderPanel();
      const box = screen.getByRole('spinbutton', { name: 'Number of bins' });
      fireEvent.change(box, { target: { value: '7' } });
      expect(lastConfig(onChange).count).toBe(7);
      expect(lastConfig(onChange)._emit).toMatchObject({ count: true });
      fireEvent.change(box, { target: { value: '' } });
      expect(lastConfig(onChange).count).toBeNull();
    });

    it.each([0, 1001, 2.5, null])('flags count = %s', (count) => {
      renderPanel({ count });
      expect(alertText()).toContain('Number of bins must be a whole number from 1 to 1000.');
    });
  });

  describe('break points', () => {
    it('hides the count and groups and shows the break points box', () => {
      renderPanel({ method: 'breaks', breaks: [0, 10] });
      expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: 'Add group column' })).not.toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Break points' })).toHaveValue('0, 10');
      expect(screen.getByText('3 bins: up to 0 is bin 1, above 10 is bin 3.')).toBeInTheDocument();
    });

    it('saves typed break points as numbers', () => {
      const { onChange } = renderPanel({ method: 'breaks' });
      fireEvent.change(screen.getByRole('textbox', { name: 'Break points' }), {
        target: { value: '-1.5, 0; 10 100' },
      });
      const config = lastConfig(onChange);
      expect(config.breaks).toEqual([-1.5, 0, 10, 100]);
      expect(config._emit).toMatchObject({ breaks: true });
    });

    it('keeps the last good break points while a piece is not a number', () => {
      const { onChange } = renderPanel({ method: 'breaks', breaks: [1] });
      fireEvent.change(screen.getByRole('textbox', { name: 'Break points' }), {
        target: { value: '1, ten' },
      });
      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: 'Break points' })).toHaveValue('1, ten');
      expect(alertText()).toContain('"ten" is not a number. Separate break points with commas.');
    });

    it('asks for break points', () => {
      renderPanel({ method: 'breaks', breaks: [] });
      expect(alertText()).toContain('Enter at least one break point.');
    });

    it('flags break points that do not go up', () => {
      renderPanel({ method: 'breaks', breaks: [5, 1] });
      expect(alertText()).toContain('Break points must go up from left to right, with no repeats.');
    });
  });

  describe('group by', () => {
    it('adds a group column and marks it for saving', () => {
      const { onChange } = renderPanel({ column: 'sales' });
      fireEvent.change(screen.getByRole('combobox', { name: 'Add group column' }), {
        target: { value: 'store' },
      });
      const config = lastConfig(onChange);
      expect(config.groupBy).toEqual(['store']);
      expect(config._emit).toMatchObject({ groupBy: true });
    });

    it('does not offer the binned column or a chosen group', () => {
      renderPanel({ column: 'sales', groupBy: ['store'] });
      const select = screen.getByRole('combobox', { name: 'Add group column' });
      const options = within(select).getAllByRole('option').map((o) => o.textContent);
      expect(options).not.toContain('sales');
      expect(options).not.toContain('store');
      expect(options).toContain('day');
    });

    it('removes a group column', () => {
      const { onChange } = renderPanel({ column: 'sales', groupBy: ['store'] });
      fireEvent.click(screen.getByRole('button', { name: 'Remove group store' }));
      expect(lastConfig(onChange).groupBy).toEqual([]);
    });

    it('flags the binned column used as a group and a missing group column', () => {
      renderPanel({ column: 'sales', groupBy: ['sales', 'region'] });
      expect(alertText()).toContain('sales is both the column to bin and a group column.');
      expect(alertText()).toContain('Column "region" is not in the input.');
    });
  });

  describe('edges and output', () => {
    it('turns on the left edge and explains it', () => {
      const { onChange } = renderPanel();
      expect(screen.getByText(/Bins are \(a, b\]/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Include the left edge' }));
      const config = lastConfig(onChange);
      expect(config.leftClosed).toBe(true);
      expect(config._emit).toMatchObject({ leftClosed: true });
    });

    it('shows the left edge as on', () => {
      renderPanel({ leftClosed: true });
      expect(screen.getByRole('checkbox', { name: 'Include the left edge' })).toBeChecked();
      expect(screen.getByText(/Bins are \[a, b\)/)).toBeInTheDocument();
    });

    it('switches to labels', () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('combobox', { name: 'New column holds' }), {
        target: { value: 'label' },
      });
      expect(lastConfig(onChange).output).toBe('label');
      expect(lastConfig(onChange)._emit).toMatchObject({ output: true });
    });

    it('renames the new column', () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('textbox', { name: 'New column name' }), {
        target: { value: 'Band' },
      });
      expect(lastConfig(onChange).outputColumn).toBe('Band');
      expect(lastConfig(onChange)._emit).toMatchObject({ outputColumn: true });
    });

    it('flags a new column name the input already has, and an empty name', () => {
      renderPanel({ outputColumn: 'price' });
      expect(alertText()).toContain('The input already has a column named price. Choose another name.');
    });

    it('flags an empty new column name', () => {
      renderPanel({ outputColumn: ' ' });
      expect(alertText()).toContain('Enter a name for the new column.');
    });
  });
});
