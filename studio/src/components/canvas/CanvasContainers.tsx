/**
 * CanvasContainers - titled, resizable, color-coded frames that group tools.
 *
 * Rendered as two viewport-space layers, like CanvasComments, instead of as
 * React Flow nodes, so the rest of the canvas can keep treating every node
 * as a tool:
 *   - the frame bodies sit below the React Flow renderer (z-index 3) and take
 *     no pointer events, so lasso selection and panning work through them;
 *   - the title bars and resize grips sit above it (z-index 5) and handle
 *     dragging, renaming, collapsing and the container menu.
 */
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useViewport, type Node } from '@xyflow/react';
import { ChevronDown, ChevronRight, MoreHorizontal } from 'lucide-react';
import type { ToolContainer, ToolContainerColor } from '@domain/workflow/entities/workflow';
import {
  CONTAINER_COLORS,
  CONTAINER_COLOR_LABELS,
  CONTAINER_COLOR_VALUES,
  CONTAINER_HEADER_HEIGHT,
  CONTAINER_MIN_HEIGHT,
  CONTAINER_MIN_WIDTH,
} from '@domain/workflow/services/containers';
import { useContainers, type CanvasContainerActions } from './hooks/useCanvasContainers';

const DRAG_THRESHOLD_PX = 3;

type Gesture =
  | { kind: 'move'; id: string; dx: number; dy: number }
  | { kind: 'resize'; id: string; width: number; height: number };

interface Props {
  actions: CanvasContainerActions;
  getNodes: () => Node[];
  setNodes: (updater: (nodes: Node[]) => Node[]) => void;
  snap: (x: number, y: number) => { x: number; y: number };
  /** Id of a container whose title should open for renaming (for example right after grouping). */
  renameRequest?: string | null;
  onRenameRequestHandled?: () => void;
}

function hexWithAlpha(hex: string, alpha: number): string {
  const a = Math.round(alpha * 255).toString(16).padStart(2, '0');
  return `${hex}${a}`;
}

/** Frame geometry with any in-progress gesture applied. */
function liveGeometry(c: ToolContainer, gesture: Gesture | null) {
  let { x, y, width, height } = c;
  if (gesture?.id === c.id) {
    if (gesture.kind === 'move') {
      x += gesture.dx;
      y += gesture.dy;
    } else {
      width = gesture.width;
      height = gesture.height;
    }
  }
  return { x, y, width, height: c.collapsed ? CONTAINER_HEADER_HEIGHT : height };
}

interface MenuState {
  id: string;
  x: number;
  y: number;
}

