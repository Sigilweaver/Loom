/**
 * Executions: history of workflow runs with filtering, search, sorting,
 * export, live status updates, cancellation, run details and re-runs.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play, RefreshCw, Search, X } from "lucide-react";
import {
  cancelExecution,
  listExecutions,
  listServers,
  listWorkflows,
  streamExecutions,
  triggerExecution,
  type ExecutionListParams,
  type ExecutionListResponse,
  type ExecutionResponse,
  type ExecutionSortKey,
} from "@api";
import { useAuthStore } from "@state/authStore";
import { useDebouncedValue } from "@hooks/useDebouncedValue";
import { errorMessage } from "@utils/errors";
import { formatDateTime, formatRelativeTime } from "@utils/format";
import { medianByWorkflow } from "@utils/durations";
import { collectPages, downloadRows, type ExportColumn, type ExportFormat } from "@utils/exportData";
import { dayEnd, dayStart } from "@utils/dateRange";
import { ExecutionStatusBadge, TriggerBadge } from "@components/ExecutionStatus";
import { DurationBadge } from "@components/DurationBadge";
import { ExportMenu } from "@components/ExportMenu";
import { SortableTh, type SortState } from "@components/SortableTh";
import {
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Page,
  PageHeader,
  Pagination,
  Select,
  TBody,
  THead,
  Table,
  Td,
  Th,
  Tr,
  useConfirm,
  useToast,
} from "@components/ui";
import { RunDetailsDialog } from "./executions/RunDetailsDialog";
import { CompareRunsDialog } from "./executions/CompareRunsDialog";

const PAGE_SIZE = 20;
const TYPICAL_DAYS = 30;

const STATUS_OPTIONS = [
  { value: "queued", label: "Queued" },
  { value: "running", label: "Running" },
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
  { value: "cancelled", label: "Cancelled" },
];

const FINISHED = new Set(["completed", "failed", "cancelled"]);

const DEFAULT_SORT: SortState<ExecutionSortKey> = { key: "queued_at", order: "desc" };

const EXPORT_COLUMNS: ExportColumn<ExecutionResponse>[] = [
  { header: "Execution ID", value: (e) => e.id },
  { header: "Workflow", value: (e) => e.workflow_name },
  { header: "Workflow ID", value: (e) => e.workflow_id },
  { header: "Server", value: (e) => e.server_name },
  { header: "Status", value: (e) => e.status },
  { header: "Trigger", value: (e) => e.trigger_type },
  { header: "Triggered by", value: (e) => e.triggered_by },
  { header: "Queued at", value: (e) => e.queued_at },
  { header: "Started at", value: (e) => e.started_at },
  { header: "Completed at", value: (e) => e.completed_at },
  { header: "Duration (seconds)", value: (e) => e.duration_seconds },
  { header: "Error", value: (e) => e.error_message },
];

export function ExecutionsPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  // Only the user role may start runs; admins and auditors look on.
  const canRun = useAuthStore((state) => state.user?.role === "user");

  const [workflowId, setWorkflowId] = useState("");
  const [serverId, setServerId] = useState("");
  const [status, setStatus] = useState("");
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const [searchText, setSearchText] = useState("");
  const search = useDebouncedValue(searchText.trim(), 300);
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [page, setPage] = useState(0);
  const [live, setLive] = useState(true);
  const [viewing, setViewing] = useState<ExecutionResponse | null>(null);
  const [comparing, setComparing] = useState<[ExecutionResponse, ExecutionResponse] | null>(null);

  const filters = useMemo<ExecutionListParams>(
    () => ({
      workflow_id: workflowId || undefined,
      server_id: serverId || undefined,
      status: status || undefined,
      since: dayStart(fromDay),
      until: dayEnd(toDay),
      search: search || undefined,
      sort: sort.key,
      order: sort.order,
    }),
    [workflowId, serverId, status, fromDay, toDay, search, sort]
  );

  const listKey = useMemo(() => ["executions", { ...filters, page }] as const, [filters, page]);

  const executions = useQuery({
    queryKey: listKey,
    queryFn: () => listExecutions({ ...filters, limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  // Filter choices. Users without group assignments have no servers, which is fine.
  const workflows = useQuery({ queryKey: ["executions", "workflows"], queryFn: () => listWorkflows() });
  const servers = useQuery({ queryKey: ["executions", "servers"], queryFn: () => listServers(), retry: false });

  // Recent completed runs, for the "fast" and "slow" labels on durations.
  const typicalRuns = useQuery({
    queryKey: ["executions", "typical-durations"],
    queryFn: () => {
      const since = new Date();
      since.setDate(since.getDate() - TYPICAL_DAYS);
      return listExecutions({ status: "completed", since: since.toISOString(), limit: 200 });
    },
    staleTime: 60_000,
  });
  const typical = useMemo(() => medianByWorkflow(typicalRuns.data?.executions ?? []), [typicalRuns.data]);

  const refetch = executions.refetch;

  // Live updates over Server-Sent Events. Rows already on screen update in
  // place for instant feedback; a short debounced refetch then reconciles
  // ordering, filters and new executions.
  useEffect(() => {
    if (!live) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const reconcile = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void refetch();
      }, 400);
    };

    const unsubscribe = streamExecutions({
      onUpdate: (execution) => {
        queryClient.setQueryData<ExecutionListResponse>(
          listKey,
          (current) =>
            current && {
              ...current,
              executions: current.executions.map((e) => (e.id === execution.id ? execution : e)),
            }
        );
        setViewing((current) => (current?.id === execution.id ? execution : current));
        reconcile();
      },
      // On disconnect, one refresh keeps the list from going stale.
      onError: reconcile,
    });

    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [live, refetch, queryClient, listKey]);

  const resetPage = useCallback(() => setPage(0), []);
  // A new search goes back to the first page once it is sent.
  useEffect(() => {
    setPage(0);
  }, [search]);

  const handleCancel = async (execution: ExecutionResponse) => {
    const ok = await confirm({
      title: "Cancel execution?",
      message: `"${execution.workflow_name}" will be stopped.`,
      confirmLabel: "Cancel execution",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await cancelExecution(execution.id);
      toast.success("Cancellation requested.");
      await refetch();
    } catch (err) {
      toast.error(err, "Failed to cancel execution");
    }
  };

  const handleRerun = async (execution: ExecutionResponse) => {
    const ok = await confirm({
      title: "Run again?",
      message: `"${execution.workflow_name}" will run again on ${execution.server_name}, using its current saved version.`,
      confirmLabel: "Run again",
      tone: "primary",
    });
    if (!ok) return;
    try {
      const started = await triggerExecution({
        workflow_id: execution.workflow_id,
        server_id: execution.server_id,
      });
      toast.success(`"${started.workflow_name}" is queued.`);
      setViewing(null);
      await refetch();
    } catch (err) {
      toast.error(err, "Could not start the run");
    }
  };

  const handleExport = async (format: ExportFormat) => {
    try {
      const { rows, total, truncated } = await collectPages(async (offset, limit) => {
        const result = await listExecutions({ ...filters, offset, limit });
        return { items: result.executions, total: result.total };
      });
      downloadRows(rows, EXPORT_COLUMNS, format, "executions");
      toast.success(
        truncated
          ? `Exported the first ${rows.length} of ${total} executions.`
          : `Exported ${rows.length} ${rows.length === 1 ? "execution" : "executions"}.`
      );
    } catch (err) {
      toast.error(err, "Export failed");
    }
  };

  const clearFilters = () => {
    setWorkflowId("");
    setServerId("");
    setStatus("");
    setFromDay("");
    setToDay("");
    setSearchText("");
    resetPage();
  };

  const filtered = Boolean(workflowId || serverId || status || fromDay || toDay || search);
  const rows = executions.data?.executions ?? [];
  const onSort = (next: SortState<ExecutionSortKey>) => {
    setSort(next);
    resetPage();
  };

  return (
    <Page>
      <PageHeader
        title="Executions"
        description="Every workflow run, with its status and how it was started."
        actions={
          <>
            <Checkbox label="Live updates" checked={live} onChange={(e) => setLive(e.target.checked)} />
            <ExportMenu
              noun="executions"
              onExport={handleExport}
              disabled={!executions.data || executions.data.total === 0}
            />
            <Button
              variant="ghost"
              icon={<RefreshCw className={`h-4 w-4 ${executions.isFetching ? "animate-spin" : ""}`} />}
              onClick={() => void refetch()}
              disabled={executions.isFetching}
            >
              Refresh
            </Button>
          </>
        }
      />

      <div className="mb-6 flex flex-wrap items-end gap-3" role="search" aria-label="Filter executions">
        <label className="relative block w-full sm:w-64">
          <span className="sr-only">Search executions</span>
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-ink-subtle"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search workflow, server or user"
            className="pl-8"
          />
        </label>
        <Select
          aria-label="Filter by workflow"
          value={workflowId}
          onChange={(e) => {
            setWorkflowId(e.target.value);
            resetPage();
          }}
          className="w-full sm:w-56"
        >
          <option value="">All workflows</option>
          {workflows.data?.workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Filter by server"
          value={serverId}
          onChange={(e) => {
            setServerId(e.target.value);
            resetPage();
          }}
          className="w-full sm:w-48"
        >
          <option value="">All servers</option>
          {servers.data?.servers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            resetPage();
          }}
          className="w-full sm:w-44"
        >
          <option value="">All statuses</option>
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-sm text-ink-muted">
          From
          <Input
            type="date"
            value={fromDay}
            max={toDay || undefined}
            onChange={(e) => {
              setFromDay(e.target.value);
              resetPage();
            }}
            className="w-auto"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-ink-muted">
          To
          <Input
            type="date"
            value={toDay}
            min={fromDay || undefined}
            onChange={(e) => {
              setToDay(e.target.value);
              resetPage();
            }}
            className="w-auto"
          />
        </label>
        {filtered && (
          <Button variant="ghost" icon={<X className="h-4 w-4" />} onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </div>

      {executions.isPending ? (
        <LoadingState label="Loading executions..." />
      ) : executions.isError && !executions.data ? (
        <ErrorState
          title="Could not load executions"
          message={errorMessage(executions.error)}
          onRetry={() => void refetch()}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Play}
          title="No executions found"
          description={
            filtered
              ? "Try adjusting your filters."
              : "Executions will appear here when you run workflows."
          }
          className="rounded-xl border border-line bg-surface-raised"
        />
      ) : (
        <>
          {executions.isError && (
            <ErrorState
              className="mb-4"
              title="Could not refresh"
              message={errorMessage(executions.error)}
              onRetry={() => void refetch()}
            />
          )}
          <Table>
            <THead>
              <tr>
                <SortableTh column="workflow_name" sort={sort} onSort={onSort}>
                  Workflow
                </SortableTh>
                <Th className="hidden md:table-cell">Server</Th>
                <SortableTh column="status" sort={sort} onSort={onSort}>
                  Status
                </SortableTh>
                <Th className="hidden lg:table-cell">Trigger</Th>
                <SortableTh column="queued_at" sort={sort} onSort={onSort} firstOrder="desc">
                  Started
                </SortableTh>
                <SortableTh
                  column="duration"
                  sort={sort}
                  onSort={onSort}
                  firstOrder="desc"
                  className="hidden sm:table-cell"
                >
                  Duration
                </SortableTh>
                <Th className="text-right">Actions</Th>
              </tr>
            </THead>
            <TBody>
              {rows.map((execution) => (
                <Tr key={execution.id}>
                  <Td className="font-medium whitespace-nowrap text-ink">{execution.workflow_name}</Td>
                  <Td className="hidden whitespace-nowrap md:table-cell">{execution.server_name}</Td>
                  <Td>
                    <ExecutionStatusBadge status={execution.status} />
                  </Td>
                  <Td className="hidden whitespace-nowrap lg:table-cell">
                    <span className="flex items-center gap-2">
                      <TriggerBadge type={execution.trigger_type} />
                      {execution.triggered_by && (
                        <span className="text-xs text-ink-subtle">by {execution.triggered_by}</span>
                      )}
                    </span>
                  </Td>
                  <Td className="whitespace-nowrap" title={formatDateTime(execution.started_at ?? execution.queued_at)}>
                    {formatRelativeTime(execution.started_at ?? execution.queued_at)}
                  </Td>
                  <Td className="hidden whitespace-nowrap sm:table-cell">
                    {execution.duration_seconds === null ? (
                      "-"
                    ) : (
                      <DurationBadge
                        seconds={execution.duration_seconds}
                        typical={typical.get(execution.workflow_id)}
                      />
                    )}
                  </Td>
                  <Td className="text-right whitespace-nowrap">
                    {(execution.status === "running" || execution.status === "queued") && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-danger-ink"
                        onClick={() => void handleCancel(execution)}
                      >
                        Cancel
                      </Button>
                    )}
                    {canRun && FINISHED.has(execution.status) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleRerun(execution)}
                        aria-label={`Run ${execution.workflow_name} again`}
                      >
                        Run again
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className={execution.status === "failed" ? "text-danger-ink" : undefined}
                      onClick={() => setViewing(execution)}
                    >
                      {execution.status === "failed" ? "View error" : "Details"}
                    </Button>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>

          <Pagination page={page} pageSize={PAGE_SIZE} total={executions.data?.total ?? 0} onPageChange={setPage} noun="executions" />
        </>
      )}

      {viewing && (
        <RunDetailsDialog
          execution={viewing}
          typical={typical.get(viewing.workflow_id)}
          onRerun={canRun ? handleRerun : undefined}
          onCompare={(first, second) => {
            setViewing(null);
            setComparing([first, second]);
          }}
          onClose={() => setViewing(null)}
        />
      )}
      {comparing && <CompareRunsDialog a={comparing[0]} b={comparing[1]} onClose={() => setComparing(null)} />}
    </Page>
  );
}
