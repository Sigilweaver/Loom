import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Trash2 } from "lucide-react";
import {
  ToolConfig,
  Tool,
  Wire,
  WorkflowMeta,
  FieldValue,
} from "@domain/workflow/entities/workflow";
import { useMultiSocketConfiguration } from "@hooks/useToolConfiguration";
import { IconButton } from "@components/ui/Button";
import { JoinSockets } from "@domain/workflow/constants/socketIds";
import { UpstreamErrors } from "../UpstreamStatus";

export type NearestJoinDirection = "backward" | "forward" | "nearest";

// Defaults match the Server's Nearest Join tool and Studio's defaultConfig.
const DEFAULT_DIRECTION: NearestJoinDirection = "backward";
const DEFAULT_SUFFIX = "_right";

const DIRECTION_OPTIONS: { value: NearestJoinDirection; label: string; description: string }[] = [
  {
    value: "backward",
    label: "At or before",
    description: "The last right key at or before the left key.",
  },
  {
    value: "forward",
    label: "At or after",
    description: "The first right key at or after the left key.",
  },
  {
    value: "nearest",
    label: "Nearest either way",
    description: "The closest right key. On a tie, the later one.",
  },
];

type KeyKind = "number" | "date" | "datetime" | "duration";

const KIND_NAMES: Record<KeyKind, string> = {
  number: "numbers",
  date: "dates",
  datetime: "date-times",
  duration: "durations",
};

/** What a key column holds, or null when it cannot be a key (matches the Server). */
export function keyKind(dtype: string | undefined): KeyKind | null {
  if (!dtype) return null;
  if (/^(U?Int(8|16|32|64)|Float(32|64)|Decimal)$/.test(dtype)) return "number";
  if (dtype === "Date") return "date";
  if (dtype === "Datetime") return "datetime";
  if (dtype === "Duration") return "duration";
  return null;
}

const isWholeNumberType = (dtype: string | undefined) =>
  dtype !== undefined && /^U?Int(8|16|32|64)$/.test(dtype);

/** A duration tolerance: whole numbers and units, such as 30m or 1h30m (matches the Server). */
const DURATION_PATTERN = /^(?:[0-9]{1,9}(?:ms|us|w|d|h|m|s))+$/;

/** The tolerance as typed: a number for number keys, text otherwise, null when empty. */
function parseTolerance(text: string, kind: KeyKind | null): FieldValue {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (kind === "number" || kind === null) {
    const value = Number(trimmed);
    if (/^[0-9]*\.?[0-9]+$/.test(trimmed) && Number.isFinite(value)) return value;
  }
  return trimmed;
}

function toleranceText(value: unknown): string {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value;
  return "";
}

function parseStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

const FIELD_CLASS =
  "w-full px-2 py-1.5 text-sm rounded border bg-theme-surface-elevated border-theme-border-primary text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-theme-interactive-accent";

interface NearestJoinConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
  toolId: string;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

type Key =
  | "leftOn"
  | "rightOn"
  | "byLeft"
  | "byRight"
  | "direction"
  | "tolerance"
  | "allowExactMatches"
  | "rightSuffix";

