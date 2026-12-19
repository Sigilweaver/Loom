import { describe, it, expect } from 'vitest';
import { profileColumn, filterRows, formatRows, isNumericDtype } from '../tableData';

const rows = [
  { id: 1, name: 'a', score: 10 },
  { id: 2, name: 'b', score: null },
  { id: 3, name: 'a', score: 30 },
  { id: 4, name: null, score: 20 },
];

describe('profileColumn', () => {
  it('computes numeric stats and nulls', () => {
    const p = profileColumn(rows, { name: 'score', dtype: 'Int64' });
    expect(p.nullCount).toBe(1);
    expect(p.nullPercent).toBe(25);
    expect(p.distinctCount).toBe(3);
    expect(p.numeric).toEqual({ min: 10, max: 30, mean: 20, median: 20 });
  });

  it('ranks top values for strings', () => {
    const p = profileColumn(rows, { name: 'name', dtype: 'String' });
    expect(p.numeric).toBeNull();
    expect(p.topValues[0]).toEqual({ value: 'a', count: 2 });
    expect(p.distinctCount).toBe(2);
  });

  it('handles empty input', () => {
    const p = profileColumn([], { name: 'x', dtype: 'Float64' });
    expect(p.nullPercent).toBe(0);
    expect(p.numeric).toBeNull();
  });

  it('parses decimal strings', () => {
    const p = profileColumn([{ d: '1.5' }, { d: '2.5' }], { name: 'd', dtype: 'Decimal(10,2)' });
    expect(p.numeric?.median).toBe(2);
    expect(isNumericDtype('Utf8')).toBe(false);
  });
});

describe('filterRows', () => {
  it('matches case-insensitively and ignores nulls', () => {
    expect(filterRows(rows, ['name'], 'A')).toHaveLength(2);
    expect(filterRows(rows, ['name'], '  ')).toHaveLength(4);
  });
});

describe('formatRows', () => {
  const sample = [{ a: 'x,y', b: null }, { a: 'q"z', b: 2 }];
  it('writes CSV with quoting', () => {
    expect(formatRows(sample, ['a', 'b'], 'csv')).toBe('a,b\n"x,y",\n"q""z",2');
  });
  it('writes JSON with nulls', () => {
    expect(JSON.parse(formatRows(sample, ['a', 'b'], 'json'))).toEqual([{ a: 'x,y', b: null }, { a: 'q"z', b: 2 }]);
  });
  it('writes Markdown and escapes pipes', () => {
    const md = formatRows([{ a: 'p|q' }], ['a'], 'markdown');
    expect(md).toBe('| a |\n| --- |\n| p\\|q |');
  });
  it('writes TSV without headers', () => {
    expect(formatRows([{ a: 1, b: 2 }], ['a', 'b'], 'tsv', false)).toBe('1\t2');
  });
});
