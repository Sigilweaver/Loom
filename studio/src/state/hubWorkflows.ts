/**
 * hubWorkflows - open workflows stored on the Hub and save them back.
 *
 * A tab opened from the Hub (or saved to it) remembers the Hub workflow and
 * the revision it holds (Tab.hubOrigin). Save then writes the next revision.
 * The Hub accepts any new revision from the workflow's owner, so Studio first
 * compares the Hub's current checksum with the one the tab started from and
 * asks before saving over a revision someone saved in the meantime.
 */

import { create } from "zustand";
import { WorkflowSerializer } from "@domain/workflow/services/WorkflowSerializer";
import { createLogger } from "@utils/logger";
import { buildSafeFileName } from "@utils/fileNames";
import {
  HubError,
  clearHubClient,
  getHubClient,
  hasHubClient,
  initHubClient,
  type HubClient,
  type HubWorkflowRevision,
  type HubWorkflowSummary,
} from "../api/hub";
import { useSettingsStore } from "./settingsStore";
import { useTabStore, type HubOrigin } from "./tabStore";
import { useUIStore } from "./uiStore";
import { useWorkflowStore } from "./workflowStore";
import { confirmAction } from "./confirmStore";

const logger = createLogger("HubWorkflows");

// =============================================================================
// Dialog state
// =============================================================================

export type HubWorkflowDialog = "open" | "saveAs" | null;

interface HubWorkflowUIState {
  /** Which Hub workflow dialog is showing */
  dialog: HubWorkflowDialog;
  /** Whether the Hub sign-in dialog is showing */
  loginOpen: boolean;
  /** What to do once the user has signed in */
  afterLogin: (() => void) | null;
  /** A save to the Hub is under way */
  saving: boolean;
  setDialog: (dialog: HubWorkflowDialog) => void;
  requestLogin: (afterLogin: () => void) => void;
  /** Close the sign-in dialog; on success, carry on with what asked for it. */
  finishLogin: (signedIn: boolean) => void;
}

export const useHubWorkflowUI = create<HubWorkflowUIState>((set, get) => ({
  dialog: null,
  loginOpen: false,
  afterLogin: null,
  saving: false,
  setDialog: (dialog) => set({ dialog }),
  requestLogin: (afterLogin) => set({ loginOpen: true, afterLogin }),
  finishLogin: (signedIn) => {
    const next = get().afterLogin;
    set({ loginOpen: false, afterLogin: null });
    if (signedIn && next) next();
  },
}));

// =============================================================================
// Hub calls (no store access, so they can be tested with a stub client)
// =============================================================================

