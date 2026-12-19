import { useRef, type ReactElement } from "react";
import clsx from "clsx";
import { AlertTriangle, Loader2, Plug, RefreshCw, Columns3 } from "lucide-react";
import { getToolDefinition } from "@data/tools";
import { generateComment } from "@domain/workflow/services/commentGenerator";
import { useWorkflowStore } from "@state/workflowStore";
import { useUIStore } from "@state/uiStore";
import { Button } from "@components/ui";
import type { Tool } from "@domain/workflow/entities/workflow";
import type { SocketMetadata } from "@hooks/useToolConfiguration";

/**
 * Where a configuration panel stands with the columns it reads from its input.
 *
 * - no-input: nothing is connected to the input
 * - loading:  columns are being fetched and none are known yet
 * - error:    the Server could not work out the input's columns
 * - empty:    the input really has no columns
 * - ready:    columns are available
 */
export type UpstreamState = "no-input" | "loading" | "error" | "empty" | "ready";

export interface UpstreamStateInput {
  hasInput: boolean;
  loading: boolean;
  error: string | null | undefined;
  columnCount: number;
}

export function getUpstreamState({
  hasInput,
  loading,
  error,
  columnCount,
}: UpstreamStateInput): UpstreamState {
  if (!hasInput) return "no-input";
  // Keep showing known columns during a refresh.
  if (loading) return columnCount > 0 ? "ready" : "loading";
  if (error) return "error";
  return columnCount > 0 ? "ready" : "empty";
}

const NOTE_MAX = 40;

/** The note under a tool on the canvas: the user's comment, or the one Loom generates. */
function canvasNote(tool: Tool): string {
  const note = tool.comment !== undefined ? tool.comment : generateComment(tool.type, tool.config);
  const flat = note.replace(/\s+/g, " ").trim();
  return flat.length > NOTE_MAX ? `${flat.slice(0, NOTE_MAX - 1)}…` : flat;
}

/**
 * A tool's name as the user sees it: "Filter". When there are several of its
 * kind, the note shown under it on the canvas tells them apart
 * ("Read (orders.csv)"); a number is the last resort ("Read 2").
 */
export function upstreamToolLabel(tools: readonly Tool[], toolId: string): string | null {
  const tool = tools.find((t) => t.id === toolId);
  if (!tool) return null;
  const name = getToolDefinition(tool.type)?.name ?? tool.type;
  const sameType = tools.filter((t) => t.type === tool.type);
  if (sameType.length < 2) return name;
  const note = canvasNote(tool);
  if (note && sameType.every((t) => t === tool || canvasNote(t) !== note)) {
    return `${name} (${note})`;
  }
  return `${name} ${sameType.indexOf(tool) + 1}`;
}

/** A setting the panel keeps while it cannot show its controls: "Group by: region, day". */
export interface SavedSetting {
  label: string;
  values: readonly string[];
}

/** Build the saved settings list, leaving out settings with nothing chosen. */
export function savedSettings(...settings: Array<SavedSetting | false | null | undefined>): SavedSetting[] {
  return settings.filter(
    (s): s is SavedSetting => !!s && s.values.some((v) => v.trim() !== "")
  );
}

const SAVED_SHOWN = 6;

