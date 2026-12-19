import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SelectConfiguration } from '../SelectConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';
import * as hooks from '@api/hooks';
import { useWorkflowStore } from '@state/workflowStore';

vi.mock('@api/hooks', () => ({
  useMetadata: vi.fn(),
}));

const COLUMNS = [
  { name: 'region', dtype: 'String' },
  { name: 'sales', dtype: 'Int64' },
  { name: 'price', dtype: 'Float64' },
] as ColumnSchema[];

const WIRED: Wire[] = [
  { from: { tool: 'in1', socket: 'output' }, to: { tool: 'sel', socket: 'input' } },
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
    <SelectConfiguration
      config={{ ...TOOL_DEFAULT_CONFIGS.Select, ...config } as ToolConfig}
      onChange={onChange}
      toolId="sel"
      tools={[] as Tool[]}
      wires={wires}
      workflowMeta={meta}
    />
  );
  return { onChange };
}

type SavedColumn = { name: string; selected: boolean; rename?: string; targetType?: string; size?: number };

const savedColumns = (onChange: ReturnType<typeof vi.fn>) =>
  (onChange.mock.lastCall![0] as ToolConfig).columnConfigs as SavedColumn[];

const saved = (onChange: ReturnType<typeof vi.fn>, name: string) =>
  savedColumns(onChange).find((c) => c.name === name)!;

/** Column rows in display order (rows hold native <option>s too, so match by index) */
function rows(): HTMLElement[] {
  return Array.from(
    screen.getByRole('listbox').querySelectorAll<HTMLElement>('[role="option"][data-index]')
  );
}

const rowNames = () => rows().map((r) => r.querySelector(':scope .font-medium')?.textContent);

function row(name: string) {
  const r = rows().find((el) => el.querySelector(':scope .font-medium')?.textContent === name)!;
  return {
    el: r,
    checkbox: within(r).getByRole('checkbox'),
    rename: within(r).getByPlaceholderText(name),
    type: within(r).getByRole('combobox'),
    size: within(r).queryByPlaceholderText('Max'),
    reset: within(r).queryByTitle('Reset to original'),
  };
}

const headerCheckbox = () => screen.getByTitle(/Select All|Deselect All/);

