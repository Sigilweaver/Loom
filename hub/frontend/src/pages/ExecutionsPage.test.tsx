import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@api";
import { useAuthStore } from "@state/authStore";
import { renderWithProviders } from "../test/render";
import { ExecutionsPage } from "./ExecutionsPage";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  listExecutions: vi.fn(),
  listWorkflows: vi.fn(),
  listServers: vi.fn(),
  streamExecutions: vi.fn(() => () => {}),
  cancelExecution: vi.fn(),
  triggerExecution: vi.fn(),
  getExecutionLogs: vi.fn(),
  compareExecutions: vi.fn(),
}));

vi.mock("@utils/download", () => ({ saveBlob: vi.fn() }));
import { saveBlob } from "@utils/download";

function execution(id: string, extra: Partial<api.ExecutionResponse> = {}): api.ExecutionResponse {
  return {
    id,
    workflow_id: "wf",
    workflow_name: `Workflow ${id}`,
    server_id: "srv",
    server_name: "Server A",
    trigger_type: "manual",
    triggered_by: "ada",
    status: "completed",
    queued_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:01Z",
    completed_at: "2026-01-01T00:00:05Z",
    success: true,
    error_message: null,
    duration_seconds: 4,
    schedule_id: null,
    ...extra,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.streamExecutions).mockReturnValue(() => {});
  vi.mocked(api.listWorkflows).mockResolvedValue({ workflows: [], total: 0 });
  vi.mocked(api.listServers).mockResolvedValue({ servers: [], total: 0 });
  vi.mocked(api.getExecutionLogs).mockResolvedValue(null);
  useAuthStore.getState().setAuth({ id: "u1", username: "ada", role: "user" });
});

