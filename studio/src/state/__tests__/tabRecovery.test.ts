import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "@domain/workflow/entities/workflow";
import { WorkflowSerializer } from "@domain/workflow/services/WorkflowSerializer";
import { useTabStore } from "../tabStore";
import { useWorkflowStore } from "../workflowStore";
import {
  RECOVERY_STORAGE_KEY,
  clearRecovery,
  collectRecovery,
  readRecovery,
  restoreRecovery,
  startRecoveryAutosave,
  writeRecovery,
  type RecoverySnapshot,
} from "../tabRecovery";

const filter = (id: string, expression = "amount > 10"): Tool => ({
  id,
  type: "Filter",
  x: 10,
  y: 20,
  config: { expression },
  sockets: [
    { id: "input", direction: "input" },
    { id: "output-true", direction: "output" },
  ],
});

function resetStores() {
  useTabStore.setState({ tabs: [], activeTabId: null, tabData: {} });
  useWorkflowStore.setState({ tools: [], wires: [], selectedTool: null });
}

/** Open a tab holding `tools`, optionally edited (dirty). Returns its id. */
function openTab(name: string, tools: Tool[], dirty: boolean): string {
  const id = useTabStore.getState().createTab(name, {
    tools,
    wires: [],
    workflowMeta: { name, description: "", author: "Tester", workflowId: `wf-${name}`, created: "2026-12-01T00:00:00.000Z" },
  });
  if (dirty) useTabStore.getState().markTabDirty(id);
  return id;
}

function stored(): RecoverySnapshot | null {
  const raw = localStorage.getItem(RECOVERY_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as RecoverySnapshot) : null;
}

