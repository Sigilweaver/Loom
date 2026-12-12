/**
 * Machine-readable config schemas for each tool type.
 *
 * These describe what configuration fields each tool accepts, their types,
 * valid values, and descriptions.  Useful for:
 * - AI agents (knowing what configs to produce)
 * - Form validation
 * - Documentation generation
 * - Import/export validation
 *
 * Schemas are intentionally kept separate from TOOL_DEFINITIONS to avoid
 * coupling the tool registry to schema concerns.
 */

// -------------------------------------------------------------------
// Schema types
// -------------------------------------------------------------------

export interface FieldSchema {
  /** Human-readable description of the field */
  description: string;
  /** Data type */
  type: 'string' | 'number' | 'boolean' | 'array' | 'object' | 'enum';
  /** Whether the field must be set for the tool to function */
  required?: boolean;
  /** Default value (should match the tool's defaultConfig) */
  default?: unknown;
  /** For enum type - allowed values */
  enum?: readonly string[];
  /** For array type - schema of each element */
  items?: FieldSchema | Record<string, FieldSchema>;
  /** For object type - nested field schemas */
  properties?: Record<string, FieldSchema>;
}

export interface ToolConfigSchema {
  type: string;
  description: string;
  fields: Record<string, FieldSchema>;
}

// -------------------------------------------------------------------
// Schemas
// -------------------------------------------------------------------

const INPUT_SCHEMA: ToolConfigSchema = {
  type: 'Input',
  description: 'Load data from a file or database connection.',
  fields: {
    category: {
      description: 'Source category',
      type: 'enum',
      enum: ['file', 'database'] as const,
      required: true,
    },
    type: {
      description: 'File format or database driver type',
      type: 'enum',
      enum: ['csv', 'parquet', 'excel', 'json', 'ipc', 'avro', 'ods', 'yxdb', 'qvd', 'postgresql', 'mysql', 'mssql', 'sqlite'] as const,
    },
    source: {
      description: 'File path or database URI. Omit for a saved database connectionId.',
      type: 'string',
    },
    has_header: {
      description: 'Whether the first row is a header (CSV/Excel)',
      type: 'boolean',
      default: true,
    },
    separator: {
      description: 'Column delimiter character (CSV only)',
      type: 'string',
      default: ',',
    },
    sheet_name: {
      description: 'Sheet name (Excel/ODS only; alternative to sheet_id)',
      type: 'string',
    },
    sheet_id: {
      description: 'Sheet index (Excel/ODS only; alternative to sheet_name)',
      type: 'number',
      default: 1,
    },
    owner: {
      description: 'Owner of a saved database connection',
      type: 'enum',
      enum: ['client', 'hub', 'server'] as const,
      default: 'client',
    },
    connectionId: {
      description: 'Database connection ID (when category is "database")',
      type: 'string',
    },
    query: {
      description: 'SQL query (when category is "database")',
      type: 'string',
    },
    table: {
      description: 'Table name (when category is "database")',
      type: 'string',
    },
  },
};

const OUTPUT_SCHEMA: ToolConfigSchema = {
  type: 'Output',
  description: 'Write data to a file.',
  fields: {
    type: {
      description: 'Output file format',
      type: 'enum',
      enum: ['csv', 'parquet', 'excel', 'json', 'ipc', 'avro', 'yxdb'] as const,
    },
    destination: {
      description: 'Output file path',
      type: 'string',
      required: true,
    },
    separator: {
      description: 'Column delimiter (CSV only)',
      type: 'string',
      default: ',',
    },
    include_header: {
      description: 'Include header row (CSV only)',
      type: 'boolean',
      default: true,
    },
  },
};

