/**
 * Tool summaries - one short, readable line per tool that says what its
 * settings do, such as `sales.csv`, `[Amount] > 100` or
 * `Group by Region · Sum(Amount)`.
 *
 * The canvas shows the summary under each tool, and it is also the tool's
 * auto-generated comment (see `commentGenerator.ts`).
 *
 * Every tool type has exactly one summariser in `TOOL_SUMMARIZERS`; the type
 * of that table makes TypeScript fail when a tool type is added to
 * `TOOL_TYPES` without one. Summarisers are pure: they read the
 * config only, and return "" when the tool is not set up enough to say
 * anything useful.
 *
 * Comment semantics (for the tool's `comment` field):
 * - undefined → no comment of its own; the summary stands in for it
 * - ""        → user explicitly cleared it (show nothing)
 * - "text"    → user-provided comment (show as-is)
 */

import type { ToolConfig } from "@domain/workflow/entities/workflow";
import type { ToolType } from "@domain/workflow/constants/toolTypes";

export type { ToolType };

/** Turns one tool type's config into a one-line summary ("" when not set up). */
export type ToolSummarizer = (config: ToolConfig) => string;

/** Longest summary shown on the canvas; longer text ends with an ellipsis. */
export const SUMMARY_MAX_LENGTH = 120;

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/** One summariser per tool type. A missing entry is a type error. */
export const TOOL_SUMMARIZERS: { readonly [K in ToolType]: ToolSummarizer } = {
  Input: summarizeInput,
  Output: summarizeOutput,
  TextInput: summarizeTextInput,
  GenerateRows: summarizeGenerateRows,
  Filter: summarizeFilter,
  Select: summarizeSelect,
  Sort: summarizeSort,
  Formula: summarizeFormula,
  Sample: summarizeSample,
  TopN: summarizeTopN,
  Bin: summarizeBin,
  JSONParse: summarizeJSONParse,
  Unique: summarizeUnique,
  Union: summarizeUnion,
  Join: summarizeJoin,
  FindReplace: summarizeFindReplace,
  NearestJoin: summarizeNearestJoin,
  Summarize: summarizeSummarize,
  Pivot: summarizePivot,
  Unpivot: summarizeUnpivot,
  Cleanse: summarizeCleanse,
  SplitText: summarizeSplitText,
  Window: summarizeWindow,
};

export function isToolType(type: string): type is ToolType {
  return Object.prototype.hasOwnProperty.call(TOOL_SUMMARIZERS, type);
}

/**
 * Summarise a tool's settings in one line. Returns "" for an unknown tool
 * type, a missing config, or a tool that is not set up yet.
 */
export function summarizeTool(toolType: string, config: ToolConfig | undefined | null): string {
  if (!isToolType(toolType) || !config || typeof config !== "object") return "";
  try {
    return oneLine(TOOL_SUMMARIZERS[toolType](config));
  } catch {
    // A hand-edited or very old config with an unexpected shape: say nothing
    // rather than break the canvas.
    return "";
  }
}

const summaryCache = new WeakMap<ToolConfig, { type: string; text: string }>();

/**
 * `summarizeTool`, remembered per config object. Tool configs are replaced,
 * never changed in place, so a tool whose config did not change gets its
 * summary back without recomputing it.
 */
export function getToolSummary(toolType: string, config: ToolConfig | undefined | null): string {
  if (!config || typeof config !== "object") return summarizeTool(toolType, config);
  const hit = summaryCache.get(config);
  if (hit && hit.type === toolType) return hit.text;
  const text = summarizeTool(toolType, config);
  summaryCache.set(config, { type: toolType, text });
  return text;
}

/** Cut text to `max` characters, ending with an ellipsis when it was cut. */
export function truncateSummary(text: string, max: number = SUMMARY_MAX_LENGTH): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

// ---------------------------------------------------------------------------
// Connect tools
// ---------------------------------------------------------------------------

/**
 * Database source types, by the `type` key of an Input or Output. Matches the
 * Server's database sources plus the ones the data source picker lists, so a
 * database tool is recognised even when its `category` is missing.
 */
const DATABASE_LABELS: Record<string, string> = {
  postgresql: "PostgreSQL",
  postgres: "PostgreSQL",
  mysql: "MySQL",
  mariadb: "MariaDB",
  mssql: "SQL Server",
  sqlite: "SQLite",
  oracle: "Oracle",
};

