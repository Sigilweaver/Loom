import { useCallback, useMemo } from "react";
import { AlertTriangle } from "lucide-react";
import {
  ToolConfig,
  Tool,
  Wire,
  WorkflowMeta,
  FieldValue,
} from "@domain/workflow/entities/workflow";
import { useMultiSocketConfiguration } from "@hooks/useToolConfiguration";
import { ColumnSchema } from "@api/backend";
import { FindReplaceSockets } from "@domain/workflow/constants/socketIds";
import { UpstreamErrors } from "../UpstreamStatus";

export type FindReplaceUnmatched = "keep" | "null";

// Defaults match the Server's Find Replace tool and Studio's defaultConfig.
const DEFAULT_CASE_SENSITIVE = true;
const DEFAULT_UNMATCHED: FindReplaceUnmatched = "keep";

const UNMATCHED_OPTIONS: { value: FindReplaceUnmatched; label: string; description: string }[] = [
  {
    value: "keep",
    label: "Keep the original value",
    description: "Values with no match stay as they are.",
  },
  {
    value: "null",
    label: "Set to empty (null)",
    description: "Values with no match become empty.",
  },
];

/** Types that cannot be matched or replaced (matches the Server). */
const UNUSABLE_DTYPES = new Set(["List", "Struct"]);

/** Utf8 and String are one type (matches the Server). */
const sameType = (a: string, b: string) =>
  a === b || ((a === "Utf8" || a === "String") && (b === "Utf8" || b === "String"));

// Stable, so the multi-socket hook does not see a new list on every render.
const SOCKETS = [
  { id: FindReplaceSockets.INPUT, name: "data" },
  { id: FindReplaceSockets.INPUT_LOOKUP, name: "lookup" },
];

const FIELD_CLASS =
  "w-full px-2 py-1 text-xs rounded border bg-theme-surface-panel border-theme-border-primary text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-theme-interactive-accent";

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

const dtypeIn = (columns: ColumnSchema[], name: string): string | undefined =>
  columns.find((c) => c.name === name)?.dtype;

type Key = "column" | "findColumn" | "replaceColumn" | "outputColumn" | "caseSensitive" | "unmatched";

interface FindReplaceConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
  toolId: string;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

