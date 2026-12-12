import { useState, useCallback, useRef, useEffect } from 'react';

interface ResizablePanelProps {
  children: React.ReactNode;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  className?: string;
  /**
   * Panels that share a key share their width, so swapping one panel for
   * another in the same slot (tool palette and tool settings) keeps the size
   * the user chose.
   */
  widthKey?: string;
  /** Accessible name for the resize handle. */
  handleLabel?: string;
}

/** Keyboard step for the resize handle; Shift moves four steps. */
export const RESIZE_STEP = 16;
/** The panel never takes more than this share of the window. */
export const MAX_WINDOW_SHARE = 0.6;

const sharedWidths = new Map<string, number>();

/** Test hook: forget remembered widths. */
export function resetPanelWidths(): void {
  sharedWidths.clear();
}

function windowLimit(minWidth: number, maxWidth: number): number {
  const byWindow = typeof window === 'undefined' ? maxWidth : Math.floor(window.innerWidth * MAX_WINDOW_SHARE);
  return Math.max(minWidth, Math.min(maxWidth, byWindow));
}

export default function ResizablePanel({
  children,
  defaultWidth,
  minWidth,
  maxWidth,
  className = '',
  widthKey,
  handleLabel = 'Resize panel',
}: ResizablePanelProps) {
  const [width, setWidthState] = useState(() => {
    const remembered = widthKey ? sharedWidths.get(widthKey) : undefined;
    return Math.min(Math.max(remembered ?? defaultWidth, minWidth), windowLimit(minWidth, maxWidth));
  });
  const [isResizing, setIsResizing] = useState(false);
  const [limit, setLimit] = useState(() => windowLimit(minWidth, maxWidth));
  const panelRef = useRef<HTMLDivElement>(null);

  const setWidth = useCallback(
    (next: number) => {
      const clamped = Math.round(Math.min(Math.max(next, minWidth), windowLimit(minWidth, maxWidth)));
      if (widthKey) sharedWidths.set(widthKey, clamped);
      setWidthState(clamped);
    },
    [minWidth, maxWidth, widthKey],
  );

  // Keep the panel inside the window when the window shrinks.
  useEffect(() => {
    const onResize = () => {
      const next = windowLimit(minWidth, maxWidth);
      setLimit(next);
      setWidthState((w) => Math.min(w, next));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [minWidth, maxWidth]);

  const widthAt = useCallback((clientX: number) => {
    const left = panelRef.current?.getBoundingClientRect().left ?? 0;
    return clientX - left;
  }, []);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
  }, []);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    e.preventDefault();
    setIsResizing(true);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const step = e.shiftKey ? RESIZE_STEP * 4 : RESIZE_STEP;
      if (e.key === 'ArrowLeft') setWidth(width - step);
      else if (e.key === 'ArrowRight') setWidth(width + step);
      else if (e.key === 'Home') setWidth(minWidth);
      else if (e.key === 'End') setWidth(maxWidth);
      else return;
      e.preventDefault();
    },
    [width, minWidth, maxWidth, setWidth],
  );

  const handleMouseMove = useCallback(
    (e: MouseEvent) => {
      if (!isResizing) return;
      setWidth(widthAt(e.clientX));
    },
    [isResizing, setWidth, widthAt],
  );

  const handleTouchMove = useCallback(
    (e: TouchEvent) => {
      if (!isResizing) return;
      const touch = e.touches[0];
      if (touch) setWidth(widthAt(touch.clientX));
    },
    [isResizing, setWidth, widthAt],
  );

  const handleEnd = useCallback(() => {
    setIsResizing(false);
  }, []);

  useEffect(() => {
    if (isResizing) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleEnd);
      document.addEventListener('touchmove', handleTouchMove, { passive: false });
      document.addEventListener('touchend', handleEnd);
      document.addEventListener('touchcancel', handleEnd);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      return () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleEnd);
        document.removeEventListener('touchmove', handleTouchMove);
        document.removeEventListener('touchend', handleEnd);
        document.removeEventListener('touchcancel', handleEnd);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };
    }
  }, [isResizing, handleMouseMove, handleEnd, handleTouchMove]);

  return (
    <div
      ref={panelRef}
      className={`relative shrink-0 ${className}`}
      style={{ width: `${width}px` }}
    >
      {children}

      {/* Resize handle: drag, use the arrow keys, or double-click to reset. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={handleLabel}
        aria-valuemin={minWidth}
        aria-valuemax={limit}
        aria-valuenow={width}
        tabIndex={0}
        className={`absolute top-0 right-0 w-2 h-full cursor-col-resize transition-colors border-r-2 border-transparent hover:border-theme-border-primary focus-visible:outline-none focus-visible:border-theme-border-focus ${
          isResizing ? 'border-theme-border-primary' : 'border-theme-border-secondary'
        }`}
        onMouseDown={handleMouseDown}
        onTouchStart={handleTouchStart}
        onKeyDown={handleKeyDown}
        onDoubleClick={() => setWidth(defaultWidth)}
        title="Drag to resize. Double-click to reset."
      >
        {/* Visual indicator */}
        <div className="absolute top-1/2 right-0.5 transform -translate-y-1/2 w-1 h-6 flex items-center justify-center">
          <div className="w-px h-4 bg-theme-border-primary rounded opacity-60"></div>
        </div>
      </div>
    </div>
  );
}
