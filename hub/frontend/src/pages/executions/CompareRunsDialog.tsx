/**
 * Two runs side by side: status, duration, rows per output, errors and the
 * steps that differ between them.
 */

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { GitCompare } from "lucide-react";
import { compareExecutions, type ExecutionComparison, type ExecutionResponse } from "@api";
import { errorMessage } from "@utils/errors";
import { formatDateTime, formatDuration } from "@utils/format";
import { ExecutionStatusBadge } from "@components/ExecutionStatus";
import { Alert, Button, Checkbox, ErrorState, LoadingState, Modal } from "@components/ui";

export interface CompareRunsDialogProps {
  a: ExecutionResponse;
  b: ExecutionResponse;
  onClose: () => void;
}

/** "2.5s slower", "1m 3s faster" or "same time", from a signed delta. */
export function durationDeltaText(delta: number | null): string {
  if (delta === null) return "Not comparable";
  if (Math.abs(delta) < 0.05) return "About the same";
  return `${formatDuration(Math.abs(delta))} ${delta > 0 ? "slower" : "faster"}`;
}

export function rowDeltaText(delta: number | null): string {
  if (delta === null) return "-";
  if (delta === 0) return "no change";
  return `${delta > 0 ? "+" : "-"}${Math.abs(delta).toLocaleString()}`;
}

const STEP_STYLES: Record<ExecutionComparison["comparison"]["steps"][number]["status"], string> = {
  same: "text-ink-muted",
  different: "bg-warning-soft",
  only_a: "bg-danger-soft",
  only_b: "bg-success-soft",
};

const STEP_LABELS: Record<ExecutionComparison["comparison"]["steps"][number]["status"], string> = {
  same: "Same",
  different: "Different",
  only_a: "Only in first run",
  only_b: "Only in second run",
};

function RunHeader({ run, label }: { run: ExecutionResponse; label: string }) {
  return (
    <div className="rounded-lg bg-surface-sunken p-3 text-sm">
      <p className="text-xs text-ink-subtle">{label}</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <ExecutionStatusBadge status={run.status} />
        <span className="text-ink">{formatDateTime(run.started_at ?? run.queued_at)}</span>
      </div>
      <p className="mt-1 text-xs text-ink-subtle">
        {run.server_name} - {formatDuration(run.duration_seconds)}
        {run.triggered_by ? ` - by ${run.triggered_by}` : ""}
      </p>
    </div>
  );
}

