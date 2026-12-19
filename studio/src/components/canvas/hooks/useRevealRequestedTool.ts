import { useEffect } from "react";
import { useUIStore } from "@state/uiStore";
import { useRevealTool } from "@hooks/useRevealTool";

/**
 * Select and show a tool when a panel outside the canvas asks for it (for
 * example "Select Input" in a configuration panel that names the upstream
 * tool with a problem).
 */
export function useRevealRequestedTool(): void {
  const revealTool = useRevealTool();

  useEffect(
    () =>
      useUIStore.subscribe((state, prev) => {
        const request = state.revealToolRequest;
        if (request && request !== prev.revealToolRequest) {
          revealTool(request.toolId);
        }
      }),
    [revealTool]
  );
}
