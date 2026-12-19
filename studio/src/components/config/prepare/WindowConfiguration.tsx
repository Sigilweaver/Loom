import { useCallback, useMemo } from "react";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import {
  ToolConfig,
  Tool,
  Wire,
  WorkflowMeta,
  FieldValue,
} from "@domain/workflow/entities/workflow";
import { useToolConfiguration } from "@hooks/useToolConfiguration";
import { ColumnSchema } from "@api/backend";
import { Button, IconButton } from "@components/ui/Button";
import { CommonSockets } from "@domain/workflow/constants/socketIds";
import { getUpstreamState, savedSettings, UpstreamStatus } from "../UpstreamStatus";

export type WindowFunction =
  | "running_sum"
  | "running_mean"
  | "running_count"
  | "row_number"
  | "lag"
  | "lead"
  | "rank"
  | "moving_average"
  | "moving_sum";

type RankMethod = "ordinal" | "dense" | "min";

export interface WindowOrder {
  column: string;
  descending?: boolean;
}

export interface WindowCalculation {
  function: WindowFunction;
  column?: string;
  output_name: string;
  offset?: number;
  method?: RankMethod;
  descending?: boolean;
  window_size?: number;
  min_periods?: number | null;
}

const DEFAULT_OFFSET = 1;
const DEFAULT_METHOD: RankMethod = "min";
const DEFAULT_WINDOW_SIZE = 3;

const FUNCTIONS: { value: WindowFunction; label: string; suffix: string }[] = [
  { value: "running_sum", label: "Running total", suffix: "running_total" },
  { value: "running_mean", label: "Running average", suffix: "running_avg" },
  { value: "running_count", label: "Running count", suffix: "running_count" },
  { value: "row_number", label: "Row number", suffix: "row_number" },
  { value: "lag", label: "Previous value", suffix: "previous" },
  { value: "lead", label: "Next value", suffix: "next" },
  { value: "rank", label: "Rank", suffix: "rank" },
  { value: "moving_average", label: "Moving average", suffix: "moving_avg" },
  { value: "moving_sum", label: "Moving total", suffix: "moving_total" },
];

const RANK_METHODS: { value: RankMethod; label: string }[] = [
  { value: "min", label: "Ties share the lowest rank (1, 2, 2, 4)" },
  { value: "dense", label: "Ties share a rank, no gaps (1, 2, 2, 3)" },
  { value: "ordinal", label: "No ties: in window order (1, 2, 3, 4)" },
];

/** Functions that need a number column (matches the Server's Window tool). */
const NUMERIC_FUNCTIONS = new Set<WindowFunction>([
  "running_sum",
  "running_mean",
  "moving_average",
  "moving_sum",
]);

const NUMERIC_DTYPES = new Set([
  "Int8", "Int16", "Int32", "Int64",
  "UInt8", "UInt16", "UInt32", "UInt64",
  "Float32", "Float64", "Decimal",
]);

const FIELD_CLASS =
  "w-full px-2 py-1 text-xs rounded border bg-theme-surface-panel border-theme-border-primary text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-theme-interactive-accent";

/** Suggested name for a calculation's new column. */
export function windowOutputName(fn: WindowFunction, column: string): string {
  const suffix = FUNCTIONS.find((f) => f.value === fn)?.suffix ?? fn;
  if (fn === "row_number" || !column) return suffix;
  return `${column}_${suffix}`;
}

/** The calculation with only the keys its function reads. */
function forFunction(fn: WindowFunction, prev: WindowCalculation): WindowCalculation {
  const next: WindowCalculation = { function: fn, output_name: prev.output_name };
  if (fn !== "row_number") next.column = prev.column ?? "";
  if (fn === "lag" || fn === "lead") next.offset = prev.offset ?? DEFAULT_OFFSET;
  if (fn === "rank") {
    next.method = prev.method ?? DEFAULT_METHOD;
    next.descending = prev.descending ?? false;
  }
  if (fn === "moving_average" || fn === "moving_sum") {
    next.window_size = prev.window_size ?? DEFAULT_WINDOW_SIZE;
    next.min_periods = prev.min_periods ?? null;
  }
  return next;
}

function parseStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function parseOrder(value: unknown): WindowOrder[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null)
    .map((v) => ({
      column: typeof v.column === "string" ? v.column : "",
      descending: v.descending === true,
    }));
}

function parseCalculations(value: unknown): WindowCalculation[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is WindowCalculation => typeof v === "object" && v !== null && "function" in v
  );
}

interface WindowConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
  toolId: string;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

