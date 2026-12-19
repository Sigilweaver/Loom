/**
 * CanvasComments - renders tool labels, comments and settings summaries as a
 * viewport-space overlay.
 *
 * Instead of embedding the text inside the React Flow node (which constrains
 * it to the node's 60×60 bounding box), we render it in a separate layer
 * that applies the same viewport transform. This means:
 *   - Text zooms/pans with the canvas naturally
 *   - No overflow/clipping fights with React Flow's node wrapper
 *   - Width, height, and alignment settings work without constraint
 *   - The minimap only sees the 60×60 node rectangles (not the text), and
 *     nodes, handles and wires keep their size and place whatever the text
 *
 * Under each tool's name the label shows the user's own comment, then a
 * one-line summary of the tool's settings (or "Not set up"). The layer is
 * hidden from screen readers and ignores the pointer: the tool node carries
 * the same text, in full, as its tooltip and accessible description.
 */

import { memo, useMemo } from 'react';
import { useNodes, useViewport } from '@xyflow/react';
import { useSettingsStore } from '@state/settingsStore';
import { truncateSummary } from '@domain/workflow/services/toolSummary';
import type { Tool, ToolDefinition } from '@domain/workflow/entities/workflow';
import { NOT_SET_UP_TEXT, resolveToolLabelText } from './toolLabelText';

const NODE_SIZE = 60;
const LABEL_GAP = 4; // px gap between node bottom and label top

interface NodeData {
  tool: Tool;
  definition: ToolDefinition;
}

/** Category → border color mapping (mirrors WorkflowNode) */
function getCategoryColor(category: string): string {
  switch (category) {
    case 'connect': return 'var(--color-tool-connect)';
    case 'compute': return 'var(--color-tool-compute)';
    case 'reshape': return 'var(--color-tool-reshape)';
    case 'combine': return 'var(--color-tool-combine)';
    default: return 'var(--color-tool-default)';
  }
}

/** Single tool label: name, the user's comment and the settings summary */
const ToolLabel = memo(function ToolLabel({
  x,
  y,
  name,
  comment,
  summary,
  categoryColor,
  maxWidth,
  maxHeight,
  alignment,
  muted = false,
}: {
  x: number;
  y: number;
  name: string;
  comment: string | null;
  /** null: hidden; "": the tool is not set up */
  summary: string | null;
  categoryColor: string;
  maxWidth: number;
  maxHeight: number;
  alignment: 'left' | 'center' | 'right';
  muted?: boolean;
}) {
  return (
    <div
      data-tool-label
      style={{
        position: 'absolute',
        // Center the label horizontally on the node
        left: x + NODE_SIZE / 2,
        top: y + NODE_SIZE + LABEL_GAP,
        transform: 'translateX(-50%)',
        // Sizing: as wide as the text, up to the max width
        width: 'max-content',
        maxWidth: maxWidth,
        minWidth: NODE_SIZE,
        boxSizing: 'border-box',
        // Appearance
        backgroundColor: 'var(--color-surface-elevated)',
        borderColor: categoryColor,
        borderWidth: 1,
        borderStyle: 'solid',
        borderRadius: 4,
        padding: '2px 6px',
        pointerEvents: 'none',
        opacity: muted ? 0.45 : 1,
      }}
    >
      <div
        style={{
          fontSize: 10,
          fontWeight: 500,
          textAlign: 'center',
          color: 'var(--color-text-primary)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {name}
      </div>
      {comment && (
        <div
          data-tool-comment
          style={{
            fontSize: 9,
            lineHeight: 1.3,
            color: 'var(--color-text-secondary)',
            textAlign: alignment,
            maxHeight: maxHeight,
            overflow: 'hidden',
            wordBreak: 'break-word',
          }}
        >
          {comment}
        </div>
      )}
      {summary !== null && (
        <div
          data-tool-summary
          style={{
            fontSize: 9,
            lineHeight: 1.3,
            color: 'var(--color-text-tertiary)',
            fontStyle: summary ? undefined : 'italic',
            opacity: summary ? 1 : 0.8,
            textAlign: alignment,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {summary ? truncateSummary(summary) : NOT_SET_UP_TEXT}
        </div>
      )}
    </div>
  );
});

function CanvasComments() {
  const nodes = useNodes();
  const viewport = useViewport();
  const commentsSettings = useSettingsStore((s) => s.comments);
  const summariesVisible = useSettingsStore((s) => s.ui.showToolSummaries);

  // Build label data from nodes. Summaries are remembered per tool config,
  // and ToolLabel is memoised, so a drag or an edit to one tool only redraws
  // the labels whose text or place changed.
  const labels = useMemo(() => {
    const visibility = { commentsVisible: commentsSettings.visible, summariesVisible };
    return nodes.filter((node) => node.type === 'workflow' && !node.hidden).map((node) => {
      const { tool, definition } = node.data as unknown as NodeData;
      const { comment, summary } = resolveToolLabelText(tool, visibility);
      return {
        id: node.id,
        x: node.position.x,
        y: node.position.y,
        name: definition.name,
        comment,
        summary,
        categoryColor: getCategoryColor(definition.category),
        muted: node.className?.includes('loom-tool-muted') ?? false,
      };
    });
  }, [nodes, commentsSettings.visible, summariesVisible]);

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: 0,
        height: 0,
        // Apply the same viewport transform as React Flow's node layer
        // so our labels zoom/pan in sync with nodes
        transformOrigin: '0 0',
        transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
        pointerEvents: 'none',
        zIndex: 5, // above background dots, below nodes (nodes are z-index 0+ individually)
      }}
    >
      {labels.map((label) => (
        <ToolLabel
          key={label.id}
          x={label.x}
          y={label.y}
          name={label.name}
          comment={label.comment}
          summary={label.summary}
          categoryColor={label.categoryColor}
          maxWidth={commentsSettings.maxWidth}
          maxHeight={commentsSettings.maxHeight}
          alignment={commentsSettings.alignment}
          muted={label.muted}
        />
      ))}
    </div>
  );
}

export default memo(CanvasComments);