const TEXT_INPUT_SCHEMA: ToolConfigSchema = {
  type: 'TextInput',
  description:
    'A small table typed into the workflow, with no file: a lookup list, test rows or a few parameters. It has no input socket. Every cell is text and is read as its column type; an empty cell is null. At most 100 columns, 1000 rows and 20000 cells.',
  fields: {
    columns: {
      description: 'The columns, in order. Names must be unique and not empty',
      type: 'array',
      items: {
        name: { description: 'Column name', type: 'string', required: true },
        type: {
          description:
            'Column type. Int64 takes whole numbers, Float64 decimals such as 1.5 or 1e3, Boolean true/false, yes/no or 1/0, Date YYYY-MM-DD',
          type: 'enum',
          enum: ['String', 'Int64', 'Float64', 'Boolean', 'Date'] as const,
          required: true,
        },
      },
      default: [{ name: 'Column1', type: 'String' }],
      required: true,
    },
    rows: {
      description:
        'The rows: each a list of cell texts in column order. A row may be shorter than the columns (the rest are null) but not longer',
      type: 'array',
      items: { description: 'One row: a list of cell texts', type: 'array', items: { description: 'Cell text', type: 'string' } },
      default: [['']],
    },
  },
};

const GENERATE_ROWS_SCHEMA: ToolConfigSchema = {
  type: 'GenerateRows',
  description:
    'One column of evenly spaced numbers, dates or date-times from start to end, with no input socket and no file. The end is included when the steps land on it. At most 10,000,000 rows.',
  fields: {
    kind: {
      description: 'number, date or datetime',
      type: 'enum',
      enum: ['number', 'date', 'datetime'] as const,
      default: 'number',
    },
    start: {
      description:
        'First value. kind number: a JSON number (not quoted). kind date: "YYYY-MM-DD". kind datetime: "YYYY-MM-DDTHH:MM" or "YYYY-MM-DDTHH:MM:SS", no time zone',
      type: 'number',
      default: 1,
      required: true,
    },
    end: {
      description: 'Last value, written like start. Must be on or after start for dates; for numbers it is reached by the step sign',
      type: 'number',
      default: 10,
      required: true,
    },
    step: {
      description:
        'kind number: a non-zero JSON number, negative to count down. kind date or datetime: text, one whole number from 1 to 99999 and a unit: d, w, mo, q or y, and for datetime also h, m or s (such as "1d", "1mo", "15m"); default "1d"',
      type: 'number',
      default: 1,
    },
    columnName: {
      description: 'Name of the column',
      type: 'string',
      default: 'Value',
    },
  },
};

const FILTER_SCHEMA: ToolConfigSchema = {
  type: 'Filter',
  description: 'Filter rows based on conditions. Has two outputs: matching rows (True) and non-matching rows (False).',
  fields: {
    mode: {
      description: 'Configuration mode. Do not set manually - it is set automatically.',
      type: 'enum',
      enum: ['Basic', 'Custom'] as const,
      default: 'Basic',
    },
    expression: {
      description: 'Polars filter expression. Auto-generated from conditions - do not set manually.',
      type: 'string',
      default: '',
    },
    conditions: {
      description: 'Filter conditions (Basic mode). Set conditions here and the expression will be auto-generated.',
      type: 'array',
      items: {
        column: { description: 'Column name to filter on', type: 'string', required: true },
        operator: {
          description: 'Comparison operator',
          type: 'enum',
          enum: ['eq', 'neq', 'gt', 'lt', 'gte', 'lte', 'contains', 'not_contains', 'starts_with', 'ends_with', 'is_null', 'is_not_null'] as const,
          required: true,
        },
        value: { description: 'Value to compare against (omit for is_null/is_not_null)', type: 'string' },
      },
      default: [],
    },
    groups: {
      description: 'Sub-groups for complex logic. Each group has its own conditions and combinator. Top-level conditions and groups are combined by the top-level combinator. Example: to express (A) AND (B OR C), put A in conditions and B,C in a group with combinator "or".',
      type: 'array',
      items: {
        conditions: { description: 'Conditions within the group', type: 'array' },
        combinator: { description: 'How to combine conditions within the group (and/or)', type: 'enum', enum: ['and', 'or'] as const },
      },
      default: [],
    },
    combinator: {
      description: 'How to combine top-level conditions and groups',
      type: 'enum',
      enum: ['and', 'or'] as const,
      default: 'and',
    },
  },
};

