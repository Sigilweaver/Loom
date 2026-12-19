import { useCallback, useMemo } from "react";
import { AlertTriangle } from "lucide-react";
import {
  ToolConfig,
  Tool,
  Wire,
  WorkflowMeta,
  EmissionMap,
  FieldValue,
} from "@domain/workflow/entities/workflow";
import { useToolConfiguration } from "@hooks/useToolConfiguration";
import { ColumnSchema } from "@api/backend";
import { ConfigSelect } from "@components/primitives/ConfigSelect";
import { ConfigText } from "@components/primitives/ConfigText";
import { ConfigNumber } from "@components/primitives/ConfigNumber";
import { ConfigBoolean } from "@components/primitives/ConfigBoolean";
import { Button } from "@components/ui/Button";
import { CommonSockets } from "@domain/workflow/constants/socketIds";
import { getUpstreamState, savedSettings, UpstreamStatus } from "../UpstreamStatus";

type SplitMode = "columns" | "rows";

const DEFAULT_DELIMITER = ",";
const DEFAULT_COUNT = 2;
const MIN_COUNT = 1;
const MAX_COUNT = 100;

const MODES: { value: SplitMode; label: string }[] = [
  { value: "columns", label: "Split to columns" },
  { value: "rows", label: "Split to rows" },
];

const EXTRA_OPTIONS = [
  {
    value: "drop",
    label: "Drop extra pieces",
    description: "Pieces past the last column are discarded.",
  },
  {
    value: "keep_in_last",
    label: "Keep rest in last column",
    description: "The last column holds the rest of the text, unsplit.",
  },
];

const DELIMITER_PRESETS = [
  { label: "Comma", value: "," },
  { label: "Semicolon", value: ";" },
  { label: "Pipe", value: "|" },
  { label: "Space", value: " " },
  { label: "Dash", value: "-" },
];

const TEXT_DTYPES = new Set(["String", "Utf8", "Categorical"]);

