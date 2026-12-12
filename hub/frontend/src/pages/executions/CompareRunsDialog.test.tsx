import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@api";
import { renderWithProviders } from "../../test/render";
import { CompareRunsDialog, durationDeltaText, rowDeltaText } from "./CompareRunsDialog";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  compareExecutions: vi.fn(),
}));

function run(id: string, extra: Partial<api.ExecutionResponse> = {}): api.ExecutionResponse {
  return {
    id,
    workflow_id: "wf",
    workflow_name: "Sales",
    server_id: "s",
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

const a = run("a");
const b = run("b", { status: "failed", success: false, error_message: "Tool error: bad column", duration_seconds: 6.5 });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.compareExecutions).mockResolvedValue({
    a,
    b,
    comparison: {
      same_workflow: true,
      status_changed: true,
      duration_delta_seconds: 2.5,
      rows: [{ output: "result", a: 1200, b: null, delta: null }],
      steps: [
        { step: "queued", tool_id: null, a_level: "info", a_message: "Queued", b_level: "info", b_message: "Queued", status: "same" },
        { step: "completed", tool_id: "out", a_level: "info", a_message: "Completed", b_level: null, b_message: null, status: "only_a" },
        { step: "failed", tool_id: "f", a_level: null, a_message: null, b_level: "error", b_message: "Tool error", status: "only_b" },
      ],
      errors: { a: null, b: "Tool error: bad column", a_failed_tool_id: null, b_failed_tool_id: "f", same: false },
      a_warnings: 0,
      b_warnings: 2,
    },
  });
});

describe("CompareRunsDialog", () => {
  it("shows what changed between two runs", async () => {
    renderWithProviders(<CompareRunsDialog a={a} b={b} onClose={() => {}} />);

    expect(await screen.findByText("completed to failed")).toBeInTheDocument();
    expect(screen.getByText("2.5s slower")).toBeInTheDocument();
    expect(screen.getByText("0 then 2")).toBeInTheDocument();
    expect(screen.getByText("1,200")).toBeInTheDocument();
    expect(screen.getByText("Second run, failed at tool f")).toBeInTheDocument();

    const steps = screen.getByRole("table", { name: "Step differences" });
    expect(within(steps).queryByText("queued")).not.toBeInTheDocument();
    expect(within(steps).getByText("completed")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Show steps that match" }));
    expect(within(steps).getByText("queued")).toBeInTheDocument();
    expect(api.compareExecutions).toHaveBeenCalledWith("a", "b");
  });

  it("shows the error when the comparison fails", async () => {
    vi.mocked(api.compareExecutions).mockRejectedValue(new api.ApiError(403, "Cannot access executions triggered by other users", "x"));
    renderWithProviders(<CompareRunsDialog a={a} b={b} onClose={() => {}} />);
    expect(await screen.findByText("Could not compare the runs")).toBeInTheDocument();
  });
});

describe("delta text", () => {
  it("reads naturally", () => {
    expect(durationDeltaText(null)).toBe("Not comparable");
    expect(durationDeltaText(0.01)).toBe("About the same");
    expect(durationDeltaText(-70)).toBe("1m 10s faster");
    expect(rowDeltaText(5)).toBe("+5");
    expect(rowDeltaText(-1200)).toBe("-1,200");
    expect(rowDeltaText(0)).toBe("no change");
  });
});