const SELECT_SCHEMA: ToolConfigSchema = {
  type: 'Select',
  description: 'Select, reorder, rename, or change the type of columns.',
  fields: {
    columnConfigs: {
      description: 'Column configuration array',
      type: 'array',
      items: {
        name: { description: 'Source column name', type: 'string', required: true },
        selected: { description: 'Whether to include this column in output', type: 'boolean', default: true },
        rename: { description: 'New name for the column (optional)', type: 'string' },
        targetType: { description: 'Polars dtype to cast to (optional), e.g. "Int64", "Float64", "String", "Date"', type: 'string' },
        size: { description: 'Size for sized types such as fixed-width strings (optional)', type: 'number' },
      },
      default: [],
    },
  },
};

const SORT_SCHEMA: ToolConfigSchema = {
  type: 'Sort',
  description: 'Sort rows by one or more columns.',
  fields: {
    sortColumns: {
      description: 'Columns to sort by, in priority order',
      type: 'array',
      items: {
        column: { description: 'Column name', type: 'string', required: true },
        direction: { description: 'Sort direction', type: 'enum', enum: ['asc', 'desc'] as const, required: true },
        nullsFirst: { description: 'Place null values before non-null values', type: 'boolean', default: false },
      },
      default: [],
      required: true,
    },
  },
};

const FORMULA_SCHEMA: ToolConfigSchema = {
  type: 'Formula',
  description: 'Create or transform columns using Polars expressions.',
  fields: {
    operations: {
      description: 'List of formula operations to apply',
      type: 'array',
      items: {
        operationId: { description: 'Structured operation id from the formula catalog (preferred). Studio generates expression and column_name from it.', type: 'string' },
        sourceColumn: { description: 'Input column for a structured operation', type: 'string' },
        params: { description: 'Parameters for a structured operation, keyed by the catalog parameter name', type: 'object' },
        columnName: { description: 'Output column for a structured operation (generated when omitted)', type: 'string' },
        expression: { description: 'Polars expression that produces the column value (raw mode)', type: 'string' },
        column_name: { description: 'Name of the output column (raw mode; new or existing to overwrite)', type: 'string' },
      },
      default: [],
    },
    expression: {
      description: 'Single expression (legacy, prefer operations array)',
      type: 'string',
      default: '',
    },
    column_name: {
      description: 'Single column name (legacy, prefer operations array)',
      type: 'string',
      default: '',
    },
  },
};

const SAMPLE_SCHEMA: ToolConfigSchema = {
  type: 'Sample',
  description: 'Take a sample of rows from the data.',
  fields: {
    mode: {
      description: 'Sampling mode',
      type: 'enum',
      enum: ['FirstN', 'LastN', 'EveryN', 'Random', 'RandomPercent', 'FirstPercent'] as const,
      default: 'FirstN',
      required: true,
    },
    n: {
      description: 'Number of rows (FirstN, LastN, Random) or interval (EveryN)',
      type: 'number',
      default: 100,
    },
    percent: {
      description: 'Percentage of rows (RandomPercent or FirstPercent)',
      type: 'number',
      default: 10.0,
    },
    offset: {
      description: 'Starting row offset (EveryN)',
      type: 'number',
      default: 0,
    },
    seed: {
      description: 'Random seed for reproducibility (Random/RandomPercent modes)',
      type: 'number',
      default: null as unknown as undefined,
    },
  },
};

const TOP_N_SCHEMA: ToolConfigSchema = {
  type: 'TopN',
  description:
    'Keep the n rows with the highest (or lowest) values, for the whole table or per group. Output rows are sorted by the group columns, then best first.',
  fields: {
    n: {
      description: 'Rows to keep per group, 1 or more',
      type: 'number',
      default: 5,
    },
    order_by: {
      description: 'What "top" means; at least one. descending: true keeps the highest values. Nulls always sort last, so a null is never top',
      type: 'array',
      items: {
        column: { description: 'Column name', type: 'string', required: true },
        descending: { description: 'Largest first (true keeps the highest values)', type: 'boolean', default: false },
      },
      default: [],
      required: true,
    },
    group_by: {
      description: 'Columns that form the groups; empty means the whole table. Must not repeat an order_by column',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
    },
    ties: {
      description: 'exact keeps exactly n rows per group (ties in input order); include also keeps every row tied with the nth row, so a group can return more than n',
      type: 'enum',
      enum: ['exact', 'include'] as const,
      default: 'exact',
    },
  },
};

