import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { JSONParseConfiguration } from '../JSONParseConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { useToolConfiguration } from '@hooks/useToolConfiguration';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';

vi.mock('@hooks/useToolConfiguration', () => ({
  useToolConfiguration: vi.fn(),
}));

const COLUMNS: ColumnSchema[] = [
  { name: 'id', dtype: 'Int64', nullable: false },
  { name: 'payload', dtype: 'String', nullable: true },
  { name: 'city', dtype: 'String', nullable: true },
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
    config: { ...TOOL_DEFAULT_CONFIGS.JSONParse, ...config } as ToolConfig,
    onChange,
    toolId: 'json1',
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
  const view = render(<JSONParseConfiguration {...props} />);
  return { ...view, onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.calls[onChange.mock.calls.length - 1]![0] as ToolConfig;

const alertText = () => screen.queryByRole('alert')?.textContent ?? '';

const field = (path: string, extra: Record<string, unknown> = {}) => ({
  path,
  name: '',
  type: 'string',
  ...extra,
});

describe('JSONParseConfiguration', () => {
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

  it('renders the info section and the defaults without problems', () => {
    renderPanel();
    expect(screen.getByText('JSON Parse Tool')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add field/ })).toBeEnabled();
    expect(screen.queryByRole('textbox', { name: 'Path for field 1' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks for an input when nothing is connected, but still shows the fields', () => {
    mockInput([], false);
    renderPanel({ fields: [field('a')] });
    expect(screen.getByText("Connect a tool to this tool's input.")).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /JSON column/ })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Path for field 1' })).toHaveValue('a');
  });

  it('shows a loading message while columns load', () => {
    mockInput([], true, true);
    renderPanel();
    expect(screen.getByText('Loading columns...')).toBeInTheDocument();
  });

  it('picks the JSON column from the upstream schema', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(screen.getByRole('combobox', { name: /JSON column/ }));
    await user.click(await screen.findByRole('option', { name: /^payload\b/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const config = lastConfig(onChange);
    expect(config.column).toBe('payload');
    expect(config._emit).toMatchObject({ column: true });
  });

  it('flags a column that is not text', () => {
    renderPanel({ column: 'id', fields: [field('a')] });
    expect(alertText()).toContain('id is Int64, not text. Choose a String column');
  });

  it('flags a column that is not in the input', () => {
    renderPanel({ column: 'gone', fields: [field('a')] });
    expect(alertText()).toContain('Column "gone" is not in the input.');
  });

  describe('fields', () => {
    it('adds an empty text field and marks the list for saving', () => {
      const { onChange } = renderPanel({ column: 'payload' });
      fireEvent.click(screen.getByRole('button', { name: /Add field/ }));
      const config = lastConfig(onChange);
      expect(config.fields).toEqual([{ path: '', name: '', type: 'string' }]);
      expect(config._emit).toMatchObject({ fields: true });
    });

    it('edits the path, name and type of a field', () => {
      // The props are not updated between edits, so each edit starts from the same field.
      const { onChange } = renderPanel({ column: 'payload', fields: [field('')] });
      fireEvent.change(screen.getByRole('textbox', { name: 'Path for field 1' }), {
        target: { value: 'items.0.price' },
      });
      expect(lastConfig(onChange).fields).toEqual([field('items.0.price')]);

      fireEvent.change(screen.getByRole('textbox', { name: 'Name for field 1' }), {
        target: { value: 'price' },
      });
      expect(lastConfig(onChange).fields).toEqual([field('', { name: 'price' })]);

      fireEvent.change(screen.getByRole('combobox', { name: 'Type for field 1' }), {
        target: { value: 'float' },
      });
      expect(lastConfig(onChange).fields).toEqual([field('', { type: 'float' })]);
    });

    it('shows the default name as the name placeholder', () => {
      renderPanel({ column: 'payload', fields: [field('address.city')] });
      expect(screen.getByRole('textbox', { name: 'Name for field 1' })).toHaveAttribute(
        'placeholder',
        'address_city'
      );
    });

    it('shows the saved type', () => {
      renderPanel({ column: 'payload', fields: [field('a', { type: 'boolean' })] });
      expect(screen.getByRole('combobox', { name: 'Type for field 1' })).toHaveValue('boolean');
    });

    it('removes a field', () => {
      const { onChange } = renderPanel({ column: 'payload', fields: [field('a'), field('b')] });
      fireEvent.click(screen.getByRole('button', { name: 'Remove field 1' }));
      expect(lastConfig(onChange).fields).toEqual([field('b')]);
    });

    it.each(["a'b", 'a[0]', '$.a', 'a.*', 'a b', 'a..b'])('flags the path %s', (path) => {
      renderPanel({ column: 'payload', fields: [field(path)] });
      expect(alertText()).toMatch(/Field 1: /);
    });

    it('flags two fields with the same output name', () => {
      renderPanel({ column: 'payload', fields: [field('a.b'), field('x', { name: 'a_b' })] });
      expect(alertText()).toContain('More than one field would be named "a_b".');
    });

    it('flags a name that is already an input column', () => {
      renderPanel({ column: 'payload', fields: [field('address.city', { name: 'city' })] });
      expect(alertText()).toContain('The input already has a column named city.');
    });

    it('flags a default name that is already an input column', () => {
      renderPanel({ column: 'payload', fields: [field('id')] });
      expect(alertText()).toContain('The input already has a column named id.');
    });

    it('stops adding fields at 200', () => {
      const fields = Array.from({ length: 200 }, (_, i) => field('a', { name: `f${i}` }));
      renderPanel({ column: 'payload', fields });
      expect(screen.getByRole('button', { name: /Add field/ })).toBeDisabled();
      expect(screen.getByText(/at most 200 fields/)).toBeInTheDocument();
    });

    it('accepts a valid config', () => {
      renderPanel({
        column: 'payload',
        fields: [field('address.city', { name: 'home_city' }), field('items.0.price', { type: 'float' })],
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('turns off keeping the JSON column', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel({ column: 'payload' });
    await user.click(screen.getByRole('checkbox', { name: /Keep JSON column/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const config = lastConfig(onChange);
    expect(config.keep_original).toBe(false);
    expect(config._emit).toMatchObject({ keep_original: true });
  });
});