export function CompareRunsDialog({ a, b, onClose }: CompareRunsDialogProps) {
  const [allSteps, setAllSteps] = useState(false);
  const result = useQuery({
    queryKey: ["executions", "compare", a.id, b.id],
    queryFn: () => compareExecutions(a.id, b.id),
    retry: false,
  });

  const comparison = result.data?.comparison;
  const steps = comparison ? comparison.steps.filter((s) => allSteps || s.status !== "same") : [];

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title="Compare runs"
      description={a.workflow_id === b.workflow_id ? a.workflow_name : `${a.workflow_name} and ${b.workflow_name}`}
      icon={<GitCompare className="h-5 w-5" />}
      footer={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <RunHeader run={a} label="First run" />
        <RunHeader run={b} label="Second run" />
      </div>

      {result.isPending ? (
        <LoadingState className="py-6" label="Comparing runs..." />
      ) : result.isError ? (
        <ErrorState className="mt-4" title="Could not compare the runs" message={errorMessage(result.error)} onRetry={() => void result.refetch()} />
      ) : comparison ? (
        <div className="mt-4 space-y-5">
          {!comparison.same_workflow && (
            <Alert tone="warning">These runs are of different workflows, so differences are expected.</Alert>
          )}
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-ink-subtle">Status</dt>
              <dd className="text-ink">{comparison.status_changed ? `${a.status} to ${b.status}` : "Unchanged"}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-subtle">Duration</dt>
              <dd className="text-ink">{durationDeltaText(comparison.duration_delta_seconds)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-subtle">Setting warnings</dt>
              <dd className="text-ink">
                {comparison.a_warnings} then {comparison.b_warnings}
              </dd>
            </div>
          </dl>

          <section aria-labelledby="compare-rows">
            <h3 id="compare-rows" className="mb-2 text-sm font-medium text-ink">
              Rows per output
            </h3>
            {comparison.rows.length === 0 ? (
              <p className="text-sm text-ink-subtle">Neither run reported output row counts.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-ink-subtle">
                  <tr>
                    <th className="py-1 font-medium">Output</th>
                    <th className="py-1 text-right font-medium">First</th>
                    <th className="py-1 text-right font-medium">Second</th>
                    <th className="py-1 text-right font-medium">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.rows.map((row) => (
                    <tr key={row.output} className="border-t border-line">
                      <td className="py-1 font-mono text-xs text-ink">{row.output}</td>
                      <td className="py-1 text-right text-ink">{row.a?.toLocaleString() ?? "-"}</td>
                      <td className="py-1 text-right text-ink">{row.b?.toLocaleString() ?? "-"}</td>
                      <td
                        className={clsx(
                          "py-1 text-right",
                          row.delta && row.delta > 0 && "text-success-ink",
                          row.delta && row.delta < 0 && "text-danger-ink"
                        )}
                      >
                        {rowDeltaText(row.delta)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          {(comparison.errors.a || comparison.errors.b) && (
            <section aria-labelledby="compare-errors">
              <h3 id="compare-errors" className="mb-2 text-sm font-medium text-ink">
                Errors {comparison.errors.same && <span className="font-normal text-ink-subtle">(the same in both)</span>}
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(["a", "b"] as const).map((side) => {
                  const message = comparison.errors[side];
                  const tool = comparison.errors[side === "a" ? "a_failed_tool_id" : "b_failed_tool_id"];
                  return (
                    <div key={side}>
                      <p className="text-xs text-ink-subtle">
                        {side === "a" ? "First run" : "Second run"}
                        {tool ? `, failed at tool ${tool}` : ""}
                      </p>
                      <pre className="mt-1 max-h-40 overflow-auto rounded-lg border border-line bg-surface-sunken p-2 font-mono text-xs break-words whitespace-pre-wrap text-ink">
                        {message ?? "No error"}
                      </pre>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          <section aria-labelledby="compare-steps">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 id="compare-steps" className="text-sm font-medium text-ink">
                Steps
              </h3>
              <Checkbox label="Show steps that match" checked={allSteps} onChange={(e) => setAllSteps(e.target.checked)} />
            </div>
            {comparison.steps.length === 0 ? (
              <p className="text-sm text-ink-subtle">Neither run has a step log.</p>
            ) : steps.length === 0 ? (
              <p className="text-sm text-ink-subtle">Every step matches.</p>
            ) : (
              <table className="w-full table-fixed text-xs" aria-label="Step differences">
                <thead className="text-left text-ink-subtle">
                  <tr>
                    <th className="w-32 py-1 font-medium">Step</th>
                    <th className="py-1 font-medium">First run</th>
                    <th className="py-1 font-medium">Second run</th>
                  </tr>
                </thead>
                <tbody>
                  {steps.map((step, index) => (
                    <tr key={`${step.step}-${step.tool_id ?? ""}-${index}`} className={clsx("border-t border-line align-top", STEP_STYLES[step.status])}>
                      <td className="py-1 pr-2">
                        <span className="font-mono break-all text-ink">{step.step}</span>
                        {step.tool_id && <span className="block font-mono break-all text-ink-subtle">{step.tool_id}</span>}
                        <span className="sr-only">: {STEP_LABELS[step.status]}</span>
                      </td>
                      <td className="py-1 pr-2 break-words text-ink">{step.a_message ?? "-"}</td>
                      <td className="py-1 break-words text-ink">{step.b_message ?? "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      ) : null}
    </Modal>
  );
}