const BIN_SCHEMA: ToolConfigSchema = {
  type: 'Bin',
  description:
    'Add a column with the bin or tile each row\'s number falls in. Rows, their order and the other columns are unchanged.',
  fields: {
    column: { description: 'The number column to bin', type: 'string', required: true },
    method: {
      description: 'equalWidth: count bins of equal width from the smallest to the largest value. quantile: count tiles with about the same number of rows (equal values share a tile, so with many repeats some tiles are empty and numbers skip). breaks: bins between the given break points',
      type: 'enum',
      enum: ['equalWidth', 'quantile', 'breaks'] as const,
      default: 'equalWidth',
    },
    count: {
      description: 'Bins or tiles for equalWidth and quantile, 1 to 1000',
      type: 'number',
      default: 4,
    },
    breaks: {
      description: 'For breaks: strictly ascending numbers. N breaks make N + 1 bins; values up to the first break are bin 1, values past the last are bin N + 1',
      type: 'array',
      items: { description: 'Break point', type: 'number' },
      default: [],
    },
    groupBy: {
      description: 'equalWidth and quantile bins are computed within each group (empty: the whole table). Not used by breaks. Must not include column',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
    },
    output: {
      description: 'number: the 1-based bin number. label: the interval as text, such as (0, 10]',
      type: 'enum',
      enum: ['number', 'label'] as const,
      default: 'number',
    },
    outputColumn: {
      description: 'Name of the new column; must not already be an input column',
      type: 'string',
      default: 'Bin',
    },
    leftClosed: {
      description: 'Bins include their left edge [a, b) instead of their right edge (a, b]',
      type: 'boolean',
      default: false,
    },
  },
};

const UNIQUE_SCHEMA: ToolConfigSchema = {
  type: 'Unique',
  description: 'Deduplicate rows. Has two outputs: unique rows and duplicate rows.',
  fields: {
    columns: {
      description: 'Columns to check for uniqueness (empty = all columns)',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
    },
    mode: {
      description: 'Whether to keep the first occurrence or only strictly unique values',
      type: 'enum',
      enum: ['First', 'Strict'] as const,
      default: 'First',
    },
  },
};

const JSON_PARSE_SCHEMA: ToolConfigSchema = {
  type: 'JSONParse',
  description:
    'Pull fields out of a text column that holds one JSON object per row, into new columns placed right after it. Invalid JSON, a missing key, a JSON null or a value that does not fit the type gives null.',
  fields: {
    column: {
      description: 'The String column holding the JSON text',
      type: 'string',
      required: true,
    },
    fields: {
      description: 'The values to pull out, 1 to 200',
      type: 'array',
      items: {
        path: {
          description: 'Dotted path such as address.city or items.0.price: letters, digits, underscores and hyphens, digit-only parts are array indexes',
          type: 'string',
          required: true,
        },
        name: {
          description: 'New column name; empty means the path with dots replaced by underscores. Must not match an input column',
          type: 'string',
          default: '',
        },
        type: {
          description: 'string, integer (Int64), float (Float64), boolean, or json (objects and arrays as JSON text)',
          type: 'enum',
          enum: ['string', 'integer', 'float', 'boolean', 'json'] as const,
          default: 'string',
        },
      },
      default: [],
      required: true,
    },
    keep_original: {
      description: 'Keep the JSON column alongside the new ones',
      type: 'boolean',
      default: true,
    },
  },
};

const SPLIT_TEXT_SCHEMA: ToolConfigSchema = {
  type: 'SplitText',
  description:
    'Split one text column by a literal delimiter, into numbered columns (<column>_1 .. <column>_N) or into one row per piece.',
  fields: {
    column: {
      description: 'The column to split (non-text columns are split as text)',
      type: 'string',
      required: true,
    },
    mode: {
      description: '"columns" makes count new columns <column>_1.._N; "rows" makes one row per piece and keeps the column name',
      type: 'enum',
      enum: ['columns', 'rows'] as const,
      default: 'columns',
    },
    delimiter: {
      description: 'Literal text to split on (not a regex), for example "," or " - "',
      type: 'string',
      default: ',',
      required: true,
    },
    count: {
      description: 'Columns mode: number of new columns, 1 to 100. Missing pieces are null',
      type: 'number',
      default: 2,
    },
    extra: {
      description: 'Columns mode: pieces beyond count are dropped, or kept (unsplit) in the last column',
      type: 'enum',
      enum: ['drop', 'keep_in_last'] as const,
      default: 'drop',
    },
    keep_original: {
      description: 'Columns mode: keep the original column alongside the new ones',
      type: 'boolean',
      default: true,
    },
    trim: {
      description: 'Strip leading and trailing whitespace from each piece',
      type: 'boolean',
      default: true,
    },
    skip_empty: {
      description: 'Rows mode: drop empty pieces (a value with no pieces left stays one row with null)',
      type: 'boolean',
      default: false,
    },
  },
};

