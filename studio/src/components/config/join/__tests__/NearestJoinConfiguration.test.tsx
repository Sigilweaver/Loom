import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { NearestJoinConfiguration, keyKind } from '../NearestJoinConfiguration';
import type { Tool, ToolConfig, Wire, WorkflowMeta } from '@domain/workflow/entities/workflow';
import type { ColumnSchema } from '@api/backend';
import { useMultiSocketConfiguration } from '@hooks/useToolConfiguration';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';

vi.mock('@hooks/useToolConfiguration', () => ({
  useMultiSocketConfiguration: vi.fn(),
}));

const LEFT: ColumnSchema[] = [
  { name: 'trade_time', dtype: 'Datetime', nullable: true },
  { name: 'ticker', dtype: 'String', nullable: true },
  { name: 'qty', dtype: 'Int64', nullable: true },
] as ColumnSchema[];

const RIGHT: ColumnSchema[] = [
  { name: 'quote_time', dtype: 'Datetime', nullable: true },
  { name: 'symbol', dtype: 'String', nullable: true },
  { name: 'level', dtype: 'Float64', nullable: true },
  { name: 'day', dtype: 'Date', nullable: true },
] as ColumnSchema[];

function side(columns: ColumnSchema[], hasInput: boolean, loading = false) {
  return {
    columns,
    loading,
    error: null,
    errorToolId: null,
    hasInput,
    connectionKey: hasInput ? 'up-output' : '',
    refreshMetadata: vi.fn(),
  };
}

function mockInputs(left: ColumnSchema[] = LEFT, right: ColumnSchema[] = RIGHT, connected = [true, true]) {
  vi.mocked(useMultiSocketConfiguration).mockReturnValue({
    left: side(left, connected[0]!),
    right: side(right, connected[1]!),
  });
}

