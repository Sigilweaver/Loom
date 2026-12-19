import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { FindReplaceConfiguration } from '../FindReplaceConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { useMultiSocketConfiguration, type SocketMetadata } from '@hooks/useToolConfiguration';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';

vi.mock('@hooks/useToolConfiguration', () => ({
  useMultiSocketConfiguration: vi.fn(),
}));

const DATA: ColumnSchema[] = [
  { name: 'id', dtype: 'Int64', nullable: true },
  { name: 'state', dtype: 'String', nullable: true },
  { name: 'tags', dtype: 'List', nullable: true },
] as ColumnSchema[];

const LOOKUP: ColumnSchema[] = [
  { name: 'code', dtype: 'String', nullable: true },
  { name: 'name', dtype: 'String', nullable: true },
  { name: 'number', dtype: 'Int64', nullable: true },
] as ColumnSchema[];

function socket(columns: ColumnSchema[], hasInput: boolean, loading = false): SocketMetadata {
  return {
    columns,
    loading,
    error: null,
    errorToolId: null,
    hasInput,
    connectionKey: hasInput ? 'in-output' : '',
    refreshMetadata: vi.fn(),
  };
}

function mockInputs(
  data: ColumnSchema[] | null = DATA,
  lookup: ColumnSchema[] | null = LOOKUP,
  loading = false
) {
  vi.mocked(useMultiSocketConfiguration).mockReturnValue({
    data: socket(data ?? [], data !== null, loading),
    lookup: socket(lookup ?? [], lookup !== null, loading),
  });
}

function renderPanel(config: Partial<ToolConfig> = {}, onChange = vi.fn()) {
  const props = {
    config: { ...TOOL_DEFAULT_CONFIGS.FindReplace, ...config } as ToolConfig,
    onChange,
    toolId: 'fr1',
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
  const view = render(<FindReplaceConfiguration {...props} />);
  return { ...view, onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.calls[onChange.mock.calls.length - 1]![0] as ToolConfig;

const alertText = () => screen.queryByRole('alert')?.textContent ?? '';

const complete = { column: 'state', findColumn: 'code', replaceColumn: 'name' };

describe('FindReplaceConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInputs();
  });

  it('renders the info section and the default settings', () => {
    renderPanel();
    expect(screen.getByText('Find Replace Tool')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Match case' })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Keep the original value/ })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'New column' })).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks the hook for the data and lookup sockets', () => {
    renderPanel();
    const sockets = vi.mocked(useMultiSocketConfiguration).mock.calls[0]![0].sockets;
    expect(sockets).toEqual([
      { id: 'input', name: 'data' },
      { id: 'input-lookup', name: 'lookup' },
    ]);
  });

  it('offers data columns for the column and lookup columns for find and replace', () => {
    renderPanel();
    const options = (label: string) =>
      Array.from(screen.getByRole('combobox', { name: label }).querySelectorAll('option')).map(
        (o) => o.value
      );
    expect(options('Column to change')).toEqual(['', 'id', 'state', 'tags']);
    expect(options('Find column')).toEqual(['', 'code', 'name', 'number']);
    expect(options('Replace column')).toEqual(['', 'code', 'name', 'number']);
  });

  it.each([
    [null, LOOKUP, 'Connect the data (D) whose column you want to change.'],
    [DATA, null, 'Connect the lookup table (L) with the find and replace columns.'],
    [null, null, 'Connect the data (D) and the lookup table (L).'],
  ])('asks for a missing connection', (data, lookup, message) => {
    mockInputs(data, lookup);
    renderPanel();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('disables the selects of an unconnected input', () => {
    mockInputs(DATA, null);
    renderPanel();
    expect(screen.getByRole('combobox', { name: 'Column to change' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Find column' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Replace column' })).toBeDisabled();
  });

  it('shows a loading message while columns load', () => {
    mockInputs(DATA, LOOKUP, true);
    renderPanel();
    expect(screen.getByText('Loading columns...')).toBeInTheDocument();
  });

  it.each([
    ['Column to change', 'column', 'state'],
    ['Find column', 'findColumn', 'code'],
    ['Replace column', 'replaceColumn', 'name'],
  ])('sets %s and marks it for saving', (label, key, value) => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });
    const config = lastConfig(onChange);
    expect(config[key]).toBe(value);
    expect(config._emit).toMatchObject({ [key]: true });
  });

  it('changes match case, unmatched and the new column', () => {
    const { onChange } = renderPanel(complete);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Match case' }));
    expect(lastConfig(onChange)).toMatchObject({ caseSensitive: false, _emit: { caseSensitive: true } });
    fireEvent.click(screen.getByRole('radio', { name: /Set to empty/ }));
    expect(lastConfig(onChange)).toMatchObject({ unmatched: 'null', _emit: { unmatched: true } });
    fireEvent.change(screen.getByRole('textbox', { name: 'New column' }), {
      target: { value: 'state_name' },
    });
    expect(lastConfig(onChange)).toMatchObject({ outputColumn: 'state_name', _emit: { outputColumn: true } });
  });

  it('shows saved settings', () => {
    renderPanel({ ...complete, caseSensitive: false, unmatched: 'null', outputColumn: 'x' });
    expect(screen.getByRole('combobox', { name: 'Column to change' })).toHaveValue('state');
    expect(screen.getByRole('checkbox', { name: 'Match case' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /Set to empty/ })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'New column' })).toHaveValue('x');
  });

  describe('problems', () => {
    it('names columns that are not in their input', () => {
      renderPanel({ column: 'gone', findColumn: 'state', replaceColumn: 'name' });
      expect(alertText()).toContain('Column "gone" is not in the data input.');
      expect(alertText()).toContain('Column "state" is not in the lookup input.');
      // A saved name stays selected so the user sees it.
      expect(screen.getByRole('combobox', { name: 'Column to change' })).toHaveValue('gone');
    });

    it('refuses list columns', () => {
      renderPanel({ ...complete, column: 'tags' });
      expect(alertText()).toContain('tags holds List, which cannot be matched or replaced.');
    });

    it('refuses a new column that already exists', () => {
      renderPanel({ ...complete, outputColumn: 'id' });
      expect(alertText()).toContain('The data already has a column named id.');
    });

    it('refuses a blank new column name', () => {
      renderPanel({ ...complete, outputColumn: '  ' });
      expect(alertText()).toContain('The new column name is only spaces.');
    });

    it('does not check names before the columns load', () => {
      mockInputs([], [], true);
      renderPanel({ column: 'gone', findColumn: 'x', replaceColumn: 'y' });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('type notes', () => {
    it('says when keys are compared as text', () => {
      renderPanel({ column: 'id', findColumn: 'code', replaceColumn: 'number' });
      expect(screen.getByText(/differ, so values are compared as text/)).toBeInTheDocument();
      expect(screen.queryByText(/The result will be text/)).not.toBeInTheDocument();
    });

    it('says when the result becomes text, only when unmatched values are kept', () => {
      renderPanel({ ...complete, replaceColumn: 'number' });
      expect(screen.getByText(/The result will be text \(String\)/)).toBeInTheDocument();
    });

    it('has no note for matching types or with unmatched null', () => {
      const { unmount } = renderPanel(complete);
      expect(screen.queryByText(/compared as text|result will be text/)).not.toBeInTheDocument();
      unmount();
      renderPanel({ ...complete, replaceColumn: 'number', unmatched: 'null' });
      expect(screen.queryByText(/result will be text/)).not.toBeInTheDocument();
    });
  });
});