describe("ExecutionsPage", () => {
  it("lists executions and subscribes to live updates", async () => {
    vi.mocked(api.listExecutions).mockResolvedValue({
      executions: [execution("1"), execution("2", { status: "failed", success: false })],
      total: 2,
    });
    renderWithProviders(<ExecutionsPage />);

    expect(screen.getByText("Loading executions...")).toBeInTheDocument();
    expect(await screen.findByText("Workflow 1")).toBeInTheDocument();
    expect(screen.getByText("Workflow 2")).toBeInTheDocument();
    expect(api.streamExecutions).toHaveBeenCalled();
  });

  it("shows an empty state", async () => {
    vi.mocked(api.listExecutions).mockResolvedValue({ executions: [], total: 0 });
    renderWithProviders(<ExecutionsPage />);

    expect(await screen.findByText("No executions found")).toBeInTheDocument();
  });

  it("shows an error state when loading fails", async () => {
    vi.mocked(api.listExecutions).mockRejectedValue(new api.ApiError(500, "down", "down"));
    renderWithProviders(<ExecutionsPage />);

    expect(await screen.findByText("Could not load executions")).toBeInTheDocument();
  });

  it("sends the search and sort to the Hub", async () => {
    vi.mocked(api.listExecutions).mockResolvedValue({ executions: [execution("1")], total: 1 });
    renderWithProviders(<ExecutionsPage />);
    await screen.findByText("Workflow 1");

    await userEvent.type(screen.getByRole("searchbox", { name: "Search executions" }), "nightly");
    await waitFor(() =>
      expect(api.listExecutions).toHaveBeenCalledWith(expect.objectContaining({ search: "nightly", offset: 0 }))
    );

    await userEvent.click(screen.getByRole("button", { name: /duration/i }));
    await waitFor(() =>
      expect(api.listExecutions).toHaveBeenCalledWith(expect.objectContaining({ sort: "duration", order: "desc" }))
    );
    expect(screen.getByRole("columnheader", { name: /duration/i })).toHaveAttribute("aria-sort", "descending");
  });

  it("runs a finished execution again after confirmation", async () => {
    vi.mocked(api.listExecutions).mockResolvedValue({ executions: [execution("1")], total: 1 });
    vi.mocked(api.triggerExecution).mockResolvedValue(execution("2", { status: "queued" }));
    renderWithProviders(<ExecutionsPage />);

    await userEvent.click(await screen.findByRole("button", { name: "Run Workflow 1 again" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/will run again on Server A/)).toBeInTheDocument();
    expect(api.triggerExecution).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Run again" }));

    await waitFor(() => expect(api.triggerExecution).toHaveBeenCalledWith({ workflow_id: "wf", server_id: "srv" }));
  });

  it("hides re-runs from roles that cannot start runs", async () => {
    useAuthStore.getState().setAuth({ id: "a1", username: "audit", role: "auditor" });
    vi.mocked(api.listExecutions).mockResolvedValue({ executions: [execution("1")], total: 1 });
    renderWithProviders(<ExecutionsPage />);

    await screen.findByText("Workflow 1");
    expect(screen.queryByRole("button", { name: "Run Workflow 1 again" })).not.toBeInTheDocument();
  });

  it("shows a searchable run log", async () => {
    vi.mocked(api.listExecutions).mockResolvedValue({
      executions: [execution("1", { status: "failed", success: false, error_message: "Column amount missing" })],
      total: 1,
    });
    vi.mocked(api.getExecutionLogs).mockResolvedValue({
      source: "hub",
      failed_tool_id: "t2",
      logs: [
        { id: 1, timestamp: "T1", level: "info", step: "queued", message: "Queued by ada", tool_id: null, details: {} },
        { id: 2, timestamp: "T2", level: "warning", step: "config_warning", message: "slow source", tool_id: null, details: {} },
        { id: 3, timestamp: "T3", level: "error", step: "failed", message: "Column amount missing", tool_id: "t2", details: {} },
      ],
    });
    renderWithProviders(<ExecutionsPage />);

    await userEvent.click(await screen.findByRole("button", { name: "View error" }));
    const dialog = await screen.findByRole("dialog");
    const log = await within(dialog).findByRole("region", { name: "Run log" });
    expect(await within(log).findByText("T2 WARNING slow source")).toBeInTheDocument();
    expect(within(log).getByText("T3 ERROR [t2] Column amount missing")).toBeInTheDocument();
    expect(within(dialog).queryByText(/No step log was kept/)).not.toBeInTheDocument();

    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Search the log" }), "queued");
    expect(within(log).queryByText("T2 WARNING slow source")).not.toBeInTheDocument();
    expect(within(log).getAllByRole("listitem")).toHaveLength(1);
  });

  it("compares a run with the run before it", async () => {
    const older = execution("1", { queued_at: "2026-01-01T00:00:00Z" });
    const newer = execution("2", { queued_at: "2026-01-02T00:00:00Z", status: "failed", success: false });
    vi.mocked(api.listExecutions).mockResolvedValue({ executions: [newer, older], total: 2 });
    vi.mocked(api.compareExecutions).mockResolvedValue({
      a: older,
      b: newer,
      comparison: {
        same_workflow: true,
        status_changed: true,
        duration_delta_seconds: 0,
        rows: [],
        steps: [],
        errors: { a: null, b: null, a_failed_tool_id: null, b_failed_tool_id: null, same: true },
        a_warnings: 0,
        b_warnings: 0,
      },
    });
    renderWithProviders(<ExecutionsPage />);

    await userEvent.click(await screen.findByRole("button", { name: "View error" }));
    const details = await screen.findByRole("dialog");
    expect(await within(details).findByRole("combobox", { name: "Compare with" })).toHaveValue("1");
    await userEvent.click(within(details).getByRole("button", { name: "Compare" }));

    expect(await screen.findByRole("dialog", { name: /Compare runs/ })).toBeInTheDocument();
    expect(api.compareExecutions).toHaveBeenCalledWith("1", "2");
  });

  it("exports every matching execution as CSV", async () => {
    vi.mocked(api.listExecutions).mockResolvedValue({ executions: [execution("1")], total: 1 });
    renderWithProviders(<ExecutionsPage />);
    await screen.findByText("Workflow 1");

    await userEvent.click(screen.getByRole("button", { name: "Export executions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /CSV/ }));

    await waitFor(() => expect(saveBlob).toHaveBeenCalled());
    const [blob, filename] = vi.mocked(saveBlob).mock.calls[0] as [Blob, string];
    expect(filename).toMatch(/^executions-.*\.csv$/);
    const text = await blob.text();
    expect(text.split("\r\n")[0]).toContain("Execution ID,Workflow");
    expect(text).toContain("Workflow 1");
  });
});