function SavedSettingsList({ settings }: { settings: SavedSetting[] }) {
  return (
    <div className="p-3 text-xs rounded border border-theme-border-secondary text-theme-text-secondary">
      <div className="mb-1 font-medium text-theme-text-primary">Saved settings</div>
      <dl className="space-y-0.5">
        {settings.map(({ label, values }) => {
          const shown = values.filter((v) => v.trim() !== "");
          const more = shown.length - SAVED_SHOWN;
          return (
            <div key={label} className="flex gap-1 min-w-0">
              <dt className="shrink-0">{label}:</dt>
              <dd className="min-w-0 break-words text-theme-text-primary">
                {shown.slice(0, SAVED_SHOWN).join(", ")}
                {more > 0 && `, and ${more} more`}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="mt-1 text-theme-text-tertiary">These are kept and come back when the columns load.</p>
    </div>
  );
}

export interface UpstreamStatusProps extends UpstreamStateInput {
  /** The tool whose panel shows this status. */
  toolId: string;
  /** The tool the Server blamed for ``error``, when it named one. */
  errorToolId?: string | null;
  /** Fetch the input's columns again. */
  onRetry?: () => void;
  /** Name of the input, for tools with several ("Left (L) input"). Defaults to "input". */
  inputName?: string;
  /** Which states to show a message for. Defaults to every state but "ready". */
  show?: readonly UpstreamState[] | undefined;
  /** The panel's saved choices, listed read-only while its controls are hidden. */
  saved?: SavedSetting[] | undefined;
  className?: string;
}

const BOX = "p-3 text-sm rounded border";

interface Problem {
  state: "error" | "empty";
  error: string | null | undefined;
  errorToolId: string | null | undefined;
}

/**
 * Explains why a configuration panel has no columns to offer, and what to do
 * about it. Renders nothing once columns are available.
 *
 * While a Retry or Refresh runs, the message stays up with its button
 * disabled, so keyboard focus stays on the button.
 */
export function UpstreamStatus({
  hasInput,
  loading,
  error,
  columnCount,
  toolId,
  errorToolId,
  onRetry,
  inputName = "input",
  show,
  saved,
  className,
}: UpstreamStatusProps) {
  const tools = useWorkflowStore((s) => s.tools);
  const requestRevealTool = useUIStore((s) => s.requestRevealTool);
  const state = getUpstreamState({ hasInput, loading, error, columnCount });

  // The last problem shown, kept on screen while its columns are fetched again.
  const lastProblem = useRef<Problem | null>(null);
  let problem: Problem | null = null;
  if (state === "error" || state === "empty") {
    problem = { state, error, errorToolId };
    lastProblem.current = problem;
  } else if (state === "loading" && lastProblem.current) {
    problem = lastProblem.current;
  } else {
    lastProblem.current = null;
  }
  const shownState: UpstreamState = problem?.state ?? state;
  const retrying = state === "loading" && problem !== null;

  if (shownState === "ready") return null;
  if (show && !show.includes(shownState)) return null;

  const multiInput = inputName !== "input";
  const savedList = saved && saved.length > 0 ? <SavedSettingsList settings={saved} /> : null;
  const withSaved = (box: ReactElement) =>
    savedList ? (
      <div className={clsx("flex flex-col gap-2", className)}>
        {box}
        {savedList}
      </div>
    ) : (
      box
    );
  const boxClass = savedList ? undefined : className;

  if (shownState === "no-input") {
    return withSaved(
      <div
        className={clsx(BOX, "flex items-start gap-2 border-dashed border-theme-border-primary text-theme-text-tertiary", boxClass)}
        data-upstream-state={shownState}
      >
        <Plug className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
        <span>Connect a tool to this {inputName}.</span>
      </div>
    );
  }

  if (shownState === "loading") {
    return withSaved(
      <div
        role="status"
        className={clsx(BOX, "flex items-center gap-2 border-transparent bg-theme-surface-elevated text-theme-text-tertiary", boxClass)}
        data-upstream-state={shownState}
      >
        <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
        <span>Loading columns...</span>
      </div>
    );
  }

  const retryLabel = shownState === "error" ? "Retry" : "Refresh";
  const retryButton = onRetry && (
    <Button
      size="sm"
      variant="secondary"
      aria-label={multiInput ? `${retryLabel} the ${inputName}` : undefined}
      aria-disabled={retrying || undefined}
      aria-busy={retrying || undefined}
      className={retrying ? "opacity-50 cursor-wait" : undefined}
      onClick={() => {
        if (!retrying) onRetry();
      }}
    >
      {retrying ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
      )}
      {retryLabel}
    </Button>
  );

  if (shownState === "empty") {
    return withSaved(
      <div
        className={clsx(BOX, "flex flex-col gap-2 border-theme-border-secondary bg-theme-surface-elevated", boxClass)}
        data-upstream-state={shownState}
      >
        <div className="flex items-start gap-2 text-theme-text-secondary">
          <Columns3 className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            The {inputName} has no columns. Check the tool connected to it, then refresh.
          </span>
        </div>
        {retryButton && <div className="flex gap-2">{retryButton}</div>}
      </div>
    );
  }

  // shownState === "error"
  const shownError = problem?.error ?? error;
  const shownErrorToolId = problem?.errorToolId ?? errorToolId;
  const blamedTool = shownErrorToolId && shownErrorToolId !== toolId ? shownErrorToolId : null;
  const blamedLabel = blamedTool ? upstreamToolLabel(tools, blamedTool) : null;
  const summary = blamedLabel
    ? `${blamedLabel} has a problem, so this tool can't list the columns of its ${inputName}.`
    : `The ${inputName} could not be read, so this tool can't list its columns.`;

  return withSaved(
    <div
      className={clsx(BOX, "flex flex-col gap-2 bg-theme-status-error-bg border-theme-status-error-border", boxClass)}
      data-upstream-state={shownState}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-theme-status-error-text" aria-hidden="true" />
        <div role="alert" className="flex flex-col gap-1 min-w-0">
          <span className="font-medium text-theme-status-error-text">{summary}</span>
          <span className="text-xs break-words whitespace-pre-wrap text-theme-text-secondary">{shownError}</span>
          <span className="text-xs text-theme-text-tertiary">
            {blamedLabel
              ? `Fix the settings of ${blamedLabel}, then retry.`
              : "Check the tools before this one, then retry."}
          </span>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {blamedLabel && blamedTool && (
          <Button
            size="sm"
            variant="secondary"
            aria-label={multiInput ? `Select ${blamedLabel} for the ${inputName}` : undefined}
            onClick={() => requestRevealTool(blamedTool)}
          >
            Select {blamedLabel}
          </Button>
        )}
        {retryButton}
      </div>
    </div>
  );
}

export interface UpstreamErrorsProps {
  /** The tool whose panel shows these errors. */
  toolId: string;
  /** Each input of the tool, with its metadata from useMultiSocketConfiguration. */
  inputs: Array<{ name: string; meta: SocketMetadata | undefined }>;
}

const ERRORS_ONLY: readonly UpstreamState[] = ["error"];

/**
 * For tools with several inputs that explain missing connections themselves:
 * shows an UpstreamStatus for each input whose columns could not be read.
 */
export function UpstreamErrors({ toolId, inputs }: UpstreamErrorsProps) {
  return (
    <>
      {inputs.map(({ name, meta }) =>
        meta ? (
          <UpstreamStatus
            key={name}
            toolId={toolId}
            hasInput={meta.hasInput}
            loading={meta.loading}
            error={meta.error}
            errorToolId={meta.errorToolId}
            columnCount={meta.columns.length}
            onRetry={meta.refreshMetadata}
            inputName={name}
            show={ERRORS_ONLY}
          />
        ) : null
      )}
    </>
  );
}
