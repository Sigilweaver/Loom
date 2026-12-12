import { describe, it, expect } from 'vitest';
import type { Socket, Tool, ToolConfig, Wire } from '@domain/workflow/entities/workflow';
import {
  describeSummary,
  summarizeIssues,
  validateWorkflow,
  type ValidationIssue,
} from '../workflowValidation';
import { TOOL_DEFAULT_CONFIGS } from '@domain/workflow/constants/toolDefaults';

const input: Socket = { id: 'input', direction: 'input' };
const output: Socket = { id: 'output', direction: 'output' };

const makeTool = (
  id: string,
  type: string,
  config: ToolConfig = {},
  sockets: Socket[] = [input, output]
): Tool => ({ id, type, x: 0, y: 0, config, sockets });

const reader = (id = 'in', config: ToolConfig = { category: 'file', source: '/data/a.csv' }) =>
  makeTool(id, 'Input', config, [output]);
const writer = (id = 'out', config: ToolConfig = { destination: '/data/out.csv' }) =>
  makeTool(id, 'Output', config, [input]);

const wire = (from: string, to: string, fromSocket = 'output', toSocket = 'input'): Wire => ({
  from: { tool: from, socket: fromSocket },
  to: { tool: to, socket: toSocket },
});

const messages = (issues: ValidationIssue[]) => issues.map((i) => i.message);
const forTool = (issues: ValidationIssue[], toolId: string) =>
  issues.filter((i) => i.toolId === toolId);

