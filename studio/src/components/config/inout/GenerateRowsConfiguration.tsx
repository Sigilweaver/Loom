import { useCallback, useMemo } from "react";
import { AlertTriangle } from "lucide-react";
import type { FieldValue, ToolConfig } from "@domain/workflow/entities/workflow";
import {
  GENERATE_ROWS_DATE_UNITS,
  GENERATE_ROWS_DATETIME_UNITS,
  GENERATE_ROWS_DEFAULT_COLUMN,
  GENERATE_ROWS_DEFAULT_END,
  GENERATE_ROWS_DEFAULT_INTERVAL,
  GENERATE_ROWS_DEFAULT_KIND,
  GENERATE_ROWS_DEFAULT_START,
  GENERATE_ROWS_DEFAULT_STEP,
  GENERATE_ROWS_MAX_ROWS,
  checkGenerateRows,
  isGenerateRowsKind,
  parseInterval,
  type GenerateRowsKind,
  type GenerateRowsUnit,
} from "@domain/workflow/services/generateRows";

const FIELD_CLASS =
  "w-full px-2 py-1 text-xs rounded border bg-theme-surface-panel border-theme-border-primary text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-theme-interactive-accent";

const KIND_LABELS: Record<GenerateRowsKind, string> = {
  number: "Numbers",
  date: "Dates",
  datetime: "Dates and times",
};

const UNIT_LABELS: Record<GenerateRowsUnit, string> = {
  d: "days",
  w: "weeks",
  mo: "months",
  q: "quarters",
  y: "years",
  h: "hours",
  m: "minutes",
  s: "seconds",
};

type Key = "kind" | "start" | "end" | "step" | "columnName";

const pad = (n: number) => String(n).padStart(2, "0");