const CLEANSE_SCHEMA: ToolConfigSchema = {
  type: 'Cleanse',
  description:
    'Clean many columns at once, in place: trim and collapse whitespace, remove digits or punctuation, change case, and swap blanks and nulls. Column names, order and types do not change.',
  fields: {
    columns: {
      description: 'Columns to clean (required unless all_text_columns is true). Text options apply to the String columns among them, nulls_to_zero to the number columns; other types are left as they are',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
    },
    all_text_columns: {
      description: 'Clean every String column of the input instead of the columns list',
      type: 'boolean',
      default: false,
    },
    trim: {
      description: 'Strip whitespace from both ends, the start, the end, or not at all',
      type: 'enum',
      enum: ['none', 'both', 'start', 'end'] as const,
      default: 'both',
    },
    collapse_whitespace: {
      description: 'Replace each run of whitespace inside the text with one space',
      type: 'boolean',
      default: false,
    },
    remove_digits: {
      description: 'Remove the digits 0-9 (before trimming)',
      type: 'boolean',
      default: false,
    },
    remove_punctuation: {
      description: 'Remove ASCII punctuation such as . , ! ? - \' " ( ) (before trimming)',
      type: 'boolean',
      default: false,
    },
    case: {
      description: 'Change the case after trimming and collapsing',
      type: 'enum',
      enum: ['none', 'upper', 'lower', 'title'] as const,
      default: 'none',
    },
    blanks_to_null: {
      description: 'Last step: an empty string becomes null. Not with nulls_to_blank',
      type: 'boolean',
      default: false,
    },
    nulls_to_blank: {
      description: 'Last step: a null text value becomes an empty string. Not with blanks_to_null',
      type: 'boolean',
      default: false,
    },
    nulls_to_zero: {
      description: 'Number columns: a null becomes 0 of the column type',
      type: 'boolean',
      default: false,
    },
  },
};

const WINDOW_SCHEMA: ToolConfigSchema = {
  type: 'Window',
  description:
    'Add columns computed over ordered rows of each group: running totals, row numbers, previous/next values, ranks and moving windows. Keeps every row in its input order.',
  fields: {
    group_by: {
      description: 'Columns that form the groups; empty means the whole table is one group',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
    },
    order_by: {
      description: 'Row order inside each group; empty means the input order. Nulls sort last',
      type: 'array',
      items: {
        column: { description: 'Column name', type: 'string', required: true },
        descending: { description: 'Sort this key from largest to smallest', type: 'boolean', default: false },
      },
      default: [],
    },
    operations: {
      description: 'Calculations, one new column each',
      type: 'array',
      items: {
        function: {
          description: 'running_sum, running_mean and running_count go from the first row of the group to this one; row_number is 1..N; lag/lead take the value offset rows before/after (null past the group edge); rank ranks the column within the group; moving_average and moving_sum cover this row and the window_size - 1 rows before it',
          type: 'enum',
          enum: ['running_sum', 'running_mean', 'running_count', 'row_number', 'lag', 'lead', 'rank', 'moving_average', 'moving_sum'] as const,
          required: true,
        },
        column: { description: 'Input column (not used by row_number). running_sum, running_mean, moving_average and moving_sum need a number column', type: 'string' },
        output_name: { description: 'Name of the new column; must not already exist', type: 'string', required: true },
        offset: { description: 'lag/lead: how many rows back or ahead, 1 or more', type: 'number', default: 1 },
        method: { description: 'rank: how ties are ranked', type: 'enum', enum: ['ordinal', 'dense', 'min'] as const, default: 'min' },
        descending: { description: 'rank: rank the largest value first', type: 'boolean', default: false },
        window_size: { description: 'moving_average/moving_sum: rows in the window, 1 or more', type: 'number', default: 3 },
        min_periods: { description: 'moving_average/moving_sum: values needed before a result is given, 1 to window_size (null means window_size)', type: 'number' },
      },
      default: [],
      required: true,
    },
  },
};

