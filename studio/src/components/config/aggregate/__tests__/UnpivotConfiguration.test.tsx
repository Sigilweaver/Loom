import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { UnpivotConfiguration } from '../UnpivotConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';
import * as hooks from '@api/hooks';

vi.mock('@api/hooks', () => ({
  useMetadata: vi.fn(),
}));

const COLUMNS = [
  { name: 'region', dtype: 'String' },
  { name: 'q1', dtype: 'Int64' },
  { name: 'q2', dtype: 'Int64' },
] as ColumnSchema[];

const WIRED: Wire[] = [
  { from: { tool: 'in1', socket: 'output' }, to: { tool: 'u1', socket: 'input' } },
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
    <UnpivotConfiguration
      config={{ ...TOOL_DEFAULT_CONFIGS.Unpivot, ...config } as ToolConfig}
      onChange={onChange}
      toolId="u1"
      tools={[] as Tool[]}
      wires={wires}
      workflowMeta={meta}
    />
  );
  return { onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.lastCall![0] as ToolConfig;

/** The Unpivot and Keep checkboxes of a column's row */
function rowBoxes(column: string) {
  const row = screen.getByText(column).closest('.grid')! as HTMLElement;
  const [unpivot, keep] = within(row).getAllByRole('checkbox');
  return { unpivot: unpivot!, keep: keep! };
}

describe('UnpivotConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockColumns();
  });

  it('renders the default config with the default output names', () => {
    renderPanel();
    expect(screen.getByText('Unpivot Tool')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('variable')).toHaveValue('variable');
    expect(screen.getByPlaceholderText('value')).toHaveValue('value');
    expect(screen.getByText('Select at least one column to unpivot.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
  });

  it('asks for an input when nothing is connected, but still shows the output names', () => {
    renderPanel({}, []);
    expect(screen.getByText('Connect an input to see available columns.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('variable')).toBeInTheDocument();
    // No columns to pick yet, so no prompt to pick one
    expect(screen.queryByText('Select at least one column to unpivot.')).not.toBeInTheDocument();
  });

  it('shows loading and empty-schema messages', () => {
    mockColumns([], true);
    const { unmount } = render(
      <UnpivotConfiguration
        config={TOOL_DEFAULT_CONFIGS.Unpivot as ToolConfig}
        onChange={vi.fn()}
        toolId="u1"
        tools={[]}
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

  it('lists every upstream column with its type', () => {
    renderPanel();
    for (const col of COLUMNS) {
      const row = screen.getByText(col.name).closest('.grid') as HTMLElement;
      expect(row).toHaveTextContent(col.dtype);
    }
  });

  it('marks a column to unpivot and saves it', () => {
    const { onChange } = renderPanel();
    fireEvent.click(rowBoxes('q1').unpivot);
    const next = lastConfig(onChange);
    expect(next.on).toEqual(['q1']);
    expect(next._emit).toMatchObject({ on: true });
  });

  it('moves a kept column to unpivot', () => {
    const { onChange } = renderPanel({ index: ['q1', 'region'] });
    expect(rowBoxes('q1').keep).toBeChecked();
    fireEvent.click(rowBoxes('q1').unpivot);
    const next = lastConfig(onChange);
    expect(next.on).toEqual(['q1']);
    expect(next.index).toEqual(['region']);
  });

  it('moves an unpivoted column to keep', () => {
    const { onChange } = renderPanel({ on: ['q1', 'q2'] });
    fireEvent.click(rowBoxes('q2').keep);
    const next = lastConfig(onChange);
    expect(next.on).toEqual(['q1']);
    expect(next.index).toEqual(['q2']);
    expect(next._emit).toMatchObject({ on: true, index: true });
  });

  it('unchecks a column', () => {
    const { onChange } = renderPanel({ on: ['q1', 'q2'] });
    fireEvent.click(rowBoxes('q1').unpivot);
    expect(lastConfig(onChange).on).toEqual(['q2']);
  });

  it('sends every column that is not kept to unpivot', () => {
    const { onChange } = renderPanel({ index: ['region'] });
    fireEvent.click(screen.getByRole('button', { name: 'All to Unpivot' }));
    expect(lastConfig(onChange).on).toEqual(['q1', 'q2']);
    expect(lastConfig(onChange).index).toEqual(['region']);
  });

  it('clears the columns to unpivot', () => {
    const { onChange } = renderPanel({ on: ['q1'] });
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(lastConfig(onChange).on).toEqual([]);
  });

  it('renames the output columns', () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByPlaceholderText('value'), { target: { value: 'amount' } });
    expect(lastConfig(onChange).valueName).toBe('amount');
    expect(lastConfig(onChange)._emit).toMatchObject({ valueName: true });
  });

  it('describes the result', () => {
    renderPanel({ on: ['q1', 'q2'], index: ['region'] });
    const preview = screen.getByText('Result Preview').parentElement!;
    expect(preview).toHaveTextContent(
      'Keep 1 identifier column. Transform 2 columns into rows. Each input row will produce 2 output rows.'
    );
    expect(screen.queryByText('Select at least one column to unpivot.')).not.toBeInTheDocument();
  });
});
