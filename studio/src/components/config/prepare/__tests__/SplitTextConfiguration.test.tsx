import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SplitTextConfiguration, splitTextOutputNames } from '../SplitTextConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { useToolConfiguration } from '@hooks/useToolConfiguration';

vi.mock('@hooks/useToolConfiguration', () => ({
  useToolConfiguration: vi.fn(),
}));

const COLUMNS: ColumnSchema[] = [
  { name: 'id', dtype: 'Int64', nullable: false },
  { name: 'name', dtype: 'String', nullable: true },
  { name: 'name_2', dtype: 'String', nullable: true },
  { name: 'code', dtype: 'Int64', nullable: true },
] as ColumnSchema[];

const DEFAULT_CONFIG: ToolConfig = {
  column: '',
  mode: 'columns',
  delimiter: ',',
  count: 2,
  extra: 'drop',
  keep_original: true,
  trim: true,
  skip_empty: false,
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
    toolId: 'split1',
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
  const view = render(<SplitTextConfiguration {...props} />);
  return { ...view, onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.calls[onChange.mock.calls.length - 1]![0] as ToolConfig;

describe('SplitTextConfiguration', () => {
  beforeAll(() => {
    // Radix Select scrolls the highlighted option into view; JSDOM lacks it.
    if (typeof Element.prototype.scrollIntoView !== 'function') {
      Element.prototype.scrollIntoView = vi.fn();
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockInput();
  });

  it('renders the info section', () => {
    renderPanel();
    expect(screen.getByText('Split Text Tool')).toBeInTheDocument();
  });

  it('asks for an input when nothing is connected', () => {
    mockInput([], false);
    renderPanel();
    expect(screen.getByText("Connect a tool to this tool's input.")).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Column to split/ })).not.toBeInTheDocument();
  });

  it('shows a loading message while columns load', () => {
    mockInput([], true, true);
    renderPanel();
    expect(screen.getByText('Loading columns...')).toBeInTheDocument();
  });

  it('shows the selected column in the column picker', () => {
    renderPanel({ column: 'name' });
    expect(screen.getByRole('combobox', { name: /Column to split/ })).toHaveTextContent('name');
  });

  it('picks a column from the upstream schema', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(screen.getByRole('combobox', { name: /Column to split/ }));
    await user.click(await screen.findByRole('option', { name: /^name\b/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const config = lastConfig(onChange);
    expect(config.column).toBe('name');
    expect(config._emit).toMatchObject({ column: true });
  });

  it('warns when the configured column is not in the input', () => {
    renderPanel({ column: 'gone' });
    expect(screen.getByText(/Column "gone" is not in the input/)).toBeInTheDocument();
  });

  it('notes that a non-text column is split as text', () => {
    renderPanel({ column: 'code' });
    expect(screen.getByText(/code is Int64; it will be split as text/)).toBeInTheDocument();
  });

  describe('mode toggle', () => {
    it('defaults to columns mode with its options', () => {
      renderPanel();
      expect(screen.getByRole('radio', { name: 'Split to columns' })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('radio', { name: 'Split to rows' })).toHaveAttribute('aria-checked', 'false');
      expect(screen.getByRole('spinbutton')).toHaveValue(2);
      expect(screen.getByText('Keep original column')).toBeInTheDocument();
      expect(screen.queryByText('Skip empty pieces')).not.toBeInTheDocument();
    });

    it('switches to rows mode and marks it for saving', () => {
      const { onChange } = renderPanel();
      fireEvent.click(screen.getByRole('radio', { name: 'Split to rows' }));
      expect(onChange).toHaveBeenCalledTimes(1);
      const config = lastConfig(onChange);
      expect(config.mode).toBe('rows');
      expect(config._emit).toMatchObject({ mode: true });
    });

    it('does nothing when the current mode is clicked again', () => {
      const { onChange } = renderPanel();
      fireEvent.click(screen.getByRole('radio', { name: 'Split to columns' }));
      expect(onChange).not.toHaveBeenCalled();
    });

    it('shows only rows options in rows mode', () => {
      renderPanel({ mode: 'rows' });
      expect(screen.getByRole('radio', { name: 'Split to rows' })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByText('Skip empty pieces')).toBeInTheDocument();
      expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
      expect(screen.queryByText('Keep original column')).not.toBeInTheDocument();
      expect(screen.getByText('Trim whitespace')).toBeInTheDocument();
    });
  });

  describe('delimiter', () => {
    it('applies a preset delimiter', async () => {
      const { onChange } = renderPanel();
      fireEvent.click(screen.getByRole('button', { name: 'Pipe' }));
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      const config = lastConfig(onChange);
      expect(config.delimiter).toBe('|');
      expect(config._emit).toMatchObject({ delimiter: true });
    });

    it('keeps a space delimiter untrimmed', async () => {
      const { onChange } = renderPanel();
      fireEvent.click(screen.getByRole('button', { name: 'Space' }));
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      expect(lastConfig(onChange).delimiter).toBe(' ');
    });

    it('stores an emptied delimiter as an empty string, not the default', async () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('textbox', { name: /Delimiter/ }), { target: { value: '' } });
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      const config = lastConfig(onChange);
      expect(config.delimiter).toBe('');
      expect(config._emit).toMatchObject({ delimiter: true });
    });

    it('keeps typed escape sequences literal', async () => {
      const { onChange } = renderPanel();
      fireEvent.change(screen.getByRole('textbox', { name: /Delimiter/ }), { target: { value: '\\t' } });
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      expect(lastConfig(onChange).delimiter).toBe('\\t');
    });
  });

  it('updates the number of columns', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel({ column: 'name' });
    const input = screen.getByRole('spinbutton');
    await user.clear(input);
    await user.type(input, '4');
    await waitFor(() => expect(lastConfig(onChange).count).toBe(4));
    expect(lastConfig(onChange)._emit).toMatchObject({ count: true });
  });

  it('turns trim off', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(screen.getByRole('checkbox', { name: 'Trim whitespace' }));
    const config = lastConfig(onChange);
    expect(config.trim).toBe(false);
    expect(config._emit).toMatchObject({ trim: true });
  });

  it('turns skip empty on in rows mode', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel({ mode: 'rows' });
    await user.click(screen.getByRole('checkbox', { name: 'Skip empty pieces' }));
    expect(lastConfig(onChange).skip_empty).toBe(true);
  });

  describe('result preview and name clash', () => {
    it('lists the new column names', () => {
      renderPanel({ column: 'id', count: 3 });
      expect(screen.getByText('id_1, id_2, id_3')).toBeInTheDocument();
      expect(screen.getByText(/after id\./)).toBeInTheDocument();
    });

    it('abbreviates a long list of names', () => {
      renderPanel({ column: 'id', count: 10 });
      expect(screen.getByText('id_1, id_2, id_3 ... id_10')).toBeInTheDocument();
    });

    it('says the original is replaced when it is not kept', () => {
      renderPanel({ column: 'id', count: 2, keep_original: false });
      expect(screen.getByText(/in place of id\./)).toBeInTheDocument();
    });

    it('names a clash with an existing column', () => {
      renderPanel({ column: 'name', count: 3 });
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('already has a column named name_2');
    });

    it('has no clash when the count stops short of the existing name', () => {
      renderPanel({ column: 'name', count: 1 });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('never clashes in rows mode', () => {
      renderPanel({ column: 'name', count: 3, mode: 'rows' });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText(/Each piece of name becomes its own row/)).toBeInTheDocument();
    });
  });

  it('builds output names from 1 to N', () => {
    expect(splitTextOutputNames('col', 3)).toEqual(['col_1', 'col_2', 'col_3']);
  });
});