describe('validateWorkflow', () => {
  it('reports an empty workflow as a warning', () => {
    const issues = validateWorkflow([], []);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('warning');
    expect(issues[0]!.toolId).toBeUndefined();
  });

  it('accepts a complete read to write pipeline', () => {
    const tools = [reader(), writer()];
    expect(validateWorkflow(tools, [wire('in', 'out')])).toEqual([]);
  });

  it('flags a missing Write tool as an error and a missing Read tool as a warning', () => {
    const noWriter = validateWorkflow([reader()], []);
    expect(noWriter.some((i) => i.severity === 'error' && /Write tool/.test(i.message))).toBe(true);

    const noReader = validateWorkflow([makeTool('f', 'Filter'), writer()], [wire('f', 'out')]);
    expect(noReader.some((i) => i.severity === 'warning' && /Read, Text Input or Generate Rows tool/.test(i.message))).toBe(true);
  });

  it('accepts a Text Input tool as the data source and checks its table', () => {
    const typed = (rows: string[][]) =>
      makeTool('in', 'TextInput', { columns: [{ name: 'n', type: 'Int64' }], rows } as unknown as ToolConfig, [output]);
    expect(validateWorkflow([typed([['1']]), writer()], [wire('in', 'out')])).toEqual([]);

    const bad = forTool(validateWorkflow([typed([['x'], ['y']]), writer()], [wire('in', 'out')]), 'in');
    expect(messages(bad)).toEqual([
      "Row 1, column 'n': 'x' is not a whole number. 1 more problem in this table.",
    ]);
  });

  describe('Generate Rows', () => {
    const gen = (config: ToolConfig) => makeTool('g', 'GenerateRows', config, [output]);
    const check = (config: ToolConfig) =>
      messages(forTool(validateWorkflow([gen(config), writer()], [wire('g', 'out')]), 'g'));

    it('is a data source, and its defaults are valid', () => {
      expect(validateWorkflow([gen({ ...TOOL_DEFAULT_CONFIGS.GenerateRows }), writer()], [wire('g', 'out')])).toEqual([]);
      expect(check({})).toEqual([]);
    });

    it('accepts dates and times', () => {
      expect(check({ kind: 'date', start: '2024-01-31', end: '2024-12-31', step: '1mo' })).toEqual([]);
      expect(check({ kind: 'datetime', start: '2024-01-01T09:00', end: '2024-01-01T17:00:30', step: '15m' })).toEqual([]);
    });

    it.each([
      [{ step: 0 }, 'Step cannot be 0.'],
      [{ start: 10, end: 1 }, 'Step is positive but End is less than Start, so the sequence never reaches End. Use a negative step to count down.'],
      [{ start: 1, end: 10, step: -1 }, 'Step is negative but End is greater than Start, so the sequence never reaches End. Use a positive step to count up.'],
      [{ start: '1' }, 'Start must be a number, such as 1 or 0.5.'],
      [{ end: null }, 'End must be a number, such as 1 or 0.5.'],
      [{ columnName: '' }, 'Enter a name for the new column.'],
      [{ kind: 'time' }, "Kind 'time' is not known. Use one of: number, date, datetime."],
      [
        { start: 1, end: 10_000_001 },
        'This would make 10,000,001 rows, more than the limit of 10,000,000. Use a larger step or a shorter range.',
      ],
      [{ kind: 'date', start: '2024-1-1', end: '2024-02-01' }, 'Start must be a date written as YYYY-MM-DD, such as 2026-01-31.'],
      [{ kind: 'date', start: '2024-01-01', end: '2023-02-29' }, "End '2023-02-29' is not a real date."],
      [{ kind: 'date', start: '2024-02-01', end: '2024-01-01' }, 'End is before Start. Dates and times count up only, so swap them.'],
      [
        { kind: 'date', start: '2024-01-01', end: '2024-02-01', step: '1h' },
        'Step must be a whole number from 1 to 99999 followed by one of the units d, w, mo, q, y, such as 1d, 1w, 1mo, 1q or 1y.',
      ],
      [
        { kind: 'datetime', start: '2024-01-01T00:00', end: '2024-01-02T00:00', step: '1ms' },
        'Step must be a whole number from 1 to 99999 followed by one of the units d, w, mo, q, y, h, m, s, such as 1d, 1w, 1mo, 1h, 15m or 30s.',
      ],
      [
        { kind: 'datetime', start: '2024-01-01', end: '2024-01-02T00:00' },
        'Start must be a date and time written as YYYY-MM-DDTHH:MM or YYYY-MM-DDTHH:MM:SS, such as 2026-01-31T09:30.',
      ],
      [
        { kind: 'datetime', start: '2000-01-01T00:00', end: '2001-01-01T00:00', step: '1s' },
        'This would make 31,622,401 rows, more than the limit of 10,000,000. Use a larger step or a shorter range.',
      ],
    ])('refuses %j', (config, message) => {
      expect(check(config as ToolConfig)).toEqual([message]);
    });
  });

  it('flags unconnected required inputs', () => {
    const tools = [reader(), makeTool('sort', 'Sort', { sortColumns: [{ column: 'a' }] }), writer()];
    const issues = validateWorkflow(tools, [wire('sort', 'out')]);
    const sortIssues = forTool(issues, 'sort');
    expect(messages(sortIssues)).toEqual(['The input is not connected.']);
    // Its own output is used, and the reader is the unused one
    expect(forTool(issues, 'in').map((i) => i.message)).toEqual([
      expect.stringContaining('Nothing uses'),
    ]);
  });

  it('names left and right inputs on a join', () => {
    const join = makeTool('join', 'Join', { joinType: 'inner', leftKeys: ['a'], rightKeys: ['a'] }, [
      { id: 'input-left', direction: 'input', type: 'L' },
      { id: 'input-right', direction: 'input', type: 'R' },
      { id: 'output-match', direction: 'output', type: 'J' },
    ]);
    const issues = validateWorkflow(
      [reader(), join, writer()],
      [wire('in', 'join', 'output', 'input-left'), wire('join', 'out', 'output-match')]
    );
    expect(messages(forTool(issues, 'join'))).toEqual(['The right input is not connected.']);
  });

  it('names the data and lookup inputs on a find replace', () => {
    const sockets: Socket[] = [
      { id: 'input', direction: 'input', type: 'D' },
      { id: 'input-lookup', direction: 'input', type: 'L' },
      output,
    ];
    const config = { column: 'a', findColumn: 'f', replaceColumn: 'r' };
    const fr = makeTool('fr', 'FindReplace', config, sockets);
    const lookupOnly = validateWorkflow(
      [reader(), fr, writer()],
      [wire('in', 'fr', 'output', 'input-lookup'), wire('fr', 'out')]
    );
    expect(messages(forTool(lookupOnly, 'fr'))).toEqual(['The data input is not connected.']);
    const dataOnly = validateWorkflow([reader(), fr, writer()], [wire('in', 'fr'), wire('fr', 'out')]);
    expect(messages(forTool(dataOnly, 'fr'))).toEqual(['The lookup input is not connected.']);
  });

  it('flags a loop on every tool taking part in it', () => {
    const tools = [reader(), makeTool('a', 'Filter'), makeTool('b', 'Filter'), writer()];
    const wires = [wire('in', 'a'), wire('a', 'b'), wire('b', 'a'), wire('b', 'out')];
    const issues = validateWorkflow(tools, wires);
    expect(forTool(issues, 'a').some((i) => /loop/.test(i.message))).toBe(true);
    expect(forTool(issues, 'b').some((i) => /loop/.test(i.message))).toBe(true);
    expect(forTool(issues, 'in').some((i) => /loop/.test(i.message))).toBe(false);
    expect(forTool(issues, 'out').some((i) => /loop/.test(i.message))).toBe(false);
  });

  it('flags connections to tools that no longer exist', () => {
    const issues = validateWorkflow([reader(), writer()], [wire('in', 'out'), wire('in', 'ghost')]);
    expect(issues.some((i) => i.severity === 'error' && /does not exist/.test(i.message))).toBe(true);
  });

  describe('required settings', () => {
    const run = (tool: Tool) => {
      const upstream = reader();
      const sink = writer();
      const usable = tool.type === 'Input' || tool.type === 'Output';
      if (usable) return forTool(validateWorkflow([tool], []), tool.id);
      const wires = [wire('in', tool.id), wire(tool.id, 'out')];
      return forTool(validateWorkflow([upstream, tool, sink], wires), tool.id);
    };

    it('requires a file for Read and a destination for Write', () => {
      expect(messages(run(reader('r', { category: 'file', source: '' })))).toContain('Choose a file to read.');
      expect(messages(run(writer('w', { destination: '  ' })))).toContain(
        'Choose where to write the output.'
      );
    });

    it('requires a connection and query for database reads', () => {
      const found = messages(run(reader('db', { category: 'database' })));
      expect(found).toContain('Choose a database connection.');
      expect(found).toContain('Enter the SQL query to read.');
    });

    it('requires sort columns', () => {
      expect(messages(run(makeTool('s', 'Sort', { sortColumns: [] })))).toContain(
        'Choose at least one column to sort by.'
      );
      expect(run(makeTool('s', 'Sort', { sortColumns: [{ column: 'a' }] }))).toEqual([]);
    });

    it('warns (does not error) for an empty filter', () => {
      const issues = run(makeTool('f', 'Filter', { expression: '', conditions: [] }));
      expect(issues).toHaveLength(1);
      expect(issues[0]!.severity).toBe('warning');
      expect(run(makeTool('f', 'Filter', { expression: 'pl.col("a") > 1' }))).toEqual([]);
      expect(
        run(
          makeTool('f', 'Filter', {
            conditionGroup: { type: 'group', children: [{ column: 'a' }] } as unknown as ToolConfig['x'],
          })
        )
      ).toEqual([]);
    });

    it('requires complete formula operations', () => {
      expect(messages(run(makeTool('c', 'Formula', { operations: [] })))).toContain(
        'Add at least one calculation.'
      );
      expect(
        messages(run(makeTool('c', 'Formula', { operations: [{ columnName: 'x', expression: '' }] })))
      ).toContain('Every calculation needs an output column name and an expression.');
      expect(
        run(makeTool('c', 'Formula', { operations: [{ columnName: 'x', expression: 'pl.col("a")' }] }))
      ).toEqual([]);
    });

    it('requires matching join keys unless it is a cross join', () => {
      const sockets: Socket[] = [
        { id: 'input-left', direction: 'input', type: 'L' },
        { id: 'input-right', direction: 'input', type: 'R' },
        { id: 'output-match', direction: 'output', type: 'J' },
      ];
      const joinIssues = (config: ToolConfig) =>
        messages(
          validateWorkflow(
            [reader('l'), reader('r'), makeTool('j', 'Join', config, sockets), writer()],
            [
              wire('l', 'j', 'output', 'input-left'),
              wire('r', 'j', 'output', 'input-right'),
              wire('j', 'out', 'output-match'),
            ]
          ).filter((i) => i.toolId === 'j')
        );
      expect(joinIssues({ joinType: 'inner', leftKeys: [], rightKeys: [] })).toEqual([
        'Choose the key column(s) to join on for both inputs.',
      ]);
      expect(joinIssues({ joinType: 'inner', leftKeys: ['a', 'b'], rightKeys: ['a'] })).toEqual([
        'The left and right inputs need the same number of key columns.',
      ]);
      expect(joinIssues({ joinType: 'cross', leftKeys: [], rightKeys: [] })).toEqual([]);
      expect(joinIssues({ joinType: 'inner', leftKeys: ['a'], rightKeys: ['a'] })).toEqual([]);
    });

    it('rejects the default blank aggregation', () => {
      const blank = makeTool('s', 'Summarize', {
        groupByColumns: [],
        aggregations: [{ column: '', operation: 'Sum', outputName: '' }],
      });
      expect(messages(run(blank))).toContain('Every aggregation needs a column and an operation.');
      const ok = makeTool('s', 'Summarize', {
        groupByColumns: ['g'],
        aggregations: [{ column: 'a', operation: 'Sum', outputName: 'a_sum' }],
      });
      expect(run(ok)).toEqual([]);
    });

    it('requires pivot and unpivot columns', () => {
      expect(messages(run(makeTool('p', 'Pivot', { on: '', values: '', index: [] })))).toHaveLength(2);
      expect(messages(run(makeTool('u', 'Unpivot', { on: [] })))).toEqual([
        'Choose at least one column to unpivot.',
      ]);
    });

    describe('Cleanse', () => {
      const clean = (config: ToolConfig) => run(makeTool('c', 'Cleanse', config));
      const cleanMessages = (config: ToolConfig) => messages(clean(config));

      it('requires columns unless all text columns is on', () => {
        expect(cleanMessages({ columns: [] })).toEqual([
          'Choose the columns to clean, or turn on All text columns.',
        ]);
        expect(cleanMessages({})).toEqual(['Choose the columns to clean, or turn on All text columns.']);
        expect(cleanMessages({ all_text_columns: true, columns: [] })).toEqual([]);
      });

      it('accepts the default options once columns are chosen', () => {
        expect(cleanMessages({ columns: ['a'] })).toEqual([]);
        expect(
          cleanMessages({ columns: ['a'], trim: 'end', case: 'title', collapse_whitespace: true, blanks_to_null: true })
        ).toEqual([]);
      });

      it('refuses blanks to null with nulls to blank', () => {
        const issues = clean({ columns: ['a'], blanks_to_null: true, nulls_to_blank: true });
        expect(issues.map((i) => [i.severity, i.message])).toEqual([
          ['error', 'Blanks to null and Nulls to blank cannot both be on. Turn one of them off.'],
        ]);
      });

      it('warns when no option is on', () => {
        const issues = clean({ columns: ['a'], trim: 'none', case: 'none' });
        expect(issues.map((i) => [i.severity, i.message])).toEqual([
          ['warning', 'No cleaning options are on, so the data passes through unchanged.'],
        ]);
      });

      it('counts nulls to zero as an option for chosen columns only', () => {
        expect(cleanMessages({ columns: ['n'], trim: 'none', nulls_to_zero: true })).toEqual([]);
        expect(cleanMessages({ all_text_columns: true, trim: 'none', nulls_to_zero: true })).toEqual([
          'All text columns chooses only text columns, so Nulls to zero has nothing to change.',
        ]);
      });
    });

    describe('Find Replace', () => {
      const findReplace = (config: ToolConfig) => messages(run(makeTool('t', 'FindReplace', config)));
      const complete = { column: 'state', findColumn: 'code', replaceColumn: 'name' };

      it('asks for the columns with the Studio default', () => {
        expect(findReplace({ ...TOOL_DEFAULT_CONFIGS.FindReplace })).toEqual([
          'Choose the data column to change.',
          'Choose the find and replace columns of the lookup table.',
        ]);
        expect(findReplace({})).toHaveLength(2);
      });

      it('accepts a complete config', () => {
        expect(findReplace(complete)).toEqual([]);
        expect(
          findReplace({ ...complete, outputColumn: 'name', caseSensitive: false, unmatched: 'null' })
        ).toEqual([]);
        expect(findReplace({ ...TOOL_DEFAULT_CONFIGS.FindReplace, ...complete })).toEqual([]);
      });

      it('needs both lookup columns', () => {
        expect(findReplace({ ...complete, replaceColumn: ' ' })).toEqual([
          'Choose the find and replace columns of the lookup table.',
        ]);
      });

      it('refuses a blank new column name and bad options', () => {
        expect(findReplace({ ...complete, outputColumn: '  ' })).toEqual([
          'The new column name is only spaces. Type a name, or leave it empty to change the column in place.',
        ]);
        expect(findReplace({ ...complete, caseSensitive: 'yes' })).toEqual(['Match case must be true or false.']);
        expect(findReplace({ ...complete, unmatched: 'drop' })).toEqual([
          'Values with no match must be keep or null.',
        ]);
      });
    });

    describe('Nearest Join', () => {
      const nearest = (config: ToolConfig) => messages(run(makeTool('nj', 'NearestJoin', config)));
      const keys = { leftOn: 'time', rightOn: 'time' };

      it('asks for the key columns with the Studio default', () => {
        expect(nearest({ ...TOOL_DEFAULT_CONFIGS.NearestJoin })).toEqual([
          'Choose the key column to match on for both inputs.',
        ]);
        expect(nearest({ leftOn: 'time' })).toEqual([
          'Choose the key column to match on for both inputs.',
        ]);
      });

      it('accepts a complete config', () => {
        expect(nearest(keys)).toEqual([]);
        expect(
          nearest({
            ...TOOL_DEFAULT_CONFIGS.NearestJoin,
            ...keys,
            byLeft: ['ticker'],
            byRight: ['symbol'],
            direction: 'nearest',
            tolerance: '1h30m',
            allowExactMatches: false,
          })
        ).toEqual([]);
        expect(nearest({ ...keys, tolerance: 0 })).toEqual([]);
        expect(nearest({ ...keys, tolerance: 2.5 })).toEqual([]);
      });

      it('requires match columns in pairs', () => {
        expect(nearest({ ...keys, byLeft: ['a', 'b'], byRight: ['a'] })).toEqual([
          'The left and right inputs need the same number of match columns.',
        ]);
        expect(nearest({ ...keys, byLeft: ['a'], byRight: [''] })).toEqual([
          'Choose a column on both sides of each match pair.',
        ]);
      });

      it('checks the direction', () => {
        expect(nearest({ ...keys, direction: 'closest' })).toEqual([
          'Direction must be backward, forward or nearest.',
        ]);
      });

      it.each([-1, Number.NaN, '1 hour', '1.5h', '1mo', '', 'pl.col("x")', true])(
        'refuses tolerance %s',
        (tolerance) => {
          expect(nearest({ ...keys, tolerance } as ToolConfig)).toEqual([
            'Tolerance must be a number of 0 or more, or a duration such as 30m, 2h or 1d.',
          ]);
        }
      );
    });

    describe('Top N', () => {
      const topN = (config: ToolConfig) => messages(run(makeTool('t', 'TopN', config)));
      const sales = [{ column: 'sales', descending: true }];

      it('asks for an order column with the Studio default', () => {
        expect(topN({ ...TOOL_DEFAULT_CONFIGS.TopN })).toEqual(['Choose at least one column to order by.']);
        expect(topN({})).toEqual(['Choose at least one column to order by.']);
      });

      it('accepts a complete config', () => {
        expect(topN({ n: 3, order_by: sales, group_by: ['store'], ties: 'include' })).toEqual([]);
        expect(topN({ order_by: sales })).toEqual([]);
      });

      it.each([0, -1, 2.5, null, '3'])('refuses N = %s', (n) => {
        expect(topN({ n, order_by: sales } as ToolConfig)).toEqual([
          'Rows to keep (N) must be a whole number of 1 or more.',
        ]);
      });

      it('requires a column in each order entry', () => {
        expect(topN({ order_by: [{ column: '', descending: true }] })).toEqual([
          'Choose a column for each order entry.',
        ]);
      });

      it('refuses a column used to group and to order', () => {
        expect(topN({ order_by: sales, group_by: ['sales'] })).toEqual([
          'Use a column either to group by or to order by, not both: sales.',
        ]);
      });

      it('checks the ties option', () => {
        expect(topN({ order_by: sales, ties: 'all' })).toEqual(['Ties must be exact or include.']);
        expect(topN({ order_by: sales, ties: 'exact' })).toEqual([]);
      });
    });

    describe('Bin', () => {
      const bin = (config: ToolConfig) => messages(run(makeTool('b', 'Bin', config)));

      it('asks for a column with the Studio default', () => {
        expect(bin({ ...TOOL_DEFAULT_CONFIGS.Bin })).toEqual(['Choose the number column to bin.']);
        expect(bin({})).toEqual(['Choose the number column to bin.']);
      });

      it('accepts complete configs', () => {
        expect(bin({ ...TOOL_DEFAULT_CONFIGS.Bin, column: 'age' })).toEqual([]);
        expect(bin({ column: 'age', method: 'quantile', count: 1000, groupBy: ['g'], output: 'label' })).toEqual([]);
        expect(bin({ column: 'age', method: 'breaks', breaks: [-1, 0, 2.5], leftClosed: true })).toEqual([]);
      });

      it.each([0, 1001, 2.5, null, '4'])('refuses count = %s', (count) => {
        expect(bin({ column: 'age', count } as ToolConfig)).toEqual([
          'Number of bins must be a whole number from 1 to 1000.',
        ]);
      });

      it('does not check the count for break points, or break points for other methods', () => {
        expect(bin({ column: 'age', method: 'breaks', breaks: [1], count: 0 })).toEqual([]);
        expect(bin({ column: 'age', breaks: [3, 1] })).toEqual([]);
      });

      it('checks break points', () => {
        const breaks = (value: unknown) => bin({ column: 'age', method: 'breaks', breaks: value } as ToolConfig);
        expect(breaks([])).toEqual(['Enter at least one break point.']);
        expect(breaks(undefined)).toEqual(['Enter at least one break point.']);
        expect(breaks([1, '2'])).toEqual(['Break points must be numbers.']);
        expect(breaks([1, 1])).toEqual(['Break points must go up from left to right, with no repeats.']);
        expect(breaks([2, 1])).toEqual(['Break points must go up from left to right, with no repeats.']);
        expect(breaks(Array.from({ length: 1000 }, (_, i) => i))).toEqual(['Enter at most 999 break points.']);
        expect(breaks(Array.from({ length: 999 }, (_, i) => i))).toEqual([]);
      });

      it('refuses the binned column as a group, except for break points', () => {
        expect(bin({ column: 'age', groupBy: ['age'] })).toEqual([
          'age is both the column to bin and a group column. Remove it from the groups.',
        ]);
        expect(bin({ column: 'age', method: 'breaks', breaks: [1], groupBy: ['age'] })).toEqual([]);
      });

      it('checks the method, output and new column name', () => {
        expect(bin({ column: 'age', method: 'width' })).toEqual(['Method must be equalWidth, quantile or breaks.']);
        expect(bin({ column: 'age', output: 'text' })).toEqual(['Output must be number or label.']);
        expect(bin({ column: 'age', outputColumn: '' })).toEqual(['Enter a name for the new column.']);
      });
    });

    describe('Window', () => {
      const win = (config: ToolConfig) => messages(run(makeTool('w', 'Window', config)));
      const op = (fields: Record<string, unknown>) => ({ output_name: 'x', ...fields });

      it('requires a calculation', () => {
        expect(win({ group_by: [], order_by: [], operations: [] })).toEqual([
          'Add at least one calculation.',
        ]);
        expect(win({})).toEqual(['Add at least one calculation.']);
      });

      it('accepts a complete config', () => {
        expect(
          win({
            group_by: ['g'],
            order_by: [{ column: 't', descending: true }],
            operations: [
              op({ function: 'running_sum', column: 'v' }),
              { function: 'row_number', output_name: 'n' },
              op({ function: 'moving_sum', column: 'v', output_name: 'm', window_size: 3, min_periods: 3 }),
            ],
          })
        ).toEqual([]);
      });

      it('requires a column except for row number', () => {
        expect(win({ operations: [op({ function: 'lag', column: '' })] })).toEqual([
          'Choose a column for each calculation.',
        ]);
        expect(win({ operations: [op({ function: 'row_number' })] })).toEqual([]);
      });

      it('requires distinct new column names', () => {
        expect(win({ operations: [op({ function: 'row_number', output_name: '' })] })).toEqual([
          'Name the new column of each calculation.',
        ]);
        expect(
          win({ operations: [op({ function: 'row_number' }), op({ function: 'row_number' })] })
        ).toEqual(['Give each new column a different name.']);
      });

      it('checks offsets and window sizes', () => {
        expect(win({ operations: [op({ function: 'lead', column: 'v', offset: 0 })] })).toEqual([
          'Previous and next value offsets must be 1 or more.',
        ]);
        const windowError = ['Moving windows need a size of 1 or more and at most that many minimum values.'];
        expect(win({ operations: [op({ function: 'moving_average', column: 'v', window_size: 0 })] })).toEqual(windowError);
        expect(
          win({ operations: [op({ function: 'moving_average', column: 'v', window_size: 2, min_periods: 3 })] })
        ).toEqual(windowError);
        expect(win({ operations: [op({ function: 'moving_average', column: 'v' })] })).toEqual([]);
      });
    });

    describe('JSON Parse', () => {
      const parse = (config: ToolConfig) => messages(run(makeTool('j', 'JSONParse', config)));
      const city = { path: 'address.city', name: '', type: 'string' };

      it('asks for a column and a field with the Studio default', () => {
        expect(parse({ ...TOOL_DEFAULT_CONFIGS.JSONParse })).toEqual([
          'Choose the column that holds the JSON text.',
          'Add at least one field to pull out.',
        ]);
        expect(parse({})).toEqual([
          'Choose the column that holds the JSON text.',
          'Add at least one field to pull out.',
        ]);
      });

      it('accepts a complete config', () => {
        expect(parse({ column: 'data', fields: [city] })).toEqual([]);
        expect(
          parse({
            column: 'data',
            fields: [{ path: 'items.0.price', type: 'float' }, { path: 'a-b_c', name: 'x', type: 'json' }],
            keep_original: false,
          })
        ).toEqual([]);
      });

      it.each(["a'b", 'a[0]', '$.a', 'a.*', 'a b', 'a..b', '.a', 'a.', 'café'])(
        'refuses the path %s',
        (path) => {
          const [problem, ...rest] = parse({ column: 'data', fields: [{ path }] });
          expect(rest).toEqual([]);
          expect(problem).toMatch(/^Field 1: /);
        }
      );

      it('requires a path', () => {
        expect(parse({ column: 'data', fields: [{ path: '' }] })).toEqual([
          'Field 1: enter a field path, such as address.city.',
        ]);
      });

      it('refuses an unknown type', () => {
        expect(parse({ column: 'data', fields: [{ path: 'a', type: 'date' }] })).toEqual([
          'Field 1: choose a type (string, integer, float, boolean, json).',
        ]);
      });

      it('refuses two fields with the same output name, including default names', () => {
        expect(parse({ column: 'data', fields: [{ path: 'a.b' }, { path: 'a_b' }] })).toEqual([
          'More than one field would be named "a_b". Give each field its own name.',
        ]);
      });

      it('refuses more than 200 fields', () => {
        const fields = Array.from({ length: 201 }, (_, i) => ({ path: 'a', name: `f${i}` }));
        expect(parse({ column: 'data', fields })).toEqual([
          'A JSON Parse tool can pull out at most 200 fields, got 201. Split them over several JSON Parse tools.',
        ]);
        expect(parse({ column: 'data', fields: fields.slice(0, 200) })).toEqual([]);
      });
    });

    describe('Split Text', () => {
      const split = (config: ToolConfig) => messages(run(makeTool('s', 'SplitText', config)));
      const studioDefault: ToolConfig = {
        column: '',
        mode: 'columns',
        delimiter: ',',
        count: 2,
        extra: 'drop',
        keep_original: true,
        trim: true,
        skip_empty: false,
      };

      it('requires a column', () => {
        expect(split(studioDefault)).toEqual(['Choose the column to split.']);
        expect(split({ ...studioDefault, column: '   ' })).toEqual(['Choose the column to split.']);
      });

      it('requires a non-empty delimiter but accepts a space', () => {
        expect(split({ ...studioDefault, column: 'a', delimiter: '' })).toEqual([
          'Enter a delimiter to split on.',
        ]);
        expect(split({ ...studioDefault, column: 'a', delimiter: ' ' })).toEqual([]);
      });

      it('uses the default delimiter and count when they are not saved', () => {
        expect(split({ column: 'a' })).toEqual([]);
      });

      it('requires 1 to 100 columns in columns mode', () => {
        const countError = ['Choose between 1 and 100 new columns.'];
        expect(split({ ...studioDefault, column: 'a', count: 0 })).toEqual(countError);
        expect(split({ ...studioDefault, column: 'a', count: 101 })).toEqual(countError);
        expect(split({ ...studioDefault, column: 'a', count: 2.5 })).toEqual(countError);
        expect(split({ ...studioDefault, column: 'a', count: 1 })).toEqual([]);
        expect(split({ ...studioDefault, column: 'a', count: 100 })).toEqual([]);
      });

      it('ignores the count in rows mode', () => {
        expect(split({ ...studioDefault, column: 'a', mode: 'rows', count: 0 })).toEqual([]);
      });

      it('reports every missing setting at once', () => {
        expect(split({ ...studioDefault, delimiter: '', count: 500 })).toHaveLength(3);
      });
    });
  });

  it('warns when concatenate has fewer than two inputs', () => {
    const union = makeTool('u', 'Union', { mode: 'ByName' }, [{ ...input, multiple: true }, output]);
    const issues = validateWorkflow([reader(), union, writer()], [wire('in', 'u'), wire('u', 'out')]);
    expect(forTool(issues, 'u')).toHaveLength(1);
    expect(forTool(issues, 'u')[0]!.severity).toBe('warning');
  });

  it('warns when two Write tools share a destination', () => {
    const issues = validateWorkflow(
      [reader(), writer('w1'), writer('w2')],
      [wire('in', 'w1'), wire('in', 'w2')]
    );
    expect(forTool(issues, 'w1')).toHaveLength(1);
    expect(forTool(issues, 'w2')).toHaveLength(1);
    expect(forTool(issues, 'w1')[0]!.severity).toBe('warning');
  });

  it('numbers duplicate tool labels and uses the label callback', () => {
    const tools = [reader(), makeTool('f1', 'Filter'), makeTool('f2', 'Filter'), writer()];
    const issues = validateWorkflow(tools, [wire('in', 'f1'), wire('in', 'f2')], {
      toolLabel: (tool) => (tool.type === 'Filter' ? 'Filter' : tool.type),
    });
    expect(forTool(issues, 'f1')[0]!.toolLabel).toBe('Filter 1');
    expect(forTool(issues, 'f2')[0]!.toolLabel).toBe('Filter 2');
  });

  it('lists errors before warnings with unique ids', () => {
    const issues = validateWorkflow([reader('in', { source: '' }), makeTool('f', 'Filter')], []);
    const firstWarning = issues.findIndex((i) => i.severity === 'warning');
    const lastError = issues.map((i) => i.severity).lastIndexOf('error');
    expect(lastError).toBeLessThan(firstWarning);
    expect(new Set(issues.map((i) => i.id)).size).toBe(issues.length);
  });
});

describe('summaries', () => {
  it('counts and describes issues', () => {
    const issues: ValidationIssue[] = [
      { id: '1', severity: 'error', message: 'a' },
      { id: '2', severity: 'error', message: 'b' },
      { id: '3', severity: 'warning', message: 'c' },
    ];
    expect(summarizeIssues(issues)).toEqual({ errors: 2, warnings: 1 });
    expect(describeSummary({ errors: 2, warnings: 1 })).toBe('2 errors, 1 warning');
    expect(describeSummary({ errors: 1, warnings: 0 })).toBe('1 error');
    expect(describeSummary({ errors: 0, warnings: 3 })).toBe('3 warnings');
  });
});
