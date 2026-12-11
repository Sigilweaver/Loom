import { useCallback, useMemo } from "react";
import { AlertTriangle } from "lucide-react";
import {
  ToolConfig,
  Tool,
  Wire,
  WorkflowMeta,
  FieldValue,
} from "@domain/workflow/entities/workflow";
import { useToolConfiguration } from "@hooks/useToolConfiguration";
import { ColumnSchema } from "@api/backend";
import { ConfigSelect } from "@components/primitives/ConfigSelect";
import { ConfigBoolean } from "@components/primitives/ConfigBoolean";
import { CommonSockets } from "@domain/workflow/constants/socketIds";

export type CleanseTrim = "none" | "both" | "start" | "end";
export type CleanseCase = "none" | "upper" | "lower" | "title";

// Defaults match the Server's Cleanse tool and Studio's defaultConfig.
const DEFAULT_TRIM: CleanseTrim = "both";
const DEFAULT_CASE: CleanseCase = "none";

const TRIM_OPTIONS: { value: CleanseTrim; label: string }[] = [
  { value: "both", label: "Both ends" },
  { value: "start", label: "Start only" },
  { value: "end", label: "End only" },
  { value: "none", label: "Do not trim" },
];

const CASE_OPTIONS: { value: CleanseCase; label: string; description?: string }[] = [
  { value: "none", label: "Keep as it is" },
  { value: "upper", label: "UPPER CASE" },
  { value: "lower", label: "lower case" },
  {
    value: "title",
    label: "Title Case",
    description: "Any character that is not a letter starts a new word: it's becomes It'S.",
  },
];

/** Column types the text options change (matches the Server). */
const TEXT_DTYPES = new Set(["String", "Utf8"]);

/** Column types Nulls to zero changes (matches the Server). */
const NUMERIC_DTYPES = new Set([
  "Int8", "Int16", "Int32", "Int64",
  "UInt8", "UInt16", "UInt32", "UInt64",
  "Float32", "Float64", "Decimal",
]);

type CleanseKey =
  | "columns"
  | "all_text_columns"
  | "trim"
  | "collapse_whitespace"
  | "remove_digits"
  | "remove_punctuation"
  | "case"
  | "blanks_to_null"
  | "nulls_to_blank"
  | "nulls_to_zero";

function parseStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

interface CleanseConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
  toolId: string;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

