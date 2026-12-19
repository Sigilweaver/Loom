import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CleanseConfiguration } from '../CleanseConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { useToolConfiguration } from '@hooks/useToolConfiguration';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';

vi.mock('@hooks/useToolConfiguration', () => ({
  useToolConfiguration: vi.fn(),
}));

const COLUMNS: ColumnSchema[] = [
  { name: 'name', dtype: 'String', nullable: true },
  { name: 'score', dtype: 'Int64', nullable: true },
  { name: 'city', dtype: 'String', nullable: true },
  { name: 'day', dtype: 'Date', nullable: true },
] as ColumnSchema[];

const DEFAULT_CONFIG: ToolConfig = TOOL_DEFAULT_CONFIGS.Cleanse;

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
    toolId: 'cl1',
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
  const view = render(<CleanseConfiguration {...props} />);
  return { ...view, onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.calls[onChange.mock.calls.length - 1]![0] as ToolConfig;

const columnBox = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^${name}\\b`) });

describe('CleanseConfiguration', () => {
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
    expect(screen.getByText('Cleanse Tool')).toBeInTheDocument();
  });

  it('asks for an input when nothing is connected', () => {
    mockInput([], false);
    renderPanel();
    expect(screen.getByText("Connect a tool to this tool's input.")).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Columns' })).not.toBeInTheDocument();
  });

  it('shows a loading message while columns load', () => {
    mockInput([], true, true);
    renderPanel();
    expect(screen.getByText('Loading columns...')).toBeInTheDocument();
  });

  describe('columns', () => {
    it('adds a column and marks it for saving', () => {
      const { onChange } = renderPanel({ columns: ['city'] });
      fireEvent.click(columnBox('name'));
      const config = lastConfig(onChange);
      expect(config.columns).toEqual(['city', 'name']);
      expect(config._emit).toMatchObject({ columns: true });
    });

    it('removes a column', () => {
      const { onChange } = renderPanel({ columns: ['name', 'city'] });
      fireEvent.click(columnBox('name'));
      expect(lastConfig(onChange).columns).toEqual(['city']);
    });

    it('selects every column in input order and clears them', () => {
      const { onChange } = renderPanel({ columns: ['city'] });
      fireEvent.click(screen.getByRole('button', { name: 'All' }));
      expect(lastConfig(onChange).columns).toEqual(['name', 'score', 'city', 'day']);
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
      expect(lastConfig(onChange).columns).toEqual([]);
      expect(lastConfig(onChange)._emit).toMatchObject({ columns: true });
    });

    it('counts the selected columns', () => {
      renderPanel({ columns: ['name', 'day'] });
      expect(screen.getByText('2 of 4 columns selected')).toBeInTheDocument();
    });

    it('asks for a column when none is chosen', () => {
      renderPanel();
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Choose the columns to clean, or turn on All text columns.'
      );
    });

    it('names a chosen column that is not in the input', () => {
      renderPanel({ columns: ['name', 'gone'] });
      expect(screen.getByRole('alert')).toHaveTextContent('Column "gone" is not in the input.');
    });

    it('says which chosen columns no option changes', () => {
      renderPanel({ columns: ['name', 'score', 'day'] });
      expect(screen.getByText('No option changes score, day.')).toBeInTheDocument();
    });
  });

  describe('all text columns', () => {
    it('turns on, marks it for saving and keeps the column list', async () => {
      const user = userEvent.setup();
      const { onChange } = renderPanel({ columns: ['score'] });
      await user.click(screen.getByRole('checkbox', { name: 'All text columns' }));
      const config = lastConfig(onChange);
      expect(config.all_text_columns).toBe(true);
      expect(config.columns).toEqual(['score']);
      expect(config._emit).toMatchObject({ all_text_columns: true });
    });

    it('disables the picker and shows the text columns as chosen', () => {
      renderPanel({ all_text_columns: true, columns: ['score'] });
      expect(screen.getByRole('group', { name: 'Columns' })).toBeDisabled();
      expect(columnBox('name')).toBeChecked();
      expect(columnBox('city')).toBeChecked();
      expect(columnBox('score')).not.toBeChecked();
      expect(screen.getByText('All text columns are cleaned')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('disables nulls to zero, which has no number column to change', () => {
      renderPanel({ all_text_columns: true });
      expect(screen.getByRole('checkbox', { name: 'Nulls to zero' })).toBeDisabled();
    });
  });

  describe('text options', () => {
    it('shows the defaults: trim both ends, keep the case', () => {
      renderPanel({ columns: ['name'] });
      expect(screen.getByRole('combobox', { name: /Trim whitespace/ })).toHaveTextContent('Both ends');
      expect(screen.getByRole('combobox', { name: /Change case/ })).toHaveTextContent('Keep as it is');
    });

    it('changes the trim without a "Use default" choice', async () => {
      const user = userEvent.setup();
      const { onChange } = renderPanel({ columns: ['name'] });
      await user.click(screen.getByRole('combobox', { name: /Trim whitespace/ }));
      expect(screen.queryByRole('option', { name: 'Use default' })).not.toBeInTheDocument();
      await user.click(await screen.findByRole('option', { name: 'Do not trim' }));
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      const config = lastConfig(onChange);
      expect(config.trim).toBe('none');
      expect(config._emit).toMatchObject({ trim: true });
    });

    it('changes the case and marks it for saving', async () => {
      const user = userEvent.setup();
      const { onChange } = renderPanel({ columns: ['name'] });
      await user.click(screen.getByRole('combobox', { name: /Change case/ }));
      expect(screen.queryByRole('option', { name: 'Use default' })).not.toBeInTheDocument();
      await user.click(await screen.findByRole('option', { name: /Title Case/ }));
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      const config = lastConfig(onChange);
      expect(config.case).toBe('title');
      expect(config._emit).toMatchObject({ case: true });
    });

    it.each([
      ['Remove digits', 'remove_digits'],
      ['Remove punctuation', 'remove_punctuation'],
      ['Collapse whitespace', 'collapse_whitespace'],
      ['Blanks to null', 'blanks_to_null'],
      ['Nulls to blank', 'nulls_to_blank'],
      ['Nulls to zero', 'nulls_to_zero'],
    ])('turns %s on and marks it for saving', async (label, key) => {
      const user = userEvent.setup();
      const { onChange } = renderPanel({ columns: ['name'] });
      await user.click(screen.getByRole('checkbox', { name: label }));
      const config = lastConfig(onChange);
      expect(config[key]).toBe(true);
      expect(config._emit).toMatchObject({ [key]: true });
    });

    it('marks an option turned back off, so the saved value follows', async () => {
      const user = userEvent.setup();
      const { onChange } = renderPanel({ columns: ['name'], remove_digits: true });
      await user.click(screen.getByRole('checkbox', { name: 'Remove digits' }));
      const config = lastConfig(onChange);
      expect(config.remove_digits).toBe(false);
      expect(config._emit).toMatchObject({ remove_digits: true });
    });

    it('refuses blanks to null with nulls to blank', () => {
      renderPanel({ columns: ['name'], blanks_to_null: true, nulls_to_blank: true });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Blanks to null and Nulls to blank cannot both be on.'
      );
    });
  });

  describe('nothing to do', () => {
    it('warns when every option is off', () => {
      renderPanel({ columns: ['name'], trim: 'none' });
      expect(
        screen.getByText('No cleaning options are on, so the data passes through unchanged.')
      ).toBeInTheDocument();
    });

    it('does not warn with the default trim', () => {
      renderPanel({ columns: ['name'] });
      expect(screen.queryByText(/passes through unchanged/)).not.toBeInTheDocument();
    });

    it('does not warn when only nulls to zero is on for chosen columns', () => {
      renderPanel({ columns: ['score'], trim: 'none', nulls_to_zero: true });
      expect(screen.queryByText(/passes through unchanged/)).not.toBeInTheDocument();
    });
  });
});
