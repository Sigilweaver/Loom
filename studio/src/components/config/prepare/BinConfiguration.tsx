import { useCallback, useMemo, useState } from "react";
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
import {
  BIN_DEFAULT_COUNT,
  BIN_DEFAULT_METHOD,
  BIN_DEFAULT_OUTPUT,
  BIN_DEFAULT_OUTPUT_COLUMN,
  BIN_MAX_BINS,
  binConfigProblems,
  parseBreaks,
  type BinMethod,
  type BinOutput,
} from "@domain/workflow/services/bin";
import { getUpstreamState, savedSettings, UpstreamStatus } from "../UpstreamStatus";

const METHOD_OPTIONS: { value: BinMethod; label: string; description: string }[] = [
  {
    value: "equalWidth",
    label: "Equal width",
    description: "Bins of the same width, from the smallest value to the largest.",
  },
  {
    value: "quantile",
    label: "Quantile (equal counts)",
    description:
      "Tiles with about the same number of rows. Equal values share a tile, so with many repeats some tiles are empty.",
  },
  {
    value: "breaks",
    label: "Break points",
    description: "Bins between the numbers you enter. N break points make N + 1 bins.",
  },
];

/** Number types the Server bins (matches the Server's BinTool). */
const NUMERIC_DTYPES = new Set([
  "Int8", "Int16", "Int32", "Int64",
  "UInt8", "UInt16", "UInt32", "UInt64",
  "Float32", "Float64", "Decimal",
]);

const FIELD_CLASS =
  "w-full px-2 py-1 text-xs rounded border bg-theme-surface-panel border-theme-border-primary text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-theme-interactive-accent";

type BinKey =
  | "column"
  | "method"
  | "count"
  | "breaks"
  | "groupBy"
  | "output"
  | "outputColumn"
  | "leftClosed";

function parseStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function parseNumberList(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((v): v is number => typeof v === "number") : [];
}

interface BinConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
  toolId: string;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

