import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SampleConfiguration } from '../SampleConfiguration';
import type { ToolConfig } from '@domain/workflow/entities/workflow';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';

function renderPanel(config: Partial<ToolConfig> = {}) {
  const onChange = vi.fn();
  render(
    <SampleConfiguration
      config={{ ...TOOL_DEFAULT_CONFIGS.Sample, ...config } as ToolConfig}
      onChange={onChange}
    />
  );
  return { onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.lastCall![0] as ToolConfig;

const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

describe('SampleConfiguration', () => {
  beforeEach(() => {
    // Radix Select scrolls the highlighted option into view; jsdom lacks it
    Element.prototype.scrollIntoView ??= vi.fn();
  });

  it('renders the default config: first 100 rows, no blocking note', () => {
    renderPanel();
    expect(screen.getByText('Sample Tool')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Sampling Method/ })).toHaveTextContent(
      'First N Rows'
    );
    expect(field(/^Number of Rows/)).toHaveValue(100);
    expect(screen.queryByText('Performance Note')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Percentage/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Starting Offset/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Random Seed/)).not.toBeInTheDocument();
  });

  it('switches the sampling method and marks it for saving', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel();
    await user.click(screen.getByRole('combobox', { name: /Sampling Method/ }));
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: /Every Nth Row/ })
    );
    const next = lastConfig(onChange);
    expect(next.mode).toBe('EveryN');
    expect(next._emit).toMatchObject({ mode: true });
  });

  it('shows the row step and offset for every Nth row', () => {
    renderPanel({ mode: 'EveryN', n: 10, offset: 3 });
    expect(field(/^Take Every N Rows/)).toHaveValue(10);
    expect(field(/^Starting Offset/)).toHaveValue(3);
    expect(screen.queryByLabelText(/Random Seed/)).not.toBeInTheDocument();
    expect(screen.queryByText('Performance Note')).not.toBeInTheDocument();
  });

  it('shows a seed and the blocking note for random rows', () => {
    renderPanel({ mode: 'Random' });
    expect(field(/^Number of Rows/)).toBeInTheDocument();
    expect(field(/^Random Seed/)).toHaveValue(null);
    expect(screen.getByText('Performance Note')).toBeInTheDocument();
  });

  it.each(['LastN', 'Random', 'RandomPercent', 'FirstPercent'])(
    'notes that %s reads all the data first',
    (mode) => {
      renderPanel({ mode });
      expect(screen.getByText('Performance Note')).toBeInTheDocument();
    }
  );

  it('shows a percentage instead of a row count for percentage modes', () => {
    renderPanel({ mode: 'FirstPercent', percent: 25 });
    expect(field(/^Percentage/)).toHaveValue(25);
    expect(screen.queryByLabelText(/^Number of Rows/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Random Seed/)).not.toBeInTheDocument();
  });

  it('offers a seed for a random percentage', () => {
    renderPanel({ mode: 'RandomPercent', seed: 42 });
    expect(field(/^Percentage/)).toBeInTheDocument();
    expect(field(/^Random Seed/)).toHaveValue(42);
  });

  it('changes the row count and marks it for saving', async () => {
    const { onChange } = renderPanel();
    fireEvent.change(field(/^Number of Rows/), { target: { value: '25' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const next = lastConfig(onChange);
    expect(next.n).toBe(25);
    expect(next._emit).toMatchObject({ n: true });
  });

  it('rejects a row count below 1 and does not save it', async () => {
    const { onChange } = renderPanel();
    fireEvent.change(field(/^Number of Rows/), { target: { value: '0' } });
    expect(await screen.findByText('Value must be at least 1.')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('rejects a percentage above 100', async () => {
    const { onChange } = renderPanel({ mode: 'FirstPercent' });
    fireEvent.change(field(/^Percentage/), { target: { value: '150' } });
    expect(await screen.findByText('Value must be at most 100.')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('saves a cleared seed as null', async () => {
    const { onChange } = renderPanel({ mode: 'Random', seed: 7 });
    fireEvent.change(field(/^Random Seed/), { target: { value: '' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(lastConfig(onChange).seed).toBeNull();
  });

  it('changes the offset', async () => {
    const { onChange } = renderPanel({ mode: 'EveryN' });
    fireEvent.change(field(/^Starting Offset/), { target: { value: '5' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(lastConfig(onChange).offset).toBe(5);
    expect(lastConfig(onChange)._emit).toMatchObject({ offset: true });
  });
});
