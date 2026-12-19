/**
 * tabRecovery - keeps a copy of unsaved workflows so they survive a crash or
 * an accidental close.
 *
 * While Studio runs, every tab with unsaved changes is copied to local storage
 * (debounced, and once more when the page is unloaded). On the next start,
 * Studio offers to restore those tabs or discard the copy.
 *
 * Each tab is kept exactly as Save would write it (the same serializer), plus
 * the tab's name and where it saves (file path or Hub workflow), and is reopened the way a saved file is
 * opened, so a copy from an older Studio is checked like any workflow file.
 * Undo history, the canvas position and AI chats are not kept. The copy is in
 * the same browser or app storage that already holds Studio's other
 * preferences.
 */

import { WorkflowSerializer, type WorkflowJSON } from "@domain/workflow/services/WorkflowSerializer";
import { createLogger } from "@utils/logger";
import { useTabStore, type HubOrigin, type WorkflowSnapshot } from "./tabStore";
import { useWorkflowStore } from "./workflowStore";

const logger = createLogger("TabRecovery");

export const RECOVERY_STORAGE_KEY = "loom.recovery.v1";
const RECOVERY_VERSION = 1;

export interface RecoveredTab {
  name: string;
  filePath?: string;
  /** The Hub workflow it saves to, and the revision it started from */
  hubOrigin?: HubOrigin;
  /** The workflow as Save would write it. */
  workflow: WorkflowJSON;
}

export interface RecoverySnapshot {
  version: number;
  savedAt: string;
  tabs: RecoveredTab[];
}

/** The workflows that would be lost if Studio closed now, or null if none. */
export function collectRecovery(now: Date = new Date()): RecoverySnapshot | null {
  const { tabs, tabData, activeTabId } = useTabStore.getState();
  const recovered: RecoveredTab[] = [];

  for (const tab of tabs) {
    if (!tab.isDirty) continue;
    // The active tab's latest state lives in the workflow store; the tab
    // store's copy is only refreshed when switching tabs.
    const workflow: WorkflowSnapshot | undefined =
      tab.id === activeTabId ? currentWorkflow() : tabData[tab.id]?.workflow;
    if (!workflow || workflow.tools.length === 0) continue;
    recovered.push({
      name: tab.name,
      ...(tab.filePath ? { filePath: tab.filePath } : {}),
      ...(tab.hubOrigin ? { hubOrigin: tab.hubOrigin } : {}),
      workflow: JSON.parse(
        WorkflowSerializer.toJSON(workflow.tools, workflow.wires, workflow.workflowMeta)
      ) as WorkflowJSON,
    });
  }

  if (recovered.length === 0) return null;
  return { version: RECOVERY_VERSION, savedAt: now.toISOString(), tabs: recovered };
}

function currentWorkflow(): WorkflowSnapshot {
  const { tools, wires, workflowMeta } = useWorkflowStore.getState();
  return { tools, wires, workflowMeta };
}

/** Write the current recovery copy, or remove it when nothing is unsaved. */
export function writeRecovery(): void {
  const snapshot = collectRecovery();
  try {
    if (snapshot) {
      localStorage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(snapshot));
    } else {
      localStorage.removeItem(RECOVERY_STORAGE_KEY);
    }
  } catch (error) {
    // Most likely the storage quota. The workflows are still open; only the
    // safety copy is missing.
    logger.warn("Could not keep a recovery copy of unsaved workflows", error);
  }
}

export function clearRecovery(): void {
  try {
    localStorage.removeItem(RECOVERY_STORAGE_KEY);
  } catch (error) {
    logger.warn("Could not remove the recovery copy", error);
  }
}

