import { useCallback } from "react";
import type { Node } from "@xyflow/react";
import type { ToolContainer, ToolContainerColor } from "@domain/workflow/entities/workflow";
import type { NodeRect } from "@domain/workflow/services/alignment";
import {
  groupIntoContainer,
  reassignDroppedTools,
  refitMembership,
  removeToolsFromContainers,
  ungroupContainer,
  updateContainer,
} from "@domain/workflow/services/containers";
import { useWorkflowStore } from "@state/workflowStore";
import { useHistoryStore } from "@state/historyStore";
import { useTabStore } from "@state/tabStore";
import { selectedNodeRects } from "./useCanvasAlignment";

const EMPTY: ToolContainer[] = [];

/** The active workflow's tool containers. */
export function useContainers(): ToolContainer[] {
  return useWorkflowStore((s) => s.workflowMeta.containers ?? EMPTY);
}

/** Visible tool nodes as rectangles, using React Flow's measured sizes. */
export function toolNodeRects(nodes: readonly Node[], ids?: ReadonlySet<string>): NodeRect[] {
  return selectedNodeRects(
    nodes
      .filter((n) => n.type === "workflow" && (!ids || ids.has(n.id)))
      .map((n) => ({ ...n, selected: true, hidden: false })),
  );
}

export interface UseCanvasContainersParams {
  getNodes: () => Node[];
  setNodes: (updater: (nodes: Node[]) => Node[]) => void;
}

export interface ToolMove {
  id: string;
  x: number;
  y: number;
}

/**
 * Undoable container actions for the canvas. Each action pushes one history
 * snapshot, then updates `workflowMeta.containers` (and any tool positions).
 */
export function useCanvasContainers({ getNodes, setNodes }: UseCanvasContainersParams) {
  /** Apply a container change (and optional tool moves) as one undo step. */
  const commit = useCallback(
    (next: ToolContainer[], moves: ToolMove[] = []) => {
      const wf = useWorkflowStore.getState();
      useHistoryStore.getState().pushState(wf.tools, wf.wires, wf.workflowMeta);
      for (const m of moves) wf.updateTool(m.id, { x: m.x, y: m.y });
      wf.setContainers(next);
      if (moves.length > 0) {
        const byId = new Map(moves.map((m) => [m.id, m]));
        setNodes((ns) =>
          ns.map((n) => {
            const m = byId.get(n.id);
            return m ? { ...n, position: { x: m.x, y: m.y } } : n;
          }),
        );
      }
      const { activeTabId, markTabDirty } = useTabStore.getState();
      if (activeTabId) markTabDirty(activeTabId);
    },
    [setNodes],
  );

  const current = () => useWorkflowStore.getState().workflowMeta.containers ?? EMPTY;

  /** Group the selected tools into a new container. Returns its id. */
  const groupSelected = useCallback((): string | null => {
    const rects = selectedNodeRects(getNodes());
    if (rects.length === 0) return null;
    const { containers, container } = groupIntoContainer(current(), rects);
    if (!container) return null;
    commit(containers);
    return container.id;
  }, [getNodes, commit]);

  const removeSelectedFromContainers = useCallback(() => {
    const ids = selectedNodeRects(getNodes()).map((r) => r.id);
    const list = current();
    if (!ids.some((id) => list.some((c) => c.toolIds.includes(id)))) return;
    commit(removeToolsFromContainers(list, ids));
  }, [getNodes, commit]);

  const ungroup = useCallback((id: string) => commit(ungroupContainer(current(), id)), [commit]);

  const rename = useCallback(
    (id: string, title: string) => {
      const c = current().find((x) => x.id === id);
      const trimmed = title.trim();
      if (!c || !trimmed || trimmed === c.title) return;
      commit(updateContainer(current(), id, { title: trimmed }));
    },
    [commit],
  );

  const recolor = useCallback(
    (id: string, color: ToolContainerColor) => {
      const c = current().find((x) => x.id === id);
      if (!c || c.color === color) return;
      commit(updateContainer(current(), id, { color }));
    },
    [commit],
  );

  const toggleCollapsed = useCallback(
    (id: string) => {
      const c = current().find((x) => x.id === id);
      if (!c) return;
      const collapsing = !c.collapsed;
      if (collapsing) {
        // Hidden tools must not stay selected, or Delete would remove them unseen.
        const members = new Set(c.toolIds);
        setNodes((ns) => ns.map((n) => (members.has(n.id) && n.selected ? { ...n, selected: false } : n)));
        const selected = useWorkflowStore.getState().selectedTool;
        if (selected && members.has(selected.id)) useWorkflowStore.getState().setSelectedTool(null);
      }
      commit(updateContainer(current(), id, { collapsed: collapsing || undefined }));
    },
    [commit, setNodes],
  );

  const toggleMuted = useCallback(
    (id: string) => {
      const c = current().find((x) => x.id === id);
      if (!c) return;
      commit(updateContainer(current(), id, { muted: !c.muted || undefined }));
    },
    [commit],
  );

  /** Select the container's tools on the canvas (expanding it first if collapsed). */
  const selectMembers = useCallback(
    (id: string) => {
      const c = current().find((x) => x.id === id);
      if (!c) return;
      if (c.collapsed) commit(updateContainer(current(), id, { collapsed: undefined }));
      const members = new Set(c.toolIds);
      setNodes((ns) => ns.map((n) => ({ ...n, selected: members.has(n.id) })));
    },
    [commit, setNodes],
  );

  /** Finish a title-bar drag: container and members move by the same offset. */
  const moveContainer = useCallback(
    (id: string, x: number, y: number) => {
      const list = current();
      const c = list.find((x0) => x0.id === id);
      if (!c) return;
      const dx = x - c.x;
      const dy = y - c.y;
      if (dx === 0 && dy === 0) return;
      const tools = useWorkflowStore.getState().tools;
      const members = new Set(c.toolIds);
      const moves = tools.filter((t) => members.has(t.id)).map((t) => ({ id: t.id, x: t.x + dx, y: t.y + dy }));
      commit(updateContainer(list, id, { x, y }), moves);
    },
    [commit],
  );

  /** Finish a resize: members become the tools inside the new frame. */
  const resizeContainer = useCallback(
    (id: string, width: number, height: number) => {
      const list = current();
      const c = list.find((x0) => x0.id === id);
      if (!c || (c.width === width && c.height === height)) return;
      const resized = updateContainer(list, id, { width, height });
      commit(c.collapsed ? resized : refitMembership(resized, id, toolNodeRects(getNodes())));
    },
    [commit, getNodes],
  );

  /**
   * After tools are dragged on the canvas, update which container they are
   * in. Part of the drag's own undo step, so no extra history entry.
   */
  const onToolsDropped = useCallback(() => {
    const list = current();
    if (list.length === 0) return;
    const rects = selectedNodeRects(getNodes());
    if (rects.length === 0) return;
    const next = reassignDroppedTools(list, rects);
    if (next.some((c, i) => c !== list[i])) useWorkflowStore.getState().setContainers(next);
  }, [getNodes]);

  return {
    groupSelected,
    removeSelectedFromContainers,
    ungroup,
    rename,
    recolor,
    toggleCollapsed,
    toggleMuted,
    selectMembers,
    moveContainer,
    resizeContainer,
    onToolsDropped,
  } as const;
}

export type CanvasContainerActions = ReturnType<typeof useCanvasContainers>;