const UNION_SCHEMA: ToolConfigSchema = {
  type: 'Union',
  description: 'Combine multiple datasets vertically (stack rows). Accepts multiple inputs.',
  fields: {
    mode: {
      description: 'How to match columns across inputs',
      type: 'enum',
      enum: ['ByName', 'ByPosition'] as const,
      default: 'ByName',
      required: true,
    },
  },
};

const JOIN_SCHEMA: ToolConfigSchema = {
  type: 'Join',
  description: 'Join two datasets on matching key columns. Has three outputs: left-only, matched, and right-only rows.',
  fields: {
    joinType: {
      description: 'Type of join',
      type: 'enum',
      enum: ['inner', 'left', 'right', 'outer', 'cross'] as const,
      default: 'inner',
      required: true,
    },
    leftKeys: {
      description: 'Key columns from the left (L) input',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
      required: true,
    },
    rightKeys: {
      description: 'Key columns from the right (R) input',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
      required: true,
    },
    rightSuffix: {
      description: 'Suffix added to right-input columns whose names collide with left-input columns',
      type: 'string',
      default: '_right',
    },
  },
};

const FIND_REPLACE_SCHEMA: ToolConfigSchema = {
  type: 'FindReplace',
  description:
    'Replace values in one column of the data (input, D) with values from a lookup table (input-lookup, L). Every data row is kept, in order; no lookup column is added.',
  fields: {
    column: {
      description: 'Data column whose values are replaced',
      type: 'string',
      default: '',
      required: true,
    },
    findColumn: {
      description: 'Lookup column holding the values to find. If a value is listed more than once, the first row wins',
      type: 'string',
      default: '',
      required: true,
    },
    replaceColumn: {
      description: 'Lookup column holding the replacement values',
      type: 'string',
      default: '',
      required: true,
    },
    outputColumn: {
      description: 'Empty overwrites column in place; a name adds the result as a new column at the end (must not already exist)',
      type: 'string',
      default: '',
    },
    caseSensitive: {
      description: 'false compares lowercase text',
      type: 'boolean',
      default: true,
    },
    unmatched: {
      description: 'keep leaves values with no match unchanged; null sets them to null',
      type: 'enum',
      enum: ['keep', 'null'] as const,
      default: 'keep',
    },
  },
};

const NEAREST_JOIN_SCHEMA: ToolConfigSchema = {
  type: 'NearestJoin',
  description:
    'Match each left row to the right row whose key is nearest (by number, date, date-time or duration). Every left row is kept once, in input order; one output.',
  fields: {
    leftOn: {
      description: 'Ordered key column of the left (L) input: a number, date, date-time or duration',
      type: 'string',
      default: '',
      required: true,
    },
    rightOn: {
      description: 'Ordered key column of the right (R) input, the same kind as leftOn',
      type: 'string',
      default: '',
      required: true,
    },
    byLeft: {
      description: 'Optional left columns that must equal byRight (pairs, same length)',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
    },
    byRight: {
      description: 'Optional right columns that must equal byLeft (pairs, same length)',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
    },
    direction: {
      description: 'backward: last right key at or before the left key; forward: first at or after; nearest: closest either way',
      type: 'enum',
      enum: ['backward', 'forward', 'nearest'] as const,
      default: 'backward',
    },
    tolerance: {
      description: 'Optional largest distance: a number for number keys, or a duration such as "30m", "2h", "1d" or "1h30m" (units w, d, h, m, s, ms, us) for date, date-time and duration keys. null for none',
      type: 'string',
      default: null,
    },
    allowExactMatches: {
      description: 'Whether equal keys match',
      type: 'boolean',
      default: true,
    },
    rightSuffix: {
      description: 'Suffix added to right columns whose names clash with left columns',
      type: 'string',
      default: '_right',
    },
  },
};

