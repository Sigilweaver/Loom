import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "@domain/workflow/entities/workflow";
import { useTabStore } from "@state/tabStore";
import { useUIStore } from "@state/uiStore";
import { useWorkflowStore } from "@state/workflowStore";
import { RECOVERY_STORAGE_KEY, collectRecovery, type RecoverySnapshot } from "@state/tabRecovery";
import SessionRecovery from "../SessionRecovery";

const filter = (id: string): Tool => ({
  id,
  type: "Filter",
  x: 0,
  y: 0,
  config: { expression: "amount > 10" },
  sockets: [{ id: "input", direction: "input" }],
});

function resetStores() {
  useTabStore.setState({ tabs: [], activeTabId: null, tabData: {} });
  useWorkflowStore.setState({ tools: [], wires: [], selectedTool: null });
}

/** Leave a copy as if an earlier session closed with these tabs unsaved. */
function leaveCopy(...names: string[]): RecoverySnapshot {
  for (const name of names) {
    const id = useTabStore.getState().createTab(name, {
      tools: [filter(`f-${name}`)],
      wires: [],
      workflowMeta: { name, description: "", author: "Tester", workflowId: `wf-${name}`, created: "2026-12-01T00:00:00.000Z" },
    });
    useTabStore.getState().markTabDirty(id);
  }
  const snapshot = collectRecovery(new Date("2026-12-11T15:30:00.000Z"))!;
  localStorage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(snapshot));
  resetStores();
  return snapshot;
}

describe("SessionRecovery", () => {
  const showNotification = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    showNotification.mockReset();
    useUIStore.setState({ showNotification });
    resetStores();
    localStorage.removeItem(RECOVERY_STORAGE_KEY);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks nothing when the last session left no unsaved work, and starts copying", () => {
    render(<SessionRecovery />);

    expect(screen.queryByRole("dialog")).toBeNull();

    const id = useTabStore.getState().createTab("Untitled Workflow", {
      tools: [filter("f1")],
      wires: [],
      workflowMeta: { name: "Untitled Workflow", description: "", author: "T", workflowId: "w", created: "x" },
    });
    useTabStore.getState().markTabDirty(id);
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(localStorage.getItem(RECOVERY_STORAGE_KEY)).not.toBeNull();
  });

  it("lists the unsaved workflows from the last session", () => {
    leaveCopy("Sales", "Returns");
    render(<SessionRecovery />);

    expect(screen.getByRole("dialog", { name: "Restore unsaved work?" })).toBeTruthy();
    expect(screen.getByText(/2 workflows had unsaved changes/)).toBeTruthy();
    const list = screen.getByRole("list", { name: "Unsaved workflows" });
    expect(list.textContent).toContain("Sales");
    expect(list.textContent).toContain("Returns");
  });

  it("keeps the old copy while the question is open", () => {
    leaveCopy("Sales");
    const before = localStorage.getItem(RECOVERY_STORAGE_KEY);
    render(<SessionRecovery />);

    useTabStore.getState().createTab("Untitled Workflow");
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    window.dispatchEvent(new Event("pagehide"));

    expect(before).not.toBeNull();
    expect(localStorage.getItem(RECOVERY_STORAGE_KEY)).toBe(before);
  });

  it("tells other start-up questions to wait while it is open", () => {
    leaveCopy("Sales");
    render(<SessionRecovery />);
    expect(useUIStore.getState().sessionRecoveryOpen).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(useUIStore.getState().sessionRecoveryOpen).toBe(false);
  });

  it("does not close on Escape, so the choice is not lost", () => {
    leaveCopy("Sales");
    render(<SessionRecovery />);

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("restores the workflows as unsaved tabs and keeps copying them", () => {
    leaveCopy("Sales", "Returns");
    useTabStore.getState().createTab("Untitled Workflow");
    render(<SessionRecovery />);

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useTabStore.getState().tabs.map((tab) => [tab.name, tab.isDirty])).toEqual([
      ["Sales", true],
      ["Returns", true],
    ]);
    expect(showNotification).toHaveBeenCalledWith("Restored 2 unsaved workflows", "success");
    const copy = JSON.parse(localStorage.getItem(RECOVERY_STORAGE_KEY) ?? "null") as RecoverySnapshot | null;
    expect(copy?.tabs.map((tab) => tab.name)).toEqual(["Sales", "Returns"]);
  });

  it("discards the copy and opens nothing", () => {
    leaveCopy("Sales");
    useTabStore.getState().createTab("Untitled Workflow");
    render(<SessionRecovery />);

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useTabStore.getState().tabs.map((tab) => tab.name)).toEqual(["Untitled Workflow"]);
    expect(localStorage.getItem(RECOVERY_STORAGE_KEY)).toBeNull();
  });
});