/** Names of the columns Split Text adds in columns mode. */
export function splitTextOutputNames(column: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${column}_${i + 1}`);
}

interface SplitTextConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
  toolId: string;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

export function SplitTextConfiguration({
  config,
  onChange,
  toolId,
  tools,
  wires,
  workflowMeta,
}: SplitTextConfigurationProps) {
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
  const mode: SplitMode = config.mode === "rows" ? "rows" : "columns";
  const delimiter =
    typeof config.delimiter === "string" ? config.delimiter : DEFAULT_DELIMITER;
  const count = typeof config.count === "number" ? config.count : DEFAULT_COUNT;
  const extra = config.extra === "keep_in_last" ? "keep_in_last" : "drop";
  const keepOriginal = config.keep_original !== false;
  const trim = config.trim !== false;
  const skipEmpty = config.skip_empty === true;

  const update = useCallback(
    (key: string, value: FieldValue | undefined, emitPatch: EmissionMap) => {
      onChange({
        ...config,
        [key]: value,
        _emit: {
          ...config._emit,
          ...emitPatch,
        },
      });
    },
    [config, onChange]
  );

  const handleMode = useCallback(
    (next: SplitMode) => {
      if (next === mode) return;
      update("mode", next, next === "columns" ? {} : { mode: true });
    },
    [mode, update]
  );

  const columnOptions = useMemo(
    () =>
      inputColumns.map((col) => ({
        value: col.name,
        label: col.name,
        description: col.dtype,
      })),
    [inputColumns]
  );

  const selectedColumn = inputColumns.find((c) => c.name === column);
  const columnMissing = column !== "" && inputColumns.length > 0 && !selectedColumn;
  const notText = selectedColumn !== undefined && !TEXT_DTYPES.has(selectedColumn.dtype);

  const countValid =
    Number.isInteger(count) && count >= MIN_COUNT && count <= MAX_COUNT;

  const outputNames = useMemo(
    () => (column && countValid ? splitTextOutputNames(column, count) : []),
    [column, count, countValid]
  );

  const clashes = useMemo(() => {
    if (mode !== "columns") return [];
    const existing = new Set(inputColumns.map((c) => c.name));
    return outputNames.filter((name) => existing.has(name));
  }, [mode, inputColumns, outputNames]);

  const shownNames =
    outputNames.length > 4
      ? `${outputNames.slice(0, 3).join(", ")} ... ${outputNames[outputNames.length - 1]}`
      : outputNames.join(", ");

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        {/* Info Section */}
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">
            Split Text Tool
          </h3>
          <p className="mb-2 text-theme-text-secondary">
            Split one text column on a delimiter, into new columns or into one
            row per piece.
          </p>
        </div>

        {/* Column */}
        <UpstreamStatus
          {...upstream}
          saved={savedSettings(
            { label: "Column to split", values: [column] }
          )}
        />

        {upstreamReady && (
          <ConfigSelect
            configKey="column"
            value={column || undefined}
            onChange={(value, emitPatch) => update("column", value ?? "", emitPatch)}
            label="Column to split"
            description="Columns that are not text are split as text."
            options={columnOptions}
            placeholder="Choose a column"
            noOptionsMessage="No columns available from input."
            required
          />
        )}

        {columnMissing && (
          <div className="p-3 text-sm border rounded bg-theme-status-warning-bg border-theme-status-warning-border text-theme-status-warning-text">
            Column &quot;{column}&quot; is not in the input.
          </div>
        )}

        {notText && (
          <p className="text-xs text-theme-text-tertiary">
            {column} is {selectedColumn?.dtype}; it will be split as text, and the
            result is text.
          </p>
        )}

        {/* Mode */}
        <div className="space-y-2">
          <span
            id={`${toolId}-split-mode`}
            className="block text-sm font-medium text-theme-text-primary"
          >
            Split into
          </span>
          <div
            role="radiogroup"
            aria-labelledby={`${toolId}-split-mode`}
            className="flex gap-2"
          >
            {MODES.map((option) => (
              <Button
                key={option.value}
                role="radio"
                aria-checked={mode === option.value}
                variant={mode === option.value ? "primary" : "secondary"}
                onClick={() => handleMode(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>

        {/* Delimiter */}
        <ConfigText
          configKey="delimiter"
          value={delimiter}
          onChange={(value, emitPatch) => update("delimiter", value ?? "", emitPatch)}
          label="Delimiter"
          description="The exact text to split on. It is not a pattern."
          defaultValue={DEFAULT_DELIMITER}
          placeholder=","
          presetOptions={DELIMITER_PRESETS}
          emitEmptyString
          required
        />

        {/* Mode-specific options */}
        {mode === "columns" ? (
          <>
            <ConfigNumber
              configKey="count"
              value={count}
              onChange={(value, emitPatch) => update("count", value, emitPatch)}
              label="Number of columns"
              description={`New columns are named after the column, from _1 to _N (${MIN_COUNT} to ${MAX_COUNT}). Missing pieces are empty (null).`}
              defaultValue={DEFAULT_COUNT}
              min={MIN_COUNT}
              max={MAX_COUNT}
              integerOnly
              required
            />
            <ConfigSelect
              configKey="extra"
              value={extra}
              onChange={(value, emitPatch) => update("extra", value ?? "drop", emitPatch)}
              label="Extra pieces"
              description="When the text has more pieces than columns"
              defaultValue="drop"
              options={EXTRA_OPTIONS}
            />
            <ConfigBoolean
              configKey="keep_original"
              value={keepOriginal}
              onChange={(value, emitPatch) => update("keep_original", value ?? true, emitPatch)}
              label="Keep original column"
              defaultValue={true}
            />
          </>
        ) : (
          <ConfigBoolean
            configKey="skip_empty"
            value={skipEmpty}
            onChange={(value, emitPatch) => update("skip_empty", value ?? false, emitPatch)}
            label="Skip empty pieces"
            description="Drop pieces that are empty. A value with nothing left stays as one empty row."
            defaultValue={false}
          />
        )}

        <ConfigBoolean
          configKey="trim"
          value={trim}
          onChange={(value, emitPatch) => update("trim", value ?? true, emitPatch)}
          label="Trim whitespace"
          description="Remove spaces at the start and end of each piece."
          defaultValue={true}
        />

        {/* Name clash */}
        {clashes.length > 0 && (
          <div
            role="alert"
            className="flex items-start gap-2 p-3 text-sm border rounded bg-theme-status-error-bg border-theme-status-error-border"
          >
            <AlertTriangle className="w-4 h-4 text-theme-status-error-text mt-0.5 flex-shrink-0" />
            <p className="text-theme-status-error-text">
              The input already has {clashes.length === 1 ? "a column" : "columns"} named{" "}
              {clashes.join(", ")}. Rename {clashes.length === 1 ? "it" : "them"} first, or
              lower the number of columns.
            </p>
          </div>
        )}

        {/* Summary */}
        {column && (
          <div className="p-3 text-sm border rounded bg-theme-surface-elevated border-theme-border-secondary">
            <h4 className="mb-1 font-medium text-theme-text-primary">
              Result Preview
            </h4>
            {mode === "columns" ? (
              <p className="text-theme-text-secondary">
                {outputNames.length > 0 ? (
                  <>
                    Adds <span className="text-theme-status-info-text">{shownNames}</span>
                    {keepOriginal ? ` after ${column}.` : ` in place of ${column}.`}
                  </>
                ) : (
                  `Choose ${MIN_COUNT} to ${MAX_COUNT} columns.`
                )}
              </p>
            ) : (
              <p className="text-theme-text-secondary">
                Each piece of {column} becomes its own row. The other columns are
                repeated on every row.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
