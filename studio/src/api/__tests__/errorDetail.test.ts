import { describe, expect, it, vi } from "vitest";
import { errorDetailMessage } from "../errorDetail";
import { BackendError, executeWorkflow } from "../backend";

describe("errorDetailMessage", () => {
  it("passes text through", () => {
    expect(errorDetailMessage("Tool not found", "HTTP 404")).toBe("Tool not found");
  });

  it("uses the fallback for empty text, null and other values", () => {
    expect(errorDetailMessage("  ", "HTTP 500")).toBe("HTTP 500");
    expect(errorDetailMessage(null, "HTTP 500")).toBe("HTTP 500");
    expect(errorDetailMessage(42, "HTTP 500")).toBe("HTTP 500");
    expect(errorDetailMessage({}, "HTTP 500")).toBe("HTTP 500");
    expect(errorDetailMessage([{ nope: 1 }], "HTTP 422")).toBe("HTTP 422");
  });

  it("reads the Server's unexpected-error and timeout objects, with the error id", () => {
    expect(
      errorDetailMessage(
        { error: "Execution timeout", error_id: "abc123", message: "Workflow execution exceeded 300s budget" },
        "HTTP 504"
      )
    ).toBe("Execution timeout: Workflow execution exceeded 300s budget (error id abc123)");
    expect(errorDetailMessage({ message: "Disk full" }, "HTTP 500")).toBe("Disk full");
    expect(errorDetailMessage({ error: "Unexpected error" }, "HTTP 500")).toBe("Unexpected error");
  });

  it("lists request validation failures with where they are", () => {
    expect(
      errorDetailMessage(
        [
          { loc: ["body", "workflow", "tools", 0, "id"], msg: "Field required", type: "missing" },
          { loc: ["body", "preview_limit"], msg: "Input should be a valid integer" },
          "plain note",
        ],
        "HTTP 422"
      )
    ).toBe("workflow.tools.0.id: Field required; preview_limit: Input should be a valid integer; plain note");
  });
});

describe("Server errors with an object detail", () => {
  it("reach Studio as a readable message instead of [object Object]", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 504,
      statusText: "Gateway Timeout",
      json: vi.fn().mockResolvedValue({
        detail: { error: "Execution timeout", error_id: "e1", message: "Workflow execution exceeded 300s budget" },
      }),
    } as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);

    const error = await executeWorkflow({ version: "1.0", meta: {}, tools: [], wires: [] } as never).catch(
      (e: unknown) => e
    );
    vi.unstubAllGlobals();

    expect(error).toBeInstanceOf(BackendError);
    expect((error as BackendError).message).toBe(
      "Execution timeout: Workflow execution exceeded 300s budget (error id e1)"
    );
    expect((error as BackendError).statusCode).toBe(504);
  });
});
