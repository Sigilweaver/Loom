/**
 * Every tool type Studio offers, as a literal union.
 *
 * `TOOL_DEFINITIONS` (src/data/tools.ts) may only use these types, and
 * per-type tables such as `TOOL_SUMMARIZERS` are keyed by them, so adding a
 * tool type here makes TypeScript point at each table that needs an entry.
 */
export const TOOL_TYPES = [
  "Input",
  "TextInput",
  "GenerateRows",
  "Output",
  "Filter",
  "Select",
  "Sort",
  "Formula",
  "Sample",
  "TopN",
  "Bin",
  "Unique",
  "SplitText",
  "JSONParse",
  "Window",
  "Cleanse",
  "Union",
  "Join",
  "FindReplace",
  "NearestJoin",
  "Summarize",
  "Pivot",
  "Unpivot",
] as const;

export type ToolType = (typeof TOOL_TYPES)[number];