/** Two Hub addresses name the same Hub (ignoring trailing slashes). */
export function sameHubUrl(a: string, b: string): boolean {
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

/** The file name a workflow is uploaded under. */
export function hubFileName(workflowName: string): string {
  return `${buildSafeFileName(workflowName)}.swwf`;
}

function originFrom(
  summary: HubWorkflowSummary,
  hubUrl: string,
  revision: HubWorkflowRevision | null
): HubOrigin {
  return {
    workflowId: summary.id,
    hubUrl,
    name: summary.name,
    owner: summary.uploaded_by,
    revisionId: revision?.id ?? null,
    revisionNumber: revision?.revision_number ?? null,
    checksum: revision?.checksum ?? summary.checksum,
  };
}

/** The newest revision, if it is the one whose file has this checksum. */
async function latestRevisionWith(
  client: HubClient,
  workflowId: string,
  checksum: string
): Promise<HubWorkflowRevision | null> {
  try {
    const [latest] = await client.listWorkflowRevisions(workflowId);
    return latest && latest.checksum === checksum ? latest : null;
  } catch (error) {
    logger.warn("Could not read the workflow's revisions", error);
    return null;
  }
}

/**
 * Download a Hub workflow's newest revision: the file exactly as saved, and
 * the origin a tab keeps for saving back.
 */
export async function fetchHubWorkflow(
  client: HubClient,
  summary: HubWorkflowSummary,
  hubUrl: string
): Promise<{ content: string; origin: HubOrigin }> {
  const [latest] = await client.listWorkflowRevisions(summary.id);
  if (latest) {
    const content = await client.downloadWorkflowRevision(summary.id, latest.id);
    return { content, origin: originFrom(summary, hubUrl, latest) };
  }
  // A workflow stored before the Hub kept revisions.
  const current = await client.getWorkflow(summary.id);
  const content = await client.downloadWorkflow(summary.id);
  return { content, origin: originFrom(current, hubUrl, null) };
}

export type HubSaveOutcome =
  | { status: "saved"; origin: HubOrigin }
  /** The Hub has a newer revision than the tab started from; nothing was saved. */
  | { status: "conflict"; current: HubWorkflowSummary; latest: HubWorkflowRevision | null };

/**
 * Save a workflow file as the next revision of the Hub workflow it came
 * from. Unless `overwrite`, stops with a conflict when someone saved a newer
 * revision since.
 */
export async function saveHubRevision(
  client: HubClient,
  origin: HubOrigin,
  content: string,
  options: { fileName: string; message?: string | undefined; overwrite?: boolean | undefined }
): Promise<HubSaveOutcome> {
  if (!options.overwrite) {
    const current = await client.getWorkflow(origin.workflowId);
    if (current.checksum !== origin.checksum) {
      let latest: HubWorkflowRevision | null = null;
      try {
        latest = (await client.listWorkflowRevisions(origin.workflowId))[0] ?? null;
      } catch (error) {
        logger.warn("Could not read the workflow's revisions", error);
      }
      return { status: "conflict", current, latest };
    }
  }
  const updated = await client.updateWorkflow(origin.workflowId, content, {
    fileName: options.fileName,
    message: options.message,
  });
  const revision = await latestRevisionWith(client, updated.id, updated.checksum);
  return { status: "saved", origin: originFrom(updated, origin.hubUrl, revision) };
}

/** Upload a workflow file as a new Hub workflow. */
export async function uploadHubWorkflow(
  client: HubClient,
  content: string,
  options: { fileName: string; folderPath?: string | undefined; message?: string | undefined },
  hubUrl: string
): Promise<HubOrigin> {
  const { id } = await client.uploadWorkflow(content, options);
  const summary = await client.getWorkflow(id);
  const revision = await latestRevisionWith(client, id, summary.checksum);
  return originFrom(summary, hubUrl, revision);
}

// =============================================================================
// Actions (read and change the app's stores)
// =============================================================================

function notify(message: string, type: "error" | "warning" | "success" | "info", duration?: number) {
  useUIStore.getState().showNotification(message, type, duration);
}

/** The Hub client for the current sign-in, or null when signed out. */
function signedInClient(): HubClient | null {
  if (hasHubClient()) return getHubClient();
  const { hub } = useSettingsStore.getState();
  if (hub.url && hub.sessionToken) {
    return initHubClient({ url: hub.url, sessionToken: hub.sessionToken });
  }
  return null;
}

/**
 * The Hub client, or null after asking the user to set up the Hub or sign
 * in. `retry` runs once they have signed in.
 */
function requireHub(retry: () => void): HubClient | null {
  const { hub } = useSettingsStore.getState();
  if (!hub.url) {
    notify("Set up the Hub first: choose Hub under Execution in Settings and enter its address.", "warning");
    if (typeof window !== "undefined") window.dispatchEvent(new Event("open-settings"));
    return null;
  }
  const client = signedInClient();
  if (!client) {
    useHubWorkflowUI.getState().requestLogin(retry);
    return null;
  }
  return client;
}

/** Report a failed Hub call; an expired sign-in asks the user to sign in again. */
async function reportHubError(error: unknown, what: string, retry: () => void): Promise<void> {
  if (error instanceof HubError && error.statusCode === 401) {
    clearHubClient();
    await useSettingsStore.getState().updateHubSessionToken(null);
    notify("Your Hub sign-in has expired. Sign in again to continue.", "warning");
    useHubWorkflowUI.getState().requestLogin(retry);
    return;
  }
  logger.error(`Could not ${what}`, error);
  const message = error instanceof Error ? error.message : String(error);
  notify(`Could not ${what}: ${message}`, "error");
}

/** Show the Open from Hub dialog (after signing in if needed). */
export function showOpenFromHub(): void {
  if (!requireHub(showOpenFromHub)) return;
  useHubWorkflowUI.getState().setDialog("open");
}

/** Show the Save to Hub as dialog (after signing in if needed). */
export function showSaveToHubAs(): void {
  if (!requireHub(showSaveToHubAs)) return;
  useHubWorkflowUI.getState().setDialog("saveAs");
}

/** List the workflows the signed-in user can open. */
export async function listHubWorkflows(): Promise<HubWorkflowSummary[]> {
  const client = signedInClient();
  if (!client) throw new HubError("Not signed in to the Hub", 401);
  return client.listWorkflows();
}

/**
 * Open a Hub workflow in a new tab, or switch to the tab that already holds
 * it. A blank, unchanged tab (like the one Studio starts with) is replaced.
 * Returns whether it opened.
 */
export async function openHubWorkflow(summary: HubWorkflowSummary): Promise<boolean> {
  const retry = () => void openHubWorkflow(summary);
  const client = requireHub(retry);
  if (!client) return false;
  const hubUrl = useSettingsStore.getState().hub.url;

  const tabs = useTabStore.getState();
  const existing = tabs.tabs.find(
    (t) => t.hubOrigin && t.hubOrigin.workflowId === summary.id && sameHubUrl(t.hubOrigin.hubUrl, hubUrl)
  );
  if (existing) {
    tabs.switchTab(existing.id);
    notify(`"${summary.name}" is already open.`, "info");
    return true;
  }

  let fetched: { content: string; origin: HubOrigin };
  try {
    fetched = await fetchHubWorkflow(client, summary, hubUrl);
  } catch (error) {
    await reportHubError(error, `open "${summary.name}" from the Hub`, retry);
    return false;
  }

  let parsed: ReturnType<typeof WorkflowSerializer.fromJSON>;
  try {
    parsed = WorkflowSerializer.fromJSON(fetched.content);
  } catch (error) {
    logger.error("Hub workflow could not be read", error);
    notify(`"${summary.name}" on the Hub is not a workflow Studio can read.`, "error");
    return false;
  }

  const store = useTabStore.getState();
  const blankTabId =
    store.activeTabId && store.isBlankTab(store.activeTabId) ? store.activeTabId : null;
  const tabId = store.createTab(parsed.meta.name, {
    tools: parsed.tools,
    wires: parsed.wires,
    workflowMeta: parsed.meta,
  });
  useTabStore.getState().setTabHubOrigin(tabId, fetched.origin);
  useTabStore.getState().markTabClean(tabId);
  if (blankTabId) useTabStore.getState().closeTab(blankTabId, { force: true });

  useWorkflowStore.getState().setSelectedTool(null);
  const revision = fetched.origin.revisionNumber;
  notify(
    `Opened "${parsed.meta.name}" from the Hub${revision ? ` (revision ${revision})` : ""}.`,
    "success"
  );
  return true;
}

/** The active tab's workflow, as Save writes it. */
function activeWorkflowFile(): { json: string; name: string } {
  const { tools, wires, workflowMeta } = useWorkflowStore.getState();
  return { json: WorkflowSerializer.toJSON(tools, wires, workflowMeta), name: workflowMeta.name };
}

function describeRevision(latest: HubWorkflowRevision | null, current: HubWorkflowSummary): string {
  const when = new Date(latest?.created_at ?? current.updated_at).toLocaleString();
  if (latest) {
    return `Revision ${latest.revision_number} was saved by ${latest.author} on ${when}`;
  }
  return `It was changed on ${when}`;
}

/**
 * Save the active tab to the Hub workflow it came from, as a new revision.
 * A tab with no Hub workflow goes to Save to Hub as. Returns whether it saved.
 */
export async function saveActiveTabToHub(options: { overwrite?: boolean | undefined } = {}): Promise<boolean> {
  const { activeTabId } = useTabStore.getState();
  if (!activeTabId) return false;
  const origin = useTabStore.getState().getTabById(activeTabId)?.hubOrigin;
  if (!origin) {
    showSaveToHubAs();
    return false;
  }

  const retry = () => void saveActiveTabToHub(options);
  const client = requireHub(retry);
  if (!client) return false;

  const hubUrl = useSettingsStore.getState().hub.url;
  if (!sameHubUrl(origin.hubUrl, hubUrl)) {
    notify(
      `"${origin.name}" came from another Hub (${origin.hubUrl}). Switch to it in Settings, or use Save to Hub as to save a copy here.`,
      "warning",
      8000
    );
    return false;
  }

  const ui = useHubWorkflowUI.getState();
  if (ui.saving) return false;
  useHubWorkflowUI.setState({ saving: true });
  try {
    const { json, name } = activeWorkflowFile();
    const outcome = await saveHubRevision(client, origin, json, {
      fileName: hubFileName(name),
      message: "Saved from Studio",
      overwrite: options.overwrite,
    });

    if (outcome.status === "conflict") {
      useHubWorkflowUI.setState({ saving: false });
      const opened = origin.revisionNumber ? ` after you opened revision ${origin.revisionNumber}` : "";
      const confirmed = await confirmAction({
        title: "A newer revision is on the Hub",
        message: `${describeRevision(outcome.latest, outcome.current)}${opened}. Saving now makes your version the latest; the other stays in the workflow's history.`,
        confirmLabel: "Save over it",
      });
      if (confirmed) return saveActiveTabToHub({ overwrite: true });
      notify("Not saved. Use Save to Hub as to keep your version as a separate workflow.", "info", 6000);
      return false;
    }

    // The tab may have changed while saving; record the save on the tab it was for.
    useTabStore.getState().setTabHubOrigin(activeTabId, outcome.origin);
    useTabStore.getState().markTabClean(activeTabId);
    const revision = outcome.origin.revisionNumber;
    notify(`Saved to the Hub${revision ? ` as revision ${revision}` : ""}.`, "success");
    return true;
  } catch (error) {
    if (error instanceof HubError && error.statusCode === 403) {
      const ownedElsewhere = /other users/i.test(error.message);
      notify(
        ownedElsewhere
          ? `"${origin.name}" belongs to ${origin.owner}, so only they can save new revisions. Use Save to Hub as to save your own copy.`
          : `Could not save to the Hub: ${error.message}`,
        "error",
        8000
      );
      return false;
    }
    if (error instanceof HubError && error.statusCode === 404) {
      notify(
        `"${origin.name}" is no longer on the Hub. Use Save to Hub as to upload it again.`,
        "error",
        8000
      );
      return false;
    }
    await reportHubError(error, "save to the Hub", retry);
    return false;
  } finally {
    useHubWorkflowUI.setState({ saving: false });
  }
}

/**
 * Upload the active tab as a new Hub workflow. From then on the tab saves to
 * that workflow (and no longer to a file). Returns whether it saved.
 */
export async function saveActiveTabToHubAs(details: {
  name: string;
  folderPath?: string;
  message?: string;
}): Promise<boolean> {
  const { activeTabId } = useTabStore.getState();
  if (!activeTabId) return false;
  const retry = () => void saveActiveTabToHubAs(details);
  const client = requireHub(retry);
  if (!client) return false;
  const hubUrl = useSettingsStore.getState().hub.url;

  const name = details.name.trim();
  if (name && name !== useWorkflowStore.getState().workflowMeta.name) {
    // The Hub names a workflow after the name inside its file.
    useWorkflowStore.getState().updateWorkflowMeta({ name });
  }

  useHubWorkflowUI.setState({ saving: true });
  try {
    const { json, name: savedName } = activeWorkflowFile();
    const origin = await uploadHubWorkflow(
      client,
      json,
      {
        fileName: hubFileName(savedName),
        folderPath: details.folderPath?.trim() || "/",
        message: details.message?.trim() || undefined,
      },
      hubUrl
    );
    useTabStore.getState().setTabHubOrigin(activeTabId, origin);
    useTabStore.setState((state) => ({
      tabs: state.tabs.map((t) => (t.id === activeTabId ? { ...t, name: savedName } : t)),
    }));
    useTabStore.getState().markTabClean(activeTabId);
    notify(`Saved "${savedName}" to the Hub.`, "success");
    return true;
  } catch (error) {
    await reportHubError(error, "save to the Hub", retry);
    return false;
  } finally {
    useHubWorkflowUI.setState({ saving: false });
  }
}
