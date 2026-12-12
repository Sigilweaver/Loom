import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@api";
import { renderWithProviders } from "../../test/render";
import { HistoryDialog } from "./HistoryDialog";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  listWorkflowRevisions: vi.fn(),
  getWorkflowStructuredDiff: vi.fn(),
  getWorkflowDiff: vi.fn(),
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

function revision(n: number): api.WorkflowRevision {
  return {
    id: `r${n}`,
    workflow_id: "w1",
    revision_number: n,
    parent_revision_id: n > 1 ? `r${n - 1}` : null,
    author: "ada",
    checksum: "c",
    size_bytes: 100,
    message: "",
    created_at: "2026-01-01T00:00:00Z",
  };
}

const emptySummary = {
  tools_added: 0,
  tools_removed: 0,
  tools_modified: 0,
  tools_moved_only: 0,
  connections_added: 0,
  connections_removed: 0,
  containers_changed: 0,
  metadata_changed: 0,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.listWorkflowRevisions).mockResolvedValue({
    revisions: [revision(3), revision(2), revision(1)],
    total: 3,
  });
  vi.mocked(api.getWorkflowStructuredDiff).mockResolvedValue({
    from_revision: revision(1),
    to_revision: revision(3),
    diff: {
      tools_added: [{ id: "s1", type: "Sort", comment: "" }],
      tools_removed: [],
      tools_modified: [],
      connections_added: [],
      connections_removed: [],
      containers_added: [],
      containers_removed: [],
      containers_modified: [],
      metadata_changes: [],
      skipped: 0,
      summary: { ...emptySummary, tools_added: 1 },
    },
  });
  vi.mocked(api.getWorkflowDiff).mockResolvedValue("--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n");
});

describe("HistoryDialog comparison", () => {
  it("compares any two versions tool by tool, and as file text", async () => {
    renderWithProviders(<HistoryDialog workflow={workflow} onClose={() => {}} onRestored={() => {}} />);

    const from = await screen.findByRole("combobox", { name: "Compare version" });
    expect(from).toHaveValue("r2");
    await userEvent.selectOptions(from, "r1");
    await userEvent.click(screen.getByRole("button", { name: "Compare" }));

    expect(await screen.findByText("Changes from version 1 to version 3")).toBeInTheDocument();
    expect(await screen.findByText("1 tools added")).toBeInTheDocument();
    expect(api.getWorkflowStructuredDiff).toHaveBeenCalledWith("w1", "r1", "r3");
    expect(api.getWorkflowDiff).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "File text" }));
    expect(await screen.findByText("+new")).toBeInTheDocument();
  });

  it("will not compare a version with itself", async () => {
    renderWithProviders(<HistoryDialog workflow={workflow} onClose={() => {}} onRestored={() => {}} />);
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Compare version" }), "r3");
    expect(screen.getByRole("button", { name: "Compare" })).toBeDisabled();
    expect(screen.getByText("Pick two different versions.")).toBeInTheDocument();
  });
});
