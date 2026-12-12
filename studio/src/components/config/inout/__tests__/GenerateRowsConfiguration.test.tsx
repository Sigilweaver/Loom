import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { GenerateRowsConfiguration } from '../GenerateRowsConfiguration';
import type { ToolConfig } from '@domain/workflow/entities/workflow';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';

function renderPanel(start: ToolConfig = TOOL_DEFAULT_CONFIGS.GenerateRows) {
  const onChange = vi.fn();
  render(<GenerateRowsConfiguration config={start} onChange={onChange} />);
  const last = () => onChange.mock.calls[onChange.mock.calls.length - 1]![0] as Record<string, unknown>;
  return { onChange, last };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('GenerateRowsConfiguration', () => {
  it('shows the default numbers 1 to 10 and their row count', () => {
    renderPanel();
    expect(screen.getByLabelText('Kind of values')).toHaveValue('number');
    expect(screen.getByLabelText('Start')).toHaveValue(1);
    expect(screen.getByLabelText('End')).toHaveValue(10);
    expect(screen.getByLabelText('Step')).toHaveValue(1);
    expect(screen.getByLabelText('Column name')).toHaveValue('Value');
    expect(screen.getByRole('status')).toHaveTextContent('Makes 10 rows (at most 10,000,000).');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the defaults for an empty config too', () => {
    renderPanel({});
    expect(screen.getByLabelText('Start')).toHaveValue(1);
    expect(screen.getByRole('status')).toHaveTextContent('Makes 10 rows');
  });

  it('saves a changed number and marks it to be saved', () => {
    const { last } = renderPanel();
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: '0.5' } });
    expect(last()).toMatchObject({ step: 0.5, _emit: { step: true } });
    fireEvent.change(screen.getByLabelText('End'), { target: { value: '' } });
    expect(last()).toMatchObject({ end: null, _emit: { end: true } });
  });

  it('renames the column', () => {
    const { last } = renderPanel();
    fireEvent.change(screen.getByLabelText('Column name'), { target: { value: 'id' } });
    expect(last()).toMatchObject({ columnName: 'id', _emit: { columnName: true } });
  });

  it('switches to dates with this year by day, saving every changed key', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 4, 9, 12, 0));
    const { last } = renderPanel();
    fireEvent.change(screen.getByLabelText('Kind of values'), { target: { value: 'date' } });
    expect(last()).toMatchObject({
      kind: 'date',
      start: '2027-01-01',
      end: '2027-12-31',
      step: '1d',
      _emit: { kind: true, start: true, end: true, step: true },
    });
  });

  it('switches to dates and times with today by hour', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 4, 9, 12, 0));
    const { last } = renderPanel();
    fireEvent.change(screen.getByLabelText('Kind of values'), { target: { value: 'datetime' } });
    expect(last()).toMatchObject({
      kind: 'datetime',
      start: '2027-05-09T00:00',
      end: '2027-05-09T23:00',
      step: '1h',
    });
  });

  it('switches back to numbers with the default numbers', () => {
    const { last } = renderPanel({ kind: 'date', start: '2024-01-01', end: '2024-01-31', step: '1w' });
    fireEvent.change(screen.getByLabelText('Kind of values'), { target: { value: 'number' } });
    expect(last()).toMatchObject({ kind: 'number', start: 1, end: 10, step: 1 });
  });

  it('edits a date interval as an amount and a unit', () => {
    const { last } = renderPanel({ kind: 'date', start: '2024-01-31', end: '2024-12-31', step: '1mo' });
    expect(screen.getByLabelText('Start')).toHaveValue('2024-01-31');
    expect(screen.getByLabelText('Step amount')).toHaveValue(1);
    expect(screen.getByLabelText('Step unit')).toHaveValue('mo');
    expect(screen.getByRole('status')).toHaveTextContent('Makes 12 rows');
    fireEvent.change(screen.getByLabelText('Step amount'), { target: { value: '3' } });
    expect(last()).toMatchObject({ step: '3mo', _emit: { step: true } });
    fireEvent.change(screen.getByLabelText('Step unit'), { target: { value: 'w' } });
    expect(last()).toMatchObject({ step: '1w' });
  });

  it('offers hours, minutes and seconds only for dates and times', () => {
    renderPanel({ kind: 'date', start: '2024-01-01', end: '2024-01-02', step: '1d' });
    const dateUnits = Array.from(screen.getByLabelText('Step unit').querySelectorAll('option')).map((o) => o.value);
    expect(dateUnits).toEqual(['d', 'w', 'mo', 'q', 'y']);
  });

  it('edits a date and time', () => {
    const { last } = renderPanel({ kind: 'datetime', start: '2024-01-01T09:00', end: '2024-01-01T10:00', step: '15m' });
    expect(screen.getByRole('status')).toHaveTextContent('Makes 5 rows');
    const units = Array.from(screen.getByLabelText('Step unit').querySelectorAll('option')).map((o) => o.value);
    expect(units).toEqual(['d', 'w', 'mo', 'q', 'y', 'h', 'm', 's']);
    fireEvent.change(screen.getByLabelText('End'), { target: { value: '2024-01-01T12:30' } });
    expect(last()).toMatchObject({ end: '2024-01-01T12:30', _emit: { end: true } });
  });

  it('shows the Server’s message for a zero step', () => {
    renderPanel({ step: 0 });
    expect(screen.getByRole('alert')).toHaveTextContent('Step cannot be 0.');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows the row limit with the count', () => {
    renderPanel({ start: 0, end: 1, step: 0.0000001 });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This would make 10,000,001 rows, more than the limit of 10,000,000. Use a larger step or a shorter range.'
    );
  });

  it('shows a blank column name', () => {
    renderPanel({ columnName: ' ' });
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a name for the new column.');
  });

  it('shows an interval it cannot read', () => {
    renderPanel({ kind: 'date', start: '2024-01-01', end: '2024-02-01', step: '1w2d' });
    expect(screen.getByLabelText('Step amount')).toHaveValue(null);
    expect(screen.getByRole('alert')).toHaveTextContent('Step must be a whole number from 1 to 99999');
  });
});
