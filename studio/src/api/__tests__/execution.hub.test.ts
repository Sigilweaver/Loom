import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@state/settingsStore";
import { BackendError } from "../backend";
import { executeWorkflow } from "../execution";

vi.mock("../hub", () => ({
  hasHubClient: () => true,
  getHubClient: () => ({
    requestToken: async () => ({
      token: "t",
      server_endpoint: "https://server.example",
      expires_in: 60,
    }),
  }),
}));

const workflow = { version: 1, tools: [], wires: [] } as never;

describe("executeWorkflow through Hub", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    useSettingsStore.setState({ executionMode: "hub" });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useSettingsStore.setState({ executionMode: "bundled" });
    fetchMock.mockReset();
  });

  it("keeps the tool the Server named when a run fails", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ detail: "Failed to execute tool sort1 (Sort): no column", error_type: "Tool error", tool_id: "sort1" }),
        { status: 400 }
      )
    );

    const error = await executeWorkflow(workflow).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BackendError);
    expect(error).toMatchObject({
      message: "Failed to execute tool sort1 (Sort): no column",
      statusCode: 400,
      errorType: "Tool error",
      toolId: "sort1",
    });
  });

  it("still reports a failure whose body is not JSON", async () => {
    fetchMock.mockResolvedValue(new Response("gateway down", { status: 502 }));

    const error = await executeWorkflow(workflow).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BackendError);
    expect(error).toMatchObject({ message: "Server error: 502", toolId: undefined });
  });
});
