import clsx from "clsx";
import { AlertTriangle, Loader2, Plug, RefreshCw, Columns3 } from "lucide-react";
import { getToolDefinition } from "@data/tools";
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

/** A tool's name as the user sees it: "Filter", or "Filter 2" when there are several. */
export function upstreamToolLabel(tools: readonly Tool[], toolId: string): string | null {
  const tool = tools.find((t) => t.id === toolId);
  if (!tool) return null;
  const name = getToolDefinition(tool.type)?.name ?? tool.type;
  const sameType = tools.filter((t) => t.type === tool.type);
  if (sameType.length < 2) return name;
  return `${name} ${sameType.indexOf(tool) + 1}`;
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
  className?: string;
}

const BOX = "p-3 text-sm rounded border";

/**
 * Explains why a configuration panel has no columns to offer, and what to do
 * about it. Renders nothing once columns are available.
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
  className,
}: UpstreamStatusProps) {
  const tools = useWorkflowStore((s) => s.tools);
  const requestRevealTool = useUIStore((s) => s.requestRevealTool);
  const state = getUpstreamState({ hasInput, loading, error, columnCount });

  if (state === "ready") return null;

  if (state === "no-input") {
    return (
      <div
        className={clsx(BOX, "flex items-start gap-2 border-dashed border-theme-border-primary text-theme-text-tertiary", className)}
        data-upstream-state={state}
      >
        <Plug className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
        <span>Connect a tool to this tool&apos;s {inputName}.</span>
      </div>
    );
  }

  if (state === "loading") {
    return (
      <div
        role="status"
        className={clsx(BOX, "flex items-center gap-2 border-transparent bg-theme-surface-elevated text-theme-text-tertiary", className)}
        data-upstream-state={state}
      >
        <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
        <span>Loading columns...</span>
      </div>
    );
  }

  const retryButton = onRetry && (
    <Button size="sm" variant="secondary" onClick={onRetry}>
      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
      {state === "error" ? "Retry" : "Refresh"}
    </Button>
  );

  if (state === "empty") {
    return (
      <div
        className={clsx(BOX, "flex flex-col gap-2 border-theme-border-secondary bg-theme-surface-elevated", className)}
        data-upstream-state={state}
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

  // state === "error"
  const blamedTool = errorToolId && errorToolId !== toolId ? errorToolId : null;
  const blamedLabel = blamedTool ? upstreamToolLabel(tools, blamedTool) : null;
  const summary = blamedLabel
    ? `${blamedLabel} has a problem, so this tool can't list the columns of its ${inputName}.`
    : `The ${inputName} could not be read, so this tool can't list its columns.`;

  return (
    <div
      role="alert"
      className={clsx(BOX, "flex flex-col gap-2 bg-theme-status-error-bg border-theme-status-error-border", className)}
      data-upstream-state={state}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-theme-status-error-text" aria-hidden="true" />
        <div className="flex flex-col gap-1 min-w-0">
          <span className="font-medium text-theme-status-error-text">{summary}</span>
          <span className="text-xs break-words whitespace-pre-wrap text-theme-text-secondary">{error}</span>
          <span className="text-xs text-theme-text-tertiary">
            {blamedLabel
              ? `Fix ${blamedLabel}'s settings, then retry.`
              : "Check the tools before this one, then retry."}
          </span>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {blamedLabel && blamedTool && (
          <Button size="sm" variant="secondary" onClick={() => requestRevealTool(blamedTool)}>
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

/**
 * For tools with several inputs that explain missing connections themselves:
 * shows an UpstreamStatus for each input whose columns could not be read.
 */
export function UpstreamErrors({ toolId, inputs }: UpstreamErrorsProps) {
  return (
    <>
      {inputs.map(({ name, meta }) => {
        if (!meta) return null;
        const state = getUpstreamState({
          hasInput: meta.hasInput,
          loading: meta.loading,
          error: meta.error,
          columnCount: meta.columns.length,
        });
        if (state !== "error") return null;
        return (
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
          />
        );
      })}
    </>
  );
}
