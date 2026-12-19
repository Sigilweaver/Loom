import { useEffect, useRef } from 'react';
import type { Node } from '@xyflow/react';

/**
 * Guarded, diff-aware node resync to avoid selection flicker during drags/lasso.
 * Returns a ref you can flip true/false on pointer down/up.
 */
export function useNodeResync(nodes: Node[], setNodes: (updater: (curr: Node[]) => Node[]) => void) {
  const isPointerDownRef = useRef(false);

  useEffect(() => {
    setNodes(curr => {
      if (isPointerDownRef.current) return curr;
      const sel = new Map(curr.map(n => [n.id, n.selected]));
      const currMap = new Map(curr.map(n => [n.id, n]));
      const next = nodes.map(n => {
        const prev = currMap.get(n.id);
        if (prev) {
          const selected = sel.get(n.id) || false;
          const samePos = prev.position.x === n.position.x && prev.position.y === n.position.y;
          const sameType = prev.type === n.type;
          if (!(samePos && sameType)) return { ...n, selected };
          // Nothing changed: keep the very same node so React Flow does not
          // redraw it (typing in one tool's settings redraws only that tool).
          const keptSelected = selected && !n.hidden;
          if (
            prev.data === n.data &&
            !!prev.selected === keptSelected &&
            !!prev.hidden === !!n.hidden &&
            prev.className === n.className
          ) {
            return prev;
          }
          // Keep React Flow's own node state (measured size and so on) but take
          // the container-driven visibility and styling from the new node.
          const kept: Node = { ...prev, data: n.data, selected: keptSelected };
          if (n.hidden) kept.hidden = true; else delete kept.hidden;
          if (n.className) kept.className = n.className; else delete kept.className;
          return kept;
        }
        return { ...n, selected: false };
      });
      const unchanged = next.length === curr.length && next.every((node, i) => node === curr[i]);
      return unchanged ? curr : next;
    });
  }, [nodes, setNodes]);

  return isPointerDownRef;
}
