/**
 * tabStore - Multi-tab workflow management
 *
 * Manages multiple workflow tabs with isolated state for each tab.
 * Orchestrates workflow and history state synchronization when switching tabs.
 *
 * Architecture:
 * - Single tab store manages all tabs
 * - Each tab has isolated workflow and history snapshots
 * - workflowStore and historyStore represent the ACTIVE tab
 * - Tab switching saves current state and loads new tab state
 *
 * Key Features:
 * - Create/close/switch tabs
 * - Track dirty state (unsaved changes)
 * - File path or Hub workflow association (where Save writes)
 * - Confirmation dialogs for unsaved changes
 */

import {
  Tool,
  Wire,
  WorkflowMeta,
} from "@domain/workflow/entities/workflow";
import { create } from "zustand";
import { devtools } from "zustand/middleware";
import { createLogger } from "@utils/logger";
import { useWorkflowStore } from "./workflowStore";
import { useHistoryStore, type WorkflowSnapshot as HistoryWorkflowSnapshot } from "./historyStore";
import { useSettingsStore } from "./settingsStore";
import { useUIStore } from "./uiStore";
import { useAIStore, type TabAISession } from "./aiStore";
import { v4 as uuidv4 } from "uuid";
import { clearWorkflowCache } from "../api/cache";
import { useExecutionStore } from "./executionStore";
import { useRuntimeLogStore } from "./runtimeLogStore";
import { confirmAction } from "./confirmStore";

export interface CloseOptions {
  /** Close without asking, even when there are unsaved changes. */
  force?: boolean;
}

function unsavedMessage(count: number): string {
  return count === 1
    ? "One tab has unsaved changes. They will be lost."
    : `${count} tabs have unsaved changes. They will be lost.`;
}

/**
 * The Hub workflow a tab was opened from or last saved to, and the revision
 * it holds. Save writes the next revision of it.
 */
export interface HubOrigin {
  /** The Hub's id for the workflow */
  workflowId: string;
  /** Address of the Hub it lives on */
  hubUrl: string;
  /** Name on the Hub when opened or saved */
  name: string;
  /** Username of the workflow's owner */
  owner: string;
  /** The revision the tab holds, when the Hub keeps revisions for it */
  revisionId: string | null;
  revisionNumber: number | null;
  /** Checksum of that revision's file: a different one on the Hub means a newer save */
  checksum: string;
}

/**
 * Tab metadata
 */
export interface Tab {
  id: string;
  name: string;
  /** Path to saved .swwf file. A tab saves to a file or to the Hub, not both. */
  filePath?: string;
  /** Hub workflow this tab saves to (see HubOrigin) */
  hubOrigin?: HubOrigin;
  isDirty: boolean; // Has unsaved changes
  createdAt: string;
  lastModified: string;
}

/**
 * Workflow snapshot for a tab
 */
export interface WorkflowSnapshot {
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

/**
 * History snapshot for a tab
 */
export interface HistorySnapshot {
  past: HistoryWorkflowSnapshot[];
  future: HistoryWorkflowSnapshot[];
}

/**
 * Viewport state for canvas position/zoom
 */
export interface ViewportState {
  x: number;
  y: number;
  zoom: number;
}

/**
 * Complete tab data (workflow + history + viewport + AI session)
 */
export interface TabData {
  workflow: WorkflowSnapshot;
  history: HistorySnapshot;
  viewport?: ViewportState;
  /** Per-tab AI chat session (messages, usage, state) */
  aiSession?: TabAISession;
}

/**
 * Tab store state
 */
interface TabState {
  // Tab list and active tab
  tabs: Tab[];
  activeTabId: string | null;

  // Tab data storage (workflow + history per tab)
  tabData: Record<string, TabData>;

  // Tab lifecycle
  createTab: (name?: string, workflow?: WorkflowSnapshot) => string;
  closeTab: (tabId: string, options?: CloseOptions) => boolean;
  switchTab: (tabId: string) => void;
  closeAllTabs: (options?: CloseOptions) => void;
  closeOtherTabs: (tabId: string, options?: CloseOptions) => void;

  // Tab metadata operations
  renameTab: (tabId: string, name: string) => void;
  setTabFilePath: (tabId: string, path: string) => void;
  /** Make the tab save to this Hub workflow (and no longer to a file), or to neither with null. */
  setTabHubOrigin: (tabId: string, origin: HubOrigin | null) => void;
  markTabDirty: (tabId: string) => void;
  markTabClean: (tabId: string) => void;
  reorderTab: (fromIndex: number, toIndex: number) => void;

