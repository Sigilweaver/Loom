import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubClient, HubError, isHubApiToken } from "../hub";

const HUB = "https://hub.example";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const summary = {
  id: "w1",
  name: "Sales",
  description: "",
  author: "ada",
  workflow_id: "f1",
  folder_path: "/",
  tags: [],
  checksum: "c1",
  uploaded_by: "ada",
  created_at: "2026-12-01T00:00:00+00:00",
  updated_at: "2026-12-02T00:00:00+00:00",
};

describe("HubClient workflows", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  function lastCall(): [string, RequestInit] {
    return fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit];
  }

  it("lists workflows with the sign-in token and a search", async () => {
    fetchMock.mockResolvedValue(json({ workflows: [summary], total: 1 }));
    const client = new HubClient({ url: `${HUB}/`, sessionToken: "s1" });

    await expect(client.listWorkflows({ search: "sales q4" })).resolves.toEqual([summary]);

    const [url, init] = lastCall();
    expect(url).toBe(`${HUB}/api/v1/workflows?search=sales+q4`);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer s1");
  });

  it("reads revisions newest first and downloads one as text", async () => {
    const client = new HubClient({ url: HUB, sessionToken: "s1" });
    fetchMock.mockResolvedValueOnce(json({ revisions: [{ id: "r2" }, { id: "r1" }], total: 2 }));
    await expect(client.listWorkflowRevisions("w1")).resolves.toEqual([{ id: "r2" }, { id: "r1" }]);
    expect(lastCall()[0]).toBe(`${HUB}/api/v1/workflows/w1/revisions`);

    fetchMock.mockResolvedValueOnce(new Response('{"version":"1"}', { status: 200 }));
    await expect(client.downloadWorkflowRevision("w1", "r2")).resolves.toBe('{"version":"1"}');
    expect(lastCall()[0]).toBe(`${HUB}/api/v1/workflows/w1/revisions/r2/download`);
  });

  it("uploads a new workflow as a multipart form", async () => {
    fetchMock.mockResolvedValue(json({ id: "w9", name: "Sales", message: "ok" }, 201));
    const client = new HubClient({ url: HUB, sessionToken: "s1" });

    await expect(
      client.uploadWorkflow("{}", { fileName: "Sales.swwf", folderPath: "/finance", message: "First" })
    ).resolves.toMatchObject({ id: "w9" });

    const [url, init] = lastCall();
    expect(url).toBe(`${HUB}/api/v1/workflows`);
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    // The browser sets the multipart boundary itself.
    expect(headers["Content-Type"]).toBeUndefined();
    expect(headers.Authorization).toBe("Bearer s1");
    const form = init.body as FormData;
    expect((form.get("file") as File).name).toBe("Sales.swwf");
    expect(await (form.get("file") as File).text()).toBe("{}");
    expect(form.get("folder_path")).toBe("/finance");
    expect(form.get("message")).toBe("First");
  });

  it("saves a new revision with PUT", async () => {
    fetchMock.mockResolvedValue(json({ ...summary, checksum: "c2" }));
    const client = new HubClient({ url: HUB, sessionToken: "s1" });

    await expect(client.updateWorkflow("w1", "{}", { fileName: "Sales.swwf" })).resolves.toMatchObject({
      checksum: "c2",
    });
    const [url, init] = lastCall();
    expect(url).toBe(`${HUB}/api/v1/workflows/w1`);
    expect(init.method).toBe("PUT");
    expect(init.body).toBeInstanceOf(FormData);
  });

  it("reports the Hub's reason when a save is refused", async () => {
    fetchMock.mockResolvedValue(json({ detail: "Cannot update workflows uploaded by other users" }, 403));
    const client = new HubClient({ url: HUB, sessionToken: "s1" });

    await expect(client.updateWorkflow("w1", "{}", { fileName: "a.swwf" })).rejects.toMatchObject({
      statusCode: 403,
      message: "Cannot update workflows uploaded by other users",
    });
  });
});

describe("HubClient API token sign-in", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("recognises API tokens by their prefix", () => {
    expect(isHubApiToken("lhub_abc")).toBe(true);
    expect(isHubApiToken("session-token")).toBe(false);
    expect(isHubApiToken(null)).toBe(false);
  });

  it("checks the token by asking who it belongs to", async () => {
    fetchMock.mockResolvedValue(json({ id: "u1", username: "ada", role: "user", created_at: "" }));
    const client = new HubClient({ url: HUB, sessionToken: null });

    const result = await client.loginWithToken("  lhub_secret  ");

    expect(result).toEqual({ token: "lhub_secret", user: expect.objectContaining({ username: "ada" }) });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${HUB}/api/v1/auth/me`);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer lhub_secret");
  });

  it("refuses something that is not an API token without asking the Hub", async () => {
    const client = new HubClient({ url: HUB, sessionToken: null });
    await expect(client.loginWithToken("password123")).rejects.toBeInstanceOf(HubError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says so when the Hub does not accept the token, and does not keep it", async () => {
    fetchMock.mockResolvedValue(json({ detail: "Invalid or expired session" }, 401));
    const client = new HubClient({ url: HUB, sessionToken: null });

    await expect(client.loginWithToken("lhub_revoked")).rejects.toThrow(/expired or been revoked/);

    fetchMock.mockResolvedValue(json({ workflows: [], total: 0 }));
    await client.listWorkflows();
    expect((lastHeaders(fetchMock)).Authorization).toBeUndefined();
  });

  it("only forgets an API token on logout, so it is not revoked or refused", async () => {
    const client = new HubClient({ url: HUB, sessionToken: "lhub_secret" });
    await client.logout();
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValue(json({ message: "Logged out" }));
    const session = new HubClient({ url: HUB, sessionToken: "s1" });
    await session.logout();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${HUB}/api/v1/auth/logout`);
  });
});

function lastHeaders(fetchMock: ReturnType<typeof vi.fn>): Record<string, string> {
  const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit];
  return call[1].headers as Record<string, string>;
}
