/**
 * Legacy auto comments - a frozen copy of the comment generator that Studio
 * used before tools showed a live settings summary.
 *
 * Workflows built by the assistant before then saved that generated text as
 * the tool's own comment ("by Region ASC", "3 columns", "First 100 rows").
 * Shown next to the new summary it would say the same thing twice, and go
 * stale once the settings change. `isLegacyAutoComment` recognises such a
 * comment by regenerating the old text from the tool's config, so the canvas
 * can treat it as no comment of the user's own.
 *
 * Do not change the output of this file: it must keep matching what older
 * versions saved. New summaries belong in `toolSummary.ts`.
 */

import type { ToolConfig } from "@domain/workflow/entities/workflow";

/**
 * The text the old comment generator produced for this tool type and config
 * ("" when it produced none).
 */
export function legacyAutoComment(toolType: string, config: ToolConfig): string {
  switch (toolType) {
    case "Input":
      return generateInputComment(config);
    case "Output":
      return generateOutputComment(config);
    case "TextInput":
      return generateTextInputComment(config);
    case "GenerateRows":
      return generateGenerateRowsComment(config);
    case "Filter":
      return generateFilterComment(config);
    case "Select":
      return generateSelectComment(config);
    case "Sort":
      return generateSortComment(config);
    case "Formula":
      return generateFormulaComment(config);
    case "Sample":
      return generateSampleComment(config);
    case "TopN":
      return generateTopNComment(config);
    case "FindReplace":
      return generateFindReplaceComment(config);
    case "Bin":
      return generateBinComment(config);
    case "Unique":
      return generateUniqueComment(config);
    case "SplitText":
      return generateSplitTextComment(config);
    case "JSONParse":
      return generateJSONParseComment(config);
    case "Window":
      return generateWindowComment(config);
    case "Cleanse":
      return generateCleanseComment(config);
    case "Union":
      return generateUnionComment(config);
    case "Join":
      return generateJoinComment(config);
    case "NearestJoin":
      return generateNearestJoinComment(config);
    case "Summarize":
      return generateSummarizeComment(config);
    case "Pivot":
      return generatePivotComment(config);
    case "Unpivot":
      return generateUnpivotComment(config);
    default:
      return "";
  }
}

const legacyCache = new WeakMap<ToolConfig, { type: string; text: string }>();

/**
 * True when `comment` is exactly what the old generator wrote for this tool
 * type and config, so it was saved automatically, not typed by the user.
 */
export function isLegacyAutoComment(
  toolType: string,
  config: ToolConfig | undefined | null,
  comment: string | undefined
): boolean {
  const own = comment?.trim() ?? "";
  if (own === "" || !config || typeof config !== "object") return false;
  let hit = legacyCache.get(config);
  if (!hit || hit.type !== toolType) {
    let text = "";
    try {
      text = legacyAutoComment(toolType, config).trim();
    } catch {
      // An unexpected config shape: the old generator would have thrown too,
      // so it never saved a comment for it.
    }
    hit = { type: toolType, text };
    legacyCache.set(config, hit);
  }
  return hit.text !== "" && hit.text === own;
}

// ---------------------------------------------------------------------------
// Per-tool generators
// ---------------------------------------------------------------------------

function generateInputComment(config: ToolConfig): string {
  const category = config.category as string | undefined;
  const type = config.type as string | undefined;

  if (category === "database") {
    const connName = config.connectionName as string | undefined;
    const query = config.query as string | undefined;
    const label = connName || type || "Database";
    if (query) {
      // Show first meaningful line of query
      const firstLine = query.trim().split("\n")[0] ?? "";
      return `${label}: ${firstLine}`;
    }
    return label;
  }

  // File-based input
  const source = config.source as string | undefined;
  if (source) {
    return extractFilename(source);
  }

  const filePath = config.filePath as string | undefined;
  if (filePath) {
    return extractFilename(filePath);
  }

  return "";
}

function generateOutputComment(config: ToolConfig): string {
  const category = config.category as string | undefined;
  const type = config.type as string | undefined;

  if (category === "database") {
    const connName = config.connectionName as string | undefined;
    const table = config.tableName as string | undefined;
    const label = connName || type || "Database";
    return table ? `${label}: ${table}` : label;
  }

  const destination = config.destination as string | undefined;
  if (destination) {
    return extractFilename(destination);
  }

  const filePath = config.filePath as string | undefined;
  if (filePath) {
    return extractFilename(filePath);
  }

  return "";
}

