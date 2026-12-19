import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubOpenDialog, HubSaveAsDialog } from "../HubWorkflowDialogs";
import { clearHubClient, hasHubClient, type HubWorkflowSummary } from "../../../api/hub";
import { useHubWorkflowUI } from "@state/hubWorkflows";
import { useSettingsStore } from "@state/settingsStore";
import { useTabStore } from "@state/tabStore";
import { useWorkflowStore } from "@state/workflowStore";
import { DEFAULT_SETTINGS } from "../../../types/settings";

const HUB = "https://hub.example";

const workflow = (id: string, name: string, owner: string, updated: string, folder = "/"): HubWorkflowSummary => ({
  id,
  name,
  description: "",
  author: owner,
  workflow_id: id,
  folder_path: folder,
  tags: [],
  checksum: "c",
  uploaded_by: owner,
  created_at: updated,
  updated_at: updated,
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("Hub workflow dialogs", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    clearHubClient();
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      executionMode: "hub",
      hub: { url: HUB, rememberLogin: false, sessionToken: "s1" },
      hubTokenInSettings: false,
    });
    useTabStore.setState({ tabs: [], activeTabId: null, tabData: {} });
    useHubWorkflowUI.setState({ dialog: null, loginOpen: false, afterLogin: [], saving: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    clearHubClient();
  });

  it("lists the user's Hub workflows, newest first, and filters them", async () => {
    fetchMock.mockResolvedValue(
      json({
        workflows: [
          workflow("w1", "Sales report", "ada", "2026-12-01T00:00:00+00:00"),
          workflow("w2", "Inventory", "grace", "2026-12-10T00:00:00+00:00", "/ops"),
        ],
        total: 2,
      })
    );
    render(<HubOpenDialog open onClose={vi.fn()} />);

    const list = await screen.findByRole("list", { name: "Hub workflows" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Inventory"),
      expect.stringContaining("Sales report"),
    ]);
    expect(rows[0]).toHaveTextContent("grace · /ops");

    fireEvent.change(screen.getByLabelText("Search Hub workflows"), { target: { value: "ada" } });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    expect(within(list).getByRole("button")).toHaveTextContent("Sales report");

    fireEvent.change(screen.getByLabelText("Search Hub workflows"), { target: { value: "nothing" } });
    expect(screen.getByText("No workflows match your search.")).toBeInTheDocument();
  });

  it("says when the Hub could not be read", async () => {
    fetchMock.mockResolvedValue(json({ detail: "Hub is down" }, 500));
    render(<HubOpenDialog open onClose={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not list Hub workflows: Hub is down");
  });

  it("asks to sign in again when the Hub turns the sign-in down, then reopens", async () => {
    fetchMock.mockResolvedValue(json({ detail: "Invalid or expired session" }, 401));
    const onClose = vi.fn();
    render(<HubOpenDialog open onClose={onClose} />);

    await waitFor(() => expect(useHubWorkflowUI.getState().loginOpen).toBe(true));
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(useSettingsStore.getState().hub.sessionToken).toBeNull();
    expect(hasHubClient()).toBe(false);

    // Signing in carries on to the dialog.
    useSettingsStore.setState({ hub: { url: HUB, rememberLogin: false, sessionToken: "s2" } });
    useHubWorkflowUI.getState().finishLogin(true);
    await waitFor(() => expect(useHubWorkflowUI.getState().dialog).toBe("open"));
  });

  it("Save to Hub as starts from the workflow's name", async () => {
    useTabStore.getState().createTab("Quarterly");
    fetchMock.mockResolvedValue(json({ detail: "Not found" }, 404));
    render(<HubSaveAsDialog open onClose={vi.fn()} />);

    expect(screen.getByLabelText("Name")).toHaveValue(useWorkflowStore.getState().workflowMeta.name);
    expect(screen.getByLabelText("Folder")).toHaveValue("/");

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "  " } });
    expect(screen.getByRole("button", { name: "Save to Hub" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Q4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save to Hub" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit)?.method === "POST")).toBe(true)
    );
  });
});
