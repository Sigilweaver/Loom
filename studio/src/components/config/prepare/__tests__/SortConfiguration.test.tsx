import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SortConfiguration } from '../SortConfiguration';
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
  { name: 'day', dtype: 'Date' },
] as ColumnSchema[];

const WIRED: Wire[] = [
  { from: { tool: 'in1', socket: 'output' }, to: { tool: 'srt', socket: 'input' } },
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
    <SortConfiguration
      config={{ ...TOOL_DEFAULT_CONFIGS.Sort, ...config } as ToolConfig}
      onChange={onChange}
      toolId="srt"
      tools={[] as Tool[]}
      wires={wires}
      workflowMeta={meta}
    />
  );
  return { onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.lastCall![0] as ToolConfig;

/** Column rows in display order (rows hold native <option>s too, so match by index) */
function rows(): HTMLElement[] {
  return Array.from(
    screen.getByRole('listbox').querySelectorAll<HTMLElement>('[role="option"][data-index]')
  );
}

function row(name: string): HTMLElement {
  return rows().find((r) => within(r).queryByText(name))!;
}

const sortSelect = (name: string) => within(row(name)).getByRole('combobox');

/** Each row as [sort position, column name]; the position is empty when not sorted */
const rowSummary = (r: HTMLElement) => [
  r.querySelector(':scope .w-6')?.textContent ?? '',
  r.querySelector(':scope .min-w-0 > span')?.textContent ?? '',
];

describe('SortConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockColumns();
  });

  it('asks for an input when nothing is connected', () => {
    renderPanel({}, []);
    expect(screen.getByText('Connect an input to configure sort')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('shows a loading message while the schema loads', () => {
    mockColumns([], true);
    renderPanel();
    expect(screen.getByText('Loading schema...')).toBeInTheDocument();
  });

  it('renders the default config: every upstream column, none sorted', () => {
    renderPanel();
    expect(rows().map(rowSummary)).toEqual([
      ['', 'region'],
      ['', 'sales'],
      ['', 'day'],
    ]);
    for (const col of COLUMNS) {
      expect(sortSelect(col.name)).toHaveValue('none');
      expect(row(col.name)).toHaveTextContent(col.dtype);
    }
    expect(screen.queryByText(/active\)/)).not.toBeInTheDocument();
  });

  it('adds a sort column and marks it for saving', () => {
    const { onChange } = renderPanel();
    fireEvent.change(sortSelect('sales'), { target: { value: 'desc' } });
    const next = lastConfig(onChange);
    expect(next.sortColumns).toEqual([{ column: 'sales', direction: 'desc', nullsFirst: false }]);
    expect(next._emit).toMatchObject({ sortColumns: true });
  });

  it('adds a later sort column after the existing ones', () => {
    const { onChange } = renderPanel({
      sortColumns: [{ column: 'sales', direction: 'desc', nullsFirst: false }],
    });
    fireEvent.change(sortSelect('region'), { target: { value: 'asc-nulls-first' } });
    expect(lastConfig(onChange).sortColumns).toEqual([
      { column: 'sales', direction: 'desc', nullsFirst: false },
      { column: 'region', direction: 'asc', nullsFirst: true },
    ]);
  });

  it('changes the direction of a sort column in place', () => {
    const { onChange } = renderPanel({
      sortColumns: [
        { column: 'sales', direction: 'desc', nullsFirst: false },
        { column: 'day', direction: 'asc', nullsFirst: false },
      ],
    });
    fireEvent.change(sortSelect('sales'), { target: { value: 'desc-nulls-first' } });
    expect(lastConfig(onChange).sortColumns).toEqual([
      { column: 'sales', direction: 'desc', nullsFirst: true },
      { column: 'day', direction: 'asc', nullsFirst: false },
    ]);
  });

  it('removes a sort column when set to None', () => {
    const { onChange } = renderPanel({
      sortColumns: [
        { column: 'sales', direction: 'desc', nullsFirst: false },
        { column: 'day', direction: 'asc', nullsFirst: false },
      ],
    });
    fireEvent.change(sortSelect('sales'), { target: { value: 'none' } });
    expect(lastConfig(onChange).sortColumns).toEqual([
      { column: 'day', direction: 'asc', nullsFirst: false },
    ]);
  });

  it('lists sorted columns first, numbered in sort order', () => {
    renderPanel({
      sortColumns: [
        { column: 'day', direction: 'desc', nullsFirst: true },
        { column: 'sales', direction: 'asc', nullsFirst: false },
      ],
    });
    expect(rows().map(rowSummary)).toEqual([
      ['1', 'day'],
      ['2', 'sales'],
      ['', 'region'],
    ]);
    expect(sortSelect('day')).toHaveValue('desc-nulls-first');
    expect(sortSelect('sales')).toHaveValue('asc');
    expect(screen.getByText('(2 active)')).toBeInTheDocument();
  });

  it('shows reorder buttons only with two or more sort columns', () => {
    renderPanel({ sortColumns: [{ column: 'sales', direction: 'asc', nullsFirst: false }] });
    expect(screen.queryByRole('button', { name: 'Move selection up' })).not.toBeInTheDocument();
  });

  it('moves a sort column up the sort order', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel({
      sortColumns: [
        { column: 'sales', direction: 'desc', nullsFirst: false },
        { column: 'day', direction: 'asc', nullsFirst: true },
      ],
    });
    await user.click(row('day'));
    await user.click(screen.getByRole('button', { name: 'Move selection up' }));
    expect(lastConfig(onChange).sortColumns).toEqual([
      { column: 'day', direction: 'asc', nullsFirst: true },
      { column: 'sales', direction: 'desc', nullsFirst: false },
    ]);
  });

  it('does not let an unsorted column move into the sort order', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel({
      sortColumns: [
        { column: 'sales', direction: 'desc', nullsFirst: false },
        { column: 'day', direction: 'asc', nullsFirst: false },
      ],
    });
    await user.click(row('region'));
    await user.click(screen.getByRole('button', { name: 'Move selection up' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
