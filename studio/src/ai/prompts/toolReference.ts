/**
 * Tool config reference for the workflow agent's system prompt.
 *
 * The examples are data, not prose, so tests can check every key and enum
 * value against `toolConfigSchemas.ts` (which is itself checked against the
 * Server's config models). Display names, socket IDs and allowed values are
 * read from the tool registry and schemas rather than restated by hand.
 */

import { TOOL_DEFINITIONS } from '@data/tools';
import { getToolConfigSchema, type FieldSchema } from '@data/toolConfigSchemas';
import { defaultOutputSocket } from '../tools/toolTypes';

export interface ToolConfigExample {
  /** Internal tool type (the value for `type` in add_tool / build_workflow). */
  type: string;
  /** Example configs in the shape the agent should send. */
  examples: Record<string, unknown>[];
  /** Short guidance appended after the examples. */
  notes?: string;
  /** Schema enum fields whose allowed values are listed after the examples. */
  listEnums?: string[];
}

export const TOOL_CONFIG_EXAMPLES: ToolConfigExample[] = [
  {
    type: 'Input',
    examples: [
      { category: 'file', type: 'csv', source: '/data/sales.csv' },
      { category: 'database', type: 'postgresql', connectionId: 'conn-id-from-list_database_connections', query: 'SELECT id, amount FROM orders' },
    ],
    notes: 'Use exact paths from search_files.',
    listEnums: ['type'],
  },
  {
    type: 'Output',
    examples: [{ type: 'csv', destination: '/data/out/result.csv' }],
    listEnums: ['type'],
  },
  {
    type: 'TextInput',
    examples: [
      {
        columns: [{ name: 'region', type: 'String' }, { name: 'target', type: 'Float64' }, { name: 'start', type: 'Date' }],
        rows: [['North', '1200.5', '2026-01-01'], ['South', '980', '']],
      },
    ],
    notes: 'A table typed into the workflow; no input socket and no file. Cells are text, read as the column type: String, Int64, Float64, Boolean (true/false, yes/no, 1/0) or Date (YYYY-MM-DD). An empty cell is null.',
  },
  {
    type: 'GenerateRows',
    examples: [
      { kind: 'number', start: 1, end: 100, step: 1, columnName: 'id' },
      { kind: 'date', start: '2026-01-01', end: '2026-12-31', step: '1mo', columnName: 'month' },
      { kind: 'datetime', start: '2026-01-01T09:00', end: '2026-01-01T17:00', step: '15m' },
    ],
    notes: 'One column of evenly spaced values; no input socket and no file. Numbers are JSON numbers (Int64 when start, end and step are whole, else Float64; a negative step counts down). Dates are "YYYY-MM-DD" and datetimes "YYYY-MM-DDTHH:MM[:SS]" (no time zone), with step one number and a unit: d, w, mo, q, y, and for datetime also h, m, s. The end is included when the steps land on it. At most 10,000,000 rows.',
    listEnums: ['kind'],
  },
  {
    type: 'Filter',
    examples: [
      { conditions: [{ column: 'age', operator: 'gte', value: '18' }], combinator: 'and' },
      {
        conditions: [{ column: 'status', operator: 'eq', value: 'active' }],
        groups: [{ conditions: [{ column: 'tier', operator: 'eq', value: 'gold' }, { column: 'spend', operator: 'gt', value: '1000' }], combinator: 'or' }],
        combinator: 'and',
      },
    ],
    notes: 'The expression is generated from the conditions; do not write it. Values are strings. Rows that fail go to output-false.',
  },
  {
    type: 'Select',
    examples: [{ columnConfigs: [{ name: 'id' }, { name: 'amt', rename: 'amount', targetType: 'Float64' }, { name: 'notes', selected: false }] }],
    notes: 'Only listed columns with selected=true are kept, in list order. Omit columnConfigs to pass everything through.',
  },
  {
    type: 'Sort',
    examples: [{ sortColumns: [{ column: 'created_at', direction: 'desc' }, { column: 'id', direction: 'asc', nullsFirst: false }] }],
  },
  {
    type: 'Formula',
    examples: [
      { operations: [{ operationId: 'divide', sourceColumn: 'total', params: { mode: 'column', operand: 'qty' }, columnName: 'unit_price' }] },
      { operations: [{ column_name: 'margin', expression: '(pl.col("revenue") - pl.col("cost")) / pl.col("revenue")' }] },
    ],
    notes: 'Prefer structured operations (operationId from the catalog below); use a raw Polars expression only when no operation fits. Reusing an existing column name overwrites it.',
  },
  {
    type: 'Sample',
    examples: [{ mode: 'FirstN', n: 100 }, { mode: 'RandomPercent', percent: 10, seed: 42 }],
    listEnums: ['mode'],
  },
  {
    type: 'TopN',
    examples: [
      { n: 3, order_by: [{ column: 'amount', descending: true }], group_by: ['customer_id'], ties: 'exact' },
      { n: 10, order_by: [{ column: 'price', descending: false }, { column: 'name', descending: false }] },
    ],
    notes: 'Keeps the n best rows of each group (empty group_by: the whole table). Set descending: true on an order_by key for the highest values; descending defaults to false (lowest). Nulls are never top. ties: include also keeps rows tied with the nth row. Output is sorted by group_by then order_by. A column cannot be in both group_by and order_by.',
    listEnums: ['ties'],
  },
  {
    type: 'Bin',
    examples: [
      { column: 'age', method: 'breaks', breaks: [18, 35, 65], output: 'label', outputColumn: 'age_band' },
      { column: 'sales', method: 'quantile', count: 4, groupBy: ['region'], outputColumn: 'quartile' },
      { column: 'price', method: 'equalWidth', count: 10 },
    ],
    notes: 'Adds one column (outputColumn, default "Bin", must be a new name) with the 1-based bin number, or with output: label the interval text such as (18, 35]. column must hold numbers. equalWidth: count equal-width bins from min to max. quantile: count tiles of about equal size; equal values share a tile, so tiles can be empty. breaks: strictly ascending numbers, N breaks make N + 1 bins. Bins are right-closed (a, b] unless leftClosed: true. groupBy applies to equalWidth and quantile only. Nulls and NaN get a null bin.',
    listEnums: ['method', 'output'],
  },
  {
    type: 'Unique',
    examples: [{ columns: ['customer_id'], mode: 'First' }],
    notes: 'Empty columns means all columns. Duplicates go to output-duplicate.',
  },
  {
    type: 'SplitText',
    examples: [
      { column: 'full_name', mode: 'columns', delimiter: ' ', count: 2, extra: 'keep_in_last' },
      { column: 'tags', mode: 'rows', delimiter: ',', skip_empty: true },
    ],
    notes: 'Delimiter is literal text, not a regex. Columns mode adds <column>_1 .. <column>_N (count 1-100) right after the column; these names must not already exist. Rows mode makes one row per piece and keeps the column name.',
    listEnums: ['mode', 'extra'],
  },
  {
    type: 'JSONParse',
    examples: [
      {
        column: 'payload',
        fields: [
          { path: 'customer.id', name: 'customer_id', type: 'integer' },
          { path: 'items.0.price', type: 'float' },
          { path: 'tags', type: 'json' },
        ],
        keep_original: false,
      },
    ],
    notes: 'column must be a String column of JSON text. path is dotted (letters, digits, underscores, hyphens; digit-only parts are array indexes), never JSONPath syntax. name defaults to the path with dots as underscores and must not match an input column. Invalid JSON, missing keys and values that do not fit the type give null. New columns go right after the JSON column. fields[].type is string (default), integer, float, boolean or json.',
  },
  {
    type: 'NearestJoin',
    examples: [
      { leftOn: 'trade_time', rightOn: 'quote_time', byLeft: ['ticker'], byRight: ['ticker'], direction: 'backward', tolerance: '5m' },
      { leftOn: 'reading', rightOn: 'threshold', direction: 'nearest', tolerance: 0.5, allowExactMatches: true },
    ],
    notes: 'Matches each left row to the nearest right row on an ordered key (number, date, date-time or duration, the same kind on both sides). Every left row is kept once, in input order; unmatched rows get nulls. byLeft/byRight are optional exact-match pairs. tolerance is a number for number keys or a duration such as "30m", "2h", "1d" for date and time keys. When right rows tie on the key, the first one wins. One output socket "output"; wire the inputs to input-left and input-right.',
    listEnums: ['direction'],
  },
  {
    type: 'Window',
    examples: [
      {
        group_by: ['customer_id'],
        order_by: [{ column: 'order_date', descending: false }],
        operations: [
          { function: 'running_sum', column: 'amount', output_name: 'amount_to_date' },
          { function: 'lag', column: 'order_date', output_name: 'previous_order', offset: 1 },
          { function: 'moving_average', column: 'amount', output_name: 'amount_avg_3', window_size: 3, min_periods: 1 },
        ],
      },
    ],
    notes: 'Keeps every row and column in the input order and adds one column per operation. Empty group_by is the whole table; empty order_by is the input order. column is not used by row_number. output_name must be new.',
    listEnums: ['operations.function', 'operations.method'],
  },
  {
    type: 'Cleanse',
    examples: [
      { columns: ['name', 'city', 'amount'], trim: 'both', collapse_whitespace: true, case: 'title', blanks_to_null: true, nulls_to_zero: true },
      { all_text_columns: true, trim: 'both', remove_punctuation: true, case: 'lower' },
    ],
    notes: 'Cleans in place: same columns, order and types. Text options change only String columns among those chosen; nulls_to_zero changes only number columns. Order: remove digits/punctuation, trim, collapse, case, then blanks_to_null or nulls_to_blank (not both). trim defaults to "both".',
    listEnums: ['trim', 'case'],
  },
  {
    type: 'Union',
    examples: [{ mode: 'ByName' }],
    notes: 'Connect every input to the single "input" socket.',
  },
  {
    type: 'Join',
    examples: [{ joinType: 'inner', leftKeys: ['customer_id'], rightKeys: ['id'] }],
    notes: 'ALWAYS set leftKeys and rightKeys (same length); empty keys produce a cross join. Wire the inputs to input-left and input-right.',
    listEnums: ['joinType'],
  },
  {
    type: 'FindReplace',
    examples: [
      { column: 'state', findColumn: 'code', replaceColumn: 'name' },
      { column: 'status', findColumn: 'raw', replaceColumn: 'clean', outputColumn: 'status_clean', caseSensitive: false, unmatched: 'null' },
    ],
    notes: 'Wire the data to "input" and the lookup table to "input-lookup". Values of column equal to a findColumn value become the replaceColumn value; the first lookup row wins for repeated finds, nulls never match. Row count and order are unchanged and no lookup column is added. Empty outputColumn overwrites column; different key types are compared as text, and with unmatched keep a replace column of another type makes the result String.',
    listEnums: ['unmatched'],
  },
  {
    type: 'Summarize',
    examples: [{ groupByColumns: ['region'], aggregations: [{ column: 'amount', operation: 'Sum', outputName: 'total_amount' }, { column: 'order_id', operation: 'CountDistinct', outputName: 'orders' }] }],
    notes: 'Output has only the group-by columns and the aggregations.',
    listEnums: ['aggregations.operation'],
  },
  {
    type: 'Pivot',
    examples: [{ index: ['region'], on: 'month', values: 'sales', aggregateFunction: 'sum' }],
    listEnums: ['aggregateFunction'],
  },
  {
    type: 'Unpivot',
    examples: [{ index: ['id'], on: ['q1', 'q2', 'q3', 'q4'], variableName: 'quarter', valueName: 'sales' }],
  },
];

