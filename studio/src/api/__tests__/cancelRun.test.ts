import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@state/settingsStore";
import { BackendError, RUN_STOPPED_ERROR_TYPE, isRunStopped } from "../backend";
import { cancelRun, executeWorkflow } from "../execution";

let tokenCount = 0;

vi.mock("../hub", () => ({
  hasHubClient: () => true,
  getHubClient: () => ({
    requestToken: async () => ({
      token: `token-${++tokenCount}`,
      server_endpoint: "https://server.example",
      expires_in: 60,
    }),
  }),
}));

const workflow = { version: 1, tools: [], wires: [] } as never;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("stopping a run", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useSettingsStore.setState({ executionMode: "bundled" });
    fetchMock.mockReset();
  });

  describe("through Hub", () => {
    beforeEach(() => {
      useSettingsStore.setState({ executionMode: "hub" });
    });

    it("stops the run with the token the run was started with", async () => {
      let finishRun!: (r: Response) => void;
      fetchMock.mockImplementationOnce(
        () => new Promise<Response>((resolve) => { finishRun = resolve; })
      );
      const running = executeWorkflow(workflow, undefined, false, undefined, "run-0001");
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

      const [, executeInit] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(executeInit.body as string)).toMatchObject({ run_id: "run-0001" });
      const runAuth = (executeInit.headers as Record<string, string>)["Authorization"];

      fetchMock.mockResolvedValueOnce(json({ cancelled: true }));
      await expect(cancelRun("run-0001")).resolves.toBe(true);

      const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(url).toBe("https://server.example/api/workflow/execute/cancel");
      expect(JSON.parse(init.body as string)).toEqual({ run_id: "run-0001" });
      expect((init.headers as Record<string, string>)["Authorization"]).toBe(runAuth);

      finishRun(json({ detail: "Run stopped", error_type: RUN_STOPPED_ERROR_TYPE }, 409));
      const error = await running.catch((e: unknown) => e);
      expect(isRunStopped(error)).toBe(true);
    });

    it("forgets the token once the run has ended", async () => {
      fetchMock.mockResolvedValueOnce(json({ tool_id: "t", outputs: {} }));
      await executeWorkflow(workflow, undefined, false, undefined, "run-0002");

      await expect(cancelRun("run-0002")).resolves.toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("forgets the token when the run fails too", async () => {
      fetchMock.mockResolvedValueOnce(json({ detail: "boom" }, 400));
      await executeWorkflow(workflow, undefined, false, undefined, "run-0003").catch(() => {});

      await expect(cancelRun("run-0003")).resolves.toBe(false);
    });

    it("sends no run id when none is given", async () => {
      fetchMock.mockResolvedValueOnce(json({ tool_id: "t", outputs: {} }));
      await executeWorkflow(workflow);
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string)).not.toHaveProperty("run_id");
    });

    it("treats 404 as nothing to stop and other errors as a failure", async () => {
      fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}));
      void executeWorkflow(workflow, undefined, false, undefined, "run-0004");
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

      fetchMock.mockResolvedValueOnce(json({ detail: "No such run" }, 404));
      await expect(cancelRun("run-0004")).resolves.toBe(false);

      fetchMock.mockResolvedValueOnce(json({ detail: "down" }, 502));
      const error = await cancelRun("run-0004").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BackendError);
      expect(error).toMatchObject({ statusCode: 502 });
    });
  });

  describe("on the desktop or a direct Server", () => {
    it("sends the run id and stops the run", async () => {
      fetchMock.mockResolvedValueOnce(json({ tool_id: "t", outputs: {} }));
      await executeWorkflow(workflow, undefined, false, undefined, "run-0005");
      const [, executeInit] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(executeInit.body as string)).toMatchObject({ run_id: "run-0005" });

      fetchMock.mockResolvedValueOnce(json({ cancelled: true }));
      await expect(cancelRun("run-0005")).resolves.toBe(true);
      const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(url).toMatch(/\/workflow\/execute\/cancel$/);
      expect(JSON.parse(init.body as string)).toEqual({ run_id: "run-0005" });
    });

    it("treats 404 as nothing to stop", async () => {
      fetchMock.mockResolvedValueOnce(json({ detail: "No such run" }, 404));
      await expect(cancelRun("run-0006")).resolves.toBe(false);
    });

    it("reports other errors", async () => {
      fetchMock.mockResolvedValueOnce(json({ detail: "Server unavailable" }, 503));
      const error = await cancelRun("run-0007").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BackendError);
    });
  });

  it("tells a stop from a failure", () => {
    expect(isRunStopped(new BackendError("Run stopped", 409, RUN_STOPPED_ERROR_TYPE))).toBe(true);
    expect(isRunStopped(new BackendError("x", 409, "other"))).toBe(false);
    expect(isRunStopped(new Error("Run stopped"))).toBe(false);
  });
});