export function WindowConfiguration({
  config,
  onChange,
  toolId,
  tools,
  wires,
  workflowMeta,
}: WindowConfigurationProps) {
  // Unified configuration hook - handles metadata and connections
  const { columns, loading, hasInput, error, errorToolId, refreshMetadata } = useToolConfiguration({
    toolId,
    socketId: CommonSockets.INPUT,
    tools,
    wires,
    workflowMeta,
    config,
    onChange,
  });

  const upstream = {
    toolId,
    hasInput,
    loading,
    error,
    errorToolId,
    columnCount: columns.length,
    onRetry: refreshMetadata,
  };
  const upstreamReady = getUpstreamState(upstream) === "ready";

  const inputColumns: ColumnSchema[] = columns;

  const groupBy = useMemo(() => parseStringList(config.group_by), [config.group_by]);
  const orderBy = useMemo(() => parseOrder(config.order_by), [config.order_by]);
  const calculations = useMemo(
    () => parseCalculations(config.operations),
    [config.operations]
  );

  // Every change marks its key for saving, as the primitives' emitPatch does.
  const update = useCallback(
    (key: "group_by" | "order_by" | "operations", value: unknown) => {
      onChange({
        ...config,
        [key]: value as FieldValue,
        _emit: {
          ...config._emit,
          [key]: true,
        },
      });
    },
    [config, onChange]
  );

  const dtypeOf = useMemo(() => {
    const map = new Map(inputColumns.map((c) => [c.name, c.dtype]));
    return (name: string) => map.get(name);
  }, [inputColumns]);

  const columnOptions = inputColumns.map((c) => (
    <option key={c.name} value={c.name}>
      {c.name}
    </option>
  ));

  // Group by
  const addGroup = (name: string) => {
    if (name && !groupBy.includes(name)) update("group_by", [...groupBy, name]);
  };
  const removeGroup = (name: string) =>
    update("group_by", groupBy.filter((c) => c !== name));

  // Order by
  const addOrder = (name: string) => {
    if (name && !orderBy.some((o) => o.column === name)) {
      update("order_by", [...orderBy, { column: name, descending: false }]);
    }
  };
  const setOrderDescending = (index: number, descending: boolean) =>
    update(
      "order_by",
      orderBy.map((o, i) => (i === index ? { ...o, descending } : o))
    );
  const removeOrder = (index: number) =>
    update("order_by", orderBy.filter((_, i) => i !== index));

  // Calculations
  const setCalculation = (index: number, next: WindowCalculation) =>
    update(
      "operations",
      calculations.map((c, i) => (i === index ? next : c))
    );

  const addCalculation = () =>
    update("operations", [
      ...calculations,
      { function: "running_sum", column: "", output_name: "" },
    ]);

  const removeCalculation = (index: number) =>
    update("operations", calculations.filter((_, i) => i !== index));

  /** Keep a suggested name in step with the function and column. */
  const renamed = (prev: WindowCalculation, next: WindowCalculation): WindowCalculation => {
    const suggested = windowOutputName(prev.function, prev.column ?? "");
    if (prev.output_name === "" || prev.output_name === suggested) {
      return { ...next, output_name: windowOutputName(next.function, next.column ?? "") };
    }
    return next;
  };

  const changeFunction = (index: number, fn: WindowFunction) => {
    const prev = calculations[index];
    if (!prev) return;
    setCalculation(index, renamed(prev, forFunction(fn, prev)));
  };

  const changeColumn = (index: number, column: string) => {
    const prev = calculations[index];
    if (!prev) return;
    setCalculation(index, renamed(prev, { ...prev, column }));
  };

  // Problems shown before running (the Server refuses the same configs).
  const inputNames = useMemo(() => new Set(inputColumns.map((c) => c.name)), [inputColumns]);
  const problems = useMemo(() => {
    const issues: string[] = [];
    if (inputColumns.length > 0) {
      const missing = [
        ...groupBy,
        ...orderBy.map((o) => o.column),
        ...calculations
          .filter((c) => c.function !== "row_number")
          .map((c) => c.column ?? ""),
      ].filter((name) => name !== "" && !inputNames.has(name));
      for (const name of new Set(missing)) {
        issues.push(`Column "${name}" is not in the input.`);
      }
      for (const calc of calculations) {
        const dtype = calc.column ? dtypeOf(calc.column) : undefined;
        if (NUMERIC_FUNCTIONS.has(calc.function) && dtype && !NUMERIC_DTYPES.has(dtype)) {
          const label = FUNCTIONS.find((f) => f.value === calc.function)?.label;
          issues.push(`${label} needs a number column, but ${calc.column} is ${dtype}.`);
        }
      }
    }
    const names = calculations.map((c) => c.output_name).filter((n) => n !== "");
    for (const name of new Set(names)) {
      if (inputNames.has(name)) {
        issues.push(`The input already has a column named ${name}. Choose another name.`);
      } else if (names.filter((n) => n === name).length > 1) {
        issues.push(`The new column name ${name} is used more than once.`);
      }
    }
    return issues;
  }, [inputColumns, inputNames, groupBy, orderBy, calculations, dtypeOf]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        {/* Info Section */}
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">Window Tool</h3>
          <p className="mb-2 text-theme-text-secondary">
            Add running totals, previous and next values, ranks and moving
            averages, computed over ordered rows of each group. Every row is
            kept, in its original order.
          </p>
        </div>

        <UpstreamStatus
          {...upstream}
          saved={savedSettings(
            { label: "Group by", values: groupBy },
            {
              label: "Order by",
              values: orderBy
                .filter((o) => o.column)
                .map((o) => `${o.column} (${o.descending ? "descending" : "ascending"})`),
            }
          )}
        />

        {upstreamReady && (
          <>
            {/* Group by */}
            <section className="space-y-2" aria-labelledby={`${toolId}-window-groups`}>
              <h4
                id={`${toolId}-window-groups`}
                className="text-sm font-medium text-theme-text-primary"
              >
                Group by
              </h4>
              <p className="text-xs text-theme-text-tertiary">
                Each group is calculated on its own. With no group, the whole
                table is one group.
              </p>
              {groupBy.length > 0 && (
                <ul className="flex flex-wrap gap-1">
                  {groupBy.map((name) => (
                    <li
                      key={name}
                      className="flex items-center gap-1 px-2 py-0.5 text-xs rounded border border-theme-border-secondary text-theme-text-primary"
                    >
                      {name}
                      <IconButton
                        label={`Remove group ${name}`}
                        variant="danger"
                        onClick={() => removeGroup(name)}
                      >
                        <Trash2 className="w-3 h-3" />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              )}
              <select
                aria-label="Add group column"
                className={FIELD_CLASS}
                value=""
                onChange={(e) => addGroup(e.target.value)}
              >
                <option value="">Add a group column...</option>
                {inputColumns
                  .filter((c) => !groupBy.includes(c.name))
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </section>

            {/* Order by */}
            <section className="space-y-2" aria-labelledby={`${toolId}-window-order`}>
              <h4
                id={`${toolId}-window-order`}
                className="text-sm font-medium text-theme-text-primary"
              >
                Order rows by
              </h4>
              <p className="text-xs text-theme-text-tertiary">
                {orderBy.length === 0
                  ? "No order chosen: rows are taken in their input order."
                  : "Empty (null) values come last."}
              </p>
              {orderBy.map((order, index) => (
                <div key={order.column} className="flex items-center gap-2">
                  <span className="flex-1 text-xs text-theme-text-primary">{order.column}</span>
                  <select
                    aria-label={`Direction for ${order.column}`}
                    className={`${FIELD_CLASS} w-32`}
                    value={order.descending ? "desc" : "asc"}
                    onChange={(e) => setOrderDescending(index, e.target.value === "desc")}
                  >
                    <option value="asc">Ascending</option>
                    <option value="desc">Descending</option>
                  </select>
                  <IconButton
                    label={`Remove order ${order.column}`}
                    variant="danger"
                    onClick={() => removeOrder(index)}
                  >
                    <Trash2 className="w-3 h-3" />
                  </IconButton>
                </div>
              ))}
              <select
                aria-label="Add order column"
                className={FIELD_CLASS}
                value=""
                onChange={(e) => addOrder(e.target.value)}
              >
                <option value="">Add an order column...</option>
                {inputColumns
                  .filter((c) => !orderBy.some((o) => o.column === c.name))
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </section>
          </>
        )}

        {/* Calculations */}
        <section className="space-y-2" aria-labelledby={`${toolId}-window-calcs`}>
          <h4
            id={`${toolId}-window-calcs`}
            className="text-sm font-medium text-theme-text-primary"
          >
            Calculations
          </h4>
          {calculations.length === 0 && (
            <p className="text-xs text-theme-text-tertiary">
              Add a calculation to make a new column.
            </p>
          )}
          {calculations.map((calc, index) => {
            const n = index + 1;
            const moving = calc.function === "moving_average" || calc.function === "moving_sum";
            return (
              <div
                key={index}
                className="p-2 space-y-2 border rounded border-theme-border-secondary"
                data-testid={`window-calculation-${n}`}
              >
                <div className="flex items-center gap-2">
                  <select
                    aria-label={`Function ${n}`}
                    className={FIELD_CLASS}
                    value={calc.function}
                    onChange={(e) => changeFunction(index, e.target.value as WindowFunction)}
                  >
                    {FUNCTIONS.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <IconButton
                    label={`Remove calculation ${n}`}
                    variant="danger"
                    onClick={() => removeCalculation(index)}
                  >
                    <Trash2 className="w-3 h-3" />
                  </IconButton>
                </div>

                {calc.function !== "row_number" && (
                  <select
                    aria-label={`Column ${n}`}
                    className={FIELD_CLASS}
                    value={calc.column ?? ""}
                    onChange={(e) => changeColumn(index, e.target.value)}
                  >
                    <option value="">Choose a column</option>
                    {calc.column && !inputNames.has(calc.column) && (
                      <option value={calc.column}>{calc.column}</option>
                    )}
                    {columnOptions}
                  </select>
                )}

                {(calc.function === "lag" || calc.function === "lead") && (
                  <label className="flex items-center gap-2 text-xs text-theme-text-secondary">
                    Rows {calc.function === "lag" ? "back" : "ahead"}
                    <input
                      type="number"
                      min={1}
                      step={1}
                      aria-label={`Offset ${n}`}
                      className={`${FIELD_CLASS} w-20`}
                      value={calc.offset ?? DEFAULT_OFFSET}
                      onChange={(e) =>
                        setCalculation(index, { ...calc, offset: Number(e.target.value) })
                      }
                    />
                  </label>
                )}

                {calc.function === "rank" && (
                  <>
                    <select
                      aria-label={`Rank ties ${n}`}
                      className={FIELD_CLASS}
                      value={calc.method ?? DEFAULT_METHOD}
                      onChange={(e) =>
                        setCalculation(index, { ...calc, method: e.target.value as RankMethod })
                      }
                    >
                      {RANK_METHODS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <label className="flex items-center gap-2 text-xs text-theme-text-secondary">
                      <input
                        type="checkbox"
                        checked={calc.descending === true}
                        onChange={(e) =>
                          setCalculation(index, { ...calc, descending: e.target.checked })
                        }
                      />
                      Largest value is rank 1
                    </label>
                  </>
                )}

                {moving && (
                  <div className="flex gap-2">
                    <label className="flex items-center gap-2 text-xs text-theme-text-secondary">
                      Window size
                      <input
                        type="number"
                        min={1}
                        step={1}
                        aria-label={`Window size ${n}`}
                        className={`${FIELD_CLASS} w-20`}
                        value={calc.window_size ?? DEFAULT_WINDOW_SIZE}
                        onChange={(e) =>
                          setCalculation(index, { ...calc, window_size: Number(e.target.value) })
                        }
                      />
                    </label>
                    <label className="flex items-center gap-2 text-xs text-theme-text-secondary">
                      Minimum values
                      <input
                        type="number"
                        min={1}
                        step={1}
                        aria-label={`Minimum values ${n}`}
                        placeholder={String(calc.window_size ?? DEFAULT_WINDOW_SIZE)}
                        className={`${FIELD_CLASS} w-20`}
                        value={calc.min_periods ?? ""}
                        onChange={(e) =>
                          setCalculation(index, {
                            ...calc,
                            min_periods: e.target.value === "" ? null : Number(e.target.value),
                          })
                        }
                      />
                    </label>
                  </div>
                )}

                <input
                  type="text"
                  aria-label={`New column name ${n}`}
                  placeholder="New column name"
                  className={FIELD_CLASS}
                  value={calc.output_name}
                  onChange={(e) =>
                    setCalculation(index, { ...calc, output_name: e.target.value })
                  }
                />
              </div>
            );
          })}
          <Button variant="secondary" size="sm" onClick={addCalculation}>
            <Plus className="w-3.5 h-3.5" />
            Add calculation
          </Button>
        </section>

        {problems.length > 0 && (
          <div
            role="alert"
            className="flex items-start gap-2 p-3 text-sm border rounded bg-theme-status-error-bg border-theme-status-error-border"
          >
            <AlertTriangle className="w-4 h-4 text-theme-status-error-text mt-0.5 flex-shrink-0" />
            <ul className="space-y-1 text-theme-status-error-text">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
