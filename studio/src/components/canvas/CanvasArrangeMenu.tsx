import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { AlignMode, DistributeAxis } from '@domain/workflow/services/alignment';
import { MIN_ALIGN_COUNT, MIN_DISTRIBUTE_COUNT } from '@domain/workflow/services/alignment';

interface Props {
  open: boolean;
  coords: { x: number; y: number } | null;
  selectedCount: number;
  onAlign: (mode: AlignMode) => void;
  onDistribute: (axis: DistributeAxis) => void;
  onAutoLayout: () => void;
  onClose: () => void;
}

/** 16px glyphs: a guide line and two bars aligned to it. */
const ALIGN_ICONS: Record<AlignMode, React.ReactNode> = {
  left: <><path d="M3 2v12" /><rect x="5" y="4" width="8" height="3" /><rect x="5" y="9" width="5" height="3" /></>,
  center: <><path d="M8 2v12" /><rect x="3" y="4" width="10" height="3" /><rect x="5" y="9" width="6" height="3" /></>,
  right: <><path d="M13 2v12" /><rect x="3" y="4" width="8" height="3" /><rect x="6" y="9" width="5" height="3" /></>,
  top: <><path d="M2 3h12" /><rect x="4" y="5" width="3" height="8" /><rect x="9" y="5" width="3" height="5" /></>,
  middle: <><path d="M2 8h12" /><rect x="4" y="3" width="3" height="10" /><rect x="9" y="5" width="3" height="6" /></>,
  bottom: <><path d="M2 13h12" /><rect x="4" y="3" width="3" height="8" /><rect x="9" y="6" width="3" height="5" /></>,
};

const DISTRIBUTE_ICONS: Record<DistributeAxis, React.ReactNode> = {
  horizontal: <><path d="M2 2v12M14 2v12" /><rect x="6.5" y="5" width="3" height="6" /></>,
  vertical: <><path d="M2 2h12M2 14h12" /><rect x="5" y="6.5" width="6" height="3" /></>,
};

const ALIGN_LABELS: Record<AlignMode, string> = {
  left: 'Align left edges',
  center: 'Align horizontal centers',
  right: 'Align right edges',
  top: 'Align top edges',
  middle: 'Align vertical centers',
  bottom: 'Align bottom edges',
};

const DISTRIBUTE_LABELS: Record<DistributeAxis, string> = {
  horizontal: 'Distribute horizontally',
  vertical: 'Distribute vertically',
};

function Glyph({ children }: { children: React.ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" strokeWidth="1.25" aria-hidden>
      {children}
    </svg>
  );
}

/**
 * Popover with alignment, even distribution and auto layout for the current
 * selection. Opened from the canvas controls or the canvas context menu.
 */
export const CanvasArrangeMenu: React.FC<Props> = ({ open, coords, selectedCount, onAlign, onDistribute, onAutoLayout, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open || !coords) return null;

  const canAlign = selectedCount >= MIN_ALIGN_COUNT;
  const canDistribute = selectedCount >= MIN_DISTRIBUTE_COUNT;
  const buttonClass =
    'flex items-center justify-center w-8 h-8 rounded text-theme-text-primary hover:bg-theme-bg-hover disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-border-focus';

  const act = (fn: () => void) => () => { fn(); onClose(); };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="Arrange tools"
      style={{
        position: 'fixed',
        left: coords.x,
        top: coords.y,
        zIndex: 10000,
        background: 'var(--color-canvas-controls-bg)',
        border: '1px solid var(--color-canvas-controls-border)',
        borderRadius: 6,
        boxShadow: 'var(--color-canvas-controls-shadow)',
        padding: 8,
        width: 168,
      }}
    >
      <div className="mb-1 text-[11px] text-theme-text-tertiary">Align</div>
      <div className="grid grid-cols-3 gap-1 mb-2">
        {(Object.keys(ALIGN_ICONS) as AlignMode[]).map((mode) => (
          <button key={mode} type="button" className={buttonClass} disabled={!canAlign}
            aria-label={ALIGN_LABELS[mode]} title={ALIGN_LABELS[mode]} onClick={act(() => onAlign(mode))}>
            <Glyph>{ALIGN_ICONS[mode]}</Glyph>
          </button>
        ))}
      </div>
      <div className="mb-1 text-[11px] text-theme-text-tertiary">Distribute</div>
      <div className="flex gap-1 mb-2">
        {(Object.keys(DISTRIBUTE_ICONS) as DistributeAxis[]).map((axis) => (
          <button key={axis} type="button" className={buttonClass} disabled={!canDistribute}
            aria-label={DISTRIBUTE_LABELS[axis]} title={DISTRIBUTE_LABELS[axis]} onClick={act(() => onDistribute(axis))}>
            <Glyph>{DISTRIBUTE_ICONS[axis]}</Glyph>
          </button>
        ))}
      </div>
      {!canAlign && (
        <p className="mb-2 text-[11px] leading-snug text-theme-text-tertiary">Select two or more tools to align them, three or more to distribute.</p>
      )}
      <button
        type="button"
        onClick={act(onAutoLayout)}
        className="w-full px-2 py-1 text-left text-xs rounded text-theme-text-primary hover:bg-theme-bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-border-focus"
      >
        Auto layout workflow
      </button>
    </div>,
    document.body,
  );
};
