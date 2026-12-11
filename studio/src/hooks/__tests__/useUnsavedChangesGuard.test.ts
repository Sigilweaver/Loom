import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setUnsavedChanges = vi.fn().mockResolvedValue(undefined);

vi.mock("@platform", () => ({
  platform: { window: { setUnsavedChanges: (dirty: boolean) => setUnsavedChanges(dirty) } },
}));

import { useTabStore } from "@state/tabStore";
import { hasUnsavedTabs, useUnsavedChangesGuard } from "../useUnsavedChangesGuard";

type Tabs = ReturnType<typeof useTabStore.getState>["tabs"];

function setTabs(dirty: boolean[]) {
  const tabs = dirty.map((isDirty, i) => ({ id: `t${i}`, name: `Tab ${i}`, isDirty }));
  act(() => {
    useTabStore.setState({ tabs: tabs as unknown as Tabs });
  });
}

beforeEach(() => {
  setUnsavedChanges.mockClear();
  useTabStore.setState({ tabs: [], activeTabId: null, tabData: {} });
});

describe("hasUnsavedTabs", () => {
  it("is true when any tab is dirty", () => {
    expect(hasUnsavedTabs([])).toBe(false);
    expect(hasUnsavedTabs([{ isDirty: false }, { isDirty: false }])).toBe(false);
    expect(hasUnsavedTabs([{ isDirty: false }, { isDirty: true }])).toBe(true);
  });
});

describe("useUnsavedChangesGuard", () => {
  it("reports the state on mount and then only when it changes", () => {
    setTabs([false]);
    const { unmount } = renderHook(() => useUnsavedChangesGuard());
    expect(setUnsavedChanges.mock.calls).toEqual([[false]]);

    setTabs([false, true]);
    setTabs([true, true]);
    setTabs([false, false]);
    expect(setUnsavedChanges.mock.calls).toEqual([[false], [true], [false]]);

    unmount();
    setTabs([true]);
    expect(setUnsavedChanges.mock.calls).toHaveLength(3);
  });
});
