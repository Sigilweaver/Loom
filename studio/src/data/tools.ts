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
