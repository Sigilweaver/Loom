import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Tool } from "@domain/workflow/entities/workflow";
import { WorkflowSerializer } from "@domain/workflow/services/WorkflowSerializer";
import { clearHubClient, hasHubClient, type HubClient, type HubWorkflowSummary } from "../../api/hub";
import { useWorkflowFiles } from "../../hooks/useWorkflowFiles";
import { useConfirmStore } from "../confirmStore";
import {
  fetchHubWorkflow,
  openHubWorkflow,
  saveActiveTabToHub,
  saveActiveTabToHubAs,
  saveHubRevision,
  showOpenFromHub,
  useHubWorkflowUI,
} from "../hubWorkflows";
import { useSettingsStore } from "../settingsStore";
import { useTabStore, type HubOrigin } from "../tabStore";
import { useUIStore } from "../uiStore";
import { useWorkflowStore } from "../workflowStore";
import { DEFAULT_SETTINGS } from "../../types/settings";

const HUB = "https://hub.example";

const filter = (id: string): Tool => ({
  id,
  type: "Filter",
  x: 10,
  y: 20,
  config: { expression: "amount > 10" },
  sockets: [
    { id: "input", direction: "input" },
    { id: "output-true", direction: "output" },
  ],
});

function workflowFile(name: string, tools: Tool[] = [filter("f1")]): string {
  return WorkflowSerializer.toJSON(tools, [], {
    name,
    description: "",
    author: "ada",
    workflowId: "wf-1",
    created: "2026-12-01T00:00:00.000Z",
  });
}

const summary = (overrides: Partial<HubWorkflowSummary> = {}): HubWorkflowSummary => ({
  id: "w1",
  name: "Sales",
  description: "",
  author: "ada",
  workflow_id: "wf-1",
  folder_path: "/",
  tags: [],
  checksum: "c2",
  uploaded_by: "ada",
  created_at: "2026-12-01T00:00:00+00:00",
  updated_at: "2026-12-02T00:00:00+00:00",
  ...overrides,
});

const revision = (n: number, checksum: string) => ({
  id: `r${n}`,
  workflow_id: "w1",
  revision_number: n,
  parent_revision_id: n > 1 ? `r${n - 1}` : null,
  author: n === 3 ? "grace" : "ada",
  checksum,
  size_bytes: 10,
  message: "",
  created_at: "2026-12-03T10:00:00+00:00",
});

// =============================================================================
// Hub calls, with a stub client
// =============================================================================

function stubClient(overrides: Partial<Record<keyof HubClient, unknown>>): HubClient {
  return overrides as unknown as HubClient;
}

const origin: HubOrigin = {
  workflowId: "w1",
  hubUrl: HUB,
  name: "Sales",
  owner: "ada",
  revisionId: "r2",
  revisionNumber: 2,
  checksum: "c2",
};