describe("tabRecovery", () => {
  beforeEach(() => {
    resetStores();
    localStorage.removeItem(RECOVERY_STORAGE_KEY);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("collectRecovery", () => {
    it("keeps only tabs with unsaved changes that hold tools", () => {
      openTab("Saved", [filter("f1")], false);
      openTab("Empty but edited", [], true);
      openTab("Edited", [filter("f2")], true);

      const snapshot = collectRecovery(new Date("2026-12-11T10:00:00.000Z"));

      expect(snapshot?.savedAt).toBe("2026-12-11T10:00:00.000Z");
      expect(snapshot?.tabs.map((tab) => tab.name)).toEqual(["Edited"]);
    });

    it("returns null when nothing is unsaved", () => {
      openTab("Saved", [filter("f1")], false);

      expect(collectRecovery()).toBeNull();
    });

    it("takes the active tab's latest edits and the stored copy of other tabs", () => {
      const first = openTab("First", [filter("f1")], true);
      openTab("Second", [filter("f2")], true);
      // Edit the active (second) tab without switching away.
      useWorkflowStore.setState({ tools: [filter("f2", "amount > 99")] });

      const snapshot = collectRecovery();

      expect(useTabStore.getState().activeTabId).not.toBe(first);
      const second = snapshot?.tabs.find((tab) => tab.name === "Second");
      expect(second?.workflow.tools[0]?.config).toMatchObject({ expression: "amount > 99" });
      const firstTab = snapshot?.tabs.find((tab) => tab.name === "First");
      expect(firstTab?.workflow.tools[0]?.config).toMatchObject({ expression: "amount > 10" });
    });

    it("keeps each tab exactly as Save would write it, with its file path", () => {
      const id = openTab("Report", [filter("f1")], false);
      useTabStore.getState().setTabFilePath(id, "/work/report.swwf");
      useTabStore.getState().markTabDirty(id);
      const { tools, wires, workflowMeta } = useWorkflowStore.getState();

      const tab = collectRecovery()?.tabs[0];

      expect(tab?.filePath).toBe("/work/report.swwf");
      expect(tab?.workflow).toEqual(JSON.parse(WorkflowSerializer.toJSON(tools, wires, workflowMeta)));
    });
  });

  describe("writeRecovery and readRecovery", () => {
    it("stores the copy and reads it back", () => {
      openTab("Edited", [filter("f1")], true);

      writeRecovery();

      expect(readRecovery()?.tabs.map((tab) => tab.name)).toEqual(["Edited"]);
    });

    it("removes the copy once nothing is unsaved", () => {
      const id = openTab("Edited", [filter("f1")], true);
      writeRecovery();

      useTabStore.getState().markTabClean(id);
      writeRecovery();

      expect(localStorage.getItem(RECOVERY_STORAGE_KEY)).toBeNull();
    });

    it("does not throw when storage is full", () => {
      openTab("Edited", [filter("f1")], true);
      vi.spyOn(localStorage, "setItem").mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });

      expect(() => writeRecovery()).not.toThrow();
    });

    it.each([
      ["not JSON", "{oops"],
      ["another version", JSON.stringify({ version: 99, savedAt: "x", tabs: [{ name: "a", workflow: {} }] })],
      ["no tabs", JSON.stringify({ version: 1, savedAt: "x", tabs: [] })],
      ["a tab without a workflow", JSON.stringify({ version: 1, savedAt: "x", tabs: [{ name: "a" }] })],
      ["a file path that is not text", JSON.stringify({ version: 1, savedAt: "x", tabs: [{ name: "a", filePath: 3, workflow: {} }] })],
    ])("drops a copy that is %s", (_kind, raw) => {
      localStorage.setItem(RECOVERY_STORAGE_KEY, raw);

      expect(readRecovery()).toBeNull();
      expect(localStorage.getItem(RECOVERY_STORAGE_KEY)).toBeNull();
    });

    it("clearRecovery removes the copy", () => {
      openTab("Edited", [filter("f1")], true);
      writeRecovery();

      clearRecovery();

      expect(readRecovery()).toBeNull();
    });
  });

  describe("restoreRecovery", () => {
    function snapshotOf(...names: string[]): RecoverySnapshot {
      names.forEach((name, index) => openTab(name, [filter(`f${index}`, `n > ${index}`)], true));
      const snapshot = collectRecovery()!;
      resetStores();
      return snapshot;
    }

    it("reopens each workflow as an unsaved tab with its name and file path", () => {
      openTab("Report", [filter("f1")], false);
      const id = useTabStore.getState().activeTabId!;
      useTabStore.getState().setTabFilePath(id, "/work/report.swwf");
      // Opening a file names the tab after it; give it another name to check
      // that the restored tab keeps the name it had.
      useTabStore.setState((state) => ({
        tabs: state.tabs.map((t) => (t.id === id ? { ...t, name: "Report (edited)" } : t)),
      }));
      useTabStore.getState().markTabDirty(id);
      const snapshot = collectRecovery()!;
      resetStores();

      const skipped = restoreRecovery(snapshot);

      expect(skipped).toEqual([]);
      const [tab] = useTabStore.getState().tabs;
      expect(tab).toMatchObject({ name: "Report (edited)", filePath: "/work/report.swwf", isDirty: true });
      expect(useWorkflowStore.getState().tools[0]?.config).toMatchObject({ expression: "amount > 10" });
    });

    it("closes the empty tab Studio opened at start", () => {
      const snapshot = snapshotOf("One", "Two");
      useTabStore.getState().createTab("Untitled Workflow");

      restoreRecovery(snapshot);

      expect(useTabStore.getState().tabs.map((tab) => tab.name)).toEqual(["One", "Two"]);
      expect(useTabStore.getState().tabs.every((tab) => tab.isDirty)).toBe(true);
    });

    it("keeps a start tab the user has already worked in", () => {
      const snapshot = snapshotOf("One");
      useTabStore.getState().createTab("Untitled Workflow");
      useWorkflowStore.setState({ tools: [filter("new")] });

      restoreRecovery(snapshot);

      expect(useTabStore.getState().tabs.map((tab) => tab.name)).toEqual(["Untitled Workflow", "One"]);
    });

    it("skips a workflow that no longer reads and names it", () => {
      const snapshot = snapshotOf("Good");
      snapshot.tabs.push({ name: "Broken", workflow: { tools: "nope" } as never });
      useTabStore.getState().createTab("Untitled Workflow");

      const skipped = restoreRecovery(snapshot);

      expect(skipped).toEqual(["Broken"]);
      expect(useTabStore.getState().tabs.map((tab) => tab.name)).toEqual(["Good"]);
    });

    it("leaves the start tab open when nothing could be restored", () => {
      const snapshot: RecoverySnapshot = {
        version: 1,
        savedAt: "2026-12-11T10:00:00.000Z",
        tabs: [{ name: "Broken", workflow: { tools: "nope" } as never }],
      };
      const startTab = useTabStore.getState().createTab("Untitled Workflow");

      expect(restoreRecovery(snapshot)).toEqual(["Broken"]);
      expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([startTab]);
    });
  });

  describe("Hub workflows", () => {
    const origin = {
      workflowId: "w1",
      hubUrl: "https://hub.example",
      name: "Sales",
      owner: "ada",
      revisionId: "r2",
      revisionNumber: 2,
      checksum: "c2",
    };

    it("keeps the Hub workflow an unsaved tab saves to", () => {
      const id = openTab("Sales", [filter("f1")], true);
      useTabStore.getState().setTabHubOrigin(id, origin);
      useTabStore.getState().markTabDirty(id);

      const snapshot = collectRecovery()!;
      expect(snapshot.tabs[0]?.hubOrigin).toEqual(origin);

      resetStores();
      expect(restoreRecovery(JSON.parse(JSON.stringify(snapshot)) as RecoverySnapshot)).toEqual([]);
      const restored = useTabStore.getState().tabs[0];
      expect(restored).toMatchObject({ name: "Sales", isDirty: true, hubOrigin: origin });
      expect(restored?.filePath).toBeUndefined();
    });

    it("drops a copy whose Hub details are malformed", () => {
      localStorage.setItem(
        RECOVERY_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          savedAt: "2026-12-01T00:00:00.000Z",
          tabs: [{ name: "x", hubOrigin: { workflowId: 5 }, workflow: {} }],
        })
      );
      expect(readRecovery()).toBeNull();
    });
  });

  describe("startRecoveryAutosave", () => {
    it("replaces an old copy at once with the current state", () => {
      localStorage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify({ version: 1, savedAt: "old", tabs: [] }));

      const stop = startRecoveryAutosave();

      expect(localStorage.getItem(RECOVERY_STORAGE_KEY)).toBeNull();
      stop();
    });

    it("copies edits after a quiet moment", () => {
      vi.useFakeTimers();
      const stop = startRecoveryAutosave(1000);
      const id = openTab("Edited", [filter("f1")], false);

      useTabStore.getState().markTabDirty(id);
      vi.advanceTimersByTime(999);
      expect(stored()).toBeNull();

      vi.advanceTimersByTime(1);
      expect(stored()?.tabs.map((tab) => tab.name)).toEqual(["Edited"]);
      stop();
    });

    it("waits for edits to pause before copying", () => {
      vi.useFakeTimers();
      const stop = startRecoveryAutosave(1000);
      openTab("Edited", [filter("f1")], true);

      for (let i = 0; i < 5; i += 1) {
        vi.advanceTimersByTime(600);
        useWorkflowStore.setState({ tools: [filter("f1", `amount > ${i}`)] });
      }
      expect(stored()).toBeNull();

      vi.advanceTimersByTime(1000);
      expect(stored()?.tabs[0]?.workflow.tools[0]?.config).toMatchObject({ expression: "amount > 4" });
      stop();
    });

    it("copies at once when the page is hidden", () => {
      vi.useFakeTimers();
      const stop = startRecoveryAutosave(1000);
      openTab("Edited", [filter("f1")], true);

      window.dispatchEvent(new Event("pagehide"));

      expect(stored()?.tabs.map((tab) => tab.name)).toEqual(["Edited"]);
      stop();
    });

    it("stops copying once stopped", () => {
      vi.useFakeTimers();
      const stop = startRecoveryAutosave(1000);
      stop();

      openTab("Edited", [filter("f1")], true);
      vi.advanceTimersByTime(5000);
      window.dispatchEvent(new Event("pagehide"));

      expect(stored()).toBeNull();
    });
  });
});