function generateFilterComment(config: ToolConfig): string {
  const mode = config.mode as string | undefined;

  if (mode === "Expression" || mode === "expression") {
    const expr = config.expression as string | undefined;
    return expr ?? "";
  }

  // Basic mode - conditions array
  const conditions = config.conditions as
    | Array<{ column?: string; operator?: string; value?: unknown }>
    | undefined;
  const combinator = config.combinator as string | undefined;

  if (!conditions || conditions.length === 0) return "";

  if (conditions.length === 1) {
    const c = conditions[0];
    return c ? formatCondition(c) : "";
  }

  // Multiple conditions
  const label = (combinator || "and").toUpperCase();
  return `${conditions.length} conditions (${label})`;
}

function generateSelectComment(config: ToolConfig): string {
  const cols = config.columnConfigs as
    | Array<{ column?: string; rename?: string; selected?: boolean }>
    | undefined;

  if (!cols || cols.length === 0) return "";

  const renames = cols.filter((c) => c.rename && c.rename !== c.column);
  if (renames.length === 1 && cols.length === 1) {
    const r = renames[0];
    if (r) return `${r.column} → ${r.rename}`;
  }
  if (renames.length > 0) {
    return `${cols.length} columns, ${renames.length} renamed`;
  }
  return `${cols.length} columns`;
}

function generateTextInputComment(config: ToolConfig): string {
  const columns = Array.isArray(config.columns) ? config.columns.length : 0;
  const rows = Array.isArray(config.rows) ? config.rows.length : 0;
  if (columns === 0) return "";
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return `${plural(rows, "row")}, ${plural(columns, "column")}`;
}