/** Start, end and step for a newly chosen kind: this year by day, or today by hour. */
function startingValues(kind: GenerateRowsKind, today: Date): Record<"start" | "end" | "step", FieldValue> {
  const year = today.getFullYear();
  const day = `${year}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  if (kind === "date") return { start: `${year}-01-01`, end: `${year}-12-31`, step: "1d" };
  if (kind === "datetime") return { start: `${day}T00:00`, end: `${day}T23:00`, step: "1h" };
  return { start: GENERATE_ROWS_DEFAULT_START, end: GENERATE_ROWS_DEFAULT_END, step: GENERATE_ROWS_DEFAULT_STEP };
}

interface GenerateRowsConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
}

export function GenerateRowsConfiguration({ config, onChange }: GenerateRowsConfigurationProps) {
  const kind = isGenerateRowsKind(config.kind) ? config.kind : GENERATE_ROWS_DEFAULT_KIND;
  const isNumber = kind === "number";
  const start = config.start === undefined ? (isNumber ? GENERATE_ROWS_DEFAULT_START : "") : config.start;
  const end = config.end === undefined ? (isNumber ? GENERATE_ROWS_DEFAULT_END : "") : config.end;
  const step =
    config.step === undefined ? (isNumber ? GENERATE_ROWS_DEFAULT_STEP : GENERATE_ROWS_DEFAULT_INTERVAL) : config.step;
  const columnName = config.columnName === undefined ? GENERATE_ROWS_DEFAULT_COLUMN : config.columnName;
  const { problem, count } = useMemo(() => checkGenerateRows(config), [config]);

  const units = kind === "date" ? GENERATE_ROWS_DATE_UNITS : GENERATE_ROWS_DATETIME_UNITS;
  const interval = parseInterval(step);
  const amount = interval ? String(interval.amount) : "";
  const unit: GenerateRowsUnit = interval?.unit ?? "d";

  // Every change marks its keys for saving, as Top N's panel does.
  const update = useCallback(
    (values: Partial<Record<Key, FieldValue>>) => {
      const emit = Object.fromEntries(Object.keys(values).map((k) => [k, true]));
      onChange({ ...config, ...values, _emit: { ...config._emit, ...emit } });
    },
    [config, onChange]
  );

  const setKind = (next: string) => {
    if (!isGenerateRowsKind(next) || next === kind) return;
    update({ kind: next, ...startingValues(next, new Date()) });
  };

  // An emptied number box is kept as null so the user can type a new number.
  const numberValue = (text: string): FieldValue => (text === "" ? null : Number(text));
  const shown = (value: unknown) => (typeof value === "number" || typeof value === "string" ? value : "");
  const momentType = kind === "date" ? "date" : "datetime-local";

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">Generate Rows Tool</h3>
          <p className="text-theme-text-secondary">
            Make one column of evenly spaced numbers, dates or dates and times,
            from a start to an end. It needs no input. The end is included when
            the steps land on it.
          </p>
        </div>

        <label className="flex flex-col gap-1 text-sm text-theme-text-primary">
          Values
          <select
            aria-label="Kind of values"
            className={`${FIELD_CLASS} cursor-pointer`}
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          >
            {(Object.keys(KIND_LABELS) as GenerateRowsKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-sm text-theme-text-primary">
            Start
            <input
              type={isNumber ? "number" : momentType}
              step={isNumber ? "any" : kind === "datetime" ? 1 : undefined}
              aria-label="Start"
              className={FIELD_CLASS}
              value={shown(start)}
              onChange={(e) => update({ start: isNumber ? numberValue(e.target.value) : e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-theme-text-primary">
            End
            <input
              type={isNumber ? "number" : momentType}
              step={isNumber ? "any" : kind === "datetime" ? 1 : undefined}
              aria-label="End"
              className={FIELD_CLASS}
              value={shown(end)}
              onChange={(e) => update({ end: isNumber ? numberValue(e.target.value) : e.target.value })}
            />
          </label>
        </div>

        {isNumber ? (
          <label className="flex flex-col gap-1 text-sm text-theme-text-primary">
            Step
            <input
              type="number"
              step="any"
              aria-label="Step"
              className={FIELD_CLASS}
              value={shown(step)}
              onChange={(e) => update({ step: numberValue(e.target.value) })}
            />
            <span className="text-xs text-theme-text-tertiary">
              Use a negative step to count down from a larger start.
            </span>
          </label>
        ) : (
          <fieldset className="space-y-1">
            <legend className="text-sm text-theme-text-primary">Every</legend>
            <div className="flex gap-2">
              <input
                type="number"
                min={1}
                max={99999}
                step={1}
                aria-label="Step amount"
                className={`${FIELD_CLASS} w-24`}
                value={amount}
                onChange={(e) => update({ step: `${e.target.value}${unit}` })}
              />
              <select
                aria-label="Step unit"
                className={`${FIELD_CLASS} cursor-pointer`}
                value={unit}
                onChange={(e) => update({ step: `${amount}${e.target.value}` })}
              >
                {units.map((u) => (
                  <option key={u} value={u}>
                    {UNIT_LABELS[u]}
                  </option>
                ))}
              </select>
            </div>
            <span className="block text-xs text-theme-text-tertiary">
              A month, quarter or year from a day the month does not have (such
              as the 31st) gives that month&apos;s last day.
              {kind === "datetime" && " Times have no time zone."}
            </span>
          </fieldset>
        )}

        <label className="flex flex-col gap-1 text-sm text-theme-text-primary">
          Column name
          <input
            type="text"
            aria-label="Column name"
            className={FIELD_CLASS}
            value={typeof columnName === "string" ? columnName : ""}
            onChange={(e) => update({ columnName: e.target.value })}
          />
        </label>

        {problem === null && count !== null && (
          <p className="text-xs text-theme-text-tertiary" role="status">
            Makes {count.toLocaleString("en-US")} {count === 1 ? "row" : "rows"} (at most{" "}
            {GENERATE_ROWS_MAX_ROWS.toLocaleString("en-US")}).
          </p>
        )}

        {problem !== null && (
          <div
            role="alert"
            className="flex items-start gap-2 p-3 text-sm border rounded bg-theme-status-error-bg border-theme-status-error-border"
          >
            <AlertTriangle className="w-4 h-4 text-theme-status-error-text mt-0.5 flex-shrink-0" />
            <p className="text-theme-status-error-text">{problem}.</p>
          </div>
        )}
      </div>
    </div>
  );
}
