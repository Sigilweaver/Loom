import { useCallback, useMemo } from "react";
import { AlertTriangle, Trash2 } from "lucide-react";
import {
  ToolConfig,
  Tool,
  Wire,
  WorkflowMeta,
  FieldValue,
} from "@domain/workflow/entities/workflow";
import { useToolConfiguration } from "@hooks/useToolConfiguration";
import { ColumnSchema } from "@api/backend";
import { IconButton } from "@components/ui/Button";
import { CommonSockets } from "@domain/workflow/constants/socketIds";
import { getUpstreamState, savedSettings, UpstreamStatus } from "../UpstreamStatus";

export type TopNTies = "exact" | "include";

export interface TopNOrder {
  column: string;
  descending?: boolean;
}

// Defaults match the Server's Top N tool and Studio's defaultConfig.
const DEFAULT_N = 5;
const DEFAULT_TIES: TopNTies = "exact";

const TIES_OPTIONS: { value: TopNTies; label: string; description: string }[] = [
  {
    value: "exact",
    label: "Exactly N rows",
    description: "Rows that tie are taken in their input order.",
  },
  {
    value: "include",
    label: "Keep every row tied with the last one",
    description: "A group can return more than N rows.",
  },
];

/** Types that cannot be put in order (matches the Server). */
const UNORDERABLE_DTYPES = new Set(["List", "Struct"]);

const FIELD_CLASS =
  "w-full px-2 py-1 text-xs rounded border bg-theme-surface-panel border-theme-border-primary text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-theme-interactive-accent";

function parseStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function parseOrder(value: unknown): TopNOrder[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null)
    .map((v) => ({
      column: typeof v.column === "string" ? v.column : "",
      descending: v.descending === true,
    }));
}

interface TopNConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
  toolId: string;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

export function TopNConfiguration({
  config,
  onChange,
  toolId,
  tools,
  wires,
  workflowMeta,
}: TopNConfigurationProps) {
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

  // An emptied box is kept as null (not the default) so the user can type a new number.
  const n = config.n === undefined ? DEFAULT_N : config.n;
  const ties = (config.ties as TopNTies | undefined) ?? DEFAULT_TIES;
  const groupBy = useMemo(() => parseStringList(config.group_by), [config.group_by]);
  const orderBy = useMemo(() => parseOrder(config.order_by), [config.order_by]);

  // Every change marks its key for saving, as Window's panel does.
  const update = useCallback(
    (key: "n" | "order_by" | "group_by" | "ties", value: unknown) => {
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

  // Order by. A new column starts with the highest values first.
  const addOrder = (name: string) => {
    if (name && !orderBy.some((o) => o.column === name)) {
      update("order_by", [...orderBy, { column: name, descending: true }]);
    }
  };
  const setOrderDescending = (index: number, descending: boolean) =>
    update(
      "order_by",
      orderBy.map((o, i) => (i === index ? { ...o, descending } : o))
    );
  const removeOrder = (index: number) =>
    update("order_by", orderBy.filter((_, i) => i !== index));

  // Group by
  const addGroup = (name: string) => {
    if (name && !groupBy.includes(name)) update("group_by", [...groupBy, name]);
  };
  const removeGroup = (name: string) =>
    update("group_by", groupBy.filter((c) => c !== name));

  const inputNames = useMemo(() => new Set(inputColumns.map((c) => c.name)), [inputColumns]);
  const dtypeOf = useMemo(() => {
    const map = new Map(inputColumns.map((c) => [c.name, c.dtype]));
    return (name: string) => map.get(name);
  }, [inputColumns]);

  // A column already used in one list is not offered in the other.
  const used = useMemo(
    () => new Set([...groupBy, ...orderBy.map((o) => o.column)]),
    [groupBy, orderBy]
  );

  // Problems shown before running (the Server refuses the same configs).
  const problems = useMemo(() => {
    const issues: string[] = [];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) {
      issues.push("Rows to keep (N) must be a whole number of 1 or more.");
    }
    if (inputColumns.length > 0) {
      const missing = [...orderBy.map((o) => o.column), ...groupBy].filter(
        (name) => name !== "" && !inputNames.has(name)
      );
      for (const name of new Set(missing)) {
        issues.push(`Column "${name}" is not in the input.`);
      }
      for (const order of orderBy) {
        const dtype = dtypeOf(order.column);
        if (dtype && UNORDERABLE_DTYPES.has(dtype)) {
          issues.push(`Cannot order by ${order.column}, which is ${dtype}.`);
        }
      }
    }
    for (const order of orderBy) {
      if (groupBy.includes(order.column)) {
        issues.push(
          `${order.column} is both a group column and an order column. Remove it from one of them.`
        );
      }
    }
    return issues;
  }, [n, inputColumns, inputNames, orderBy, groupBy, dtypeOf]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        {/* Info Section */}
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">Top N Tool</h3>
          <p className="mb-2 text-theme-text-secondary">
            Keep the N rows with the highest or lowest values, for the whole
            table or for each group. Rows come out grouped, best first.
          </p>
        </div>

        {/* Number of rows */}
        <label className="flex items-center gap-2 text-sm text-theme-text-primary">
          Rows to keep (N)
          <input
            type="number"
            min={1}
            step={1}
            aria-label="Rows to keep"
            className={`${FIELD_CLASS} w-24`}
            value={typeof n === "number" ? n : ""}
            onChange={(e) =>
              update("n", e.target.value === "" ? null : Number(e.target.value))
            }
          />
        </label>

        <UpstreamStatus
          {...upstream}
          saved={savedSettings(
            {
              label: "Top by",
              values: orderBy
                .filter((o) => o.column)
                .map((o) => `${o.column} (${o.descending ? "descending" : "ascending"})`),
            },
            { label: "Group by", values: groupBy }
          )}
        />

        {upstreamReady && (
          <>
            {/* Order by */}
            <section className="space-y-2" aria-labelledby={`${toolId}-topn-order`}>
              <h4
                id={`${toolId}-topn-order`}
                className="text-sm font-medium text-theme-text-primary"
              >
                Top by
              </h4>
              <p className="text-xs text-theme-text-tertiary">
                {orderBy.length === 0
                  ? "Choose the column that decides which rows are top."
                  : "Later columns break ties. Empty (null) values are never top."}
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
                    <option value="desc">Highest first</option>
                    <option value="asc">Lowest first</option>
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
                  .filter((c) => !used.has(c.name))
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </section>

            {/* Group by */}
            <section className="space-y-2" aria-labelledby={`${toolId}-topn-groups`}>
              <h4
                id={`${toolId}-topn-groups`}
                className="text-sm font-medium text-theme-text-primary"
              >
                Group by
              </h4>
              <p className="text-xs text-theme-text-tertiary">
                Keep the top rows of each group. With no group, the whole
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
                  .filter((c) => !used.has(c.name))
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </section>
          </>
        )}

        {/* Ties */}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-theme-text-primary">
            Ties at the last place
          </legend>
          {TIES_OPTIONS.map((option) => (
            <label
              key={option.value}
              className="flex items-start gap-2 text-xs text-theme-text-secondary"
            >
              <input
                type="radio"
                name={`${toolId}-topn-ties`}
                value={option.value}
                checked={ties === option.value}
                onChange={() => update("ties", option.value)}
                className="mt-0.5"
              />
              <span>
                <span className="text-theme-text-primary">{option.label}</span>
                <span className="block text-theme-text-tertiary">{option.description}</span>
              </span>
            </label>
          ))}
        </fieldset>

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
