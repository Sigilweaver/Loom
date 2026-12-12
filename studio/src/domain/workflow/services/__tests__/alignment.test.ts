import { describe, expect, it } from 'vitest';
import { alignNodes, distributeNodes, type NodeRect } from '../alignment';

const rects: NodeRect[] = [
  { id: 'a', x: 0, y: 0, width: 100, height: 40 },
  { id: 'b', x: 150, y: 60, width: 60, height: 80 },
  { id: 'c', x: 40, y: 200, width: 120, height: 20 },
];

const byId = (positions: { id: string; x: number; y: number }[]) =>
  Object.fromEntries(positions.map((p) => [p.id, { x: p.x, y: p.y }]));

describe('alignNodes', () => {
  it('aligns left edges and leaves already aligned nodes out', () => {
    expect(byId(alignNodes(rects, 'left'))).toEqual({ b: { x: 0, y: 60 }, c: { x: 0, y: 200 } });
  });

  it('aligns right edges to the selection bounds', () => {
    // right edge of the selection is b: 150 + 60 = 210
    expect(byId(alignNodes(rects, 'right'))).toEqual({
      a: { x: 110, y: 0 },
      c: { x: 90, y: 200 },
    });
  });

  it('centers horizontally on the selection', () => {
    // bounds 0..210, center 105
    expect(byId(alignNodes(rects, 'center'))).toEqual({
      a: { x: 55, y: 0 },
      b: { x: 75, y: 60 },
      c: { x: 45, y: 200 },
    });
  });

  it('aligns top, middle and bottom', () => {
    expect(byId(alignNodes(rects, 'top'))).toEqual({ b: { x: 150, y: 0 }, c: { x: 40, y: 0 } });
    // bounds 0..220, middle 110
    expect(byId(alignNodes(rects, 'middle'))).toEqual({
      a: { x: 0, y: 90 },
      b: { x: 150, y: 70 },
      c: { x: 40, y: 100 },
    });
    expect(byId(alignNodes(rects, 'bottom'))).toEqual({
      a: { x: 0, y: 180 },
      b: { x: 150, y: 140 },
    });
  });

  it('does nothing for fewer than two nodes', () => {
    expect(alignNodes([rects[0]!], 'left')).toEqual([]);
    expect(alignNodes([], 'top')).toEqual([]);
  });
});

describe('distributeNodes', () => {
  it('makes horizontal gaps equal and keeps the outer nodes fixed', () => {
    const row: NodeRect[] = [
      { id: 'a', x: 0, y: 0, width: 50, height: 10 },
      { id: 'c', x: 300, y: 5, width: 50, height: 10 },
      { id: 'b', x: 60, y: 9, width: 100, height: 10 },
    ];
    // span 0..350 = 350, sizes 200, gap 75: a 0, b 125, c 300
    expect(byId(distributeNodes(row, 'horizontal'))).toEqual({ b: { x: 125, y: 9 } });
  });

  it('makes vertical gaps equal', () => {
    const column: NodeRect[] = [
      { id: 'a', x: 0, y: 0, width: 10, height: 20 },
      { id: 'b', x: 3, y: 30, width: 10, height: 20 },
      { id: 'c', x: 7, y: 200, width: 10, height: 40 },
    ];
    // span 0..240, sizes 80, gap 80: a 0, b 100, c 200
    expect(byId(distributeNodes(column, 'vertical'))).toEqual({ b: { x: 3, y: 100 } });
  });

  it('lays overlapping nodes end to end instead of using a negative gap', () => {
    const tight: NodeRect[] = [
      { id: 'a', x: 0, y: 0, width: 100, height: 10 },
      { id: 'b', x: 10, y: 0, width: 100, height: 10 },
      { id: 'c', x: 20, y: 0, width: 100, height: 10 },
    ];
    expect(byId(distributeNodes(tight, 'horizontal'))).toEqual({
      b: { x: 100, y: 0 },
      c: { x: 200, y: 0 },
    });
  });

  it('does nothing for fewer than three nodes', () => {
    expect(distributeNodes(rects.slice(0, 2), 'horizontal')).toEqual([]);
  });
});