describe('SelectConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockColumns();
  });

  it('asks for an input when nothing is connected', () => {
    renderPanel({}, []);
    expect(screen.getByText("Connect a tool to this input.")).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('shows a loading message while the schema loads', () => {
    mockColumns([], true);
    renderPanel();
    expect(screen.getByText('Loading columns...')).toBeInTheDocument();
  });

  it('keeps saved choices through an upstream error and shows them again when columns arrive', () => {
    useWorkflowStore.setState({
      tools: [{ id: 'in1', type: 'Input', x: 0, y: 0, config: {}, sockets: [] }],
      wires: WIRED,
      selectedTool: null,
    });
    vi.mocked(hooks.useMetadata).mockReturnValue({
      metadata: null,
      columns: [],
      loading: false,
      error: 'File not found: /data/sales.csv',
      errorToolId: 'in1',
      fetchMetadata: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useMetadata>);
    const config = {
      ...TOOL_DEFAULT_CONFIGS.Select,
      columnConfigs: [
        { name: 'sales', selected: true, rename: 'revenue' },
        { name: 'region', selected: false },
        { name: 'price', selected: true, targetType: 'Int64' },
      ],
    } as ToolConfig;
    const onChange = vi.fn();
    const props = { config, onChange, toolId: 'sel', tools: [] as Tool[], wires: WIRED, workflowMeta: meta };
    const { rerender } = render(<SelectConfiguration {...props} />);

    expect(screen.getByRole('alert')).toHaveTextContent('File not found: /data/sales.csv');
    const savedList = screen.getByText('Saved settings').parentElement!;
    expect(savedList).toHaveTextContent('Excluded:region');
    expect(savedList).toHaveTextContent('Renamed:sales → revenue');
    expect(savedList).toHaveTextContent('Type changes:price → Int64');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    mockColumns();
    rerender(<SelectConfiguration {...props} />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(rowNames()).toEqual(['sales', 'region', 'price']);
    expect(row('region').checkbox).not.toBeChecked();
    expect(row('sales').rename).toHaveValue('revenue');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('renders the default config: every upstream column kept as it is', () => {
    renderPanel();
    expect(screen.getByText('Select Tool')).toBeInTheDocument();
    expect(rowNames()).toEqual(['region', 'sales', 'price']);
    expect(screen.getByText('3 of 3 columns selected')).toBeInTheDocument();
    for (const col of COLUMNS) {
      const r = row(col.name);
      expect(r.checkbox).toBeChecked();
      expect(r.rename).toHaveValue('');
      expect(r.type).toHaveValue(col.dtype);
      expect(r.reset).not.toBeInTheDocument();
    }
    expect(headerCheckbox()).toBeChecked();
  });

  it('drops a column and saves the whole column list', () => {
    const { onChange } = renderPanel();
    fireEvent.click(row('sales').checkbox);
    expect(savedColumns(onChange).map((c) => [c.name, c.selected])).toEqual([
      ['region', true],
      ['sales', false],
      ['price', true],
    ]);
    expect((onChange.mock.lastCall![0] as ToolConfig)._emit).toMatchObject({ columnConfigs: true });
  });

  it('disables rename, type and size for a dropped column', () => {
    renderPanel({ columnConfigs: [{ name: 'region', selected: false }] });
    const r = row('region');
    expect(r.rename).toBeDisabled();
    expect(r.type).toBeDisabled();
    expect(r.size).toBeDisabled();
    expect(screen.getByText('2 of 3 columns selected')).toBeInTheDocument();
  });

  it('renames a column, and an emptied name clears the rename', () => {
    const { onChange } = renderPanel({
      columnConfigs: [{ name: 'sales', selected: true, rename: 'revenue' }],
    });
    expect(row('sales').rename).toHaveValue('revenue');
    fireEvent.change(row('sales').rename, { target: { value: 'income' } });
    expect(saved(onChange, 'sales').rename).toBe('income');
    fireEvent.change(row('sales').rename, { target: { value: '' } });
    expect(saved(onChange, 'sales').rename).toBeUndefined();
  });

  it('changes a column type, and picking the original type clears it', () => {
    const { onChange } = renderPanel();
    fireEvent.change(row('sales').type, { target: { value: 'Float64' } });
    expect(saved(onChange, 'sales').targetType).toBe('Float64');

    fireEvent.change(row('sales').type, { target: { value: 'Int64' } });
    expect(saved(onChange, 'sales').targetType).toBeUndefined();
  });

  it('offers a max length only for text columns', () => {
    renderPanel({ columnConfigs: [{ name: 'sales', selected: true, targetType: 'String' }] });
    expect(row('region').size).toBeInTheDocument();
    // A number cast to text gets one too
    expect(row('sales').size).toBeInTheDocument();
    expect(row('price').size).not.toBeInTheDocument();
  });

  it('saves a max length for a text column', () => {
    const { onChange } = renderPanel();
    fireEvent.change(row('region').size!, { target: { value: '12' } });
    expect(saved(onChange, 'region').size).toBe(12);
  });

  it('resets a changed column to its original name, type and size', () => {
    const { onChange } = renderPanel({
      columnConfigs: [{ name: 'region', selected: true, rename: 'area', targetType: 'Categorical', size: 4 }],
    });
    fireEvent.click(row('region').reset!);
    expect(saved(onChange, 'region')).toMatchObject({
      selected: true,
      rename: undefined,
      targetType: undefined,
      size: undefined,
    });
  });

  it('keeps the saved order, drops columns that left the input and adds new ones last', () => {
    renderPanel({
      columnConfigs: [
        { name: 'price', selected: true },
        { name: 'gone', selected: true },
        { name: 'region', selected: false },
      ],
    });
    expect(rowNames()).toEqual(['price', 'region', 'sales']);
    expect(row('region').checkbox).not.toBeChecked();
    expect(row('sales').checkbox).toBeChecked();
  });

  it('filters columns by name or new name, and says when none match', () => {
    renderPanel({ columnConfigs: [{ name: 'sales', selected: true, rename: 'revenue' }] });
    const search = screen.getByPlaceholderText('Search columns...');
    fireEvent.change(search, { target: { value: 'REV' } });
    expect(rowNames()).toEqual(['sales']);

    fireEvent.change(search, { target: { value: 'nothing' } });
    expect(screen.getByText('No matching columns found')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(rowNames()).toEqual(['sales', 'region', 'price']);
  });

  it('deselects every column from the header checkbox', () => {
    const { onChange } = renderPanel();
    fireEvent.click(headerCheckbox());
    expect(savedColumns(onChange).every((c) => !c.selected)).toBe(true);
  });

  it('selects only the columns the search shows', () => {
    const { onChange } = renderPanel({
      columnConfigs: [
        { name: 'region', selected: false },
        { name: 'sales', selected: false },
        { name: 'price', selected: false },
      ],
    });
    fireEvent.change(screen.getByPlaceholderText('Search columns...'), { target: { value: 'pr' } });
    fireEvent.click(headerCheckbox());
    expect(savedColumns(onChange).map((c) => [c.name, c.selected])).toEqual([
      ['region', false],
      ['sales', false],
      ['price', true],
    ]);
  });

  it('resets every column with Reset All', () => {
    const { onChange } = renderPanel({
      columnConfigs: [
        { name: 'region', selected: false, rename: 'area' },
        { name: 'sales', selected: true, targetType: 'Float64' },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset All' }));
    const cols = savedColumns(onChange);
    expect(cols.map((c) => [c.name, c.selected, c.rename, c.targetType])).toEqual([
      ['region', false, undefined, undefined],
      ['sales', true, undefined, undefined],
      ['price', true, undefined, undefined],
    ]);
  });

  it('moves a column down with the toolbar buttons', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(row('region').el);
    await user.click(await screen.findByRole('button', { name: 'Move selection down' }));
    expect(savedColumns(onChange).map((c) => c.name)).toEqual(['sales', 'region', 'price']);
  });
});
