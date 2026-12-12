/**
 * Alignment and distribution for a multi-selection of canvas nodes.
 *
 * Works on plain rectangles (top-left position plus size) so it can be
 * tested without React Flow. Callers pass measured node sizes and get new
 * top-left positions back for every node that moves.
 */

export interface NodeRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NodePosition {
  id: string;
  x: number;
  y: number;
}

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type DistributeAxis = 'horizontal' | 'vertical';

export const ALIGN_MODES: readonly AlignMode[] = ['left', 'center', 'right', 'top', 'middle', 'bottom'];

/** Smallest selection that alignment makes sense for. */
export const MIN_ALIGN_COUNT = 2;
/** Smallest selection that even distribution makes sense for. */
export const MIN_DISTRIBUTE_COUNT = 3;

function changed(rect: NodeRect, x: number, y: number): boolean {
  return Math.abs(rect.x - x) > 1e-6 || Math.abs(rect.y - y) > 1e-6;
}

/**
 * Align rectangles to the selection's bounding box edge or center line.
 * Returns only the rectangles whose position changes.
 */
export function alignNodes(rects: readonly NodeRect[], mode: AlignMode): NodePosition[] {
  if (rects.length < MIN_ALIGN_COUNT) return [];
  const left = Math.min(...rects.map((r) => r.x));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const top = Math.min(...rects.map((r) => r.y));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;

  const out: NodePosition[] = [];
  for (const r of rects) {
    let { x, y } = r;
    switch (mode) {
      case 'left': x = left; break;
      case 'center': x = cx - r.width / 2; break;
      case 'right': x = right - r.width; break;
      case 'top': y = top; break;
      case 'middle': y = cy - r.height / 2; break;
      case 'bottom': y = bottom - r.height; break;
    }
    if (changed(r, x, y)) out.push({ id: r.id, x, y });
  }
  return out;
}

/**
 * Space rectangles so the gaps between neighbours are equal along an axis.
 * The first and last rectangles (by position) stay put. When the nodes are
 * wider than the span they cover, they are laid end to end from the first.
 * Returns only the rectangles whose position changes.
 */
export function distributeNodes(rects: readonly NodeRect[], axis: DistributeAxis): NodePosition[] {
  if (rects.length < MIN_DISTRIBUTE_COUNT) return [];
  const horizontal = axis === 'horizontal';
  const start = (r: NodeRect) => (horizontal ? r.x : r.y);
  const size = (r: NodeRect) => (horizontal ? r.width : r.height);

  const sorted = [...rects].sort((a, b) => start(a) - start(b) || a.id.localeCompare(b.id));
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const span = start(last) + size(last) - start(first);
  const total = sorted.reduce((sum, r) => sum + size(r), 0);
  const gap = Math.max(0, (span - total) / (sorted.length - 1));

  const out: NodePosition[] = [];
  let cursor = start(first);
  for (const r of sorted) {
    const x = horizontal ? cursor : r.x;
    const y = horizontal ? r.y : cursor;
    if (changed(r, x, y)) out.push({ id: r.id, x, y });
    cursor += size(r) + gap;
  }
  return out;
}