/** A database tool: its source is a connection URI, never shown. */
function isDatabaseConfig(config: ToolConfig): boolean {
  if (config.category === "database") return true;
  const type = safeString(config.type).toLowerCase();
  return Object.prototype.hasOwnProperty.call(DATABASE_LABELS, type);
}

function databaseLabel(config: ToolConfig): string {
  const named = safeString(config.connectionName);
  if (named) return named;
  const type = safeString(config.type);
  return DATABASE_LABELS[type.toLowerCase()] ?? (type ? capitalize(type) : "Database");
}

function summarizeInput(config: ToolConfig): string {
  if (isDatabaseConfig(config)) {
    // Never show the source here: a database URI can carry a password.
    const query = firstLine(safeString(config.query));
    const table = safeString(config.table);
    const label = databaseLabel(config);
    if (query) return `${label}: ${query}`;
    if (table) return `${label}: ${table}`;
    return config.connectionId || config.source ? label : "";
  }

  const path = safeString(config.source) || safeString(config.filePath);
  if (!path) return "";
  const sheet = safeString(config.sheet_name);
  return sheet ? `${extractFilename(path)} · ${sheet}` : extractFilename(path);
}

function summarizeOutput(config: ToolConfig): string {
  if (isDatabaseConfig(config)) {
    const table = safeString(config.tableName) || safeString(config.table);
    const label = databaseLabel(config);
    return table ? `${label}: ${table}` : "";
  }

  const path = safeString(config.destination) || safeString(config.filePath);
  return path ? extractFilename(path) : "";
}

function summarizeTextInput(config: ToolConfig): string {
  const columns = Array.isArray(config.columns) ? config.columns.length : 0;
  const rows = Array.isArray(config.rows) ? config.rows.length : 0;
  if (columns === 0) return "";
  return `${plural(rows, "row")}, ${plural(columns, "column")}`;
}

function summarizeGenerateRows(config: ToolConfig): string {
  const kind = config.kind ?? "number";
  const isNumber = kind === "number";
  const start = config.start === undefined ? (isNumber ? 1 : "") : config.start;
  const end = config.end === undefined ? (isNumber ? 10 : "") : config.end;
  const step = config.step === undefined ? (isNumber ? 1 : "1d") : config.step;
  const shown = (v: unknown) => (typeof v === "number" || typeof v === "string" ? String(v) : "");
  if (shown(start) === "" || shown(end) === "") return "";
  const range = `${shown(start)} to ${shown(end)}`;
  const isDefaultStep = isNumber ? step === 1 : step === "1d";
  return isDefaultStep || shown(step) === "" ? range : `${range} every ${shown(step)}`;
}

// ---------------------------------------------------------------------------
// Prepare tools
// ---------------------------------------------------------------------------

const FILTER_OPERATORS: Record<string, string> = {
  eq: "=",
  neq: "≠",
  gt: ">",
  lt: "<",
  gte: "≥",
  lte: "≤",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  is_null: "is null",
  is_not_null: "is not null",
  is_true: "is true",
  is_false: "is false",
};

const VALUELESS_OPERATORS = new Set(["is_null", "is_not_null", "is_true", "is_false"]);

function summarizeFilter(config: ToolConfig): string {
  const mode = safeString(config.mode);
  const expression = safeString(config.expression);

  if (mode === "Custom" || mode === "Expression" || mode === "expression") {
    return readableExpression(expression);
  }

  // Basic mode: the condition tree, or the older flat list of conditions.
  const group = asRecord(config.conditionGroup);
  let described: string;
  if (group && Array.isArray(group.children) && group.children.length > 0) {
    described = describeFilterGroup(group.children, group.combinator, false);
  } else {
    const conditions = Array.isArray(config.conditions) ? config.conditions : [];
    const groups = Array.isArray(config.groups) ? config.groups : [];
    const children: unknown[] = [
      ...conditions,
      ...groups.map((g) => {
        const sub = asRecord(g);
        return { type: "group", combinator: sub?.combinator, children: sub?.conditions };
      }),
    ];
    described = describeFilterGroup(children, config.combinator, false);
  }

  // No finished conditions (a tool set up by the assistant or an older file
  // has only an expression): the Server runs the expression, so show it.
  return described || readableExpression(expression);
}

