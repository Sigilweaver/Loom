import { describe, expect, it } from 'vitest';
import type { Tool, ToolContainer } from '@domain/workflow/entities/workflow';
import { TOOL_DEFINITIONS } from '@data/tools';
import { PALETTE_RESULT_LIMIT, buildPaletteItems, rankPaletteItems, scoreMatch } from '../commandPalette';

const tool = (id: string, type: string, comment?: string): Tool => ({
  id,
  type,
  x: 0,
  y: 0,
  config: {},
  sockets: [],
  ...(comment === undefined ? {} : { comment }),
});

const box: ToolContainer = {
  id: 'c1',
  title: 'Cleanup steps',
  color: 'teal',
  x: 0,
  y: 0,
  width: 300,
  height: 200,
  toolIds: ['t2'],
  collapsed: true,
};

describe('scoreMatch', () => {
  it('ranks prefix over word start over substring over letters in order', () => {
    expect(scoreMatch('Filter', 'fil')).toBe(4);
    expect(scoreMatch('Text To Columns', 'col')).toBe(3);
    expect(scoreMatch('Summarize', 'mar')).toBe(2);
    expect(scoreMatch('Formula', 'fml')).toBe(1);
    expect(scoreMatch('Join', 'xyz')).toBe(-1);
  });
});

describe('buildPaletteItems', () => {
  const tools = [tool('t1', 'Filter'), tool('t2', 'Join', 'match on customer id')];
  const items = buildPaletteItems(tools, [box], TOOL_DEFINITIONS);

  it('lists canvas tools, containers, comments and every insertable tool', () => {
    expect(items.filter((i) => i.kind === 'tool')).toHaveLength(2);
    expect(items.filter((i) => i.kind === 'container')).toHaveLength(1);
    expect(items.filter((i) => i.kind === 'comment')).toHaveLength(1);
    expect(items.filter((i) => i.kind === 'insert')).toHaveLength(TOOL_DEFINITIONS.length);
  });

  it('notes which container holds a tool and container state', () => {
    const joined = items.find((i) => i.key === 'tool:t2')!;
    expect(joined.detail).toContain('in Cleanup steps');
    const c = items.find((i) => i.kind === 'container')!;
    expect(c.detail).toBe('1 tool, collapsed');
  });
});

describe('rankPaletteItems', () => {
  const tools = [tool('t1', 'Filter'), tool('t2', 'Join', 'match on customer id')];
  const items = buildPaletteItems(tools, [box], TOOL_DEFINITIONS);

  it('shows containers, tools, comments and inserts with no query', () => {
    const kinds = rankPaletteItems(items, '').map((i) => i.kind);
    expect(kinds[0]).toBe('container');
    expect(kinds.filter((k) => k === 'insert')).toHaveLength(TOOL_DEFINITIONS.length);
  });

  it('puts the canvas tool ahead of the insert entry for the same name', () => {
    const ranked = rankPaletteItems(items, 'join');
    expect(ranked[0]!.key).toBe('tool:t2');
    expect(ranked.some((i) => i.kind === 'insert' && i.toolType === 'Join')).toBe(true);
  });

  it('requires every word to match and searches comments', () => {
    const ranked = rankPaletteItems(items, 'customer match');
    expect(ranked.every((i) => i.kind !== 'insert' && i.search.toLowerCase().includes('customer'))).toBe(true);
    expect(ranked.some((i) => i.kind === 'comment')).toBe(true);
    expect(rankPaletteItems(items, 'join zzzz')).toHaveLength(0);
  });

  it('caps the result list', () => {
    const many = Array.from({ length: 200 }, (_, i) => tool(`f${i}`, 'Filter'));
    const ranked = rankPaletteItems(buildPaletteItems(many, [], TOOL_DEFINITIONS), 'filter');
    expect(ranked).toHaveLength(PALETTE_RESULT_LIMIT);
  });
});

describe('buildPaletteItems with older generated comments', () => {
  it('lists text an older version saved as a comment as the summary, not as a comment', () => {
    const sorted: Tool = {
      id: 's1',
      type: 'Sort',
      x: 0,
      y: 0,
      config: { sortColumns: [{ column: 'Region', direction: 'asc' }] },
      sockets: [],
      comment: 'by Region ASC',
    };
    const items = buildPaletteItems([sorted], [], TOOL_DEFINITIONS);
    expect(items.some((i) => i.kind === 'comment')).toBe(false);
    const item = items.find((i) => i.kind === 'tool')!;
    expect(item.detail).toBe('Region ↑');
  });
});

describe('inserting tools by keyword', () => {
  const items = buildPaletteItems([], [], TOOL_DEFINITIONS);
  const firstInsert = (query: string) => {
    const hit = rankPaletteItems(items, query).find((i) => i.kind === 'insert');
    return hit?.kind === 'insert' ? hit.toolType : undefined;
  };

  it('finds tools by other names for the same job', () => {
    expect(firstInsert('group by')).toBe('Summarize');
    expect(firstInsert('dedupe')).toBe('Unique');
    expect(firstInsert('vlookup')).toBe('Join');
    expect(firstInsert('append')).toBe('Union');
    expect(firstInsert('insert filter')).toBe('Filter');
  });

  it('shows the category and description of each tool to insert', () => {
    const aggregate = items.find((i) => i.kind === 'insert' && i.toolType === 'Summarize')!;
    expect(aggregate.detail).toBe(`Reshape · ${TOOL_DEFINITIONS.find((d) => d.type === 'Summarize')!.description}`);
  });
});