describe("Hub workflow calls", () => {
  it("opens the newest revision exactly as saved", async () => {
    const download = vi.fn().mockResolvedValue("file-r2");
    const client = stubClient({
      listWorkflowRevisions: vi.fn().mockResolvedValue([revision(2, "c2"), revision(1, "c1")]),
      downloadWorkflowRevision: download,
    });

    const result = await fetchHubWorkflow(client, summary(), HUB);

    expect(download).toHaveBeenCalledWith("w1", "r2");
    expect(result).toEqual({ content: "file-r2", origin });
  });

  it("opens a workflow stored before the Hub kept revisions", async () => {
    const client = stubClient({
      listWorkflowRevisions: vi.fn().mockResolvedValue([]),
      getWorkflow: vi.fn().mockResolvedValue(summary({ checksum: "c0" })),
      downloadWorkflow: vi.fn().mockResolvedValue("file"),
    });

    const result = await fetchHubWorkflow(client, summary(), HUB);

    expect(result.origin).toMatchObject({ revisionId: null, revisionNumber: null, checksum: "c0" });
  });

  it("saves the next revision when nobody saved since", async () => {
    const update = vi.fn().mockResolvedValue(summary({ checksum: "c3" }));
    const client = stubClient({
      getWorkflow: vi.fn().mockResolvedValue(summary({ checksum: "c2" })),
      updateWorkflow: update,
      listWorkflowRevisions: vi.fn().mockResolvedValue([revision(3, "c3"), revision(2, "c2")]),
    });

    const outcome = await saveHubRevision(client, origin, "{}", { fileName: "Sales.swwf", message: "m" });

    expect(update).toHaveBeenCalledWith("w1", "{}", { fileName: "Sales.swwf", message: "m" });
    expect(outcome).toEqual({
      status: "saved",
      origin: { ...origin, revisionId: "r3", revisionNumber: 3, checksum: "c3" },
    });
  });

  it("stops with a conflict when the Hub has a newer revision", async () => {
    const update = vi.fn();
    const client = stubClient({
      getWorkflow: vi.fn().mockResolvedValue(summary({ checksum: "c3" })),
      updateWorkflow: update,
      listWorkflowRevisions: vi.fn().mockResolvedValue([revision(3, "c3"), revision(2, "c2")]),
    });

    const outcome = await saveHubRevision(client, origin, "{}", { fileName: "Sales.swwf" });

    expect(update).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ status: "conflict", latest: { revision_number: 3, author: "grace" } });
  });

  it("saves over a newer revision when told to", async () => {
    const getWorkflow = vi.fn();
    const client = stubClient({
      getWorkflow,
      updateWorkflow: vi.fn().mockResolvedValue(summary({ checksum: "c4" })),
      listWorkflowRevisions: vi.fn().mockResolvedValue([revision(4, "c4")]),
    });

    const outcome = await saveHubRevision(client, origin, "{}", { fileName: "a.swwf", overwrite: true });

    expect(getWorkflow).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ status: "saved", origin: { revisionNumber: 4 } });
  });
});

// =============================================================================
// Open and save through the app, against a fake Hub
// =============================================================================

interface FakeHub {
  checksum: string;
  revisions: ReturnType<typeof revision>[];
  files: Record<string, string>;
  putStatus: number;
  requests: { method: string; path: string; body?: BodyInit | null }[];
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installFakeHub(hub: FakeHub, fetchMock: ReturnType<typeof vi.fn>) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = url.replace(HUB, "");
    hub.requests.push({ method, path, body: init.body ?? null });
    if (method === "GET" && path === "/api/v1/workflows") {
      return jsonResponse({ workflows: [summary({ checksum: hub.checksum })], total: 1 });
    }
    if (method === "GET" && path === "/api/v1/workflows/w1") {
      return jsonResponse(summary({ checksum: hub.checksum }));
    }
    if (method === "GET" && path === "/api/v1/workflows/w1/revisions") {
      return jsonResponse({ revisions: hub.revisions, total: hub.revisions.length });
    }
    const download = path.match(/^\/api\/v1\/workflows\/w1\/revisions\/(r\d+)\/download$/);
    if (method === "GET" && download) {
      return new Response(hub.files[download[1]!] ?? "", { status: 200 });
    }
    if (method === "PUT" && path === "/api/v1/workflows/w1") {
      if (hub.putStatus !== 200) {
        const detail =
          hub.putStatus === 403 ? "Cannot update workflows uploaded by other users" : "Invalid or expired session";
        return jsonResponse({ detail }, hub.putStatus);
      }
      const n = hub.revisions.length + 1;
      hub.checksum = `c${n}`;
      hub.revisions = [revision(n, hub.checksum), ...hub.revisions];
      return jsonResponse(summary({ checksum: hub.checksum }));
    }
    if (method === "POST" && path === "/api/v1/workflows") {
      hub.checksum = "c1";
      hub.revisions = [revision(1, "c1")];
      return jsonResponse({ id: "w1", name: "Copy", message: "ok" }, 201);
    }
    return jsonResponse({ detail: "Not found" }, 404);
  });
}