/** The copy left by the last session, or null if there is none or it is unreadable. */
export function readRecovery(): RecoverySnapshot | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(RECOVERY_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecoverySnapshot(parsed)) return parsed;
  } catch {
    // Fall through: an unreadable copy is dropped.
  }
  logger.warn("Dropping an unreadable recovery copy");
  clearRecovery();
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRecoveredTab(value: unknown): value is RecoveredTab {
  if (!isRecord(value) || typeof value.name !== "string") return false;
  if (value.filePath !== undefined && typeof value.filePath !== "string") return false;
  if (value.hubOrigin !== undefined && !isHubOrigin(value.hubOrigin)) return false;
  return isRecord(value.workflow);
}

function isHubOrigin(value: unknown): value is HubOrigin {
  return (
    isRecord(value) &&
    typeof value.workflowId === "string" &&
    typeof value.hubUrl === "string" &&
    typeof value.name === "string" &&
    typeof value.owner === "string" &&
    typeof value.checksum === "string" &&
    (value.revisionId === null || typeof value.revisionId === "string") &&
    (value.revisionNumber === null || typeof value.revisionNumber === "number")
  );
}

function isRecoverySnapshot(value: unknown): value is RecoverySnapshot {
  return (
    isRecord(value) &&
    value.version === RECOVERY_VERSION &&
    typeof value.savedAt === "string" &&
    Array.isArray(value.tabs) &&
    value.tabs.length > 0 &&
    value.tabs.every(isRecoveredTab)
  );
}

/**
 * Reopen the recovered workflows as unsaved tabs. An empty, unchanged tab
 * (the one Studio opens at start) is closed so it does not linger. Returns
 * the names of tabs that could not be read, which are skipped.
 */
export function restoreRecovery(snapshot: RecoverySnapshot): string[] {
  const store = useTabStore.getState();
  const placeholders = store.tabs.filter((tab) => {
    if (tab.isDirty || tab.filePath || tab.hubOrigin) return false;
    const workflow = tab.id === store.activeTabId ? currentWorkflow() : store.tabData[tab.id]?.workflow;
    return !workflow || workflow.tools.length === 0;
  });

  const skipped: string[] = [];
  let restored = 0;
  for (const tab of snapshot.tabs) {
    let workflow: WorkflowSnapshot;
    try {
      const { tools, wires, meta } = WorkflowSerializer.fromJSON(JSON.stringify(tab.workflow));
      workflow = { tools, wires, workflowMeta: meta };
    } catch (error) {
      logger.warn(`Could not restore "${tab.name}"`, error);
      skipped.push(tab.name);
      continue;
    }
    const tabId = useTabStore.getState().createTab(tab.name, workflow);
    restored += 1;
    if (tab.filePath) {
      useTabStore.getState().setTabFilePath(tabId, tab.filePath);
    } else if (tab.hubOrigin) {
      useTabStore.getState().setTabHubOrigin(tabId, tab.hubOrigin);
    }
    // Setting the file path names the tab after the file; keep the name the
    // tab had, and mark it unsaved.
    useTabStore.setState((state) => ({
      tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, name: tab.name } : t)),
    }));
    useTabStore.getState().markTabDirty(tabId);
  }

  if (restored > 0) {
    for (const tab of placeholders) {
      useTabStore.getState().closeTab(tab.id);
    }
  }
  return skipped;
}

/**
 * Keep the recovery copy up to date until the returned function is called.
 * Changes are written after `delayMs` of quiet, and at once when the page is
 * hidden or unloaded.
 */
export function startRecoveryAutosave(delayMs = 1000): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    writeRecovery();
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, delayMs);
  };

  const unsubscribeTabs = useTabStore.subscribe(schedule);
  const unsubscribeWorkflow = useWorkflowStore.subscribe(schedule);
  window.addEventListener("pagehide", flush);
  window.addEventListener("beforeunload", flush);

  // Record the state Studio is in now, so a copy left by an earlier session
  // is replaced (or removed) once the user has decided about it.
  flush();

  return () => {
    unsubscribeTabs();
    unsubscribeWorkflow();
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("beforeunload", flush);
    if (timer) clearTimeout(timer);
  };
}