function ColumnSelect({
  label,
  value,
  columns,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  columns: ColumnSchema[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const known = columns.some((c) => c.name === value);
  return (
    <label className="block space-y-1 text-xs text-theme-text-secondary">
      <span className="text-sm font-medium text-theme-text-primary">{label}</span>
      <select
        aria-label={label}
        className={FIELD_CLASS}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Select column...</option>
        {columns.map((c) => (
          <option key={c.name} value={c.name}>
            {c.name} ({c.dtype})
          </option>
        ))}
        {/* Keep a saved name visible even when the input no longer has it. */}
        {value && !known && <option value={value}>{value}</option>}
      </select>
    </label>
  );
}

export function FindReplaceConfiguration({
  config,
  onChange,
  toolId,
  tools,
  wires,
  workflowMeta,
}: FindReplaceConfigurationProps) {
  const sockets = useMultiSocketConfiguration({
    toolId,
    sockets: SOCKETS,
    tools,
    wires,
    workflowMeta,
  });

  const dataColumns = useMemo(() => sockets.data?.columns ?? [], [sockets.data?.columns]);
  const lookupColumns = useMemo(() => sockets.lookup?.columns ?? [], [sockets.lookup?.columns]);
  const hasData = sockets.data?.hasInput ?? false;
  const hasLookup = sockets.lookup?.hasInput ?? false;
  const loading = (sockets.data?.loading ?? false) || (sockets.lookup?.loading ?? false);

  const column = asString(config.column);
  const findColumn = asString(config.findColumn);
  const replaceColumn = asString(config.replaceColumn);
  const outputColumn = asString(config.outputColumn);
  const caseSensitive =
    typeof config.caseSensitive === "boolean" ? config.caseSensitive : DEFAULT_CASE_SENSITIVE;
  const unmatched = (config.unmatched as FindReplaceUnmatched | undefined) ?? DEFAULT_UNMATCHED;

  // Every change marks its key for saving, as Top N's panel does.
  const update = useCallback(
    (key: Key, value: FieldValue) => {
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

  const dataType = dtypeIn(dataColumns, column);
  const findType = dtypeIn(lookupColumns, findColumn);
  const replaceType = dtypeIn(lookupColumns, replaceColumn);

  // Problems shown before running (the Server refuses the same configs).
  const problems = useMemo(() => {
    const issues: string[] = [];
    const check = (name: string, columns: ColumnSchema[], side: string) => {
      if (!name || columns.length === 0) return;
      const dtype = dtypeIn(columns, name);
      if (dtype === undefined) {
        issues.push(`Column "${name}" is not in the ${side} input.`);
      } else if (UNUSABLE_DTYPES.has(dtype)) {
        issues.push(`${name} holds ${dtype}, which cannot be matched or replaced.`);
      }
    };
    check(column, dataColumns, "data");
    check(findColumn, lookupColumns, "lookup");
    check(replaceColumn, lookupColumns, "lookup");
    if (outputColumn && outputColumn.trim() === "") {
      issues.push("The new column name is only spaces. Type a name, or leave it empty.");
    } else if (outputColumn && dataColumns.some((c) => c.name === outputColumn)) {
      issues.push(
        `The data already has a column named ${outputColumn}. Choose another name, or leave it empty to change ${column || "the column"} in place.`
      );
    }
    return issues;
  }, [column, findColumn, replaceColumn, outputColumn, dataColumns, lookupColumns]);

  // How types will be handled, so a text result is no surprise.
  const notes = useMemo(() => {
    const lines: string[] = [];
    if (dataType && findType && !sameType(dataType, findType)) {
      lines.push(`${column} (${dataType}) and ${findColumn} (${findType}) differ, so values are compared as text.`);
    }
    if (unmatched === "keep" && dataType && replaceType && !sameType(dataType, replaceType)) {
      lines.push(`The result will be text (String): kept values are ${dataType} and replacements are ${replaceType}.`);
    }
    return lines;
  }, [column, findColumn, dataType, findType, replaceType, unmatched]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        {/* Info Section */}
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">Find Replace Tool</h3>
          <p className="mb-2 text-theme-text-secondary">
            Replace values in one column with values from a lookup table. Every
            row is kept, in its order.
          </p>
          <p className="text-xs text-theme-text-tertiary">
            Inputs: Data (D), Lookup table (L)
          </p>
        </div>

        {(!hasData || !hasLookup) && (
          <div className="p-3 text-sm border rounded bg-theme-status-warning-bg border-theme-status-warning-border">
            <p className="text-theme-status-warning-text">
              {!hasData && !hasLookup
                ? "Connect the data (D) and the lookup table (L)."
                : !hasData
                ? "Connect the data (D) whose column you want to change."
                : "Connect the lookup table (L) with the find and replace columns."}
            </p>
          </div>
        )}

        {loading && (
          <div className="p-3 text-sm rounded bg-theme-surface-elevated text-theme-text-tertiary">
            Loading columns...
          </div>
        )}

        <UpstreamErrors
          toolId={toolId}
          inputs={[
            { name: "data (D) input", meta: sockets.data },
            { name: "lookup table (L) input", meta: sockets.lookup },
          ]}
        />

        <ColumnSelect
          label="Column to change"
          value={column}
          columns={dataColumns}
          disabled={!hasData}
          onChange={(v) => update("column", v)}
        />
        <ColumnSelect
          label="Find column"
          value={findColumn}
          columns={lookupColumns}
          disabled={!hasLookup}
          onChange={(v) => update("findColumn", v)}
        />
        <ColumnSelect
          label="Replace column"
          value={replaceColumn}
          columns={lookupColumns}
          disabled={!hasLookup}
          onChange={(v) => update("replaceColumn", v)}
        />
        <p className="text-xs text-theme-text-tertiary">
          A value equal to a find value becomes that row&apos;s replace value. If a
          find value is listed more than once, the first row wins. Empty (null)
          values never match.
        </p>

        <label className="flex items-center gap-2 text-sm text-theme-text-primary">
          <input
            type="checkbox"
            checked={caseSensitive}
            onChange={(e) => update("caseSensitive", e.target.checked)}
          />
          Match case
        </label>

        {/* Unmatched */}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-theme-text-primary">
            Values with no match
          </legend>
          {UNMATCHED_OPTIONS.map((option) => (
            <label
              key={option.value}
              className="flex items-start gap-2 text-xs text-theme-text-secondary"
            >
              <input
                type="radio"
                name={`${toolId}-findreplace-unmatched`}
                value={option.value}
                checked={unmatched === option.value}
                onChange={() => update("unmatched", option.value)}
                className="mt-0.5"
              />
              <span>
                <span className="text-theme-text-primary">{option.label}</span>
                <span className="block text-theme-text-tertiary">{option.description}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {/* Output */}
        <label className="block space-y-1 text-xs text-theme-text-tertiary">
          <span className="text-sm font-medium text-theme-text-primary">New column (optional)</span>
          <input
            type="text"
            aria-label="New column"
            className={FIELD_CLASS}
            value={outputColumn}
            placeholder={column ? `Leave empty to change ${column}` : "Leave empty to change the column"}
            onChange={(e) => update("outputColumn", e.target.value)}
          />
          <span className="block">
            Empty changes the column in place. A name adds the result as a new
            column at the end.
          </span>
        </label>

        {notes.length > 0 && (
          <ul className="p-3 space-y-1 text-xs rounded border bg-theme-status-info-bg border-theme-status-info-border text-theme-status-info-text">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}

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