describe("Hub workflows in Studio", () => {
  const fetchMock = vi.fn();
  let hub: FakeHub;

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    hub = {
      checksum: "c2",
      revisions: [revision(2, "c2"), revision(1, "c1")],
      files: { r2: workflowFile("Sales"), r1: workflowFile("Sales (old)") },
      putStatus: 200,
      requests: [],
    };
    installFakeHub(hub, fetchMock);

    clearHubClient();
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      executionMode: "hub",
      hub: { url: HUB, rememberLogin: false, sessionToken: "s1" },
      hubTokenInSettings: false,
    });
    useTabStore.setState({ tabs: [], activeTabId: null, tabData: {} });
    useWorkflowStore.setState({ tools: [], wires: [], selectedTool: null });
    useHubWorkflowUI.setState({ dialog: null, loginOpen: false, afterLogin: null, saving: false });
    useConfirmStore.setState({ pending: null });
    useUIStore.setState({ notification: { message: "", type: "info", isVisible: false, duration: 4000 } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    clearHubClient();
  });

  const notification = () => useUIStore.getState().notification.message;
  const activeTab = () => {
    const { tabs, activeTabId } = useTabStore.getState();
    return tabs.find((t) => t.id === activeTabId);
  };
  const puts = () => hub.requests.filter((r) => r.method === "PUT");

  async function openSales(): Promise<void> {
    await openHubWorkflow(summary());
  }

  it("opens a Hub workflow in place of the blank start tab", async () => {
    useTabStore.getState().createTab("Untitled Workflow");

    await expect(openHubWorkflow(summary())).resolves.toBe(true);

    const { tabs } = useTabStore.getState();
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ name: "Sales", isDirty: false, hubOrigin: origin });
    expect(useWorkflowStore.getState().tools.map((t) => t.id)).toEqual(["f1"]);
    expect(notification()).toContain("revision 2");
  });

  it("keeps a tab that has work in it", async () => {
    const id = useTabStore.getState().createTab("Draft", {
      tools: [filter("x")],
      wires: [],
      workflowMeta: { name: "Draft", description: "", author: "a", workflowId: "d", created: "" },
    });

    await openSales();

    expect(useTabStore.getState().tabs.map((t) => t.id)).toContain(id);
    expect(useTabStore.getState().tabs).toHaveLength(2);
  });

  it("switches to the tab that already holds the workflow", async () => {
    await openSales();
    useTabStore.getState().createTab("Other");
    const downloads = () => hub.requests.filter((r) => r.path.endsWith("/download")).length;
    expect(downloads()).toBe(1);

    await openSales();

    expect(useTabStore.getState().tabs).toHaveLength(2);
    expect(activeTab()?.name).toBe("Sales");
    expect(downloads()).toBe(1);
  });

  it("saves the next revision and records it on the tab", async () => {
    await openSales();
    useTabStore.getState().markTabDirty(useTabStore.getState().activeTabId!);

    await expect(saveActiveTabToHub()).resolves.toBe(true);

    expect(puts()).toHaveLength(1);
    const form = puts()[0]!.body as FormData;
    expect((form.get("file") as File).name).toBe("Sales.swwf");
    expect(activeTab()).toMatchObject({ isDirty: false, hubOrigin: { revisionNumber: 3, checksum: "c3" } });
    expect(notification()).toBe("Saved to the Hub as revision 3.");
  });

  it("Save (Ctrl+S) on a Hub tab saves to the Hub, not to a file", async () => {
    await openSales();
    const { result } = renderHook(() => useWorkflowFiles());

    await act(async () => {
      await result.current.handleSaveWorkflow();
    });

    expect(puts()).toHaveLength(1);
  });

  describe("when someone saved a newer revision", () => {
    beforeEach(async () => {
      await openSales();
      hub.checksum = "c3";
      hub.revisions = [revision(3, "c3"), ...hub.revisions];
    });

    it("asks first, and saves nothing on Cancel", async () => {
      const saving = saveActiveTabToHub();
      await vi.waitFor(() => expect(useConfirmStore.getState().pending).not.toBeNull());

      const pending = useConfirmStore.getState().pending!;
      expect(pending.title).toBe("A newer revision is on the Hub");
      expect(pending.message).toContain("Revision 3 was saved by grace");
      expect(pending.message).toContain("after you opened revision 2");

      useConfirmStore.getState().answer(false);
      await expect(saving).resolves.toBe(false);
      expect(puts()).toHaveLength(0);
      expect(activeTab()?.hubOrigin?.revisionNumber).toBe(2);
      expect(notification()).toContain("Save to Hub as");
    });

    it("saves over it when confirmed", async () => {
      const saving = saveActiveTabToHub();
      await vi.waitFor(() => expect(useConfirmStore.getState().pending).not.toBeNull());

      useConfirmStore.getState().answer(true);

      await expect(saving).resolves.toBe(true);
      expect(puts()).toHaveLength(1);
      expect(activeTab()?.hubOrigin?.revisionNumber).toBe(4);
    });
  });

  it("explains that only the owner can save a workflow they don't own", async () => {
    await openSales();
    hub.putStatus = 403;

    await expect(saveActiveTabToHub()).resolves.toBe(false);

    expect(notification()).toContain("belongs to ada");
    expect(notification()).toContain("Save to Hub as");
  });

  it("asks to sign in again when the sign-in has expired, then retries", async () => {
    await openSales();
    hub.putStatus = 401;

    await expect(saveActiveTabToHub()).resolves.toBe(false);

    expect(useSettingsStore.getState().hub.sessionToken).toBeNull();
    expect(hasHubClient()).toBe(false);
    expect(useHubWorkflowUI.getState().loginOpen).toBe(true);
    expect(useHubWorkflowUI.getState().afterLogin).toBeTypeOf("function");
  });

  it("asks to sign in before opening when signed out", () => {
    useSettingsStore.setState({ hub: { url: HUB, rememberLogin: false, sessionToken: null } });

    showOpenFromHub();

    expect(useHubWorkflowUI.getState()).toMatchObject({ loginOpen: true, dialog: null });
    // Signing in carries on to the dialog.
    useSettingsStore.setState({ hub: { url: HUB, rememberLogin: false, sessionToken: "s2" } });
    useHubWorkflowUI.getState().finishLogin(true);
    expect(useHubWorkflowUI.getState().dialog).toBe("open");
  });

  it("Save to Hub as uploads a new workflow and the tab saves there from then on", async () => {
    const tabId = useTabStore.getState().createTab("Local", {
      tools: [filter("f1")],
      wires: [],
      workflowMeta: { name: "Local", description: "", author: "a", workflowId: "d", created: "" },
    });
    useTabStore.getState().setTabFilePath(tabId, "/tmp/Local.swwf");

    await expect(
      saveActiveTabToHubAs({ name: "Copy", folderPath: "/finance", message: "first" })
    ).resolves.toBe(true);

    const post = hub.requests.find((r) => r.method === "POST")!;
    const form = post.body as FormData;
    expect((form.get("file") as File).name).toBe("Copy.swwf");
    expect(JSON.parse(await (form.get("file") as File).text()).meta.name).toBe("Copy");
    expect(form.get("folder_path")).toBe("/finance");
    expect(form.get("message")).toBe("first");

    const tab = activeTab()!;
    expect(tab.filePath).toBeUndefined();
    expect(tab).toMatchObject({ name: "Copy", isDirty: false, hubOrigin: { workflowId: "w1", revisionNumber: 1 } });
  });
});