export function NearestJoinConfiguration({
  config,
  onChange,
  toolId,
  tools,
  wires,
  workflowMeta,
}: NearestJoinConfigurationProps) {
  const socketMetadata = useMultiSocketConfiguration({
    toolId,
    sockets: [
      { id: JoinSockets.INPUT_LEFT, name: "left" },
      { id: JoinSockets.INPUT_RIGHT, name: "right" },
    ],
    tools,
    wires,
    workflowMeta,
  });

  const leftColumns = useMemo(() => socketMetadata.left?.columns ?? [], [socketMetadata.left]);
  const rightColumns = useMemo(() => socketMetadata.right?.columns ?? [], [socketMetadata.right]);
  const hasLeftInput = socketMetadata.left?.hasInput ?? false;
  const hasRightInput = socketMetadata.right?.hasInput ?? false;
  const loading = (socketMetadata.left?.loading ?? false) || (socketMetadata.right?.loading ?? false);

  const leftOn = typeof config.leftOn === "string" ? config.leftOn : "";
  const rightOn = typeof config.rightOn === "string" ? config.rightOn : "";
  const byLeft = useMemo(() => parseStringList(config.byLeft), [config.byLeft]);
  const byRight = useMemo(() => parseStringList(config.byRight), [config.byRight]);
  const direction = (config.direction as NearestJoinDirection | undefined) ?? DEFAULT_DIRECTION;
  const allowExact = config.allowExactMatches !== false;

  const leftDtype = (name: string) => leftColumns.find((c) => c.name === name)?.dtype;
  const rightDtype = (name: string) => rightColumns.find((c) => c.name === name)?.dtype;
  const kind = keyKind(leftDtype(leftOn)) ?? keyKind(rightDtype(rightOn));

  // Text boxes keep what is typed and save on blur.
  const [suffixText, setSuffixText] = useState<string>(
    typeof config.rightSuffix === "string" ? config.rightSuffix : DEFAULT_SUFFIX
  );
  const [toleranceInput, setToleranceInput] = useState<string>(toleranceText(config.tolerance));
  useEffect(() => {
    setSuffixText(typeof config.rightSuffix === "string" ? config.rightSuffix : DEFAULT_SUFFIX);
  }, [config.rightSuffix]);
  useEffect(() => {
    setToleranceInput(toleranceText(config.tolerance));
  }, [config.tolerance]);

  // Every change marks its keys for saving.
  const update = useCallback(
    (changes: Partial<Record<Key, unknown>>) => {
      const emit = Object.fromEntries(Object.keys(changes).map((k) => [k, true]));
      onChange({
        ...config,
        ...(changes as Record<string, FieldValue>),
        _emit: { ...config._emit, ...emit },
      });
    },
    [config, onChange]
  );

  // Match pairs: every filled pair and one blank row for a new one.
  const pairCount = Math.max(byLeft.length, byRight.length) + 1;
  const setPair = (side: "left" | "right", index: number, value: string) => {
    const list = [...(side === "left" ? byLeft : byRight)];
    while (list.length <= index) list.push("");
    list[index] = value;
    update(side === "left" ? { byLeft: list } : { byRight: list });
  };
  const removePair = (index: number) =>
    update({
      byLeft: byLeft.filter((_, i) => i !== index),
      byRight: byRight.filter((_, i) => i !== index),
    });

  const leftKeyColumns = leftColumns.filter((c) => keyKind(c.dtype) !== null);
  const leftKind = keyKind(leftDtype(leftOn));
  const rightKeyColumns = rightColumns.filter((c) => {
    const k = keyKind(c.dtype);
    return k !== null && (leftKind === null || k === leftKind);
  });

  // Problems shown before running (the Server refuses the same configs).
  const problems = useMemo(() => {
    const issues: string[] = [];
    const lDtype = (n: string) => leftColumns.find((c) => c.name === n)?.dtype;
    const rDtype = (n: string) => rightColumns.find((c) => c.name === n)?.dtype;
    const lNames = new Set(leftColumns.map((c) => c.name));
    const rNames = new Set(rightColumns.map((c) => c.name));

    if (leftColumns.length > 0) {
      for (const name of new Set([leftOn, ...byLeft].filter((n) => n && !lNames.has(n)))) {
        issues.push(`Column "${name}" is not in the left input.`);
      }
    }
    if (rightColumns.length > 0) {
      for (const name of new Set([rightOn, ...byRight].filter((n) => n && !rNames.has(n)))) {
        issues.push(`Column "${name}" is not in the right input.`);
      }
    }
    const lk = keyKind(lDtype(leftOn));
    const rk = keyKind(rDtype(rightOn));
    for (const [name, dtype, k] of [
      [leftOn, lDtype(leftOn), lk],
      [rightOn, rDtype(rightOn), rk],
    ] as const) {
      if (dtype && k === null) {
        issues.push(`${name} holds ${dtype}. A key must be a number, date, date-time or duration.`);
      }
    }
    if (lk && rk && lk !== rk) {
      issues.push(`${leftOn} holds ${KIND_NAMES[lk]} and ${rightOn} holds ${KIND_NAMES[rk]}. Both keys must be the same kind.`);
    }

    if (byLeft.length !== byRight.length || [...byLeft, ...byRight].some((c) => !c)) {
      issues.push("Choose a column on both sides of each match pair.");
    }
    byLeft.forEach((l, i) => {
      const r = byRight[i];
      const a = lDtype(l);
      const b = r ? rDtype(r) : undefined;
      if (a && b && a !== b && !(isWholeNumberType(a) && isWholeNumberType(b))) {
        issues.push(`Match columns ${l} (${a}) and ${r} (${b}) have different types.`);
      }
    });
    if ((leftOn && byLeft.includes(leftOn)) || (rightOn && byRight.includes(rightOn))) {
      issues.push("A key column cannot also be a match column.");
    }

    const tolerance = config.tolerance;
    const kindNow = lk ?? rk;
    if (typeof tolerance === "number") {
      if (!Number.isFinite(tolerance) || tolerance < 0) {
        issues.push("Tolerance must be 0 or more.");
      } else if (kindNow && kindNow !== "number") {
        issues.push(`The keys are ${KIND_NAMES[kindNow]}, so the tolerance must be a duration such as 30m, 2h or 1d.`);
      }
    } else if (typeof tolerance === "string") {
      if (!DURATION_PATTERN.test(tolerance)) {
        issues.push(`Tolerance "${tolerance}" is not a duration. Write a whole number and a unit, such as 30m, 2h, 1d or 1h30m.`);
      } else if (kindNow === "number") {
        issues.push("The keys are numbers, so the tolerance must be a number such as 5 or 0.5.");
      }
    }
    return issues;
  }, [leftColumns, rightColumns, leftOn, rightOn, byLeft, byRight, config.tolerance]);

  const connectMessage =
    !hasLeftInput && !hasRightInput
      ? "Connect both inputs to choose the key columns."
      : !hasLeftInput
        ? "Connect the Left (L) input to choose its key column."
        : !hasRightInput
          ? "Connect the Right (R) input to choose its key column."
          : null;

  const tolerancePlaceholder =
    kind === null ? "None" : kind === "number" ? "None, or a number such as 5" : "None, or 30m, 2h, 1d";

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        {/* Info Section */}
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">Nearest Join Tool</h3>
          <p className="mb-2 text-theme-text-secondary">
            Matches each left row to the right row whose key is nearest, such as
            the latest price at or before each trade.
          </p>
          <p className="text-xs text-theme-text-tertiary">
            Every left row is kept once, in its order. Rows with no match get
            empty right columns.
          </p>
        </div>

        {connectMessage && (
          <div className="p-3 text-sm border rounded bg-theme-status-warning-bg border-theme-status-warning-border">
            <p className="text-theme-status-warning-text">{connectMessage}</p>
          </div>
        )}

        {loading && (
          <div className="text-xs text-theme-text-tertiary">Loading column metadata...</div>
        )}

        <UpstreamErrors
          toolId={toolId}
          inputs={[
            { name: "Left (L) input", meta: socketMetadata.left },
            { name: "Right (R) input", meta: socketMetadata.right },
          ]}
        />

        {/* Keys */}
        <section className="space-y-2" aria-labelledby={`${toolId}-nj-keys`}>
          <h4 id={`${toolId}-nj-keys`} className="text-sm font-medium text-theme-text-primary">
            Key columns
          </h4>
          <p className="text-xs text-theme-text-tertiary">
            A number, date, date-time or duration column on each side.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="Left key column"
              className={FIELD_CLASS}
              value={leftOn}
              disabled={!hasLeftInput}
              onChange={(e) => update({ leftOn: e.target.value })}
            >
              <option value="">Select column...</option>
              {leftKeyColumns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.dtype})
                </option>
              ))}
              {leftOn && !leftKeyColumns.some((c) => c.name === leftOn) && (
                <option value={leftOn} disabled>
                  {leftOn} (not available)
                </option>
              )}
            </select>
            <select
              aria-label="Right key column"
              className={FIELD_CLASS}
              value={rightOn}
              disabled={!hasRightInput}
              onChange={(e) => update({ rightOn: e.target.value })}
            >
              <option value="">{leftKind ? "Select compatible column..." : "Select column..."}</option>
              {rightKeyColumns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.dtype})
                </option>
              ))}
              {rightOn && !rightKeyColumns.some((c) => c.name === rightOn) && (
                <option value={rightOn} disabled>
                  {rightOn} (not available)
                </option>
              )}
            </select>
          </div>
        </section>

        {/* Direction */}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-theme-text-primary">Match the right key</legend>
          {DIRECTION_OPTIONS.map((option) => (
            <label key={option.value} className="flex items-start gap-2 text-xs text-theme-text-secondary">
              <input
                type="radio"
                name={`${toolId}-nj-direction`}
                value={option.value}
                checked={direction === option.value}
                onChange={() => update({ direction: option.value })}
                className="mt-0.5"
              />
              <span>
                <span className="text-theme-text-primary">{option.label}</span>
                <span className="block text-theme-text-tertiary">{option.description}</span>
              </span>
            </label>
          ))}
          <label className="flex items-center gap-2 text-xs text-theme-text-primary">
            <input
              type="checkbox"
              checked={allowExact}
              onChange={(e) => update({ allowExactMatches: e.target.checked })}
            />
            Equal keys match
          </label>
        </fieldset>

        {/* Tolerance */}
        <div className="space-y-1">
          <label htmlFor={`${toolId}-nj-tolerance`} className="block text-sm font-medium text-theme-text-primary">
            Tolerance
          </label>
          <p className="text-xs text-theme-text-tertiary">
            The largest distance between the keys. Leave empty for no limit.
            {kind !== null && kind !== "number" && " Units: w, d, h, m, s, ms, us."}
          </p>
          <input
            id={`${toolId}-nj-tolerance`}
            type="text"
            className={FIELD_CLASS}
            placeholder={tolerancePlaceholder}
            value={toleranceInput}
            onChange={(e) => setToleranceInput(e.target.value)}
            onBlur={() => update({ tolerance: parseTolerance(toleranceInput, kind) })}
          />
        </div>

        {/* Match columns */}
        <section className="space-y-2" aria-labelledby={`${toolId}-nj-by`}>
          <h4 id={`${toolId}-nj-by`} className="text-sm font-medium text-theme-text-primary">
            Match columns (optional)
          </h4>
          <p className="text-xs text-theme-text-tertiary">
            Only right rows with the same values are searched, such as the same ticker.
          </p>
          {Array.from({ length: pairCount }).map((_, index) => {
            const l = byLeft[index] ?? "";
            const r = byRight[index] ?? "";
            return (
              <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
                <select
                  aria-label={`Left match column ${index + 1}`}
                  className={FIELD_CLASS}
                  value={l}
                  disabled={!hasLeftInput}
                  onChange={(e) => setPair("left", index, e.target.value)}
                >
                  <option value="">Select column...</option>
                  {leftColumns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.dtype})
                    </option>
                  ))}
                </select>
                <select
                  aria-label={`Right match column ${index + 1}`}
                  className={FIELD_CLASS}
                  value={r}
                  disabled={!hasRightInput}
                  onChange={(e) => setPair("right", index, e.target.value)}
                >
                  <option value="">Select column...</option>
                  {rightColumns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.dtype})
                    </option>
                  ))}
                </select>
                {l || r ? (
                  <IconButton
                    label={`Remove match pair ${index + 1}`}
                    variant="danger"
                    onClick={() => removePair(index)}
                  >
                    <Trash2 className="w-3 h-3" />
                  </IconButton>
                ) : (
                  <div className="w-6 h-6" />
                )}
              </div>
            );
          })}
        </section>

        {/* Suffix */}
        <div className="space-y-1">
          <label htmlFor={`${toolId}-nj-suffix`} className="block text-sm font-medium text-theme-text-primary">
            Right Column Suffix
          </label>
          <p className="text-xs text-theme-text-tertiary">
            Added to right-side columns when names conflict with left.
          </p>
          <input
            id={`${toolId}-nj-suffix`}
            type="text"
            className={FIELD_CLASS}
            placeholder={DEFAULT_SUFFIX}
            value={suffixText}
            onChange={(e) => setSuffixText(e.target.value)}
            onBlur={() => update({ rightSuffix: suffixText })}
          />
        </div>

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