function describeFilterGroup(children: unknown, combinator: unknown, nested: boolean): string {
  if (!Array.isArray(children)) return "";
  const parts = children.map(describeFilterItem).filter(Boolean);
  if (parts.length === 0) return "";
  const joiner = ` ${(safeString(combinator) || "and").toUpperCase()} `;
  const joined = parts.join(joiner);
  return nested && parts.length > 1 ? `(${joined})` : joined;
}

function describeFilterItem(item: unknown): string {
  const node = asRecord(item);
  if (!node) return "";
  if (node.type === "group" || Array.isArray(node.children)) {
    return describeFilterGroup(node.children, node.combinator, true);
  }
  const column = safeString(node.column);
  if (!column) return "";
  const operator = safeString(node.operator) || "eq";
  const symbol = FILTER_OPERATORS[operator] ?? operator;
  if (VALUELESS_OPERATORS.has(operator)) return `[${column}] ${symbol}`;
  // A condition still waiting for its value is left out, as the panel leaves
  // it out of the expression it sends.
  const value = node.value === undefined || node.value === null ? "" : String(node.value);
  if (value.trim() === "") return "";
  return `[${column}] ${symbol} ${quoteValue(value)}`;
}

function summarizeSelect(config: ToolConfig): string {
  const items = Array.isArray(config.columnConfigs) ? config.columnConfigs.map(asRecord) : [];
  const columns = items.filter((c): c is Record<string, unknown> => c !== null);
  if (columns.length === 0) return "";

  const kept = columns.filter((c) => c.selected !== false);
  const nameOf = (c: Record<string, unknown>) => safeString(c.name) || safeString(c.column);
  const renamed = kept.filter((c) => {
    const rename = safeString(c.rename);
    return rename !== "" && rename !== nameOf(c);
  });
  const retyped = kept.filter((c) => safeString(c.targetType) !== "");

  const parts = [
    kept.length === columns.length
      ? `All ${plural(columns.length, "column")}`
      : `${kept.length} of ${plural(columns.length, "column")}`,
  ];
  if (renamed.length > 0) parts.push(`${renamed.length} renamed`);
  if (retyped.length > 0) parts.push(`${retyped.length} retyped`);
  return parts.join(", ");
}

function summarizeSort(config: ToolConfig): string {
  const keys = Array.isArray(config.sortColumns) ? config.sortColumns : [];
  return keys
    .map((key) => {
      const k = asRecord(key);
      const column = k ? safeString(k.column) : "";
      if (!column) return "";
      return `${column} ${k?.direction === "desc" ? "↓" : "↑"}`;
    })
    .filter(Boolean)
    .join(", ");
}

function summarizeFormula(config: ToolConfig): string {
  const ops = Array.isArray(config.operations) ? config.operations : [];
  if (ops.length > 0) {
    const described = ops.map((op) => describeFormula(asRecord(op))).filter(Boolean);
    const first = described[0];
    if (!first) return "";
    return described.length > 1 ? `${first} (+${described.length - 1} more)` : first;
  }
  // Legacy single-expression config.
  return describeFormula({ column_name: config.column_name, expression: config.expression });
}

function describeFormula(op: Record<string, unknown> | null): string {
  if (!op) return "";
  const name = safeString(op.column_name) || safeString(op.columnName);
  let expression = readableExpression(safeString(op.expression));
  if (!expression && safeString(op.operationId)) {
    const source = safeString(op.sourceColumn);
    expression = `${safeString(op.operationId)}(${source ? `[${source}]` : ""})`;
  }
  if (name && expression) return `${name} = ${expression}`;
  return name || expression;
}

function summarizeSample(config: ToolConfig): string {
  const mode = config.mode as string | undefined;
  const n = typeof config.n === "number" ? config.n : undefined;
  const percent = typeof config.percent === "number" ? config.percent : undefined;

  switch (mode) {
    case "FirstN":
      return `First ${plural(n ?? 100, "row")}`;
    case "LastN":
      return `Last ${plural(n ?? 100, "row")}`;
    case "EveryN":
      return `1 in every ${n ?? 1} rows`;
    case "Random":
      return `Random ${plural(n ?? 100, "row")}`;
    case "RandomPercent":
      return `Random ${percent ?? 10}%`;
    case "FirstPercent":
      return `First ${percent ?? 10}%`;
    default:
      return n ? plural(n, "row") : "";
  }
}