export function CleanseConfiguration({
  config,
  onChange,
  toolId,
  tools,
  wires,
  workflowMeta,
}: CleanseConfigurationProps) {
  // Unified configuration hook - handles metadata and connections
  const { columns, loading, hasInput } = useToolConfiguration({
    toolId,
    socketId: CommonSockets.INPUT,
    tools,
    wires,
    workflowMeta,
    config,
    onChange,
  });

  const inputColumns: ColumnSchema[] = columns;
  const selected = useMemo(() => parseStringList(config.columns), [config.columns]);
  const allText = config.all_text_columns === true;
  const trim = (config.trim as CleanseTrim | undefined) ?? DEFAULT_TRIM;
  const kase = (config.case as CleanseCase | undefined) ?? DEFAULT_CASE;
  const flag = (key: CleanseKey) => config[key] === true;
  const blanksToNull = flag("blanks_to_null");
  const nullsToBlank = flag("nulls_to_blank");
  const nullsToZero = flag("nulls_to_zero");

  // Every change marks its key for saving, as Window's panel does.
  const update = useCallback(
    (key: CleanseKey, value: FieldValue) => {
      onChange({
        ...config,
        [key]: value,
        _emit: {
          ...config._emit,
          [key]: true,
        },
      });
    },
    [config, onChange]
  );

  const toggleColumn = (name: string) =>
    update(
      "columns",
      selected.includes(name) ? selected.filter((c) => c !== name) : [...selected, name]
    );

  // Keep the input order when choosing every column.
  const selectAll = () => update("columns", inputColumns.map((c) => c.name));
  const clearAll = () => update("columns", []);

  const inputNames = useMemo(() => new Set(inputColumns.map((c) => c.name)), [inputColumns]);
  const dtypeOf = useMemo(() => {
    const map = new Map(inputColumns.map((c) => [c.name, c.dtype]));
    return (name: string) => map.get(name);
  }, [inputColumns]);

  const textOn =
    trim !== "none" ||
    kase !== "none" ||
    flag("collapse_whitespace") ||
    flag("remove_digits") ||
    flag("remove_punctuation") ||
    blanksToNull ||
    nullsToBlank;

  // Problems shown before running (the Server refuses the same configs).
  const problems = useMemo(() => {
    const issues: string[] = [];
    if (!allText) {
      if (selected.length === 0) {
        issues.push("Choose the columns to clean, or turn on All text columns.");
      }
      if (inputColumns.length > 0) {
        for (const name of selected.filter((c) => !inputNames.has(c))) {
          issues.push(`Column "${name}" is not in the input.`);
        }
      }
    }
    if (blanksToNull && nullsToBlank) {
      issues.push("Blanks to null and Nulls to blank cannot both be on. Turn one of them off.");
    }
    return issues;
  }, [allText, selected, inputColumns, inputNames, blanksToNull, nullsToBlank]);

  // Chosen columns that no option changes, so the user is not surprised.
  const unchanged = useMemo(() => {
    if (allText || inputColumns.length === 0) return [];
    return selected.filter((name) => {
      const dtype = dtypeOf(name);
      if (dtype === undefined) return false;
      if (TEXT_DTYPES.has(dtype)) return !textOn;
      if (NUMERIC_DTYPES.has(dtype)) return !nullsToZero;
      return true;
    });
  }, [allText, inputColumns, selected, dtypeOf, textOn, nullsToZero]);

  const nothingToDo = !textOn && (!nullsToZero || allText);

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        {/* Info Section */}
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">Cleanse Tool</h3>
          <p className="mb-2 text-theme-text-secondary">
            Clean many columns at once. Each column keeps its name, place and
            type, and the other columns are not changed.
          </p>
        </div>

        {/* Columns */}
        <section className="space-y-2" aria-labelledby={`${toolId}-cleanse-columns`}>
          <h4
            id={`${toolId}-cleanse-columns`}
            className="text-sm font-medium text-theme-text-primary"
          >
            Columns to clean
          </h4>

          <ConfigBoolean
            configKey="all_text_columns"
            value={allText}
            onChange={(value) => update("all_text_columns", value === true)}
            label="All text columns"
            description="Clean every text (String) column of the input, including ones added later upstream."
            defaultValue={false}
          />

          {!hasInput && (
            <div className="p-3 text-sm rounded bg-theme-surface-elevated text-theme-text-tertiary">
              Connect an input to see available columns.
            </div>
          )}

          {hasInput && loading && (
            <div className="p-3 text-sm rounded bg-theme-surface-elevated text-theme-text-tertiary">
              Loading columns...
            </div>
          )}

          {hasInput && !loading && inputColumns.length === 0 && (
            <div className="p-3 text-sm rounded bg-theme-surface-elevated text-theme-text-tertiary">
              No columns available from input.
            </div>
          )}

          {hasInput && !loading && inputColumns.length > 0 && (
            <fieldset
              disabled={allText}
              aria-label="Columns"
              className="border rounded border-theme-border-secondary bg-theme-surface-elevated disabled:opacity-50"
            >
              <div className="flex items-center justify-between px-3 py-2 text-xs border-b border-theme-border-secondary text-theme-text-tertiary">
                <span>
                  {allText
                    ? "All text columns are cleaned"
                    : `${selected.filter((c) => inputNames.has(c)).length} of ${inputColumns.length} columns selected`}
                </span>
                <span className="flex gap-2">
                  <button
                    type="button"
                    onClick={selectAll}
                    className="px-2 py-1 rounded text-theme-text-secondary hover:text-theme-text-primary hover:bg-theme-surface-hover"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={clearAll}
                    disabled={selected.length === 0}
                    className="px-2 py-1 rounded text-theme-text-secondary hover:text-theme-text-primary hover:bg-theme-surface-hover disabled:opacity-50"
                  >
                    Clear
                  </button>
                </span>
              </div>
              <div className="max-h-64 overflow-y-auto">
                {inputColumns.map((col) => (
                  <label
                    key={col.name}
                    className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-theme-surface-hover"
                  >
                    <input
                      type="checkbox"
                      checked={allText ? TEXT_DTYPES.has(col.dtype) : selected.includes(col.name)}
                      onChange={() => toggleColumn(col.name)}
                      className="w-4 h-4 rounded border-theme-border-secondary bg-theme-surface-elevated text-theme-interactive-accent focus:ring-theme-interactive-accent focus:ring-offset-0"
                    />
                    <span className="flex-1 text-sm text-theme-text-primary truncate">
                      {col.name}
                    </span>
                    <span className="text-xs text-theme-text-tertiary">{col.dtype}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
        </section>

        {/* Text options */}
        <section className="space-y-3" aria-labelledby={`${toolId}-cleanse-text`}>
          <h4 id={`${toolId}-cleanse-text`} className="text-sm font-medium text-theme-text-primary">
            Text
          </h4>
          <p className="text-xs text-theme-text-tertiary">
            For text (String) columns. The steps run in this order: remove
            characters, trim, collapse whitespace, change case, then blanks and
            nulls.
          </p>
          <ConfigBoolean
            configKey="remove_digits"
            value={flag("remove_digits")}
            onChange={(value) => update("remove_digits", value === true)}
            label="Remove digits"
            description="Remove the digits 0 to 9."
            defaultValue={false}
          />
          <ConfigBoolean
            configKey="remove_punctuation"
            value={flag("remove_punctuation")}
            onChange={(value) => update("remove_punctuation", value === true)}
            label="Remove punctuation"
            description={'Remove ! " # $ % & \' ( ) * + , - . / : ; < = > ? @ [ \\ ] ^ _ ` { | } ~'}
            defaultValue={false}
          />
          <ConfigSelect
            configKey="trim"
            value={trim}
            onChange={(value) => update("trim", value ?? DEFAULT_TRIM)}
            label="Trim whitespace"
            description="Remove spaces, tabs and line breaks at the ends of the text."
            defaultValue={DEFAULT_TRIM}
            options={TRIM_OPTIONS}
            required
          />
          <ConfigBoolean
            configKey="collapse_whitespace"
            value={flag("collapse_whitespace")}
            onChange={(value) => update("collapse_whitespace", value === true)}
            label="Collapse whitespace"
            description="Replace each run of spaces, tabs and line breaks with one space."
            defaultValue={false}
          />
          <ConfigSelect
            configKey="case"
            value={kase}
            onChange={(value) => update("case", value ?? DEFAULT_CASE)}
            label="Change case"
            defaultValue={DEFAULT_CASE}
            options={CASE_OPTIONS}
            required
          />
          <ConfigBoolean
            configKey="blanks_to_null"
            value={blanksToNull}
            onChange={(value) => update("blanks_to_null", value === true)}
            label="Blanks to null"
            description="After the steps above, empty text becomes empty (null)."
            defaultValue={false}
          />
          <ConfigBoolean
            configKey="nulls_to_blank"
            value={nullsToBlank}
            onChange={(value) => update("nulls_to_blank", value === true)}
            label="Nulls to blank"
            description="Empty (null) values become empty text."
            defaultValue={false}
          />
        </section>

        {/* Number options */}
        <section className="space-y-3" aria-labelledby={`${toolId}-cleanse-numbers`}>
          <h4 id={`${toolId}-cleanse-numbers`} className="text-sm font-medium text-theme-text-primary">
            Numbers
          </h4>
          <ConfigBoolean
            configKey="nulls_to_zero"
            value={nullsToZero}
            onChange={(value) => update("nulls_to_zero", value === true)}
            label="Nulls to zero"
            description={
              allText
                ? "All text columns chooses only text columns, so there are no number columns to change."
                : "Empty (null) values in number columns become 0. The column type stays the same."
            }
            defaultValue={false}
            disabled={allText}
          />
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

        {nothingToDo && (
          <div className="p-3 text-sm border rounded bg-theme-status-warning-bg border-theme-status-warning-border text-theme-status-warning-text">
            No cleaning options are on, so the data passes through unchanged.
          </div>
        )}

        {!nothingToDo && unchanged.length > 0 && (
          <p className="text-xs text-theme-text-tertiary">
            No option changes {unchanged.join(", ")}.
          </p>
        )}
      </div>
    </div>
  );
}