export function BinConfiguration({
  config,
  onChange,
  toolId,
  tools,
  wires,
  workflowMeta,
}: BinConfigurationProps) {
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

  const column = typeof config.column === "string" ? config.column : "";
  const method = (config.method as BinMethod | undefined) ?? BIN_DEFAULT_METHOD;
  // An emptied box is kept as null (not the default) so the user can type a new number.
  const count = config.count === undefined ? BIN_DEFAULT_COUNT : config.count;
  const breaks = useMemo(() => parseNumberList(config.breaks), [config.breaks]);
  const groupBy = useMemo(() => parseStringList(config.groupBy), [config.groupBy]);
  const output = (config.output as BinOutput | undefined) ?? BIN_DEFAULT_OUTPUT;
  const outputColumn =
    typeof config.outputColumn === "string" ? config.outputColumn : BIN_DEFAULT_OUTPUT_COLUMN;
  const leftClosed = config.leftClosed === true;

  // The break points box keeps what was typed; the config gets the numbers
  // once every piece is a number.
  const [breaksText, setBreaksText] = useState(() => breaks.join(", "));
  const [breaksInvalid, setBreaksInvalid] = useState<string | undefined>(undefined);

  // Every change marks its key for saving, as Top N's panel does.
  const update = useCallback(
    (key: BinKey, value: unknown) => {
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

  const changeBreaks = (text: string) => {
    setBreaksText(text);
    const parsed = parseBreaks(text);
    setBreaksInvalid(parsed.invalid);
    if (parsed.invalid === undefined) update("breaks", parsed.breaks);
  };

  const addGroup = (name: string) => {
    if (name && !groupBy.includes(name)) update("groupBy", [...groupBy, name]);
  };
  const removeGroup = (name: string) =>
    update("groupBy", groupBy.filter((c) => c !== name));

  const inputNames = useMemo(() => new Set(inputColumns.map((c) => c.name)), [inputColumns]);
  const numericColumns = useMemo(
    () => inputColumns.filter((c) => NUMERIC_DTYPES.has(c.dtype)),
    [inputColumns]
  );
  const usesGroups = method !== "breaks";

  // Problems shown before running (the Server refuses the same configs).
  const problems = useMemo(() => {
    const issues = binConfigProblems(config, { requireColumn: false });
    if (breaksInvalid !== undefined && method === "breaks") {
      issues.push(`"${breaksInvalid}" is not a number. Separate break points with commas.`);
    }
    if (inputColumns.length > 0) {
      const selected = inputColumns.find((c) => c.name === column);
      if (column !== "" && !selected) {
        issues.push(`Column "${column}" is not in the input.`);
      } else if (selected && !NUMERIC_DTYPES.has(selected.dtype)) {
        issues.push(`${column} holds ${selected.dtype}, not numbers. Choose a number column.`);
      }
      if (usesGroups) {
        for (const name of groupBy) {
          if (!inputNames.has(name)) issues.push(`Column "${name}" is not in the input.`);
        }
      }
      if (inputNames.has(outputColumn)) {
        issues.push(`The input already has a column named ${outputColumn}. Choose another name.`);
      }
    }
    return [...new Set(issues)];
  }, [config, breaksInvalid, method, inputColumns, inputNames, column, groupBy, usesGroups, outputColumn]);

  const countLabel = method === "quantile" ? "Number of tiles" : "Number of bins";

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        {/* Info Section */}
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">Bin Tool</h3>
          <p className="mb-2 text-theme-text-secondary">
            Add a column that says which bin or tile each row&apos;s number falls
            in. Rows and their order are unchanged; empty values get no bin.
          </p>
        </div>

        <UpstreamStatus
          {...upstream}
          saved={savedSettings(
            { label: "Column to bin", values: [column] },
            usesGroups && { label: "Group by", values: groupBy }
          )}
        />

        {upstreamReady && (
          <label className="block space-y-1 text-sm text-theme-text-primary">
            <span>Column to bin</span>
            <select
              aria-label="Column to bin"
              className={FIELD_CLASS}
              value={column}
              onChange={(e) => update("column", e.target.value)}
            >
              <option value="">Choose a number column...</option>
              {column !== "" && !numericColumns.some((c) => c.name === column) && (
                <option value={column}>{column}</option>
              )}
              {numericColumns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.dtype})
                </option>
              ))}
            </select>
          </label>
        )}

        {/* Method */}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-theme-text-primary">Method</legend>
          {METHOD_OPTIONS.map((option) => (
            <label
              key={option.value}
              className="flex items-start gap-2 text-xs text-theme-text-secondary"
            >
              <input
                type="radio"
                name={`${toolId}-bin-method`}
                value={option.value}
                checked={method === option.value}
                onChange={() => update("method", option.value)}
                className="mt-0.5"
              />
              <span>
                <span className="text-theme-text-primary">{option.label}</span>
                <span className="block text-theme-text-tertiary">{option.description}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {method === "breaks" ? (
          <label className="block space-y-1 text-sm text-theme-text-primary">
            <span>Break points</span>
            <input
              type="text"
              aria-label="Break points"
              placeholder="For example 0, 10, 100"
              className={FIELD_CLASS}
              value={breaksText}
              onChange={(e) => changeBreaks(e.target.value)}
            />
            <span className="block text-xs text-theme-text-tertiary">
              {breaks.length > 0
                ? `${breaks.length + 1} bins: up to ${breaks[0]} is bin 1, above ${breaks[breaks.length - 1]} is bin ${breaks.length + 1}.`
                : "Ascending numbers, separated by commas."}
            </span>
          </label>
        ) : (
          <label className="flex items-center gap-2 text-sm text-theme-text-primary">
            {countLabel}
            <input
              type="number"
              min={1}
              max={BIN_MAX_BINS}
              step={1}
              aria-label={countLabel}
              className={`${FIELD_CLASS} w-24`}
              value={typeof count === "number" ? count : ""}
              onChange={(e) =>
                update("count", e.target.value === "" ? null : Number(e.target.value))
              }
            />
          </label>
        )}

        {/* Group by */}
        {usesGroups && upstreamReady && (
          <section className="space-y-2" aria-labelledby={`${toolId}-bin-groups`}>
            <h4
              id={`${toolId}-bin-groups`}
              className="text-sm font-medium text-theme-text-primary"
            >
              Group by
            </h4>
            <p className="text-xs text-theme-text-tertiary">
              Bin each group on its own values. With no group, the whole table is one group.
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
                .filter((c) => c.name !== column && !groupBy.includes(c.name))
                .map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
            </select>
          </section>
        )}

        {/* Edges */}
        <label className="flex items-start gap-2 text-xs text-theme-text-secondary">
          <input
            type="checkbox"
            aria-label="Include the left edge"
            checked={leftClosed}
            onChange={(e) => update("leftClosed", e.target.checked)}
            className="mt-0.5"
          />
          <span>
            <span className="text-theme-text-primary">Include the left edge</span>
            <span className="block text-theme-text-tertiary">
              {leftClosed
                ? "Bins are [a, b): a value on an edge goes in the upper bin."
                : "Bins are (a, b]: a value on an edge goes in the lower bin."}
            </span>
          </span>
        </label>

        {/* Output */}
        <label className="block space-y-1 text-sm text-theme-text-primary">
          <span>New column holds</span>
          <select
            aria-label="New column holds"
            className={FIELD_CLASS}
            value={output}
            onChange={(e) => update("output", e.target.value)}
          >
            <option value="number">Bin number (1, 2, 3 ...)</option>
            <option value="label">Interval label, such as (0, 10]</option>
          </select>
        </label>

        <label className="block space-y-1 text-sm text-theme-text-primary">
          <span>New column name</span>
          <input
            type="text"
            aria-label="New column name"
            className={FIELD_CLASS}
            value={outputColumn}
            onChange={(e) => update("outputColumn", e.target.value)}
          />
        </label>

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