const SUMMARIZE_SCHEMA: ToolConfigSchema = {
  type: 'Summarize',
  description: 'Group rows and compute aggregate statistics.',
  fields: {
    groupByColumns: {
      description: 'Columns to group by',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      default: [],
    },
    aggregations: {
      description: 'Aggregation operations to compute per group',
      type: 'array',
      items: {
        column: { description: 'Column to aggregate', type: 'string', required: true },
        operation: {
          description: 'Aggregation function',
          type: 'enum',
          enum: ['Sum', 'Mean', 'Min', 'Max', 'Count', 'CountDistinct', 'First', 'Last', 'Median', 'Std', 'Var', 'Concat'] as const,
          required: true,
        },
        outputName: { description: 'Name for the result column', type: 'string', required: true },
      },
      required: true,
    },
    includeNulls: {
      description: 'Whether to include null values in group-by columns',
      type: 'boolean',
      default: false,
    },
  },
};

const PIVOT_SCHEMA: ToolConfigSchema = {
  type: 'Pivot',
  description: 'Reshape data from long to wide format.',
  fields: {
    on: {
      description: 'Column whose unique values become new column headers',
      type: 'string',
      required: true,
    },
    index: {
      description: 'Columns to keep as row identifiers',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      required: true,
    },
    values: {
      description: 'Column whose values fill the new columns',
      type: 'string',
      required: true,
    },
    aggregateFunction: {
      description: 'Aggregation function for conflicting values',
      type: 'enum',
      enum: ['first', 'last', 'sum', 'mean', 'median', 'min', 'max', 'len'] as const,
      default: 'first',
    },
  },
};

const UNPIVOT_SCHEMA: ToolConfigSchema = {
  type: 'Unpivot',
  description: 'Reshape data from wide to long format.',
  fields: {
    on: {
      description: 'Columns to unpivot (their names become values in the variable column)',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
      required: true,
    },
    index: {
      description: 'Columns to keep as identifiers (not unpivoted)',
      type: 'array',
      items: { description: 'Column name', type: 'string' },
    },
    variableName: {
      description: 'Name of the new column containing original column names',
      type: 'string',
      default: 'variable',
    },
    valueName: {
      description: 'Name of the new column containing the values',
      type: 'string',
      default: 'value',
    },
  },
};

// -------------------------------------------------------------------
// Registry
// -------------------------------------------------------------------

const SCHEMAS: ToolConfigSchema[] = [
  INPUT_SCHEMA,
  OUTPUT_SCHEMA,
  TEXT_INPUT_SCHEMA,
  GENERATE_ROWS_SCHEMA,
  FILTER_SCHEMA,
  SELECT_SCHEMA,
  SORT_SCHEMA,
  FORMULA_SCHEMA,
  SAMPLE_SCHEMA,
  TOP_N_SCHEMA,
  BIN_SCHEMA,
  UNIQUE_SCHEMA,
  SPLIT_TEXT_SCHEMA,
  JSON_PARSE_SCHEMA,
  WINDOW_SCHEMA,
  CLEANSE_SCHEMA,
  UNION_SCHEMA,
  JOIN_SCHEMA,
  NEAREST_JOIN_SCHEMA,
  FIND_REPLACE_SCHEMA,
  SUMMARIZE_SCHEMA,
  PIVOT_SCHEMA,
  UNPIVOT_SCHEMA,
];

const schemasByType = new Map<string, ToolConfigSchema>(
  SCHEMAS.map((s) => [s.type, s]),
);

/**
 * Get the config schema for a specific tool type.
 * Returns undefined if the tool type has no schema defined.
 */
export function getToolConfigSchema(type: string): ToolConfigSchema | undefined {
  return schemasByType.get(type);
}

/**
 * Get all tool config schemas.
 */
export function getAllToolConfigSchemas(): ToolConfigSchema[] {
  return SCHEMAS;
}

/**
 * List available tool types with their descriptions.
 */
export function listToolTypes(): Array<{ type: string; description: string }> {
  return SCHEMAS.map((s) => ({ type: s.type, description: s.description }));
}