function CanvasContainers({ actions, getNodes, setNodes, snap, renameRequest, onRenameRequestHandled }: Props) {
  const containers = useContainers();
  const viewport = useViewport();
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);

  useEffect(() => {
    if (renameRequest) {
      setRenaming(renameRequest);
      onRenameRequestHandled?.();
    }
  }, [renameRequest, onRenameRequestHandled]);

  const zoomRef = useRef(viewport.zoom);
  zoomRef.current = viewport.zoom;

  /** Drag the title bar: the frame and its tools follow the pointer. */
  const startMove = useCallback(
    (e: React.PointerEvent, c: ToolContainer) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const target = e.currentTarget as HTMLElement;
      target.setPointerCapture?.(e.pointerId);
      const startX = e.clientX;
      const startY = e.clientY;
      const members = new Set(c.toolIds);
      const origin = new Map<string, { x: number; y: number }>();
      getNodes().forEach((n) => { if (members.has(n.id)) origin.set(n.id, { ...n.position }); });
      let moved = false;
      let last = { dx: 0, dy: 0 };

      const onMove = (ev: PointerEvent) => {
        const dxPx = ev.clientX - startX;
        const dyPx = ev.clientY - startY;
        if (!moved && Math.hypot(dxPx, dyPx) < DRAG_THRESHOLD_PX) return;
        moved = true;
        last = { dx: dxPx / zoomRef.current, dy: dyPx / zoomRef.current };
        setGesture({ kind: 'move', id: c.id, ...last });
        setNodes((ns) =>
          ns.map((n) => {
            const o = origin.get(n.id);
            return o ? { ...n, position: { x: o.x + last.dx, y: o.y + last.dy } } : n;
          }),
        );
      };
      const restoreOrigin = () => {
        if (origin.size === 0) return;
        setNodes((ns) =>
          ns.map((n) => {
            const o = origin.get(n.id);
            return o ? { ...n, position: { x: o.x, y: o.y } } : n;
          }),
        );
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        setGesture(null);
      };
      const onCancel = () => {
        cleanup();
        if (moved) restoreOrigin();
      };
      const onUp = () => {
        cleanup();
        if (!moved) return;
        const snapped = snap(c.x + last.dx, c.y + last.dy);
        const targetX = Math.round(snapped.x);
        const targetY = Math.round(snapped.y);
        if (targetX === c.x && targetY === c.y) {
          restoreOrigin();
          return;
        }
        actions.moveContainer(c.id, targetX, targetY);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    },
    [actions, getNodes, setNodes, snap],
  );

  /** Drag the corner grip to resize; membership follows the new frame. */
  const startResize = useCallback(
    (e: React.PointerEvent, c: ToolContainer) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      const startX = e.clientX;
      const startY = e.clientY;
      let resized = false;
      let size = { width: c.width, height: c.height };
      const onMove = (ev: PointerEvent) => {
        resized = true;
        size = {
          width: Math.max(CONTAINER_MIN_WIDTH, c.width + (ev.clientX - startX) / zoomRef.current),
          height: Math.max(CONTAINER_MIN_HEIGHT, c.height + (ev.clientY - startY) / zoomRef.current),
        };
        setGesture({ kind: 'resize', id: c.id, ...size });
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        setGesture(null);
      };
      const onCancel = () => {
        cleanup();
      };
      const onUp = () => {
        cleanup();
        if (!resized) return;
        const corner = snap(c.x + size.width, c.y + size.height);
        actions.resizeContainer(
          c.id,
          Math.max(CONTAINER_MIN_WIDTH, Math.round(corner.x - c.x)),
          Math.max(CONTAINER_MIN_HEIGHT, Math.round(corner.y - c.y)),
        );
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    },
    [actions, snap],
  );

  if (containers.length === 0) return null;

  const transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`;
  const layerStyle: React.CSSProperties = {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 0,
    height: 0,
    transformOrigin: '0 0',
    transform,
  };
  const menuContainer = menu ? containers.find((c) => c.id === menu.id) ?? null : null;

  return (
    <>
      {/* Frame bodies: below the renderer, never intercept pointer events. */}
      <div data-testid="container-bodies" style={{ ...layerStyle, zIndex: 3, pointerEvents: 'none' }} aria-hidden>
        {containers.map((c) => {
          const g = liveGeometry(c, gesture);
          const hue = CONTAINER_COLOR_VALUES[c.color];
          return (
            <div
              key={c.id}
              style={{
                position: 'absolute',
                left: g.x,
                top: g.y,
                width: g.width,
                height: g.height,
                borderRadius: 8,
                border: `1.5px ${c.muted ? 'dashed' : 'solid'} ${hexWithAlpha(hue, c.muted ? 0.6 : 0.85)}`,
                background: hexWithAlpha(hue, c.muted ? 0.04 : 0.08),
              }}
            />
          );
        })}
      </div>

      {/* Title bars and grips: above the renderer, interactive. */}
      <div style={{ ...layerStyle, zIndex: 5, pointerEvents: 'none' }}>
        {containers.map((c) => {
          const g = liveGeometry(c, gesture);
          const hue = CONTAINER_COLOR_VALUES[c.color];
          const openMenuAt = (x: number, y: number) => setMenu({ id: c.id, x, y });
          return (
            <React.Fragment key={c.id}>
              <div
                role="group"
                aria-label={`Container ${c.title}${c.collapsed ? ', collapsed' : ''}${c.muted ? ', muted' : ''}`}
                data-container-id={c.id}
                className="nodrag nopan"
                onPointerDown={(e) => startMove(e, c)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openMenuAt(e.clientX, e.clientY);
                }}
                onDoubleClick={() => setRenaming(c.id)}
                style={{
                  position: 'absolute',
                  left: g.x,
                  top: g.y,
                  width: g.width,
                  height: CONTAINER_HEADER_HEIGHT,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '0 4px 0 2px',
                  borderRadius: c.collapsed ? 8 : '8px 8px 0 0',
                  background: hexWithAlpha(hue, c.muted ? 0.14 : 0.22),
                  borderBottom: c.collapsed ? undefined : `1px solid ${hexWithAlpha(hue, 0.4)}`,
                  cursor: gesture?.id === c.id && gesture.kind === 'move' ? 'grabbing' : 'grab',
                  pointerEvents: 'auto',
                  userSelect: 'none',
                  boxSizing: 'border-box',
                }}
              >
                <button
                  type="button"
                  aria-label={c.collapsed ? `Expand ${c.title}` : `Collapse ${c.title}`}
                  aria-expanded={!c.collapsed}
                  title={c.collapsed ? 'Expand' : 'Collapse'}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => actions.toggleCollapsed(c.id)}
                  className="flex items-center justify-center w-6 h-6 rounded text-theme-text-secondary hover:text-theme-text-primary hover:bg-theme-bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-border-focus"
                >
                  {c.collapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
                <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: hue, flexShrink: 0 }} />
                {renaming === c.id ? (
                  <RenameInput
                    initial={c.title}
                    onDone={(title) => {
                      setRenaming(null);
                      if (title !== null) actions.rename(c.id, title);
                    }}
                  />
                ) : (
                  <span
                    className="flex-1 min-w-0 text-xs font-medium truncate text-theme-text-primary"
                    title={`${c.title} (double-click to rename)`}
                  >
                    {c.title}
                  </span>
                )}
                {c.muted && (
                  <span className="px-1 text-[10px] rounded bg-theme-bg-secondary text-theme-text-secondary">Muted</span>
                )}
                {c.collapsed && (
                  <span className="text-[10px] text-theme-text-tertiary whitespace-nowrap">
                    {c.toolIds.length} {c.toolIds.length === 1 ? 'tool' : 'tools'}
                  </span>
                )}
                <button
                  type="button"
                  aria-label={`Container options for ${c.title}`}
                  aria-haspopup="menu"
                  title="Container options"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    openMenuAt(r.left, r.bottom + 2);
                  }}
                  className="flex items-center justify-center w-6 h-6 rounded text-theme-text-secondary hover:text-theme-text-primary hover:bg-theme-bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-border-focus"
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                </button>
              </div>
              {!c.collapsed && (
                <div
                  role="separator"
                  aria-label={`Resize ${c.title}`}
                  className="nodrag nopan"
                  onPointerDown={(e) => startResize(e, c)}
                  style={{
                    position: 'absolute',
                    left: g.x + g.width - 14,
                    top: g.y + g.height - 14,
                    width: 14,
                    height: 14,
                    cursor: 'nwse-resize',
                    pointerEvents: 'auto',
                    borderRight: `2px solid ${hexWithAlpha(hue, 0.9)}`,
                    borderBottom: `2px solid ${hexWithAlpha(hue, 0.9)}`,
                    borderBottomRightRadius: 8,
                  }}
                />
              )}
            </React.Fragment>
          );
        })}
      </div>

      {menu && menuContainer && (
        <ContainerMenu
          container={menuContainer}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          onRename={() => setRenaming(menuContainer.id)}
          actions={actions}
        />
      )}
    </>
  );
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (title: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(title);
  };
  return (
    <input
      ref={ref}
      aria-label="Container title"
      value={value}
      maxLength={80}
      onChange={(e) => setValue(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(value);
        if (e.key === 'Escape') finish(null);
      }}
      onBlur={() => finish(value)}
      className="flex-1 min-w-0 h-5 px-1 text-xs rounded border border-theme-border-focus bg-theme-bg-input text-theme-text-primary focus:outline-none"
    />
  );
}

interface MenuProps {
  container: ToolContainer;
  x: number;
  y: number;
  onClose: () => void;
  onRename: () => void;
  actions: CanvasContainerActions;
}

function ContainerMenu({ container: c, x, y, onClose, onRename, actions }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as globalThis.Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const run = (fn: () => void) => () => { onClose(); fn(); };
  const item = (key: string, label: string, onClick: () => void) => (
    <button
      key={key}
      type="button"
      role="menuitem"
      onClick={run(onClick)}
      className="w-full px-3 py-1.5 text-left text-[13px] text-theme-text-primary hover:bg-theme-bg-hover focus:bg-theme-bg-hover focus:outline-none"
    >
      {label}
    </button>
  );
  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={`${c.title} options`}
      onKeyDown={onMenuKey}
      style={{
        position: 'fixed',
        left: x,
        top: y,
        zIndex: 10000,
        minWidth: 180,
        background: 'var(--color-canvas-controls-bg)',
        border: '1px solid var(--color-canvas-controls-border)',
        borderRadius: 6,
        boxShadow: 'var(--color-canvas-controls-shadow)',
        padding: '4px 0',
      }}
    >
      {item('rename', 'Rename', onRename)}
      {item('collapse', c.collapsed ? 'Expand' : 'Collapse', () => actions.toggleCollapsed(c.id))}
      {item('mute', c.muted ? 'Unmute tools' : 'Mute tools', () => actions.toggleMuted(c.id))}
      {item('select', 'Select tools', () => actions.selectMembers(c.id))}
      <div className="px-3 pt-2 pb-1 text-[11px] text-theme-text-tertiary">Color</div>
      <div className="flex flex-wrap gap-1 px-3 pb-2" role="group" aria-label="Container color">
        {CONTAINER_COLORS.map((color: ToolContainerColor) => (
          <button
            key={color}
            type="button"
            role="menuitemradio"
            aria-checked={c.color === color}
            aria-label={CONTAINER_COLOR_LABELS[color]}
            title={CONTAINER_COLOR_LABELS[color]}
            onClick={run(() => actions.recolor(c.id, color))}
            className="w-5 h-5 rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-theme-border-focus"
            style={{
              background: CONTAINER_COLOR_VALUES[color],
              boxShadow: c.color === color ? '0 0 0 2px var(--color-canvas-controls-bg), 0 0 0 3.5px var(--color-text-primary)' : undefined,
            }}
          />
        ))}
      </div>
      <div className="my-1 border-t border-theme-border-divider" />
      {item('ungroup', 'Ungroup (keep tools)', () => actions.ungroup(c.id))}
    </div>,
    document.body,
  );
}

export default memo(CanvasContainers);