function summarizeTopN(config: ToolConfig): string {
  const orderBy = Array.isArray(config.order_by) ? config.order_by : [];
  const first = orderBy[0] as Record<string, unknown> | undefined;
  const column = first ? safeString(first.column) : "";
  if (!column) return "";

  const n = typeof config.n === "number" ? config.n : 5;
  const word = first?.descending === true ? "Top" : "Bottom";
  const more = orderBy.length > 1 ? ` +${orderBy.length - 1} more` : "";
  const groups = Array.isArray(config.group_by) ? config.group_by.map(safeString).filter(Boolean) : [];
  const per = groups.length > 0 ? ` per ${groups.join(", ")}` : "";
  const ties = config.ties === "include" ? " with ties" : "";
  return `${word} ${n} by ${column}${more}${per}${ties}`;
}

function summarizeBin(config: ToolConfig): string {
  const column = safeString(config.column);
  if (!column) return "";

  const groups = Array.isArray(config.groupBy) ? config.groupBy.map(safeString).filter(Boolean) : [];
  const per = groups.length > 0 ? ` per ${groups.join(", ")}` : "";
  let how: string;
  if (config.method === "breaks") {
    const breaks = Array.isArray(config.breaks) ? config.breaks : [];
    if (breaks.length === 0) return "";
    how = `at ${breaks.map(safeString).join(", ")}`;
  } else {
    const count = typeof config.count === "number" ? config.count : 4;
    how = config.method === "quantile" ? `into ${count} quantiles${per}` : `into ${count} bins${per}`;
  }
  return `Bin ${column} ${how}`;
}

function summarizeUnique(config: ToolConfig): string {
  const columns = Array.isArray(config.columns) ? config.columns.map(safeString).filter(Boolean) : [];
  const base = columns.length > 0 ? `Unique by ${columns.join(", ")}` : "Unique rows (all columns)";
  return config.mode === "Strict" ? `${base}, strict` : base;
}

function summarizeSplitText(config: ToolConfig): string {
  const column = safeString(config.column);
  if (!column) return "";

  const delimiter = typeof config.delimiter === "string" ? config.delimiter : ",";
  const shown = delimiter === "\t" ? "tab" : delimiter.trim() === "" ? "space" : `"${delimiter}"`;

  if (config.mode === "rows") {
    return `Split ${column} on ${shown} into rows`;
  }
  const count = typeof config.count === "number" ? config.count : 2;
  return `Split ${column} on ${shown} into ${plural(count, "column")}`;
}

function summarizeJSONParse(config: ToolConfig): string {
  const column = safeString(config.column);
  const fields = Array.isArray(config.fields) ? config.fields : [];
  const paths = fields
    .map((f) => safeString((f as Record<string, unknown> | null)?.path))
    .filter(Boolean);
  if (!column || paths.length === 0) return "";
  const more = paths.length > 2 ? ` +${paths.length - 2} more` : "";
  return `Parse ${paths.slice(0, 2).join(", ")}${more} from ${column}`;
}

const WINDOW_LABELS: Record<string, string> = {
  running_sum: "Running total",
  running_mean: "Running average",
  running_count: "Running count",
  row_number: "Row number",
  lag: "Previous value",
  lead: "Next value",
  rank: "Rank",
  moving_average: "Moving average",
  moving_sum: "Moving total",
};

function summarizeWindow(config: ToolConfig): string {
  const operations = Array.isArray(config.operations) ? config.operations : [];
  if (operations.length === 0) return "";

  const groups = Array.isArray(config.group_by) ? config.group_by.map(safeString).filter(Boolean) : [];
  const per = groups.length > 0 ? ` per ${groups.join(", ")}` : "";

  if (operations.length > 1) return `${operations.length} calculations${per}`;

  const op = operations[0] as Record<string, unknown>;
  const label = WINDOW_LABELS[safeString(op.function)] ?? safeString(op.function);
  const column = op.function === "row_number" ? "" : safeString(op.column);
  return `${label}${column ? ` of ${column}` : ""}${per}`;
}

const CLEANSE_TRIM_LABELS: Record<string, string> = {
  both: "trim",
  start: "trim start",
  end: "trim end",
};

const CLEANSE_CASE_LABELS: Record<string, string> = {
  upper: "upper case",
  lower: "lower case",
  title: "title case",
};

