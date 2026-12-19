import { describe, expect, it } from 'vitest';
import { TOOL_DEFINITIONS } from '@data/tools';
import { scoreTool, scoreToolWord, searchTools, type SearchableTool } from '@data/toolSearch';

const top = (query: string) => searchTools(TOOL_DEFINITIONS, query)[0]?.type;
const types = (query: string) => searchTools(TOOL_DEFINITIONS, query).map((t) => t.type);

describe('tool metadata', () => {
  it.each(TOOL_DEFINITIONS.map((d) => [d.type, d] as const))('%s has a description and keywords', (_type, def) => {
    expect(def.description.trim().length).toBeGreaterThan(10);
    expect(def.description.trim()).toMatch(/[.!]$/);
    expect(def.keywords.length).toBeGreaterThan(0);
    for (const k of def.keywords) {
      expect(k).toBe(k.trim());
      expect(k).toBe(k.toLowerCase());
      expect(k.length).toBeGreaterThan(0);
    }
    expect(new Set(def.keywords).size).toBe(def.keywords.length);
  });
});

describe('searchTools', () => {
  it('finds tools by the words people use for them', () => {
    expect(top('group by')).toBe('Summarize');
    expect(top('totals')).toBe('Summarize');
    expect(top('dedupe')).toBe('Unique');
    expect(top('distinct')).toBe('Unique');
    expect(top('vlookup')).toBe('Join');
    expect(top('merge')).toBe('Join');
    expect(top('append')).toBe('Union');
    expect(top('melt')).toBe('Unpivot');
    expect(top('running total')).toBe('Window');
    expect(top('rename')).toBe('Select');
    expect(top('trim')).toBe('Cleanse');
    expect(top('text to columns')).toBe('SplitText');
    expect(top('asof')).toBe('NearestJoin');
    // Examples from the Tool Palette docs page.
    expect(top('sum')).toBe('Summarize');
    expect(top('stack')).toBe('Union');
    expect(top('cast')).toBe('Select');
    expect(top('lag')).toBe('Window');
  });

  it('finds tools by palette name, type name and letters in order', () => {
    expect(top('aggregate')).toBe('Summarize');
    expect(top('summarize')).toBe('Summarize');
    expect(top('concat')).toBe('Union');
    expect(top('fltr')).toBe('Filter');
  });

  it('lists every tool whose keywords match, best first', () => {
    expect(types('pivot table').slice(0, 2).sort()).toEqual(['Pivot', 'Summarize']);
    const lookup = types('lookup');
    expect(lookup).toContain('Join');
    expect(lookup).toContain('FindReplace');
    expect(types('join').slice(0, 2)).toEqual(['Join', 'NearestJoin']);
  });

  it('ranks the usual tool first for short, general words', () => {
    expect(top('group')).toBe('Summarize');
    expect(top('max')).toBe('Summarize');
    expect(top('min')).toBe('Summarize');
    expect(top('rank')).toBe('Window');
    expect(top('yxdb')).toBe('Input');
    expect(top('ods')).toBe('Input');
  });

  it('scores a keyword that starts with the word above one with an inner word that does', () => {
    const tool = (keywords: string[]): SearchableTool => ({
      type: 'T',
      name: 'Tool',
      category: 'compute',
      description: 'A tool.',
      keywords,
    });
    expect(scoreToolWord(tool(['group numbers']), 'group')).toBeGreaterThan(
      scoreToolWord(tool(['limit per group']), 'group'),
    );
  });

  it('needs every word to match', () => {
    expect(types('group by zzz')).toEqual([]);
    expect(types('qqqq')).toEqual([]);
    expect(scoreTool(TOOL_DEFINITIONS[0]!, 'qqqq')).toBe(-1);
  });

  it('does not match short words by scattered letters in a description', () => {
    // "by" appears in no keyword of Window, so "group by" must not offer it.
    expect(types('group by')).not.toContain('Window');
  });

  it('returns every tool, in order, for an empty query', () => {
    expect(searchTools(TOOL_DEFINITIONS, '   ')).toEqual(TOOL_DEFINITIONS);
    expect(scoreTool(TOOL_DEFINITIONS[0]!, '')).toBe(0);
  });
});
