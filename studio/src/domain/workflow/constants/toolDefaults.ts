/**
 * Default configuration for each tool type.
 *
 * This is the single source of truth for tool defaults. The tool palette
 * (`TOOL_DEFINITIONS` in src/data/tools.ts) uses these as each tool's
 * `defaultConfig`, and `WorkflowSerializer` uses them to decide whether a
 * setting that is not marked in `_emit` still has to be saved. Keeping them
 * here, free of UI imports, lets the domain layer read them.
 *
 * Studio and the Server must agree on these values: a setting left at its
 * default can be omitted from a saved workflow, and the Server then applies
 * its own default.
 */

import type { ToolConfig } from "@domain/workflow/entities/workflow";
import { rowsValue } from "@domain/workflow/services/textInput";

export const TOOL_DEFAULT_CONFIGS = {
  // Input and Output start empty: choosing a source or destination in the
  // panel fills in their settings.
  Input: {},
  Output: {},
  TextInput: {
    columns: [{ name: "Column1", type: "String" }],
    rows: rowsValue([[""]]),
  },
  GenerateRows: {
    kind: "number",
    start: 1,
    end: 10,
    step: 1,
    columnName: "Value",
  },
  Filter: {
    expression: "",
    mode: "Basic",
    conditions: [],
    combinator: "and",
  },
  Select: {
    columnConfigs: [],
  },
  Sort: {
    sortColumns: [],
  },
  Formula: {
    operations: [],
    expression: "",
    column_name: "",
  },
  Sample: {
    mode: "FirstN",
    n: 100,
    percent: 10.0,
    offset: 0,
    seed: null,
  },
  TopN: {
    n: 5,
    order_by: [],
    group_by: [],
    ties: "exact",
  },
  Bin: {
    column: "",
    method: "equalWidth",
    count: 4,
    breaks: [],
    groupBy: [],
    output: "number",
    outputColumn: "Bin",
    leftClosed: false,
  },
  JSONParse: {
    column: "",
    fields: [],
    keep_original: true,
  },
  Unique: {
    columns: [],
    mode: "First",
  },
  Union: {
    mode: "ByName",
  },
  Join: {
    joinType: "inner",
    leftKeys: [],
    rightKeys: [],
  },
  FindReplace: {
    column: "",
    findColumn: "",
    replaceColumn: "",
    outputColumn: "",
    caseSensitive: true,
    unmatched: "keep",
  },
  NearestJoin: {
    leftOn: "",
    rightOn: "",
    byLeft: [],
    byRight: [],
    direction: "backward",
    tolerance: null,
    allowExactMatches: true,
    rightSuffix: "_right",
  },
  Summarize: {
    groupByColumns: [],
    aggregations: [
      {
        column: "",
        operation: "Sum",
        outputName: "",
      },
    ],
    includeNulls: false,
  },
  Pivot: {
    on: "",
    index: [],
    values: "",
    aggregateFunction: "first",
  },
  Unpivot: {
    on: [],
    index: [],
    variableName: "variable",
    valueName: "value",
  },
  Cleanse: {
    columns: [],
    all_text_columns: false,
    trim: "both",
    collapse_whitespace: false,
    remove_digits: false,
    remove_punctuation: false,
    case: "none",
    blanks_to_null: false,
    nulls_to_blank: false,
    nulls_to_zero: false,
  },
} satisfies Record<string, ToolConfig>;

/** Default config for a tool type, or undefined for an unknown type. */
export function getToolDefaultConfig(toolType: string): ToolConfig | undefined {
  return Object.prototype.hasOwnProperty.call(TOOL_DEFAULT_CONFIGS, toolType)
    ? (TOOL_DEFAULT_CONFIGS as Record<string, ToolConfig>)[toolType]
    : undefined;
}
