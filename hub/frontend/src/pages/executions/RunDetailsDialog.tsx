/**
 * One run in detail: what happened, its log (searchable, copyable and
 * downloadable), and a way to run it again.
 */

import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, Download, FileText, GitCompare, RotateCcw, Search } from "lucide-react";
import { getExecutionLogs, listExecutions, type ExecutionResponse } from "@api";
import { errorMessage } from "@utils/errors";
import { formatDateTime, formatDuration } from "@utils/format";
import { buildRunLog, searchLines } from "@utils/runLog";
import { saveBlob } from "@utils/download";
import { ExecutionStatusBadge, TriggerBadge } from "@components/ExecutionStatus";
import { DurationBadge } from "@components/DurationBadge";
import { Button, Input, Modal, Select, useToast } from "@components/ui";

export interface RunDetailsDialogProps {
  execution: ExecutionResponse;
  typical?: { median: number; count: number };
  /** Shown when the viewer may start runs; resolves once the new run is queued. */
  onRerun?: (execution: ExecutionResponse) => Promise<void>;
  /** Shown when given: compare this run with another run of the workflow. */
  onCompare?: (first: ExecutionResponse, second: ExecutionResponse) => void;
  onClose: () => void;
}

function ComparePicker({
  execution,
  onCompare,
}: {
  execution: ExecutionResponse;
  onCompare: (first: ExecutionResponse, second: ExecutionResponse) => void;
}) {
  const others = useQuery({
    queryKey: ["executions", { workflow_id: execution.workflow_id, compare: true }],
    queryFn: () => listExecutions({ workflow_id: execution.workflow_id, limit: 20, sort: "queued_at", order: "desc" }),
  });
  const candidates = (others.data?.executions ?? []).filter((run) => run.id !== execution.id);
  // Default to the run just before this one, else the newest other run.
  const previous = candidates.find((run) => run.queued_at < execution.queued_at) ?? candidates[0];
  const [chosen, setChosen] = useState<string | null>(null);
  const otherId = chosen ?? previous?.id ?? "";
  const other = candidates.find((run) => run.id === otherId);

  if (others.isError) {
    return <p className="text-xs text-danger-ink">Other runs could not be loaded: {errorMessage(others.error)}</p>;
  }
  if (others.isPending || candidates.length === 0) return null;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-xs text-ink-subtle">
        Compare with
        <Select className="mt-1 block" value={otherId} onChange={(e) => setChosen(e.target.value)}>
          {candidates.map((run) => (
            <option key={run.id} value={run.id}>
              {formatDateTime(run.started_at ?? run.queued_at)} ({run.status})
            </option>
          ))}
        </Select>
      </label>
      <Button
        icon={<GitCompare className="h-4 w-4" />}
        disabled={!other}
        onClick={() => {
          if (!other) return;
          // Older run first, so the changes read forward in time.
          if (other.queued_at <= execution.queued_at) onCompare(other, execution);
          else onCompare(execution, other);
        }}
      >
        Compare
      </Button>
    </div>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <>{text}</>;
  const parts: ReactNode[] = [];
  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  let from = 0;
  let index = lower.indexOf(target, from);
  while (index !== -1) {
    if (index > from) parts.push(text.slice(from, index));
    parts.push(
      <mark key={index} className="rounded-sm bg-warning-soft text-warning-ink">
        {text.slice(index, index + needle.length)}
      </mark>
    );
    from = index + needle.length;
    index = lower.indexOf(target, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

export function RunDetailsDialog({ execution, typical, onRerun, onCompare, onClose }: RunDetailsDialogProps) {
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [rerunning, setRerunning] = useState(false);

  const logs = useQuery({
    queryKey: ["executions", execution.id, "logs"],
    queryFn: () => getExecutionLogs(execution.id),
    retry: false,
  });

  const lines = useMemo(() => buildRunLog(execution, logs.data ?? null), [execution, logs.data]);
  const matches = useMemo(() => searchLines(lines, query), [lines, query]);
  const logText = lines.join("\n");
  const finished = ["completed", "failed", "cancelled"].includes(execution.status);

  const copyLog = async () => {
    try {
      await navigator.clipboard.writeText(logText);
      toast.success("Log copied to clipboard.");
    } catch {
      toast.error("Could not copy. Select the text and copy it manually.");
    }
  };

  const downloadLog = () => {
    const safeName = execution.workflow_name.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, "") || "run";
    saveBlob(new Blob([`${logText}\n`], { type: "text/plain;charset=utf-8" }), `${safeName}-${execution.id.slice(0, 8)}.log`);
  };

  const rerun = async () => {
    if (!onRerun) return;
    setRerunning(true);
    try {
      await onRerun(execution);
    } finally {
      setRerunning(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Run details"
      description={execution.workflow_name}
      icon={<FileText className="h-5 w-5" />}
      footer={
        <>
          <Button icon={<Copy className="h-4 w-4" />} onClick={() => void copyLog()}>
            Copy log
          </Button>
          <Button icon={<Download className="h-4 w-4" />} onClick={downloadLog}>
            Download log
          </Button>
          {onRerun && finished && (
            <Button icon={<RotateCcw className="h-4 w-4" />} loading={rerunning} onClick={() => void rerun()}>
              Run again
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <ExecutionStatusBadge status={execution.status} />
        <TriggerBadge type={execution.trigger_type} />
        <DurationBadge seconds={execution.duration_seconds} typical={typical} />
      </div>
      <dl className="mb-4 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <Detail label="Server" value={execution.server_name} />
        <Detail label="Started by" value={execution.triggered_by ?? "Unknown"} />
        <Detail label="Queued" value={formatDateTime(execution.queued_at)} />
        <Detail label="Started" value={formatDateTime(execution.started_at)} />
        <Detail label="Finished" value={formatDateTime(execution.completed_at)} />
        <Detail label="Duration" value={formatDuration(execution.duration_seconds)} />
      </dl>
      {onCompare && (
        <div className="mb-4">
          <ComparePicker execution={execution} onCompare={onCompare} />
        </div>
      )}

      {execution.error_message && (
        <>
          <h3 className="mb-2 text-sm font-medium text-ink-muted">Error details</h3>
          <pre className="mb-4 max-h-48 overflow-auto rounded-lg border border-danger-line bg-danger-soft p-3 font-mono text-sm break-words whitespace-pre-wrap text-danger-ink">
            {execution.error_message}
          </pre>
        </>
      )}

      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <h3 className="text-sm font-medium text-ink-muted">Run log</h3>
        <label className="relative block w-full sm:w-64">
          <span className="sr-only">Search the log</span>
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-ink-subtle"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the log"
            className="pl-8"
          />
        </label>
      </div>
      {logs.isError ? (
        <p className="mb-2 text-xs text-danger-ink">
          The run log could not be loaded: {errorMessage(logs.error)}
        </p>
      ) : logs.data === null ? (
        <p className="mb-2 text-xs text-ink-subtle">
          No step log was kept for this run, so this shows the Hub's summary of it.
        </p>
      ) : null}
      <p className="sr-only" aria-live="polite">
        {query.trim() ? `${matches.length} matching ${matches.length === 1 ? "line" : "lines"}` : ""}
      </p>
      <div
        className="max-h-80 overflow-auto rounded-lg border border-line bg-surface-sunken p-3 font-mono text-xs"
        tabIndex={0}
        role="region"
        aria-label="Run log"
      >
        {logs.isPending ? (
          <p className="text-ink-subtle">Loading log...</p>
        ) : matches.length === 0 ? (
          <p className="text-ink-subtle">No lines match "{query.trim()}".</p>
        ) : (
          <ol>
            {matches.map((line) => (
              <li key={line.number} className="flex gap-3 whitespace-pre-wrap break-words">
                <span className="w-8 shrink-0 text-right text-ink-faint select-none" aria-hidden="true">
                  {line.number}
                </span>
                <span className="min-w-0 text-ink">
                  <Highlight text={line.text} query={query} />
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Modal>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="inline text-ink-subtle">{label}: </dt>
      <dd className="inline font-medium text-ink">{value}</dd>
    </div>
  );
}
