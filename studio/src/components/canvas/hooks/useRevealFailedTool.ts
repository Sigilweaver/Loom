import { useEffect } from "react";
import { useExecutionStore } from "@state/executionStore";
import { useRevealTool } from "@hooks/useRevealTool";

/**
 * When a Run fails and the Server names the tool that caused it, select that
 * tool and bring it into view. Switching tabs does not reveal it again.
 */
export function useRevealFailedTool(): void {
  const revealTool = useRevealTool();

  useEffect(
    () =>
      useExecutionStore.subscribe((state, prev) => {
        if (state.activeTabId !== prev.activeTabId) return;
        if (state.failedToolId && state.failedToolId !== prev.failedToolId) {
          revealTool(state.failedToolId);
        }
      }),
    [revealTool]
  );
}
