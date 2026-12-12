import {
  autoLayout,
  type LayoutOptions,
} from "@domain/workflow/services/autoLayout";
import {
  alignNodes,
  distributeNodes,
  type AlignMode,
  type DistributeAxis,
  type NodeRect,
  type NodePosition,
} from "@domain/workflow/services/alignment";
import type { Node } from "@xyflow/react";
import { useWorkflowStore } from "@state/workflowStore";
import { useSettingsStore } from "@state/settingsStore";
import { useCallback } from "react";

export interface UseCanvasAlignmentParams {
  onToolMove: (id: string, x: number, y: number) => void;
  onBeginTransaction: () => void;
  onCommitTransaction: () => void;
  /** React Flow node accessor, used to read the selection and measured sizes. */
  getNodes?: () => Node[];
}

/** Fallback size for a node React Flow has not measured yet. */
const DEFAULT_NODE_SIZE = { width: 64, height: 64 };

/** Selected tool nodes as rectangles in flow coordinates. */
export function selectedNodeRects(nodes: readonly Node[]): NodeRect[] {
  return nodes
    .filter((n) => n.selected && !n.hidden && n.type === "workflow")
    .map((n) => ({
      id: n.id,
      x: n.position.x,
      y: n.position.y,
      width: n.measured?.width ?? n.width ?? DEFAULT_NODE_SIZE.width,
      height: n.measured?.height ?? n.height ?? DEFAULT_NODE_SIZE.height,
    }));
}

/**
 * Hook that provides auto-layout for the workflow canvas.
 *
 * Uses a Sugiyama-style layered layout to arrange tools following the DAG
 * structure, with socket-aware crossing minimization and configurable
 * alignment (upstream, downstream, or balanced).
 *
 * Layout options are read from the settings store and can be overridden
 * by passing {@link LayoutOptions} to the returned function.
 */
export function useCanvasAlignment({
  onToolMove,
  onBeginTransaction,
  onCommitTransaction,
  getNodes,
}: UseCanvasAlignmentParams) {
  const applyPositions = useCallback(
    (positions: NodePosition[]) => {
      if (positions.length === 0) return;
      onBeginTransaction();
      positions.forEach((p) => onToolMove(p.id, Math.round(p.x), Math.round(p.y)));
      onCommitTransaction();
    },
    [onToolMove, onBeginTransaction, onCommitTransaction],
  );

  /** Align the selected tools; one undo step. */
  const align = useCallback(
    (mode: AlignMode) => {
      if (!getNodes) return;
      applyPositions(alignNodes(selectedNodeRects(getNodes()), mode));
    },
    [getNodes, applyPositions],
  );

  /** Space the selected tools evenly; one undo step. */
  const distribute = useCallback(
    (axis: DistributeAxis) => {
      if (!getNodes) return;
      applyPositions(distributeNodes(selectedNodeRects(getNodes()), axis));
    },
    [getNodes, applyPositions],
  );

  const doAutoLayout = useCallback(
    (overrides?: LayoutOptions) => {
      const { tools, wires } = useWorkflowStore.getState();
      if (tools.length === 0) return;

      // Read persisted layout preferences from settings store
      const { layout } = useSettingsStore.getState();
      const options: LayoutOptions = {
        alignment: layout.alignment,
        horizontalSpacing: layout.horizontalSpacing,
        verticalSpacing: layout.verticalSpacing,
        gridSnap: layout.gridSnap,
        ...overrides,
      };

      const { positions } = autoLayout(tools, wires, options);
      if (positions.length === 0) return;

      onBeginTransaction();
      positions.forEach((p) => onToolMove(p.id, p.x, p.y));
      onCommitTransaction();
    },
    [onToolMove, onBeginTransaction, onCommitTransaction],
  );

  return { autoLayout: doAutoLayout, align, distribute } as const;
}
