import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CsvConfiguration } from '../CsvConfiguration';
import type { ToolConfig } from '@domain/workflow/entities/workflow';
import type { CSVMode } from '@domain/dataSources/csv';

const BASE: ToolConfig = {
  category: 'file',
  type: 'csv',
  csvMode: 'scan',
  mode: 'scan',
  source: '/d/in.csv',
};

function renderPanel(config: Partial<ToolConfig> = {}, mode: CSVMode = 'scan') {
  const onChange = vi.fn();
  render(<CsvConfiguration mode={mode} config={{ ...BASE, ...config }} onChange={onChange} />);
  return { onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.lastCall![0] as ToolConfig;

/** The combobox (Radix Select trigger) that shows this text */
const comboboxShowing = (text: string) =>
  screen.getAllByRole('combobox').find((c) => c.textContent?.includes(text))!;

describe('CsvConfiguration', () => {
  beforeEach(() => {
    // Radix Select scrolls the highlighted option into view; jsdom lacks it
    Element.prototype.scrollIntoView ??= vi.fn();
  });

  it('renders the default settings for scan mode', () => {
    renderPanel();
    expect(screen.getByRole('combobox', { name: /Reading Mode/ })).toHaveTextContent('Scan (Lazy)');
    expect(screen.getByText('Only loads data when needed - most efficient overall')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Source/)).toHaveValue('/d/in.csv');
    expect(comboboxShowing('Comma (,)')).toBeInTheDocument();
    expect(comboboxShowing('Double Quote (")')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Has Header' })).toBeChecked();
    expect(screen.getByLabelText('Skip Rows')).toHaveValue(0);
    expect(screen.getByLabelText('Number of Rows')).toHaveValue(null);
    expect(screen.getByLabelText('Number of Rows')).toHaveAttribute('placeholder', 'All rows');
  });

  it('shows the scan-only options in scan mode', () => {
    renderPanel();
    expect(screen.getByText('Scan Mode Options')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Cache' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Low Memory' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Rechunk' })).not.toBeChecked();
    expect(screen.queryByText('Read Mode Options')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Number of Threads')).not.toBeInTheDocument();
  });

  it('shows the read-only options in read mode, where rechunk defaults on', () => {
    renderPanel({ csvMode: 'read', mode: 'read' }, 'read');
    expect(screen.getByText('Read Mode Options')).toBeInTheDocument();
    expect(screen.getByLabelText('Number of Threads')).toHaveAttribute('placeholder', 'Auto');
    expect(screen.getByRole('checkbox', { name: 'Rechunk' })).toBeChecked();
    expect(screen.queryByText('Scan Mode Options')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Cache' })).not.toBeInTheDocument();
  });

  it('switches to read mode, keeping the source', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(screen.getByRole('combobox', { name: /Reading Mode/ }));
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: 'Read (Eager)' })
    );
    const next = lastConfig(onChange);
    expect(next.csvMode).toBe('read');
    expect(next.mode).toBe('read');
    expect(next.source).toBe('/d/in.csv');
    expect(next.category).toBe('file');
    expect(next.type).toBe('csv');
  });

  it('changes the source path and marks it for saving', () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText(/^Source/), { target: { value: '/d/other.csv' } });
    const next = lastConfig(onChange);
    expect(next.source).toBe('/d/other.csv');
    expect(next._emit).toMatchObject({ source: true });
  });

  it('turns off the header row', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(screen.getByRole('checkbox', { name: 'Has Header' }));
    const next = lastConfig(onChange);
    expect(next.has_header).toBe(false);
    expect(next._emit).toMatchObject({ has_header: true });
  });

  it('picks a listed separator', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(comboboxShowing('Comma (,)'));
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: /Pipe \(\|\)/ })
    );
    const next = lastConfig(onChange);
    expect(next.separator).toBe('|');
    expect(next._emit).toMatchObject({ separator: true });
  });

  it('shows a saved custom separator in its own box', () => {
    renderPanel({ separator: '~' });
    expect(comboboxShowing('Custom...')).toBeInTheDocument();
    expect(screen.getByDisplayValue('~')).toHaveAttribute('type', 'text');
  });

  it('opens a box for a custom separator and saves what is typed', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    const before = screen.getAllByRole('textbox');
    await user.click(comboboxShowing('Comma (,)'));
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: /Custom\.\.\./ })
    );
    // Choosing Custom saves nothing until a value is typed
    expect(onChange).not.toHaveBeenCalled();
    const added = screen.getAllByRole('textbox').filter((box) => !before.includes(box));
    expect(added).toHaveLength(1);
    fireEvent.change(added[0]!, { target: { value: '~' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(lastConfig(onChange).separator).toBe('~');
    expect(lastConfig(onChange)._emit).toMatchObject({ separator: true });
  });

  it('saves the row limit', async () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('Number of Rows'), { target: { value: '500' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const next = lastConfig(onChange);
    expect(next.n_rows).toBe(500);
    expect(next._emit).toMatchObject({ n_rows: true });
  });

  it('rejects a negative number of rows to skip', async () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('Skip Rows'), { target: { value: '-1' } });
    expect(await screen.findByText('Value must be at least 0.')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('splits the column list on commas', async () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('Columns'), { target: { value: 'id, name ,city' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(lastConfig(onChange).columns).toEqual(['id', 'name', 'city']);
  });

  it('shows saved lists joined with commas and clears them to null', async () => {
    const { onChange } = renderPanel({ null_values: ['NA', 'null'], columns: ['id'] });
    expect(screen.getByLabelText('Null Values')).toHaveValue('NA, null');
    fireEvent.change(screen.getByLabelText('Null Values'), { target: { value: '' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(lastConfig(onChange).null_values).toBeNull();
  });

  it('limits the thread count to 32', async () => {
    const { onChange } = renderPanel({ csvMode: 'read', mode: 'read' }, 'read');
    fireEvent.change(screen.getByLabelText('Number of Threads'), { target: { value: '64' } });
    expect(await screen.findByText('Value must be at most 32.')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});
