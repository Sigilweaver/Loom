import { describe, expect, it } from 'vitest';
import type { ToolConfig } from '@domain/workflow/entities/workflow';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';
import { cellProblem, readColumns, readRows, textInputProblems } from '../textInput';

const table = (columns: Array<[string, string]>, rows: unknown[][]): ToolConfig =>
  ({ columns: columns.map(([name, type]) => ({ name, type })), rows }) as unknown as ToolConfig;

describe('Text Input cells', () => {
  it.each([
    ['Int64', '42'], ['Int64', '-7'], ['Int64', ' +3 '], ['Int64', String(2n ** 63n - 1n)],
    ['Float64', '1.5'], ['Float64', '.5'], ['Float64', '3.'], ['Float64', '1e3'], ['Float64', '7'],
    ['Boolean', 'TRUE'], ['Boolean', 'no'], ['Boolean', '1'],
    ['Date', '2024-02-29'],
    ['String', '  anything  '],
    ['Int64', ''], ['Date', '   '],
  ])('%s accepts %j', (type, text) => {
    expect(cellProblem(text, type)).toBeNull();
  });

  it.each([
    ['Int64', '1.5', 'is not a whole number'],
    ['Int64', '1,000', 'is not a whole number'],
    ['Int64', '١٢', 'is not a whole number'],
    ['Int64', String(2n ** 63n), 'is too large for a whole number column'],
    ['Float64', 'nan', 'is not a number'],
    ['Float64', '1e999', 'is too large for a number column'],
    ['Boolean', 'maybe', 'is not true or false'],
    ['Date', '2024-1-1', 'is not a date written as YYYY-MM-DD'],
    ['Date', '2023-02-29', 'is not a real date'],
    ['Date', '0000-01-01', 'is not a real date'],
  ])('%s refuses %j', (type, text, reason) => {
    expect(cellProblem(text, type)).toBe(reason);
  });

  it('accepts numbers and booleans written by the assistant', () => {
    expect(cellProblem(5, 'Int64')).toBeNull();
    expect(cellProblem(true, 'Boolean')).toBeNull();
    expect(cellProblem(['a'], 'String')).toBe('must be text');
  });
});

describe('Text Input table checks (match the Server)', () => {
  it('passes the default and a good table', () => {
    expect(textInputProblems(TOOL_DEFAULT_CONFIGS.TextInput)).toEqual([]);
    expect(textInputProblems({})).toEqual([]);
    expect(textInputProblems(table([['a', 'Int64'], ['b', 'Date']], [['1', '2024-01-01'], ['2']]))).toEqual([]);
  });

  it('reports the shape before the cells', () => {
    expect(textInputProblems(table([], []))).toEqual(['Add at least one column']);
    expect(textInputProblems(table([['', 'String'], ['a', 'String'], ['a', 'Int64']], [['x', 'not a number']]))).toEqual([
      'Column 1 has no name',
      "Two columns are named 'a'. Column names must be unique",
    ]);
    expect(textInputProblems(table([['a', 'Datetime']], []))).toEqual([
      "Column 1 has type 'Datetime'. Use one of: String, Int64, Float64, Boolean, Date",
    ]);
    expect(textInputProblems(table([['a', 'String']], [['x', 'y'], ['x', 'y', 'z']]))).toEqual([
      'Row 1 has 2 cells but the table has 1 columns',
    ]);
    expect(textInputProblems({ columns: 'a,b' } as unknown as ToolConfig)).toEqual([
      "'columns' must be a list of columns",
    ]);
  });

  it('names the row and column of each bad cell', () => {
    expect(textInputProblems(table([['n', 'Int64'], ['d', 'Date']], [['1', 'soon'], ['x', '']]))).toEqual([
      "row 1, column 'd': 'soon' is not a date written as YYYY-MM-DD",
      "row 2, column 'n': 'x' is not a whole number",
    ]);
    expect(textInputProblems(table([['t', 'String']], [['x'.repeat(1001)]]))).toEqual([
      "row 1, column 't' is longer than 1000 characters",
    ]);
  });

  it('enforces the size limits', () => {
    const wide = table(Array.from({ length: 101 }, (_, i): [string, string] => [`c${i}`, 'String']), []);
    expect(textInputProblems(wide)).toContain('A Text Input table can have at most 100 columns');
    const tall = table([['a', 'String']], Array.from({ length: 1001 }, () => ['']));
    expect(textInputProblems(tall)).toContain('A Text Input table can have at most 1000 rows');
    const big = table(Array.from({ length: 30 }, (_, i): [string, string] => [`c${i}`, 'String']), Array.from({ length: 700 }, () => []));
    expect(textInputProblems(big)).toContain('A Text Input table can have at most 20000 cells');
  });
});

describe('reading the table for the editor', () => {
  it('pads short rows and shows assistant values as text', () => {
    const config = table([['a', 'Int64'], ['b', 'Boolean'], ['c', 'Nope']], [[5, true], []]);
    expect(readColumns(config).map((c) => c.type)).toEqual(['Int64', 'Boolean', 'String']);
    expect(readRows(config, 3)).toEqual([['5', 'true', ''], ['', '', '']]);
  });
});