function generateGenerateRowsComment(config: ToolConfig): string {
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

function generateSortComment(config: ToolConfig): string {
  const sortCols = config.sortColumns as
    | Array<{ column?: string; direction?: string }>
    | undefined;

  if (!sortCols || sortCols.length === 0) return "";

  if (sortCols.length === 1) {
    const s = sortCols[0];
    if (!s) return "";
    const dir = (s.direction || "asc").toUpperCase();
    return s.column ? `by ${s.column} ${dir}` : "";
  }

  // Multiple sort columns - show first + count
  const first = sortCols[0];
  if (!first) return `${sortCols.length} sort keys`;
  const dir = (first.direction || "asc").toUpperCase();
  if (first.column) {
    return `by ${first.column} ${dir}, +${sortCols.length - 1} more`;
  }
  return `${sortCols.length} sort keys`;
}

function generateFormulaComment(config: ToolConfig): string {
  const ops = config.operations as
    | Array<{ column_name?: string; expression?: string }>
    | undefined;

  // Multi-operation mode
  if (ops && ops.length > 0) {
    if (ops.length === 1) {
      const op = ops[0];
      if (!op) return "";
      if (op.column_name && op.expression) {
        return `${op.column_name} = ${op.expression}`;
      }
      return op.column_name || op.expression || "";
    }
    return `${ops.length} formulas`;
  }

  // Legacy single-expression mode
  const colName = config.column_name as string | undefined;
  const expr = config.expression as string | undefined;
  if (colName && expr) {
    return `${colName} = ${expr}`;
  }
  return expr ?? "";
}

function generateSampleComment(config: ToolConfig): string {
  const mode = config.mode as string | undefined;
  const n = config.n as number | undefined;
  const percent = config.percent as number | undefined;

  switch (mode) {
    case "FirstN":
      return `First ${n ?? 100} rows`;
    case "LastN":
      return `Last ${n ?? 100} rows`;
    case "EveryN":
      return `Every ${n ?? 1} rows`;
    case "Random":
      return `Random ${n ?? 100} rows`;
    case "RandomPercent":
      return `Random ${percent ?? 10}%`;
    case "FirstPercent":
      return `First ${percent ?? 10}%`;
    default:
      return n ? `${n} rows` : "";
  }
}

function generateTopNComment(config: ToolConfig): string {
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

function generateFindReplaceComment(config: ToolConfig): string {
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

function generateBinComment(config: ToolConfig): string {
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
    how = config.method === "quantile" ? `into ${count} tiles${per}` : `into ${count} bins${per}`;
  }
  return `Bin ${column} ${how}`;
}

function generateUniqueComment(config: ToolConfig): string {
  const cols = config.columns as unknown[] | undefined;

  if (!cols || cols.length === 0) return "All columns";

  const colNames = cols.map(safeString).filter(Boolean);
  if (colNames.length === 1) {
    return `by ${colNames[0]}`;
  }
  return `by ${colNames.length} columns`;
}

function generateSplitTextComment(config: ToolConfig): string {
  const column = safeString(config.column);
  if (!column) return "";

  const delimiter = typeof config.delimiter === "string" ? config.delimiter : ",";
  const shown = delimiter === "\t" ? "tab" : delimiter.trim() === "" ? "space" : `"${delimiter}"`;

  if (config.mode === "rows") {
    return `Split ${column} on ${shown} into rows`;
  }
  const count = typeof config.count === "number" ? config.count : 2;
  return `Split ${column} on ${shown} into ${count} column${count === 1 ? "" : "s"}`;
}

function generateJSONParseComment(config: ToolConfig): string {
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
  lag: "Previous",
  lead: "Next",
  rank: "Rank",
  moving_average: "Moving average",
  moving_sum: "Moving total",
};

function generateWindowComment(config: ToolConfig): string {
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

function generateCleanseComment(config: ToolConfig): string {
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

function generateUnionComment(config: ToolConfig): string {
  const mode = config.mode as string | undefined;
  return mode ? `Concatenate ${mode}` : "Concatenate by Name";
}

function generateJoinComment(config: ToolConfig): string {
  const joinType = config.joinType as string | undefined;
  const leftKeys = config.leftKeys as unknown[] | undefined;
  const rightKeys = config.rightKeys as unknown[] | undefined;

  const type = capitalize(joinType || "inner");
  const leftNames = leftKeys ? leftKeys.map(safeString).filter(Boolean) : [];
  const rightNames = rightKeys ? rightKeys.map(safeString).filter(Boolean) : [];
  const keyCount = Math.max(leftNames.length, rightNames.length);

  if (keyCount === 0) return type;

  if (keyCount === 1) {
    const key = leftNames[0] || rightNames[0] || "";
    return `${type} on ${key}`;
  }
  return `${type} on ${keyCount} keys`;
}

function generateNearestJoinComment(config: ToolConfig): string {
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

function generateSummarizeComment(config: ToolConfig): string {
  const groups = config.groupByColumns as unknown[] | undefined;
  const aggs = config.aggregations as
    | Array<{ column?: string; operation?: string; outputName?: string }>
    | undefined;

  if (!aggs || aggs.length === 0) return "";

  const groupNames = groups
    ? groups.map(safeString).filter(Boolean)
    : [];

  const groupLabel =
    groupNames.length > 0
      ? groupNames.length === 1
        ? `by ${groupNames[0]}`
        : `by ${groupNames.length} groups`
      : "";

  if (aggs.length === 1) {
    const a = aggs[0];
    if (!a) return "";
    const op = a.operation || "Agg";
    const col = a.column || "";
    return col ? `${op} ${col} ${groupLabel}`.trim() : op;
  }

  return `${aggs.length} aggregations ${groupLabel}`.trim();
}

function generatePivotComment(config: ToolConfig): string {
  const on = config.on as string | undefined;
  const index = config.index as unknown[] | undefined;
  const values = config.values as string | undefined;

  const parts: string[] = [];
  if (on) parts.push(on);
  if (index && index.length > 0) {
    const names = index.map(safeString).filter(Boolean);
    parts.push(`by ${names.length === 1 ? names[0] : `${names.length} cols`}`);
  }
  if (values) parts.push(`(${values})`);

  return parts.length > 0 ? `Pivot ${parts.join(" ")}` : "";
}

function generateUnpivotComment(config: ToolConfig): string {
  const on = config.on as unknown[] | undefined;

  if (!on || on.length === 0) return "";

  const names = on.map(safeString).filter(Boolean);
  if (names.length === 1) {
    return `Unpivot ${names[0]}`;
  }
  return `Unpivot ${names.length} columns`;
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

function extractFilename(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || path;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatCondition(c: {
  column?: string;
  operator?: string;
  value?: unknown;
}): string {
  if (!c.column) return "";
  const op = c.operator || "=";
  const val = c.value !== undefined && c.value !== null ? String(c.value) : "";
  if (val) {
    return `${c.column} ${op} ${val}`;
  }
  return `${c.column} ${op}`;
}