  // State synchronization
  saveCurrentTab: () => void;
  loadTab: (tabId: string) => void;

  // Queries
  getTabById: (tabId: string) => Tab | undefined;
  hasUnsavedChanges: (tabId: string) => boolean;
  /**
   * An empty, unchanged tab that was never saved and has no assistant
   * conversation or running agent (like the one Studio opens at start).
   */
  isBlankTab: (tabId: string) => boolean;
  getTabName: (tabId: string) => string;
}

/**
 * Create default workflow metadata
 */
const createDefaultMeta = (name: string): WorkflowMeta => {
  // Get author from settings store
  const author = useSettingsStore.getState().author || 'User';
  
  return {
    name,
    description: "A new workflow",
    author,
    workflowId: uuidv4(),
    created: new Date().toISOString(),
  };
};

/**
 * Create default workflow snapshot
 */
const createDefaultWorkflow = (name: string): WorkflowSnapshot => ({
  tools: [],
  wires: [],
  workflowMeta: createDefaultMeta(name),
});

/**
 * Create default history snapshot
 */
const createDefaultHistory = (): HistorySnapshot => ({
  past: [],
  future: [],
});

/**
 * Deep clone using JSON serialization
 */
function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

const logger = createLogger('TabStore');

/**
 * Tab store - manages multiple workflow tabs
 *
 * @example
 * // Create a new tab
 * const createTab = useTabStore(s => s.createTab);
 * const tabId = createTab("My Workflow");
 *
 * // Switch to a tab
 * const switchTab = useTabStore(s => s.switchTab);
 * switchTab(tabId);
 *
 * // Close a tab (shows confirmation if dirty)
 * const closeTab = useTabStore(s => s.closeTab);
 * const closed = closeTab(tabId); // Returns false if user cancels
 */
export const useTabStore = create<TabState>()(
  devtools(
    (set, get) => ({
      // Initial state
      tabs: [],
      activeTabId: null,
      tabData: {},

      /**
       * Create a new tab
       *
       * @param name - Tab name (defaults to workflow meta name or "Untitled Workflow")
       * @param workflow - Optional workflow to initialize with
       * @returns New tab ID
       */
      createTab: (name?: string, workflow?: WorkflowSnapshot) => {
        const now = new Date().toISOString();
        const tabId = uuidv4();
        
        // Use workflow meta name if provided, otherwise use passed name or default
        const tabName = workflow?.workflowMeta.name || name || "Untitled Workflow";

        logger.info("Creating new tab:", tabName);

        // Save current tab state before creating new one
        const currentTabId = get().activeTabId;
        if (currentTabId) {
          get().saveCurrentTab();
        }

        // Create new tab
        const newTab: Tab = {
          id: tabId,
          name: tabName,
          isDirty: false,
          createdAt: now,
          lastModified: now,
        };

        // Initialize tab data
        const tabData: TabData = {
          workflow: workflow || createDefaultWorkflow(tabName),
          history: createDefaultHistory(),
        };

        set((state) => ({
          tabs: [...state.tabs, newTab],
          activeTabId: tabId,
          tabData: { ...state.tabData, [tabId]: tabData },
        }));

        // Load the new tab into workflow/history stores
        get().loadTab(tabId);

        return tabId;
      },

      /**
       * Close a tab
       *
       * If the tab has unsaved changes, asks first in the in-app confirm dialog
       * and returns false; the tab closes once the user confirms.
       * If closing the last tab, creates a new empty tab first.
       *
       * @param tabId - ID of tab to close
       * @param options.force - close without asking, even with unsaved changes
       * @returns true if closed now, false if not (yet) closed
       */
      closeTab: (tabId: string, options?: CloseOptions) => {
        const { tabs, activeTabId, tabData } = get();
        const tab = get().getTabById(tabId);

        if (!tab) {
          logger.warn("Attempted to close non-existent tab:", tabId);
          return false;
        }

        logger.info("Closing tab:", tab.name);

        // Get workflowId BEFORE any state changes
        const workflowId = tabData[tabId]?.workflow?.workflowMeta?.workflowId;

        // Check for unsaved changes
        if (tab.isDirty && !options?.force) {
          void confirmAction({
            title: `Close "${tab.name}" without saving?`,
            message: "It has unsaved changes. They will be lost.",
            confirmLabel: "Close without saving",
            destructive: true,
          }).then((confirmed) => {
            if (confirmed) get().closeTab(tabId, { force: true });
          });
          return false;
        }

        // If this is the last tab, create a new one first
        if (tabs.length <= 1) {
          get().createTab("Untitled Workflow");
          // The new tab is now active, proceed to close the old one
        }

        // If closing active tab (and not the only tab), switch to another tab first
        if (tabId === activeTabId && tabs.length > 1) {
          const currentIndex = tabs.findIndex((t) => t.id === tabId);
          const nextIndex =
            currentIndex > 0 ? currentIndex - 1 : currentIndex + 1;
          const nextTab = tabs[nextIndex];

          if (nextTab) {
            get().switchTab(nextTab.id);
          }
        }

        // Remove tab and its data
        set((state) => {
          const newTabData = { ...state.tabData };
          delete newTabData[tabId];

          return {
            tabs: state.tabs.filter((t) => t.id !== tabId),
            tabData: newTabData,
          };
        });

        // Clean up per-tab AI run queue
        useAIStore.getState().clearRunQueue(tabId);
        useExecutionStore.getState().removeTab(tabId);
        useRuntimeLogStore.getState().removeTab(tabId);

        // Clear all caches for this workflow
        if (workflowId) {
          logger.debug("Clearing cache for workflow:", workflowId);
          clearWorkflowCache(workflowId);
        }

        return true;
      },

      /**
       * Switch to a different tab
       *
       * Saves current tab state and loads new tab state.
       *
       * @param tabId - ID of tab to switch to
       */
      switchTab: (tabId: string) => {
        const { activeTabId, tabs } = get();

        // Check if tab exists
        const targetTab = tabs.find((t) => t.id === tabId);
        if (!targetTab) {
          logger.warn("Tab not found:", tabId);
          return;
        }

        logger.info("Switching to tab:", targetTab.name);

        // No-op if already active
        if (tabId === activeTabId) {
          return;
        }

        // Save current tab state
        if (activeTabId) {
          get().saveCurrentTab();
        }

        // Update active tab
        set({ activeTabId: tabId });

        // Load new tab state (also clears preview state)
        get().loadTab(tabId);
      },

      /**
       * Close all tabs (with confirmation if any have unsaved changes)
       */
      closeAllTabs: (options?: CloseOptions) => {
        const { tabs, tabData } = get();
        const dirtyTabs = tabs.filter((t) => t.isDirty);

        if (dirtyTabs.length > 0 && !options?.force) {
          void confirmAction({
            title: "Close all tabs without saving?",
            message: unsavedMessage(dirtyTabs.length),
            confirmLabel: "Close all",
            destructive: true,
          }).then((confirmed) => {
            if (confirmed) get().closeAllTabs({ force: true });
          });
          return;
        }

        // Collect all workflow IDs to clear caches for
        const workflowIds = tabs
          .map((t) => tabData[t.id]?.workflow?.workflowMeta?.workflowId)
          .filter((id): id is string => !!id);

        // Create one new clean tab
        const newTabId = uuidv4();
        const now = new Date().toISOString();

        set({
          tabs: [
            {
              id: newTabId,
              name: "Untitled Workflow",
              isDirty: false,
              createdAt: now,
              lastModified: now,
            },
          ],
          activeTabId: newTabId,
          tabData: {
            [newTabId]: {
              workflow: createDefaultWorkflow("Untitled Workflow"),
              history: createDefaultHistory(),
            },
          },
        });

        get().loadTab(newTabId);

        // Clear caches for all closed workflows
        for (const workflowId of workflowIds) {
          logger.debug("Clearing cache for closed workflow:", workflowId);
          clearWorkflowCache(workflowId);
        }
      },

      /**
       * Close all tabs except the specified one
       *
       * @param tabId - ID of tab to keep open
       */
      closeOtherTabs: (tabId: string, options?: CloseOptions) => {
        const { tabs, tabData } = get();
        const otherTabs = tabs.filter((t) => t.id !== tabId);
        const dirtyTabs = otherTabs.filter((t) => t.isDirty);

        if (dirtyTabs.length > 0 && !options?.force) {
          void confirmAction({
            title: "Close the other tabs without saving?",
            message: unsavedMessage(dirtyTabs.length),
            confirmLabel: "Close other tabs",
            destructive: true,
          }).then((confirmed) => {
            if (confirmed) get().closeOtherTabs(tabId, { force: true });
          });
          return;
        }

        // Collect workflow IDs of tabs being closed
        const workflowIds = otherTabs
          .map((t) => tabData[t.id]?.workflow?.workflowMeta?.workflowId)
          .filter((id): id is string => !!id);

        // Save target tab data before filtering
        const targetTabData = get().tabData[tabId];
        if (!targetTabData) {
          return;
        }

        set({
          tabs: tabs.filter((t) => t.id === tabId),
          activeTabId: tabId,
          tabData: { [tabId]: targetTabData },
        });

        get().loadTab(tabId);

        // Clear caches for all closed workflows
        for (const workflowId of workflowIds) {
          logger.debug("Clearing cache for closed workflow:", workflowId);
          clearWorkflowCache(workflowId);
        }
      },

      /**
       * Rename a tab
       * 
       * Note: This updates the workflow metadata, which is the source of truth.
       * The workflow metadata update will then sync the tab name back.
       *
       * @param tabId - ID of tab to rename
       * @param name - New name
       */
      renameTab: (tabId, name) => {
        // For the active tab, update the workflow metadata (source of truth)
        if (get().activeTabId === tabId) {
          const workflowStore = useWorkflowStore.getState();
          // Only update if the workflow meta name is different
          if (workflowStore.workflowMeta.name !== name) {
            workflowStore.updateWorkflowMeta({ name });
          }
        } else {
          // For inactive tabs, update the tab name directly
          // (they don't have active workflow state)
          const currentTab = get().tabs.find((t) => t.id === tabId);
          if (currentTab?.name !== name) {
            set((state) => ({
              tabs: state.tabs.map((t) =>
                t.id === tabId
                  ? { ...t, name, lastModified: new Date().toISOString() }
                  : t
              ),
            }));
            
            // Also update the stored workflow metadata for this tab
            const tabData = get().tabData[tabId];
            if (tabData) {
              tabData.workflow.workflowMeta.name = name;
            }
          }
        }
      },

      /**
       * Set the file path for a tab (after save/open)
       *
       * @param tabId - ID of tab
       * @param path - File system path
       */
      setTabFilePath: (tabId, path) => {
        // Extract filename from path for tab name
        const fileName = path.split("/").pop()?.replace(".swwf", "") || path;

        set((state) => ({
          tabs: state.tabs.map((t) => {
            if (t.id !== tabId) return t;
            // A tab saves to one place: a file now, so no longer the Hub.
            const { hubOrigin: _hub, ...rest } = t;
            return {
              ...rest,
              filePath: path,
              name: fileName,
              lastModified: new Date().toISOString(),
            };
          }),
        }));
      },

      setTabHubOrigin: (tabId, origin) => {
        set((state) => ({
          tabs: state.tabs.map((t) => {
            if (t.id !== tabId) return t;
            const { hubOrigin: _hub, filePath, ...rest } = t;
            if (origin) return { ...rest, hubOrigin: origin };
            return filePath ? { ...rest, filePath } : rest;
          }),
        }));
      },

      /**
       * Mark tab as dirty (has unsaved changes)
       *
       * @param tabId - ID of tab
       */
      markTabDirty: (tabId) => {
        set((state) => ({
          tabs: state.tabs.map((t) =>
            t.id === tabId
              ? { ...t, isDirty: true, lastModified: new Date().toISOString() }
              : t
          ),
        }));
      },

      /**
       * Mark tab as clean (no unsaved changes)
       *
       * @param tabId - ID of tab
       */
      markTabClean: (tabId) => {
        set((state) => ({
          tabs: state.tabs.map((t) =>
            t.id === tabId ? { ...t, isDirty: false } : t
          ),
        }));
      },

      /**
       * Reorder tabs by moving a tab from one position to another
       *
       * @param fromIndex - Current index of tab
       * @param toIndex - Target index for tab
       */
      reorderTab: (fromIndex, toIndex) => {
        set((state) => {
          const newTabs = [...state.tabs];
          const [movedTab] = newTabs.splice(fromIndex, 1);
          if (movedTab) {
            newTabs.splice(toIndex, 0, movedTab);
          }
          return { tabs: newTabs };
        });
      },

      /**
       * Save current active tab's state to tabData
       *
       * Reads from workflowStore, historyStore, and uiStore (viewport) and saves to tabData.
       * Call this before switching tabs or closing the app.
       */
      saveCurrentTab: () => {
        const { activeTabId, tabData } = get();
        if (!activeTabId) {
          return;
        }

        const workflowStore = useWorkflowStore.getState();
        const historyStore = useHistoryStore.getState();
        const uiStore = useUIStore.getState();
        const aiStore = useAIStore.getState();

        const snapshot: TabData = {
          workflow: {
            tools: deepClone(workflowStore.tools),
            wires: deepClone(workflowStore.wires),
            workflowMeta: deepClone(workflowStore.workflowMeta),
          },
          history: {
            past: deepClone(historyStore.past),
            future: deepClone(historyStore.future),
          },
          ...(uiStore.viewport ? { viewport: deepClone(uiStore.viewport) } : {}),
          aiSession: deepClone(aiStore.snapshotSession()),
        };

        set({
          tabData: { ...tabData, [activeTabId]: snapshot },
        });

        // Sync tab name with workflow meta name (e.g. after AI names the workflow)
        const workflowName = workflowStore.workflowMeta.name;
        const currentTab = get().tabs.find((t) => t.id === activeTabId);
        if (currentTab && currentTab.name !== workflowName) {
          set((state) => ({
            tabs: state.tabs.map((t) =>
              t.id === activeTabId ? { ...t, name: workflowName } : t
            ),
          }));
        }
      },

      /**
       * Load a tab's state into workflowStore, historyStore, and uiStore (viewport)
       *
       * Also clears preview state since previews are tab-specific.
       *
       * @param tabId - ID of tab to load
       */
      loadTab: (tabId: string) => {
        useExecutionStore.getState().setActiveTab(tabId);
        useRuntimeLogStore.getState().setActiveTab(tabId);
        const { tabData } = get();
        const data = tabData[tabId];

        if (!data) {
          console.warn(`No data found for tab ${tabId}`);
          return;
        }

        // Clear preview state - preview is tab-specific and shouldn't persist across tabs
        useUIStore.getState().setPreviewState(null);

        // Load into workflow store
        const workflowStore = useWorkflowStore.getState();
        workflowStore.loadWorkflow(
          data.workflow.tools,
          data.workflow.wires,
          data.workflow.workflowMeta
        );

        // Load into history store - use Zustand's setState
        useHistoryStore.setState({
          past: deepClone(data.history.past),
          future: deepClone(data.history.future),
        });

        // Load viewport state
        useUIStore.getState().setViewport(data.viewport || null);

        // Load AI session state (tab-scoped chat history, usage, etc.)
        useAIStore.getState().restoreSession(data.aiSession);

        // Sync tab name with workflow meta name
        const workflowName = data.workflow.workflowMeta.name;
        const currentTab = get().getTabById(tabId);
        if (currentTab && currentTab.name !== workflowName) {
          set((state) => ({
            tabs: state.tabs.map((t) =>
              t.id === tabId ? { ...t, name: workflowName } : t
            ),
          }));
        }
      },

      /**
       * Get tab by ID
       *
       * @param tabId - Tab ID
       * @returns Tab or undefined
       */
      getTabById: (tabId) => {
        return get().tabs.find((t) => t.id === tabId);
      },

      /**
       * Check if tab has unsaved changes
       *
       * @param tabId - Tab ID
       * @returns true if dirty
       */
      hasUnsavedChanges: (tabId) => {
        const tab = get().getTabById(tabId);
        return tab?.isDirty ?? false;
      },

      isBlankTab: (tabId) => {
        const { activeTabId, tabData } = get();
        const tab = get().getTabById(tabId);
        if (!tab || tab.isDirty || tab.filePath || tab.hubOrigin) return false;
        // A conversation with the assistant, or an agent working on the tab,
        // would be lost with it.
        const ai = useAIStore.getState();
        if (ai.agentTabId === tabId || (ai.runQueues[tabId]?.length ?? 0) > 0) return false;
        if (tabId === activeTabId && ai.isGenerating) return false;
        const session = tabId === activeTabId ? ai.snapshotSession() : tabData[tabId]?.aiSession;
        if (session && (session.messages.length > 0 || session.threads?.some((t) => t.messages.length > 0))) {
          return false;
        }
        // The active tab's latest state lives in the workflow store.
        const workflow =
          tabId === activeTabId ? useWorkflowStore.getState() : tabData[tabId]?.workflow;
        return !workflow || (workflow.tools.length === 0 && workflow.wires.length === 0);
      },

      /**
       * Get tab name
       *
       * @param tabId - Tab ID
       * @returns Tab name
       */
      getTabName: (tabId) => {
        const tab = get().getTabById(tabId);
        return tab?.name ?? "Unknown";
      },
    }),
    { name: "TabStore" }
  )
);

// Selector hooks for optimized subscriptions
export const useTabs = () => useTabStore((state) => state.tabs);
export const useActiveTabId = () => useTabStore((state) => state.activeTabId);
export const useActiveTab = () => {
  const tabs = useTabStore((state) => state.tabs);
  const activeTabId = useTabStore((state) => state.activeTabId);
  return tabs.find((t) => t.id === activeTabId);
};
