import React from 'react';
import { Controls, ControlButton } from '@xyflow/react';

interface Props {
  minimapVisible: boolean;
  minimapPosition: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  snapToGrid: boolean;
  onToggleMinimap: () => void;
  onToggleSnap: () => void;
  /** Settings summaries under each tool (View setting) */
  summariesVisible?: boolean;
  onToggleSummaries?: () => void;
  onContextMenuMinimap: (e: React.MouseEvent) => void;
  minimapButtonRef: React.RefObject<HTMLDivElement | null>;
  actionsButtonRef?: React.RefObject<HTMLDivElement | null>;
  onActionsClick?: (e: React.MouseEvent) => void;
  arrangeButtonRef?: React.RefObject<HTMLDivElement | null>;
  onArrangeClick?: (e: React.MouseEvent) => void;
  children?: React.ReactNode;
}

export const CanvasControls: React.FC<Props> = ({ minimapVisible, minimapPosition, snapToGrid, onToggleMinimap, onToggleSnap, summariesVisible, onToggleSummaries, onContextMenuMinimap, minimapButtonRef, actionsButtonRef, onActionsClick, arrangeButtonRef, onArrangeClick, children }) => (
  <Controls showInteractive={false} position={minimapPosition}>
    <div ref={minimapButtonRef}>
      <ControlButton
        onClick={onToggleMinimap}
        onContextMenu={onContextMenuMinimap}
        title={minimapVisible ? 'Hide minimap (Right-click for position)' : 'Show minimap (Right-click for position)'}
        aria-label={minimapVisible ? 'Hide minimap' : 'Show minimap'}
        aria-pressed={minimapVisible}
        style={{
          backgroundColor: minimapVisible ? 'var(--color-canvas-controls-btn-bg-active)' : undefined,
          color: minimapVisible ? 'var(--color-canvas-controls-btn-text-active)' : undefined,
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <rect x="3" y="3" width="18" height="18" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
          <rect x="7" y="7" width="4" height="4" fill="currentColor" />
          <rect x="13" y="13" width="4" height="4" fill="currentColor" />
        </svg>
      </ControlButton>
    </div>
    <ControlButton
      onClick={onToggleSnap}
      title={snapToGrid ? 'Disable snap to grid' : 'Enable snap to grid'}
      style={{
        backgroundColor: snapToGrid ? 'var(--color-canvas-controls-btn-bg-active)' : undefined,
        color: snapToGrid ? 'var(--color-canvas-controls-btn-text-active)' : undefined,
      }}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
        <path d="M3 3h2v2H3V3zm4 0h2v2H7V3zm4 0h2v2h-2V3zm4 0h2v2h-2V3zm4 0h2v2h-2V3zM3 7h2v2H3V7zm4 0h2v2H7V7zm4 0h2v2h-2V7zm4 0h2v2h-2V7zm4 0h2v2h-2V7zM3 11h2v2H3v-2zm4 0h2v2H7v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2zM3 15h2v2H3v-2zm4 0h2v2H7v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2zM3 19h2v2H3v-2zm4 0h2v2H7v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2z" />
      </svg>
    </ControlButton>
    {onToggleSummaries && (
      <ControlButton
        onClick={onToggleSummaries}
        title={summariesVisible ? 'Hide settings summaries under tools' : 'Show settings summaries under tools'}
        aria-label="Show settings summaries"
        aria-pressed={summariesVisible === true}
        style={{
          backgroundColor: summariesVisible ? 'var(--color-canvas-controls-btn-bg-active)' : undefined,
          color: summariesVisible ? 'var(--color-canvas-controls-btn-text-active)' : undefined,
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <rect x="5" y="1.5" width="6" height="6" rx="1.25" />
          <path d="M2.5 10.5h11M4.5 13.5h7" />
        </svg>
      </ControlButton>
    )}
    <div ref={actionsButtonRef}>
      <ControlButton
        onClick={onActionsClick}
        title="Actions (Copy, Cut, Paste, Delete)"
        aria-label="Canvas actions"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M3 6h18v2H3V6zm0 5h18v2H3v-2zm0 5h18v2H3v-2z" />
        </svg>
      </ControlButton>
    </div>
    {onArrangeClick && (
      <div ref={arrangeButtonRef}>
        <ControlButton
          onClick={onArrangeClick}
          title="Arrange: align, distribute, auto layout"
          aria-label="Arrange tools"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" strokeWidth="1.25">
            <path d="M3 2v12" />
            <rect x="5" y="4" width="8" height="3" />
            <rect x="5" y="9" width="5" height="3" />
          </svg>
        </ControlButton>
      </div>
    )}
    {children}
  </Controls>
);
