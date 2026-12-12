import { useCallback } from 'react';
import type { Node, Edge } from '@xyflow/react';
import type { Tool } from '@domain/workflow/entities/workflow';

export interface UseCanvasKeyboardParams {
  isFirefox: boolean;
  setNodes: React.Dispatch<React.SetStateAction<Node[]>>;
  setEdges: React.Dispatch<React.SetStateAction<Edge[]>>;
  onToolSelect: ((tool: Tool | null) => void) | undefined;
  doCopy: () => void;
  doCut: () => void;
  doPaste: () => void;
  moveSelectedNodes: (e: React.KeyboardEvent) => boolean;
  /** Ctrl/Cmd+G: group the selected tools into a container. */
  onGroup?: () => void;
  /** Ctrl/Cmd+Shift+G: take the selected tools out of their container. */
  onUngroup?: () => void;
}

export function useCanvasKeyboard({ isFirefox, setNodes, setEdges, onToolSelect, doCopy, doCut, doPaste, moveSelectedNodes, onGroup, onUngroup }: UseCanvasKeyboardParams) {
  return useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const isTyping = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (isTyping) return;
    // Menus open from the canvas (add a tool, wire actions) are portalled out of the
    // canvas, but React still bubbles their key presses here. Leave those keys to
    // the menu, so arrow keys, Escape and Ctrl+A don't also act on the canvas.
    if (target && e.currentTarget && !e.currentTarget.contains(target)) return;
    
    // Try arrow key movement first
    if (moveSelectedNodes(e)) return;
    
    if (e.key === 'Escape') {
      setNodes(ns => ns.map(n => ({ ...n, selected: false })));
      setEdges(es => es.map(edge => ({ ...edge, selected: false })));
      onToolSelect?.(null);
      return;
    }
    // Alt combinations are app commands (Ctrl+Alt+X toggles the code viewer), not clipboard.
    if (e.altKey) return;
    if ((e.key === 'g' || e.key === 'G') && (e.ctrlKey || e.metaKey)) {
      const handler = e.shiftKey ? onUngroup : onGroup;
      if (handler) {
        e.preventDefault();
        handler();
      }
      return;
    }
    const isCopy = (e.key === 'c' || e.key === 'C') && (e.ctrlKey || e.metaKey);
    const isCut = (e.key === 'x' || e.key === 'X') && (e.ctrlKey || e.metaKey);
    const isPaste = (e.key === 'v' || e.key === 'V') && (e.ctrlKey || e.metaKey);
    const isSelectAll = (e.key === 'a' || e.key === 'A') && (e.ctrlKey || e.metaKey);
    if (!(isCopy || isCut || isPaste || isSelectAll)) return;
    if (isPaste && isFirefox) { return; }
    e.preventDefault();
    if (isSelectAll) {
      // Tools hidden in a collapsed container stay unselected.
      setNodes(ns => ns.map(n => ({ ...n, selected: !n.hidden })));
      onToolSelect?.(null);
      return;
    }
    if (isCopy) doCopy();
    if (isCut) doCut();
    if (isPaste) doPaste();
  }, [isFirefox, setNodes, setEdges, onToolSelect, doCopy, doCut, doPaste, moveSelectedNodes, onGroup, onUngroup]);
}
