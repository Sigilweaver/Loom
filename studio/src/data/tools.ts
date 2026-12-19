import { ToolDefinition } from '../domain/workflow/entities/workflow';
import { 
  FileInput, 
  FileDown, 
  Filter, 
  CheckSquare, 
  ArrowUpDown, 
  Calculator, 
  Layers, 
  Sigma,
  FlaskRound,
  Fingerprint,
  CornerRightDown,
  CornerLeftUp,
  Scissors,
  TrendingUp,
  BrushCleaning,
  Table2,
  Trophy,
  Replace,
  ChartColumn,
  ListOrdered,
  Braces,
  Magnet,
} from 'lucide-react';
import { SigilweaverIcon } from '../components/icons/SigilweaverIcon';
import { CommonSockets, FilterSockets, FindReplaceSockets, JoinSockets, UnionSockets, UniqueSockets } from '../domain/workflow/constants/socketIds';
import { TOOL_DEFAULT_CONFIGS } from '../domain/workflow/constants/toolDefaults';
import type { ToolType } from '../domain/workflow/constants/toolTypes';

const DOCS_BASE_URL = 'https://sigilweaver.app/loom/docs/user';

/** Each tool's type must be one of TOOL_TYPES. */
export const TOOL_DEFINITIONS: Array<ToolDefinition & { type: ToolType }> = [
  // Connect Tools
  {
    type: 'Input',
    name: 'Read',
    description: 'Load data from a file (CSV, Excel, Parquet, JSON and more) or a database query.',
    keywords: ['input', 'load', 'open', 'import', 'source', 'file', 'csv', 'excel', 'xlsx', 'parquet', 'json', 'database', 'sql', 'query', 'postgres', 'mysql', 'sqlite', 'yxdb', 'qvd', 'avro', 'ods'],
    icon: FileInput,
    category: 'connect',
    defaultConfig: TOOL_DEFAULT_CONFIGS.Input,
    sockets: [
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/input-output/input`,
  },
  {
    type: 'TextInput',
    name: 'Text Input',
    description: 'Type a small table by hand: a lookup list, test rows or a few parameters.',
    keywords: ['manual', 'enter data', 'typed', 'inline', 'paste', 'literal', 'values', 'constant', 'lookup list', 'test data'],
    icon: Table2,
    category: 'connect',
    defaultConfig: TOOL_DEFAULT_CONFIGS.TextInput,
    sockets: [
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/input-output/text-input`,
  },
  {
    type: 'GenerateRows',
    name: 'Generate Rows',
    description: 'Make one column of evenly spaced numbers, dates or times, such as 1 to 100 or every day of a year.',
    keywords: ['sequence', 'series', 'range', 'calendar', 'dates', 'numbers', 'row numbers', 'date range', 'time series', 'generate'],
    icon: ListOrdered,
    category: 'connect',
    defaultConfig: TOOL_DEFAULT_CONFIGS.GenerateRows,
    sockets: [
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/input-output/generate-rows`,
  },
  {
    type: 'Output',
    name: 'Write',
    description: 'Save the data to a file: CSV, Excel, Parquet, JSON and more.',
    keywords: ['output', 'save', 'export', 'write', 'sink', 'file', 'csv', 'excel', 'xlsx', 'parquet', 'json', 'download'],
    icon: FileDown,
    category: 'connect',
    defaultConfig: TOOL_DEFAULT_CONFIGS.Output,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/input-output/output`,
  },
  
  // Compute Tools
  {
    type: 'Filter',
    name: 'Filter',
    description: 'Split rows into those that meet a condition (T) and those that do not (F).',
    keywords: ['where', 'condition', 'keep rows', 'remove rows', 'exclude', 'include', 'if', 'criteria', 'subset', 'split'],
    icon: Filter,
    category: 'compute',
    defaultConfig: TOOL_DEFAULT_CONFIGS.Filter,
    sockets: [
      { id: FilterSockets.INPUT, direction: 'input' },
      { id: FilterSockets.OUTPUT_TRUE, direction: 'output', type: 'T' },
      { id: FilterSockets.OUTPUT_FALSE, direction: 'output', type: 'F' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/filter`,
  },
  {
    type: 'Select',
    name: 'Schema',
    description: 'Choose, rename, reorder and change the type of columns.',
    keywords: ['select', 'columns', 'fields', 'rename', 'reorder', 'drop columns', 'remove columns', 'keep columns', 'cast', 'convert type', 'data type', 'schema'],
    icon: CheckSquare,
    category: 'compute',
    defaultConfig: TOOL_DEFAULT_CONFIGS.Select,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/select`,
  },
  {
    type: 'Sort',
    name: 'Sort',
    description: 'Order rows by one or more columns, ascending or descending.',
    keywords: ['order by', 'arrange', 'ascending', 'descending', 'rank order'],
    icon: ArrowUpDown,
    category: 'compute',
    blocking: true,
    defaultConfig: TOOL_DEFAULT_CONFIGS.Sort,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/sort`,
  },
  {
    type: 'Formula',
    name: 'Calculate',
    description: 'Add a new column or change one with a calculation or expression.',
    keywords: ['formula', 'expression', 'calculated column', 'derived column', 'new column', 'compute', 'math', 'if then else', 'case when', 'with column', 'mutate'],
    icon: Calculator,
    category: 'compute',
    defaultConfig: TOOL_DEFAULT_CONFIGS.Formula,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/formula`,
  },
  {
    type: 'Sample',
    name: 'Sample',
    description: 'Keep a subset of rows: the first or last N, every Nth, or a random sample.',
    keywords: ['head', 'tail', 'limit', 'first rows', 'last rows', 'random', 'subset', 'take', 'every nth', 'percent'],
    icon: FlaskRound,
    category: 'compute',
    defaultConfig: TOOL_DEFAULT_CONFIGS.Sample,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/sample`,
  },
  {
    type: 'TopN',
    name: 'Top N',
    description: 'Keep the N rows with the highest or lowest values, overall or in each group.',
    keywords: ['top n', 'bottom n', 'largest', 'smallest', 'highest', 'lowest', 'best', 'limit per group'],
    icon: Trophy,
    category: 'compute',
    blocking: true,
    defaultConfig: TOOL_DEFAULT_CONFIGS.TopN,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/top-n`,
  },
  {
    type: 'Bin',
    name: 'Bin',
    description: 'Add a column that puts each number into a band or tile: equal width, quantiles or your own break points.',
    keywords: ['bucket', 'band', 'range', 'histogram', 'quantile', 'quartile', 'decile', 'percentile', 'tile', 'ntile', 'cut', 'group numbers', 'discretize'],
    icon: ChartColumn,
    category: 'compute',
    blocking: true,
    defaultConfig: TOOL_DEFAULT_CONFIGS.Bin,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/bin`,
  },
  {
    type: 'Unique',
    name: 'Unique',
    description: 'Remove duplicate rows by the columns you choose (all by default): the first of each value goes to U and repeats to D, or in Strict mode only values that appear once go to U.',
    keywords: ['dedupe', 'deduplicate', 'distinct', 'duplicates', 'remove duplicates', 'unique rows', 'drop duplicates'],
    icon: Fingerprint,
    category: 'compute',
    blocking: true,
    defaultConfig: TOOL_DEFAULT_CONFIGS.Unique,
    sockets: [
      { id: UniqueSockets.INPUT, direction: 'input' },
      { id: UniqueSockets.OUTPUT_UNIQUE, direction: 'output', type: 'U' },
      { id: UniqueSockets.OUTPUT_DUPLICATE, direction: 'output', type: 'D' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/unique`,
  },
  {
    type: 'SplitText',
    name: 'Split Text',
    description: 'Split a text column on a delimiter into new columns or into one row per piece.',
    keywords: ['text to columns', 'split to rows', 'delimiter', 'separate', 'explode', 'tokenize', 'string split', 'comma separated'],
    icon: Scissors,
    category: 'compute',
    defaultConfig: {
      column: '',
      mode: 'columns',
      delimiter: ',',
      count: 2,
      extra: 'drop',
      keep_original: true,
      trim: true,
      skip_empty: false,
    },
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/split-text`,
  },
  {
    type: 'JSONParse',
    name: 'JSON Parse',
    description: 'Pull values out of a column of JSON text into new columns.',
    keywords: ['json', 'parse', 'extract', 'nested', 'unnest', 'flatten', 'field', 'object', 'struct'],
    icon: Braces,
    category: 'compute',
    defaultConfig: TOOL_DEFAULT_CONFIGS.JSONParse,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/json-parse`,
  },
  {
    type: 'Window',
    name: 'Window',
    description: 'Add running totals, row numbers, ranks, moving averages, or previous and next values, per group.',
    keywords: ['running total', 'cumulative sum', 'row number', 'rank', 'lag', 'lead', 'previous row', 'next row', 'moving average', 'rolling', 'over partition', 'multi-row formula'],
    icon: TrendingUp,
    category: 'compute',
    blocking: true,
    defaultConfig: {
      group_by: [],
      order_by: [],
      operations: [],
    },
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/window`,
  },
  {
    type: 'Cleanse',
    name: 'Cleanse',
    description: 'Tidy many columns at once: trim spaces, change case, remove punctuation and replace blanks or nulls.',
    keywords: ['clean', 'trim', 'whitespace', 'case', 'uppercase', 'lowercase', 'nulls', 'blanks', 'tidy', 'data cleansing', 'fill null', 'strip', 'punctuation'],
    icon: BrushCleaning,
    category: 'compute',
    defaultConfig: TOOL_DEFAULT_CONFIGS.Cleanse,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/cleanse`,
  },
  
  // Combine Tools
  {
    type: 'Union',
    name: 'Concatenate',
    description: 'Stack rows from two or more inputs into one table, matching columns by name or position.',
    keywords: ['union', 'append', 'stack', 'combine rows', 'union all', 'concat', 'bind rows', 'merge files', 'vertical'],
    icon: Layers,
    category: 'combine',
    defaultConfig: TOOL_DEFAULT_CONFIGS.Union,
    sockets: [
      { id: UnionSockets.INPUT, direction: 'input', multiple: true },
      { id: UnionSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/join/union`,
  },
  {
    type: 'Join',
    name: 'Join',
    description: 'Combine two inputs side by side on matching key columns. Matched rows go to J, plus unmatched rows for a left, right or outer join; the other unmatched rows go to L and R.',
    keywords: ['merge', 'vlookup', 'xlookup', 'lookup', 'match', 'inner join', 'left join', 'anti join', 'cross join', 'combine columns', 'keys', 'index match'],
    icon: SigilweaverIcon,
    category: 'combine',
    blocking: true,
    defaultConfig: TOOL_DEFAULT_CONFIGS.Join,
    sockets: [
      { id: JoinSockets.INPUT_LEFT, direction: 'input', type: 'L' },
      { id: JoinSockets.INPUT_RIGHT, direction: 'input', type: 'R' },
      { id: JoinSockets.OUTPUT_LEFT, direction: 'output', type: 'L' },
      { id: JoinSockets.OUTPUT_MATCH, direction: 'output', type: 'J' },
      { id: JoinSockets.OUTPUT_RIGHT, direction: 'output', type: 'R' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/join/join-tool`,
  },
  {
    type: 'FindReplace',
    name: 'Find Replace',
    description: 'Replace values in one column using a lookup table of find and replace values.',
    keywords: ['lookup', 'replace', 'map values', 'translate', 'recode', 'substitute', 'vlookup', 'mapping table', 'code to name'],
    icon: Replace,
    category: 'combine',
    blocking: true,
    defaultConfig: TOOL_DEFAULT_CONFIGS.FindReplace,
    sockets: [
      { id: FindReplaceSockets.INPUT, direction: 'input', type: 'D' },
      { id: FindReplaceSockets.INPUT_LOOKUP, direction: 'input', type: 'L' },
      { id: FindReplaceSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/join/find-replace`,
  },
  {
    type: 'NearestJoin',
    name: 'Nearest Join',
    description: 'Match each row to the row in another input whose key is nearest, such as the latest rate before each date.',
    keywords: ['asof join', 'as of', 'closest', 'nearest', 'fuzzy date', 'time match', 'approximate match', 'range lookup', 'backward', 'forward'],
    icon: Magnet,
    category: 'combine',
    blocking: true,
    defaultConfig: TOOL_DEFAULT_CONFIGS.NearestJoin,
    sockets: [
      { id: JoinSockets.INPUT_LEFT, direction: 'input', type: 'L' },
      { id: JoinSockets.INPUT_RIGHT, direction: 'input', type: 'R' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/join/nearest-join`,
  },

  // Reshape Tools
  {
    type: 'Summarize',
    name: 'Aggregate',
    description: 'Group rows and calculate totals, counts, averages and other aggregates.',
    keywords: ['summarize', 'summary', 'group', 'group by', 'aggregate', 'pivot table', 'totals', 'sum', 'count', 'average', 'mean', 'median', 'min', 'max', 'subtotal', 'rollup'],
    icon: Sigma,
    category: 'reshape',
    blocking: true,
    defaultConfig: TOOL_DEFAULT_CONFIGS.Summarize,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/aggregate/summarize`,
  },
  {
    type: 'Pivot',
    name: 'Pivot',
    description: 'Turn the values of one column into new columns (long to wide).',
    keywords: ['cross tab', 'crosstab', 'long to wide', 'spread', 'columns from values', 'wide', 'pivot table', 'reshape'],
    icon: CornerRightDown,
    category: 'reshape',
    blocking: true,
    defaultConfig: TOOL_DEFAULT_CONFIGS.Pivot,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/aggregate/pivot`,
  },
  {
    type: 'Unpivot',
    name: 'Unpivot',
    description: 'Turn columns into rows (wide to long).',
    keywords: ['melt', 'transpose', 'wide to long', 'gather', 'stack columns', 'columns to rows', 'long', 'reshape'],
    icon: CornerLeftUp,
    category: 'reshape',
    defaultConfig: TOOL_DEFAULT_CONFIGS.Unpivot,
    sockets: [
      { id: CommonSockets.INPUT, direction: 'input' },
      { id: CommonSockets.OUTPUT, direction: 'output' }
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/aggregate/unpivot`,
  },
];

export const EXPRESSION_DOCS_URL = `${DOCS_BASE_URL}/expressions/basics`;

// Default favorite tools (single source of truth; used as the initial set)
export const DEFAULT_FAVORITE_TOOLS = ['Input', 'Output', 'Filter', 'Select', 'Sort', 'Formula', 'Union', 'Join', 'Summarize'];

export const getToolsByCategory = (category: string, favoriteTools?: string[]) => {
  if (category === 'favorites') {
    // Use provided favorites or default to the static list
    const favorites = favoriteTools ?? DEFAULT_FAVORITE_TOOLS;
    return TOOL_DEFINITIONS.filter(tool => favorites.includes(tool.type));
  }
  return TOOL_DEFINITIONS.filter(tool => tool.category === category);
};

export const getToolDefinition = (type: string) => {
  return TOOL_DEFINITIONS.find(tool => tool.type === type);
};