function summarizeCleanse(config: ToolConfig): string {
  // Defaults match the Server: trim "both", case "none", every toggle off.
  const steps: string[] = [];
  if (config.remove_digits === true) steps.push("remove digits");
  if (config.remove_punctuation === true) steps.push("remove punctuation");
  const trim = CLEANSE_TRIM_LABELS[safeString(config.trim ?? "both")];
  if (trim) steps.push(trim);
  if (config.collapse_whitespace === true) steps.push("collapse spaces");
  const kase = CLEANSE_CASE_LABELS[safeString(config.case)];
  if (kase) steps.push(kase);
  if (config.blanks_to_null === true) steps.push("blanks to null");
  if (config.nulls_to_blank === true) steps.push("nulls to blank");
  if (config.nulls_to_zero === true) steps.push("nulls to 0");

  let target: string;
  if (config.all_text_columns === true) {
    target = "all text columns";
  } else {
    const columns = Array.isArray(config.columns) ? config.columns.map(safeString).filter(Boolean) : [];
    if (columns.length === 0) return "";
    target = columns.length <= 2 ? columns.join(", ") : `${columns.length} columns`;
  }
  if (steps.length === 0) return "";

  const what = steps.length > 3 ? `${steps.length} clean-ups` : steps.join(", ");
  return `${capitalize(what)} in ${target}`;
}

// ---------------------------------------------------------------------------
// Combine tools
// ---------------------------------------------------------------------------

function summarizeUnion(config: ToolConfig): string {
  return safeString(config.mode).toLowerCase().includes("position")
    ? "Stack by position"
    : "Stack by column name";
}

function summarizeJoin(config: ToolConfig): string {
  const joinType = safeString(config.joinType) || "inner";
  const label = `${capitalize(joinType)} join`;
  if (joinType === "cross") return label;

  const left = Array.isArray(config.leftKeys) ? config.leftKeys.map(safeString) : [];
  const right = Array.isArray(config.rightKeys) ? config.rightKeys.map(safeString) : [];
  const keys: string[] = [];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i] ?? "";
    const r = right[i] ?? "";
    if (!l && !r) continue;
    keys.push(l && r && l !== r ? `${l} = ${r}` : l || r);
  }
  return keys.length > 0 ? `${label} on ${keys.join(", ")}` : "";
}

function summarizeFindReplace(config: ToolConfig): string {
  const column = safeString(config.column);
  const find = safeString(config.findColumn);
  const replace = safeString(config.replaceColumn);
  if (!column || !find || !replace) return "";

  const output = safeString(config.outputColumn);
  const into = output ? ` into ${output}` : "";
  const extras = [
    config.caseSensitive === false ? "ignoring case" : "",
    config.unmatched === "null" ? "others null" : "",
  ].filter(Boolean);
  const tail = extras.length > 0 ? ` (${extras.join(", ")})` : "";
  return `Replace ${column} by ${find} -> ${replace}${into}${tail}`;
}

function summarizeNearestJoin(config: ToolConfig): string {
  const left = safeString(config.leftOn);
  const right = safeString(config.rightOn);
  if (!left || !right) return "";

  // "Nearest time at or before", or with two key names
  // "Nearest quote_time at or before trade_time".
  const direction = typeof config.direction === "string" ? config.direction : "backward";
  const relations: Record<string, [string, string]> = {
    backward: ["at or before", "at or before"],
    forward: ["at or after", "at or after"],
    nearest: ["either way", "to"],
  };
  const [alone, between] = relations[direction] ?? relations.backward!;
  const head = left === right ? `Nearest ${left} ${alone}` : `Nearest ${right} ${between} ${left}`;
  const byLeft = Array.isArray(config.byLeft) ? config.byLeft.map(safeString).filter(Boolean) : [];
  const per = byLeft.length > 0 ? ` per ${byLeft.join(", ")}` : "";
  const tolerance = safeString(config.tolerance);
  return `${head}${per}${tolerance ? ` within ${tolerance}` : ""}`;
}

// ---------------------------------------------------------------------------
// Aggregate and reshape tools
// ---------------------------------------------------------------------------

