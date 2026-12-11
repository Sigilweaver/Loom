/**
 * Keeps the shell told whether any open tab has unsaved changes, so that
 * closing the window asks before work is lost.
 */

import { useEffect } from "react";
import { platform } from "@platform";
import { useTabStore } from "@state/tabStore";

export function hasUnsavedTabs(tabs: ReadonlyArray<{ isDirty: boolean }>): boolean {
  return tabs.some((tab) => tab.isDirty);
}

export function useUnsavedChangesGuard(): void {
  useEffect(() => {
    let last = hasUnsavedTabs(useTabStore.getState().tabs);
    void platform.window.setUnsavedChanges(last);

    return useTabStore.subscribe((state) => {
      const dirty = hasUnsavedTabs(state.tabs);
      if (dirty !== last) {
        last = dirty;
        void platform.window.setUnsavedChanges(dirty);
      }
    });
  }, []);
}