function renderPanel(config: Partial<ToolConfig> = {}, onChange = vi.fn()) {
  const props = {
    config: { ...TOOL_DEFAULT_CONFIGS.NearestJoin, ...config } as ToolConfig,
    onChange,
    toolId: 'nj1',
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
  const view = render(<NearestJoinConfiguration {...props} />);
  return { ...view, onChange };
}

const lastConfig = (onChange: ReturnType<typeof vi.fn>): ToolConfig =>
  onChange.mock.calls[onChange.mock.calls.length - 1]![0] as ToolConfig;

const alertText = () => screen.queryByRole('alert')?.textContent ?? '';

const optionValues = (label: string) =>
  Array.from(
    (screen.getByRole('combobox', { name: label }) as HTMLSelectElement).options
  ).map((o) => o.value);

describe('NearestJoinConfiguration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInputs();
  });

  it('renders the info section and the defaults', () => {
    renderPanel();
    expect(screen.getByText('Nearest Join Tool')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /At or before/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Equal keys match' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Tolerance' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Right Column Suffix' })).toHaveValue('_right');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    [[false, false], 'Connect both inputs to choose the key columns.'],
    [[false, true], 'Connect the Left (L) input to choose its key column.'],
    [[true, false], 'Connect the Right (R) input to choose its key column.'],
  ])('asks for missing connections %j', (connected, message) => {
    mockInputs([], [], connected);
    renderPanel();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  describe('key columns', () => {
    it('offers only number, date and time columns, and saves the choice', () => {
      const { onChange } = renderPanel();
      expect(optionValues('Left key column')).toEqual(['', 'trade_time', 'qty']);
      fireEvent.change(screen.getByRole('combobox', { name: 'Left key column' }), {
        target: { value: 'trade_time' },
      });
      const config = lastConfig(onChange);
      expect(config.leftOn).toBe('trade_time');
      expect(config._emit).toMatchObject({ leftOn: true });
    });

    it('offers right keys of the same kind as the left key', () => {
      renderPanel({ leftOn: 'trade_time' });
      expect(optionValues('Right key column')).toEqual(['', 'quote_time']);
    });

    it('flags keys of different kinds', () => {
      renderPanel({ leftOn: 'qty', rightOn: 'day' });
      expect(alertText()).toContain('qty holds numbers and day holds dates. Both keys must be the same kind.');
    });

    it('flags a key that is not in the input', () => {
      renderPanel({ leftOn: 'gone', rightOn: 'quote_time' });
      expect(alertText()).toContain('Column "gone" is not in the left input.');
    });

    it('flags a key that cannot be ordered', () => {
      renderPanel({ leftOn: 'ticker', rightOn: 'symbol' });
      expect(alertText()).toContain('ticker holds String. A key must be a number, date, date-time or duration.');
    });
  });

  describe('direction and exact matches', () => {
    it('changes the direction', () => {
      const { onChange } = renderPanel();
      fireEvent.click(screen.getByRole('radio', { name: /Nearest either way/ }));
      expect(lastConfig(onChange)).toMatchObject({ direction: 'nearest', _emit: { direction: true } });
    });

    it('turns exact matches off', () => {
      const { onChange } = renderPanel();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Equal keys match' }));
      expect(lastConfig(onChange)).toMatchObject({
        allowExactMatches: false,
        _emit: { allowExactMatches: true },
      });
    });
  });

  describe('tolerance', () => {
    const typeTolerance = (text: string) => {
      const box = screen.getByRole('textbox', { name: 'Tolerance' });
      fireEvent.change(box, { target: { value: text } });
      fireEvent.blur(box);
    };

    it('saves a number for number keys', () => {
      const { onChange } = renderPanel({ leftOn: 'qty', rightOn: 'level' });
      typeTolerance('2.5');
      expect(lastConfig(onChange)).toMatchObject({ tolerance: 2.5, _emit: { tolerance: true } });
    });

    it('saves a duration for date-time keys', () => {
      const { onChange } = renderPanel({ leftOn: 'trade_time', rightOn: 'quote_time' });
      typeTolerance(' 1h30m ');
      expect(lastConfig(onChange).tolerance).toBe('1h30m');
    });

    it('saves null when emptied', () => {
      const { onChange } = renderPanel({ leftOn: 'qty', rightOn: 'level', tolerance: 3 });
      expect(screen.getByRole('textbox', { name: 'Tolerance' })).toHaveValue('3');
      typeTolerance('');
      expect(lastConfig(onChange).tolerance).toBeNull();
    });

    it('flags a text that is not a duration', () => {
      renderPanel({ leftOn: 'trade_time', rightOn: 'quote_time', tolerance: '1 hour' });
      expect(alertText()).toContain('Tolerance "1 hour" is not a duration.');
    });

    it('flags the wrong kind of tolerance', () => {
      const { unmount } = renderPanel({ leftOn: 'trade_time', rightOn: 'quote_time', tolerance: 5 });
      expect(alertText()).toContain('The keys are date-times, so the tolerance must be a duration');
      unmount();
      renderPanel({ leftOn: 'qty', rightOn: 'level', tolerance: '5m' });
      expect(alertText()).toContain('The keys are numbers, so the tolerance must be a number');
    });

    it('flags a negative number', () => {
      renderPanel({ leftOn: 'qty', rightOn: 'level', tolerance: -1 });
      expect(alertText()).toContain('Tolerance must be 0 or more.');
    });
  });

  describe('match columns', () => {
    it('adds a pair from the blank row', () => {
      const { onChange, rerender } = renderPanel();
      fireEvent.change(screen.getByRole('combobox', { name: 'Left match column 1' }), {
        target: { value: 'ticker' },
      });
      const config = lastConfig(onChange);
      expect(config.byLeft).toEqual(['ticker']);
      expect(config._emit).toMatchObject({ byLeft: true });

      rerender(
        <NearestJoinConfiguration
          config={config}
          onChange={onChange}
          toolId="nj1"
          tools={[]}
          wires={[]}
          workflowMeta={{ workflowId: 'wf', name: 'T', description: '', author: '', created: '' } as WorkflowMeta}
        />
      );
      expect(alertText()).toContain('Choose a column on both sides of each match pair.');
      fireEvent.change(screen.getByRole('combobox', { name: 'Right match column 1' }), {
        target: { value: 'symbol' },
      });
      expect(lastConfig(onChange)).toMatchObject({ byLeft: ['ticker'], byRight: ['symbol'] });
      // A new blank row is offered under the pair.
      expect(screen.getByRole('combobox', { name: 'Left match column 2' })).toHaveValue('');
    });

    it('removes a pair', () => {
      const { onChange } = renderPanel({ byLeft: ['ticker', 'qty'], byRight: ['symbol', 'level'] });
      fireEvent.click(screen.getByRole('button', { name: 'Remove match pair 1' }));
      expect(lastConfig(onChange)).toMatchObject({
        byLeft: ['qty'],
        byRight: ['level'],
        _emit: { byLeft: true, byRight: true },
      });
    });

    it('flags match columns of different types', () => {
      renderPanel({ byLeft: ['ticker'], byRight: ['level'] });
      expect(alertText()).toContain('Match columns ticker (String) and level (Float64) have different types.');
    });

    it('allows whole numbers of different sizes', () => {
      mockInputs(
        [{ name: 'g', dtype: 'Int8', nullable: true }] as ColumnSchema[],
        [{ name: 'g', dtype: 'Int64', nullable: true }] as ColumnSchema[]
      );
      renderPanel({ byLeft: ['g'], byRight: ['g'] });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('flags a key used as a match column', () => {
      renderPanel({ leftOn: 'qty', rightOn: 'level', byLeft: ['qty'], byRight: ['level'] });
      expect(alertText()).toContain('A key column cannot also be a match column.');
    });
  });

  it('saves the suffix on blur', () => {
    const { onChange } = renderPanel();
    const box = screen.getByRole('textbox', { name: 'Right Column Suffix' });
    fireEvent.change(box, { target: { value: '_quote' } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(box);
    expect(lastConfig(onChange)).toMatchObject({ rightSuffix: '_quote', _emit: { rightSuffix: true } });
  });

  it('knows which types can be keys', () => {
    expect(['Int8', 'UInt64', 'Float32', 'Decimal'].map(keyKind)).toEqual([
      'number',
      'number',
      'number',
      'number',
    ]);
    expect(['Date', 'Datetime', 'Duration'].map(keyKind)).toEqual(['date', 'datetime', 'duration']);
    expect(['String', 'Boolean', 'Time', 'List', undefined].map(keyKind)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});
