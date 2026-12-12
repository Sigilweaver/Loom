import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TextInputConfiguration, parsePastedTable } from '../TextInputConfiguration';
import type { ToolConfig } from '@domain/workflow/entities/workflow';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';

const config = (columns: Array<[string, string]>, rows: string[][]): ToolConfig =>
  ({ columns: columns.map(([name, type]) => ({ name, type })), rows }) as unknown as ToolConfig;

function renderPanel(start: ToolConfig = TOOL_DEFAULT_CONFIGS.TextInput) {
  const onChange = vi.fn();
  render(<TextInputConfiguration config={start} onChange={onChange} />);
  const last = () => onChange.mock.calls[onChange.mock.calls.length - 1]![0] as Record<string, unknown>;
  return { onChange, last };
}

function paste(target: HTMLElement, text: string) {
  fireEvent.paste(target, { clipboardData: { getData: () => text } });
}

describe('TextInputConfiguration', () => {
  it('shows the default one-cell table', () => {
    renderPanel();
    expect(screen.getByLabelText('Column 1 name')).toHaveValue('Column1');
    expect(screen.getByLabelText('Column 1 type')).toHaveValue('String');
    expect(screen.getByLabelText('Row 1, Column1')).toHaveValue('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('edits a cell and saves both columns and rows', () => {
    const { last } = renderPanel();
    fireEvent.change(screen.getByLabelText('Row 1, Column1'), { target: { value: 'Oslo' } });
    expect(last()).toMatchObject({
      columns: [{ name: 'Column1', type: 'String' }],
      rows: [['Oslo']],
      _emit: { columns: true, rows: true },
    });
  });

  it('adds and removes rows and columns', () => {
    const start = config([['a', 'String'], ['b', 'Int64']], [['x', '1'], ['y', '2']]);
    const { last } = renderPanel(start);
    fireEvent.click(screen.getByRole('button', { name: /Add row/ }));
    expect(last().rows).toEqual([['x', '1'], ['y', '2'], ['', '']]);
    fireEvent.click(screen.getByRole('button', { name: /Add column/ }));
    expect(last().columns).toEqual([
      { name: 'a', type: 'String' },
      { name: 'b', type: 'Int64' },
      { name: 'Column3', type: 'String' },
    ]);
    expect(last().rows).toEqual([['x', '1', ''], ['y', '2', '']]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove row 1' }));
    expect(last().rows).toEqual([['y', '2']]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove column a' }));
    expect(last().columns).toEqual([{ name: 'b', type: 'Int64' }]);
    expect(last().rows).toEqual([['1'], ['2']]);
  });

  it('keeps the last column', () => {
    renderPanel();
    expect(screen.getByRole('button', { name: 'Remove column Column1' })).toBeDisabled();
  });

  it('changes a column type', () => {
    const { last } = renderPanel();
    fireEvent.change(screen.getByLabelText('Column 1 type'), { target: { value: 'Date' } });
    expect(last().columns).toEqual([{ name: 'Column1', type: 'Date' }]);
  });

  it('marks cells that do not fit their type and lists the problems', () => {
    renderPanel(config([['n', 'Int64']], [['1'], ['many']]));
    expect(screen.getByLabelText('Row 2, n')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Row 1, n')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByRole('alert')).toHaveTextContent("row 2, column 'n': 'many' is not a whole number");
  });

  it('fills the grid from a pasted block of spreadsheet cells, growing it', () => {
    const { last } = renderPanel(config([['a', 'String']], [['keep']]));
    paste(screen.getByLabelText('Row 1, a'), 'x\t1\ny\t2\n');
    expect(last().columns).toEqual([
      { name: 'a', type: 'String' },
      { name: 'Column2', type: 'String' },
    ]);
    expect(last().rows).toEqual([['x', '1'], ['y', '2']]);
  });

  it('leaves a single pasted value to the normal paste', () => {
    const { onChange } = renderPanel();
    paste(screen.getByLabelText('Row 1, Column1'), 'plain');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('fills column names from a pasted header row', () => {
    const { last } = renderPanel();
    paste(screen.getByLabelText('Column 1 name'), 'city\tcount\tday');
    expect(last().columns).toEqual([
      { name: 'city', type: 'String' },
      { name: 'count', type: 'String' },
      { name: 'day', type: 'String' },
    ]);
    expect(last().rows).toEqual([['', '', '']]);
  });
});

describe('parsePastedTable', () => {
  it('splits tabs and lines, ignoring one trailing line break', () => {
    expect(parsePastedTable('a\tb\r\nc\td\r\n')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parsePastedTable('a\n\nb')).toEqual([['a'], [''], ['b']]);
  });
});