function summarizeSummarize(config: ToolConfig): string {
  const groups = Array.isArray(config.groupByColumns)
    ? config.groupByColumns.map(safeString).filter(Boolean)
    : [];
  const aggregations = Array.isArray(config.aggregations) ? config.aggregations : [];
  const aggs = aggregations
    .map((a) => {
      const agg = asRecord(a);
      const column = agg ? safeString(agg.column) : "";
      if (!column) return "";
      return `${safeString(agg?.operation) || "Sum"}(${column})`;
    })
    .filter(Boolean);

  if (aggs.length === 0 && groups.length === 0) return "";
  return [groups.length > 0 ? `Group by ${groups.join(", ")}` : "", aggs.join(", ")]
    .filter(Boolean)
    .join(" · ");
}

function summarizePivot(config: ToolConfig): string {
  const on = safeString(config.on);
  if (!on) return "";
  const values = safeString(config.values);
  const index = Array.isArray(config.index) ? config.index.map(safeString).filter(Boolean) : [];
  const fn = safeString(config.aggregateFunction) || "first";
  const aggregate = fn === "len" ? "Count" : capitalize(fn);

  let text = `Pivot ${on}`;
  if (values) text += ` · ${aggregate}(${values})`;
  if (index.length > 0) text += ` by ${index.join(", ")}`;
  return text;
}

function summarizeUnpivot(config: ToolConfig): string {
  const on = Array.isArray(config.on) ? config.on.map(safeString).filter(Boolean) : [];
  if (on.length === 0) return "";
  const index = Array.isArray(config.index) ? config.index.map(safeString).filter(Boolean) : [];
  const keep = index.length > 0 ? ` · keep ${index.join(", ")}` : "";
  return `Unpivot ${on.join(", ")}${keep}`;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Safely convert any value to a display string, avoiding [object Object] */
function safeString(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) return val.map(safeString).filter(Boolean).join(", ");
  if (typeof val === "object") {
    // Try common name-like properties
    const obj = val as Record<string, unknown>;
    for (const key of ["name", "column", "label", "id", "value"]) {
      if (typeof obj[key] === "string") return obj[key];
    }
    return "";
  }
  return String(val);
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

/** `scheme://`, as in a URL or a connection URI (not a `C:` drive letter). */
const URI_SCHEME = /^[a-z][a-z0-9+.-]+:\/\//i;

/**
 * The file name at the end of a path or URL. A URL loses its ?query and
 * #fragment, which can carry access tokens. Anything that carries a user
 * name or password (`scheme://user:pass@host/...` or `user:pass@host`)
 * gives "", so credentials never reach the canvas.
 */
function extractFilename(path: string): string {
  const isUri = URI_SCHEME.test(path);
  if (isUri && /^[^:]+:\/\/[^/?#]*@/.test(path)) return "";
  if (!isUri && /^[^/\\\s:@]+:[^/\\\s@]*@/.test(path)) return "";
  const clean = isUri ? path.replace(/[?#].*$/, "") : path;
  const parts = clean.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || (isUri ? "" : clean);
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Collapse whitespace, including line breaks, to single spaces. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The first line of SQL that is not blank or a `--` comment. */
function firstLine(text: string): string {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "" && !l.startsWith("--"));
  return line ?? "";
}

/** Quote a filter value unless it reads as a number. */
function quoteValue(value: string): string {
  return /^-?\d+(\.\d+)?$/.test(value.trim()) ? value.trim() : `"${value}"`;
}

/**
 * One pass over an expression: `pl.col("x")`, `pl.lit(...)` or a whole
 * string literal, so text inside a string is matched as part of the
 * literal and left as it is.
 */
const EXPRESSION_TOKENS =
  /pl\.col\(\s*(["'])(.*?)\1\s*\)|pl\.lit\(\s*((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^()"'])*?)\s*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;

/**
 * Make a Polars expression easier to read at a glance: drop comment lines,
 * put it on one line, and show `pl.col("Amount")` as `[Amount]` and
 * `pl.lit(100)` as `100`. Text inside string literals is never rewritten.
 * Whole-line `#` comments are dropped; a `#` after code on the same line is
 * kept, since it may sit inside a string.
 */
function readableExpression(expression: string): string {
  const code = expression
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join(" ");
  return oneLine(
    code.replace(EXPRESSION_TOKENS, (match, _quote, column, literal) => {
      if (column !== undefined) return `[${column}]`;
      if (literal !== undefined) return literal;
      return match;
    })
  );
}
