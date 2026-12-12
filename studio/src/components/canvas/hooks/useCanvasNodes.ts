import { getToolDefinition } from "@data/tools";
import type { Tool, ToolContainer } from "@domain/workflow/entities/workflow";
import { collapsedToolIds, mutedToolIds } from "@domain/workflow/services/containers";
import type { Node } from "@xyflow/react";
import { useMemo } from "react";

export interface UseCanvasNodesParams {
  tools: Tool[];
  onToolMove: (id: string, x: number, y: number) => void;
  /** Tool containers: collapsed ones hide their tools, muted ones dim them. */
  containers?: readonly ToolContainer[] | undefined;
}

/** Class added to tool nodes inside a muted container. */
export const MUTED_NODE_CLASS = "loom-tool-muted";

/**
 * Hook that transforms workflow tools into React Flow nodes.
 * Builds the node data structure with tool definitions and event handlers.
 */
export function useCanvasNodes({ tools, onToolMove, containers }: UseCanvasNodesParams): Node[] {
  return useMemo(() => {
    const hidden = collapsedToolIds(containers);
    const muted = mutedToolIds(containers);
    return tools.map((tool) => ({
        id: tool.id,
        type: "workflow" as const,
        position: { x: tool.x, y: tool.y },
        data: {
          tool,
          definition: getToolDefinition(tool.type),
          onToolMove,
        },
        deletable: true,
        selectable: true,
        ...(hidden.has(tool.id) ? { hidden: true } : {}),
        ...(muted.has(tool.id) ? { className: MUTED_NODE_CLASS } : {}),
      }));
  }, [tools, onToolMove, containers]);
}
