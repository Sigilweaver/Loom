import { getToolDefinition } from "@data/tools";
import type { Tool, ToolContainer } from "@domain/workflow/entities/workflow";
import { collapsedToolIds, mutedToolIds } from "@domain/workflow/services/containers";
import type { Node } from "@xyflow/react";
import { useMemo, useRef } from "react";

export interface UseCanvasNodesParams {
  tools: Tool[];
  onToolMove: (id: string, x: number, y: number) => void;
  /** Tool containers: collapsed ones hide their tools, muted ones dim them. */
  containers?: readonly ToolContainer[] | undefined;
}

/** Class added to tool nodes inside a muted container. */
export const MUTED_NODE_CLASS = "loom-tool-muted";

interface WorkflowNodeData extends Record<string, unknown> {
  tool: Tool;
  definition: ReturnType<typeof getToolDefinition>;
  onToolMove: (id: string, x: number, y: number) => void;
}

/**
 * Hook that transforms workflow tools into React Flow nodes.
 * Builds the node data structure with tool definitions and event handlers.
 *
 * A tool that did not change keeps the same `data` object, so editing one
 * tool's settings only redraws that tool's node (see useNodeResync).
 */
export function useCanvasNodes({ tools, onToolMove, containers }: UseCanvasNodesParams): Node[] {
  const dataCache = useRef(new Map<string, WorkflowNodeData>());
  return useMemo(() => {
    const hidden = collapsedToolIds(containers);
    const muted = mutedToolIds(containers);
    const previous = dataCache.current;
    const next = new Map<string, WorkflowNodeData>();
    const nodes = tools.map((tool) => {
      const cached = previous.get(tool.id);
      const data =
        cached && cached.tool === tool && cached.onToolMove === onToolMove
          ? cached
          : { tool, definition: getToolDefinition(tool.type), onToolMove };
      next.set(tool.id, data);
      return {
        id: tool.id,
        type: "workflow" as const,
        position: { x: tool.x, y: tool.y },
        data,
        deletable: true,
        selectable: true,
        ...(hidden.has(tool.id) ? { hidden: true } : {}),
        ...(muted.has(tool.id) ? { className: MUTED_NODE_CLASS } : {}),
      };
    });
    dataCache.current = next;
    return nodes;
  }, [tools, onToolMove, containers]);
}
