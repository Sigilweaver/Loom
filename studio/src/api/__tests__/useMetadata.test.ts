import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BackendError } from "../backend";
import { getToolMetadata } from "../execution";
import { getCachedMetadata } from "../cache";
import { useMetadata } from "../hooks";
import type { WorkflowJSON } from "../../domain/workflow/services/WorkflowSerializer";

vi.mock("../execution", () => ({
  previewTool: vi.fn(),
  previewAllTools: vi.fn(),
  getToolSchema: vi.fn(),
  getToolMetadata: vi.fn(),
  executeWorkflow: vi.fn(),
  needsHubLogin: vi.fn(),
}));

vi.mock("../cache", () => ({
  getCachedSchema: vi.fn(),
  cacheSchema: vi.fn(),
  getCachedPreview: vi.fn(),
  cachePreview: vi.fn(),
  getCachedMetadata: vi.fn(() => null),
  cacheMetadata: vi.fn(),
}));

vi.mock("../connectionResolver", () => ({
  resolveWorkflowConnections: vi.fn(async (workflow: unknown) => workflow),
}));

const workflow = { tools: [], wires: [] } as unknown as WorkflowJSON;

describe("useMetadata", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the tool the Server blamed for an error", async () => {
    vi.mocked(getToolMetadata).mockRejectedValueOnce(
      new BackendError("Tool config error: no column 'x'", 400, undefined, "filter1")
    );
    const { result } = renderHook(() => useMetadata());

    await act(() => result.current.fetchMetadata("sort1", workflow, "input"));

    expect(result.current.error).toBe("Tool config error: no column 'x'");
    expect(result.current.errorToolId).toBe("filter1");
    expect(result.current.columns).toEqual([]);
  });

  it("clears the blamed tool once a fetch succeeds", async () => {
    vi.mocked(getToolMetadata)
      .mockRejectedValueOnce(new BackendError("File not found", 404))
      .mockResolvedValueOnce({
        tool_id: "sort1",
        socket_id: "input",
        columns: [{ name: "id", dtype: "Int64", nullable: true }],
        inputs: {},
      });
    const { result } = renderHook(() => useMetadata());

    await act(() => result.current.fetchMetadata("sort1", workflow, "input"));
    expect(result.current.error).toBe("File not found");
    expect(result.current.errorToolId).toBeNull();

    await act(() => result.current.fetchMetadata("sort1", workflow, "input"));
    expect(result.current.error).toBeNull();
    expect(result.current.errorToolId).toBeNull();
    expect(result.current.columns).toHaveLength(1);
  });

  it("uses a cached answer, but a forced fetch asks the Server again", async () => {
    // The input really has no columns: an empty answer is cached like any other.
    const empty = { tool_id: "sort1", socket_id: "input", columns: [], inputs: {} };
    vi.mocked(getCachedMetadata).mockReturnValueOnce(empty);
    vi.mocked(getToolMetadata).mockResolvedValueOnce({
      ...empty,
      columns: [{ name: "id", dtype: "Int64", nullable: true }],
    });
    const { result } = renderHook(() => useMetadata());

    await act(() => result.current.fetchMetadata("sort1", workflow, "input"));
    expect(getToolMetadata).not.toHaveBeenCalled();
    expect(result.current.columns).toEqual([]);

    await act(() => result.current.fetchMetadata("sort1", workflow, "input", { force: true }));
    expect(getToolMetadata).toHaveBeenCalledTimes(1);
    expect(result.current.columns).toHaveLength(1);
  });

  it("ignores an older answer that arrives after a newer one", async () => {
    let resolveOld!: (value: Awaited<ReturnType<typeof getToolMetadata>>) => void;
    vi.mocked(getToolMetadata)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockRejectedValueOnce(new BackendError("File not found", 404, undefined, "in1"));
    const { result } = renderHook(() => useMetadata());

    let oldFetch!: Promise<void>;
    act(() => {
      oldFetch = result.current.fetchMetadata("sort1", workflow, "input");
    });
    await act(() => result.current.fetchMetadata("sort1", workflow, "input", { force: true }));
    expect(result.current.error).toBe("File not found");

    await act(async () => {
      resolveOld({
        tool_id: "sort1",
        socket_id: "input",
        columns: [{ name: "old", dtype: "Int64", nullable: true }],
        inputs: {},
      });
      await oldFetch;
    });

    expect(result.current.error).toBe("File not found");
    expect(result.current.errorToolId).toBe("in1");
    expect(result.current.columns).toEqual([]);
    expect(result.current.loading).toBe(false);
  });
});
