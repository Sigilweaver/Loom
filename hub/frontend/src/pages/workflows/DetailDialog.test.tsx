import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@api";
import { renderWithProviders } from "../../test/render";
import { DetailDialog } from "./DetailDialog";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  getWorkflowContent: vi.fn(),
  listExecutions: vi.fn(),
  getExecutionLogs: vi.fn(),
}));

const workflow: api.WorkflowMetadata = {
  id: "w1",
  name: "Sales",
  description: "",
  author: "",
  workflow_id: "wf",
  folder_path: "/",
  tags: [],
  checksum: "abc",
  uploaded_by: "ada",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const run = {
  id: "e1",
  workflow_id: "w1",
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
} satisfies api.ExecutionResponse;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getWorkflowContent).mockResolvedValue({
    version: "2.0",
    meta: { containers: [{ id: "c", title: "Load", x: -20, y: -40, width: 220, height: 120, toolIds: ["in"] }] },
    tools: [
      { id: "in", type: "Input", x: 0, y: 0, config: {} },
      { id: "out", type: "Output", x: 300, y: 0, config: {} },
    ],
    wires: [{ from: { tool: "in", socket: "o" }, to: { tool: "out", socket: "i" } }],
  });
});

const noop = () => {};

describe("DetailDialog diagram", () => {
  it("draws the workflow with row counts from the latest run", async () => {
    vi.mocked(api.listExecutions).mockResolvedValue({ executions: [run], total: 1 });
    vi.mocked(api.getExecutionLogs).mockResolvedValue({
      source: "hub",
      failed_tool_id: null,
      logs: [
        {
          id: 1,
          timestamp: "T",
          level: "info",
          step: "completed",
          message: "Completed",
          tool_id: "out",
          details: { outputs: { result: 1200 } },
        },
      ],
    });
    renderWithProviders(
      <DetailDialog workflow={workflow} onClose={noop} onEdit={noop} onHistory={noop} onDownload={noop} onRun={noop} />
    );

    const diagram = await screen.findByRole("region", { name: "Diagram" });
    expect(within(diagram).getByText("Load")).toBeInTheDocument();
    await userEvent.click(within(diagram).getByRole("button", { name: /^Output \(out\)/ }));
    expect(within(diagram).getByText("Output result: 1,200 rows")).toBeInTheDocument();
    expect(api.listExecutions).toHaveBeenCalledWith({ workflow_id: "w1", limit: 1, sort: "queued_at", order: "desc" });
  });

  it("still draws the diagram when the latest run cannot be loaded", async () => {
    vi.mocked(api.listExecutions).mockRejectedValue(new api.ApiError(500, "down", "down"));
    renderWithProviders(
      <DetailDialog workflow={workflow} onClose={noop} onEdit={noop} onHistory={noop} onDownload={noop} onRun={noop} />
    );
    const diagram = await screen.findByRole("region", { name: "Diagram" });
    expect(await within(diagram).findByText(/latest run could not be loaded/)).toBeInTheDocument();
    expect(within(diagram).getByRole("button", { name: /^Input \(in\). Not run yet/ })).toBeInTheDocument();
  });
});
