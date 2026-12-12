import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CsvOutputConfiguration } from '../CsvOutputConfiguration';
import type { ToolConfig } from '@domain/workflow/entities/workflow';
import type { CSVOutputMode } from '@domain/dataSources/csvOutput';

const BASE: ToolConfig = {
  category: 'file',
  type: 'csv',
  csvMode: 'sink',
  destination: '/d/out.csv',
};

function renderPanel(config: Partial<ToolConfig> = {}, mode: CSVOutputMode = 'sink') {
  const onChange = vi.fn();
  render(
    <CsvOutputConfiguration mode={mode} config={{ ...BASE, ...config }} onChange={onChange} />
  );
  return { onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.lastCall![0] as ToolConfig;

/** The combobox (Radix Select trigger) that shows this text */
const comboboxShowing = (text: string) =>
  screen.getAllByRole('combobox').find((c) => c.textContent?.includes(text))!;

async function pick(user: ReturnType<typeof userEvent.setup>, trigger: HTMLElement, option: RegExp) {
  await user.click(trigger);
  await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: option }));
}

describe('CsvOutputConfiguration', () => {
  beforeEach(() => {
    // Radix Select scrolls the highlighted option into view; jsdom lacks it
    Element.prototype.scrollIntoView ??= vi.fn();
  });

  it('renders the default settings for sink mode', () => {
    renderPanel();
    expect(screen.getByRole('combobox', { name: /Output Mode/ })).toHaveTextContent('Sink (Streaming)');
    expect(screen.getByText(/Streams data to disk without loading into memory/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Destination/)).toHaveValue('/d/out.csv');
    expect(screen.getByRole('checkbox', { name: 'Include Header' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Include BOM' })).not.toBeChecked();
    expect(comboboxShowing('Comma (,)')).toBeInTheDocument();
    expect(comboboxShowing('LF (\\n) - Unix/Linux')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Quote Style' })).toHaveTextContent(
      'Necessary (only when needed)'
    );
    expect(screen.getByLabelText('Quote Character')).toHaveValue('"');
    expect(screen.getByLabelText('Float Precision')).toHaveValue(null);
    expect(screen.getByRole('checkbox', { name: 'Float Scientific Notation' })).not.toBeChecked();
    expect(screen.getByLabelText('Batch Size')).toHaveValue(1024);
  });

  it('describes write mode when it is chosen', () => {
    renderPanel({ csvMode: 'write' }, 'write');
    expect(screen.getByRole('combobox', { name: /Output Mode/ })).toHaveTextContent('Write (Eager)');
    expect(screen.getByText(/Collects all data into memory before writing/)).toBeInTheDocument();
  });

  it('switches to write mode, keeping the destination and changed settings', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel({ separator: ';', include_bom: true });
    await pick(user, screen.getByRole('combobox', { name: /Output Mode/ }), /Write \(Eager\)/);
    const next = lastConfig(onChange);
    expect(next.csvMode).toBe('write');
    expect(next.destination).toBe('/d/out.csv');
    expect(next.separator).toBe(';');
    expect(next.include_bom).toBe(true);
    expect(next.category).toBe('file');
    expect(next.type).toBe('csv');
  });

  it('changes the destination and marks it for saving', () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText(/^Destination/), { target: { value: '/d/new.csv' } });
    expect(lastConfig(onChange).destination).toBe('/d/new.csv');
    expect(lastConfig(onChange)._emit).toMatchObject({ destination: true });
  });

  it('turns on the byte order mark', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(screen.getByRole('checkbox', { name: 'Include BOM' }));
    expect(lastConfig(onChange).include_bom).toBe(true);
    expect(lastConfig(onChange)._emit).toMatchObject({ include_bom: true });
  });

  it('picks a separator and a line terminator', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await pick(user, comboboxShowing('Comma (,)'), /Semicolon/);
    expect(lastConfig(onChange).separator).toBe(';');

    await pick(user, comboboxShowing('LF (\\n)'), /CRLF/);
    expect(lastConfig(onChange).line_terminator).toBe('\r\n');
  });

  it('changes the quote style', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await pick(user, screen.getByRole('combobox', { name: 'Quote Style' }), /^Always/);
    expect(lastConfig(onChange).quote_style).toBe('always');
    expect(lastConfig(onChange)._emit).toMatchObject({ quote_style: true });
  });

  it('saves a date format and clears it to null', async () => {
    const { onChange } = renderPanel({ date_format: '%d/%m/%Y' });
    const box = screen.getByLabelText('Date Format');
    expect(box).toHaveValue('%d/%m/%Y');
    fireEvent.change(box, { target: { value: '' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(lastConfig(onChange).date_format).toBeNull();
  });

  it('saves the text written for null values', async () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('Null Value'), { target: { value: 'NA' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(lastConfig(onChange).null_value).toBe('NA');
  });

  it('saves a float precision of 0 to 17 decimal places', async () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('Float Precision'), { target: { value: '3' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(lastConfig(onChange).float_precision).toBe(3);

    fireEvent.change(screen.getByLabelText('Float Precision'), { target: { value: '18' } });
    expect(await screen.findByText('Value must be at most 17.')).toBeInTheDocument();
  });

  it('rejects a fractional float precision', async () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('Float Precision'), { target: { value: '2.5' } });
    expect(await screen.findByText('Enter an integer value.')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('rejects a batch size below 1 or with a fraction', async () => {
    const { onChange } = renderPanel();
    const box = screen.getByLabelText('Batch Size');
    fireEvent.change(box, { target: { value: '0' } });
    expect(await screen.findByText('Value must be at least 1.')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: '10.5' } });
    expect(await screen.findByText('Enter an integer value.')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});
