import { describe, expect, it } from 'vitest';
import type { ToolConfig } from '@domain/workflow/entities/workflow';
import { checkGenerateRows, parseInterval } from '../generateRows';

// Row counts the Server works out (and Polars makes) for the same configs;
// see server/tests/test_generate_rows.py.
const count = (config: ToolConfig) => checkGenerateRows(config).count;

describe('checkGenerateRows row count', () => {
  it.each([
    [{}, 10],
    [{ start: 10, end: 1, step: -3 }, 4],
    [{ start: 1, end: 10, step: 4 }, 3],
    [{ start: 5, end: 5, step: -2 }, 1],
    [{ start: 0, end: 0.3, step: 0.1 }, 4],
    [{ start: 0, end: 1, step: 0.3 }, 4],
    [{ start: 0, end: 1000, step: 0.1 }, 10001],
    [{ start: 1, end: 10_000_000 }, 10_000_000],
  ])('numbers %j make %i rows', (config, rows) => {
    expect(count(config as ToolConfig)).toBe(rows);
  });

  it.each([
    [{ kind: 'date', start: '2024-01-31', end: '2024-05-31', step: '1mo' }, 5],
    [{ kind: 'date', start: '2024-01-31', end: '2024-02-28', step: '1mo' }, 1],
    [{ kind: 'date', start: '2024-01-31', end: '2025-01-30', step: '1mo' }, 12],
    [{ kind: 'date', start: '2024-01-31', end: '2024-12-31', step: '1q' }, 4],
    [{ kind: 'date', start: '2024-02-29', end: '2028-02-29', step: '2y' }, 3],
    [{ kind: 'date', start: '2020-02-29', end: '2032-02-28', step: '1y' }, 12],
    [{ kind: 'date', start: '2024-01-01', end: '2024-01-20', step: '1w' }, 3],
    [{ kind: 'date', start: '2024-01-01', end: '2024-12-31' }, 366],
    [{ kind: 'date', start: '0001-01-01', end: '0001-03-01', step: '1d' }, 60],
    [{ kind: 'date', start: '0001-01-01', end: '9999-12-31', step: '1d' }, 3_652_059],
    [{ kind: 'datetime', start: '2024-01-01T09:00', end: '2024-01-01T10:00', step: '15m' }, 5],
    [{ kind: 'datetime', start: '2024-01-31T10:30', end: '2024-04-30T10:00', step: '1mo' }, 3],
    [{ kind: 'datetime', start: '2024-01-01T00:00:58', end: '2024-01-01T00:01:01', step: '1s' }, 4],
    [{ kind: 'datetime', start: '2024-01-01T00:00', end: '2024-01-01T01:00:00', step: '37s' }, 98],
  ])('dates %j make %i rows', (config, rows) => {
    expect(checkGenerateRows(config as ToolConfig)).toEqual({ problem: null, count: rows });
  });
});

describe('parseInterval', () => {
  it('reads one amount and one unit', () => {
    expect(parseInterval('15m')).toEqual({ amount: 15, unit: 'm' });
    expect(parseInterval('3mo')).toEqual({ amount: 3, unit: 'mo' });
    expect(parseInterval('99999d')).toEqual({ amount: 99999, unit: 'd' });
  });

  it.each(['0d', '01d', '100000d', '1w2d', '1ms', '1D', ' 1d', 1, null])('refuses %j', (value) => {
    expect(parseInterval(value)).toBeNull();
  });
});
