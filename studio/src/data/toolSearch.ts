/**
 * Find tools by what people call them. A search matches a tool's palette
 * name, its type name, its keywords (other words for the same job, such as
 * "group by" or "vlookup") and its description. Used by the tool palette and
 * the canvas command palette (Ctrl/Cmd+K).
 */
import type { ToolDefinition } from '@domain/workflow/entities/workflow';

export type SearchableTool = Pick<ToolDefinition, 'type' | 'name' | 'category' | 'description' | 'keywords'>;

function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** Split a query into lower-case words. */
export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).map((w) => w.trim()).filter(Boolean);
}

/** 3 when text starts with the word, 2 when one of its words does, 1 for a substring, else -1. */
function textScore(text: string, word: string, allowSubstring: boolean): number {
  const t = text.toLowerCase();
  if (t.startsWith(word)) return 3;
  if (words(t).some((w) => w.startsWith(word))) return 2;
  if (allowSubstring && word.length >= 3 && t.includes(word)) return 1;
  return -1;
}

/** Letters of the word appear in the text in order ("fltr" in "Filter"). */
function inOrder(text: string, word: string): boolean {
  const t = text.toLowerCase();
  let i = 0;
  for (const ch of t) {
    if (ch === word[i]) i += 1;
    if (i === word.length) return true;
  }
  return false;
}

/**
 * Score one query word against a tool; -1 when it does not match. The name
 * counts most, then the type name, keywords, and the description and
 * category. Only the name is matched by letters in order, so short words do
 * not match unrelated descriptions.
 */
export function scoreToolWord(tool: SearchableTool, word: string): number {
  const w = word.toLowerCase();
  if (!w) return 0;
  const scores: number[] = [];
  const name = textScore(tool.name, w, true);
  if (name >= 0) scores.push([4, 6, 8][name - 1]!);
  else if (w.length >= 2 && inOrder(tool.name, w)) scores.push(2);
  const type = textScore(tool.type, w, true);
  if (type >= 0) scores.push([3, 5, 6][type - 1]!);
  for (const k of tool.keywords) {
    const kw = k.toLowerCase();
    if (kw === w) scores.push(6);
    else {
      const s = textScore(kw, w, true);
      if (s >= 0) scores.push([3, 5, 5][s - 1]!);
    }
  }
  if (textScore(tool.description, w, false) >= 0) scores.push(2);
  if (textScore(tool.category, w, false) >= 0) scores.push(2);
  return scores.length ? Math.max(...scores) : -1;
}

/** Extra score when a query of several words appears whole, as in "group by". */
export function toolPhraseBonus(tool: SearchableTool, query: string): number {
  const qs = queryWords(query);
  if (qs.length < 2) return 0;
  const phrase = qs.join(' ');
  if (tool.name.toLowerCase().includes(phrase)) return 6;
  if (tool.keywords.some((k) => k.toLowerCase() === phrase)) return 6;
  if (tool.keywords.some((k) => k.toLowerCase().includes(phrase))) return 4;
  if (tool.description.toLowerCase().includes(phrase)) return 2;
  return 0;
}

/**
 * Score a tool against a query. Every word must match; returns -1 when one
 * does not, and 0 for an empty query.
 */
export function scoreTool(tool: SearchableTool, query: string): number {
  const qs = queryWords(query);
  if (qs.length === 0) return 0;
  let total = 0;
  for (const w of qs) {
    const s = scoreToolWord(tool, w);
    if (s < 0) return -1;
    total += s;
  }
  return total + toolPhraseBonus(tool, query);
}

/**
 * Tools that match a query, best first; ties keep the given order. An empty
 * query returns every tool.
 */
export function searchTools<T extends SearchableTool>(tools: readonly T[], query: string): T[] {
  if (queryWords(query).length === 0) return [...tools];
  return tools
    .map((tool, index) => ({ tool, index, score: scoreTool(tool, query) }))
    .filter((r) => r.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((r) => r.tool);
}