/** Resolve a dotted schema path ("aggregations.operation") to its field. */
export function resolveSchemaField(type: string, path: string): FieldSchema | undefined {
  const schema = getToolConfigSchema(type);
  if (!schema) return undefined;
  const [head, ...rest] = path.split('.');
  let field: FieldSchema | undefined = schema.fields[head!];
  for (const key of rest) {
    if (!field?.items || 'type' in field.items) return undefined;
    field = (field.items as Record<string, FieldSchema>)[key];
  }
  return field;
}

function socketSummary(type: string): string {
  const def = TOOL_DEFINITIONS.find((d) => d.type === type);
  if (!def) return '';
  const inputs = def.sockets.filter((s) => s.direction === 'input').map((s) => s.id);
  const outputs = def.sockets.filter((s) => s.direction === 'output').map((s) => s.id);
  if (inputs.length <= 1 && outputs.length <= 1) return '';
  const defaultOut = defaultOutputSocket(def);
  const fmt = (ids: string[], dflt: string | undefined) => ids.map((id) => (id === dflt ? `${id} (default)` : id)).join(', ');
  return ` Sockets: in ${fmt(inputs, inputs[0]) || 'none'}; out ${fmt(outputs, defaultOut) || 'none'}.`;
}

/** Build the "Tool Config Reference" section of the system prompt. */
export function buildToolConfigReference(): string {
  const lines: string[] = ['## Tool Config Reference', ''];
  lines.push('Use the internal `type` (left) in tool calls. The canvas shows the display name in parentheses. Sockets default to "input" and "output".');
  lines.push('');
  for (const entry of TOOL_CONFIG_EXAMPLES) {
    const def = TOOL_DEFINITIONS.find((d) => d.type === entry.type);
    const display = def && def.name !== def.type ? ` ("${def.name}")` : '';
    const examples = entry.examples.map((e) => `\`${JSON.stringify(e)}\``).join(' or ');
    const enums = (entry.listEnums ?? [])
      .map((path) => {
        const values = resolveSchemaField(entry.type, path)?.enum;
        return values ? ` ${path.split('.').pop()}: ${values.join(', ')}.` : '';
      })
      .join('');
    const notes = entry.notes ? ` ${entry.notes}` : '';
    lines.push(`**${entry.type}**${display}: ${examples}.${enums}${notes}${socketSummary(entry.type)}`);
  }
  lines.push('');
  lines.push('Call get_tool_config_schema for every field of a tool type.');
  return lines.join('\n');
}
