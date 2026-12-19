/**
 * Items and ranking for the canvas command palette (Ctrl/Cmd+K): jump to a
 * tool, container or comment on the canvas, or insert a new tool.
 */
import type { Tool, ToolContainer, ToolDefinition } from '@domain/workflow/entities/workflow';
import { generateComment } from '@domain/workflow/services/commentGenerator';
import { scoreToolWord, toolPhraseBonus, type SearchableTool } from '@data/toolSearch';

export type PaletteItem =
  | { kind: 'tool'; key: string; id: string; label: string; detail: string; search: string }
  | { kind: 'container'; key: string; id: string; label: string; detail: string; search: string }
  | { kind: 'comment'; key: string; id: string; label: string; detail: string; search: string }
  | {
      kind: 'insert';
      key: string;
      toolType: string;
      label: string;
      detail: string;
      search: string;
      /** The tool's name, keywords and description, for ranking. */
      tool: SearchableTool;
    };

export const PALETTE_GROUP_LABELS: Record<PaletteItem['kind'], string> = {
  tool: 'Tools on canvas',
  container: 'Containers',
  comment: 'Comments',
  insert: 'Insert a tool',
};

const CATEGORY_LABELS: Record<ToolDefinition['category'], string> = {
  connect: 'Connect',
  compute: 'Compute',
  reshape: 'Reshape',
  combine: 'Combine',
};

/** Max results shown, so a large workflow keeps the list quick to scan. */
export const PALETTE_RESULT_LIMIT = 60;

function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function buildPaletteItems(
  tools: readonly Tool[],
  containers: readonly ToolContainer[],
  definitions: readonly ToolDefinition[],
): PaletteItem[] {
  const defByType = new Map(definitions.map((d) => [d.type, d]));
  const containerByTool = new Map<string, ToolContainer>();
  for (const c of containers) for (const t of c.toolIds) containerByTool.set(t, c);

  const items: PaletteItem[] = [];
  for (const tool of tools) {
    const def = defByType.get(tool.type);
    const name = def?.name ?? tool.type;
    const auto = tool.comment === undefined ? generateComment(tool.type, tool.config) : '';
    const holder = containerByTool.get(tool.id);
    const detailParts = [auto ? oneLine(auto, 60) : '', holder ? `in ${holder.title}` : ''].filter(Boolean);
    items.push({
      kind: 'tool',
      key: `tool:${tool.id}`,
      id: tool.id,
      label: name,
      detail: detailParts.join(' · '),
      search: `${name} ${tool.type} ${auto} ${tool.comment ?? ''} ${holder?.title ?? ''}`,
    });
  }
  for (const c of containers) {
    items.push({
      kind: 'container',
      key: `container:${c.id}`,
      id: c.id,
      label: c.title,
      detail: `${c.toolIds.length} ${c.toolIds.length === 1 ? 'tool' : 'tools'}${c.collapsed ? ', collapsed' : ''}${c.muted ? ', muted' : ''}`,
      search: `${c.title} container`,
    });
  }
  for (const tool of tools) {
    if (!tool.comment) continue;
    const name = defByType.get(tool.type)?.name ?? tool.type;
    items.push({
      kind: 'comment',
      key: `comment:${tool.id}`,
      id: tool.id,
      label: oneLine(tool.comment),
      detail: `on ${name}`,
      search: `${tool.comment} ${name}`,
    });
  }
  for (const def of definitions) {
    items.push({
      kind: 'insert',
      key: `insert:${def.type}`,
      toolType: def.type,
      label: def.name,
      detail: `${CATEGORY_LABELS[def.category]} · ${def.description}`,
      search: `${def.name} ${def.type} ${def.category} ${def.keywords.join(' ')} ${def.description} add insert new`,
      tool: def,
    });
  }
  return items;
}

/**
 * Score text against a query: a prefix match beats a word-start match, which
 * beats a substring, which beats letters in order. Returns -1 for no match.
 */
export function scoreMatch(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  if (t.startsWith(q)) return 4;
  const words = t.split(/[^a-z0-9]+/);
  if (words.some((w) => w.startsWith(q))) return 3;
  if (t.includes(q)) return 2;
  let i = 0;
  for (const ch of t) {
    if (ch === q[i]) i += 1;
    if (i === q.length) return 1;
  }
  return -1;
}

/** Words that ask for an insert ("insert filter") without naming a tool. */
const INSERT_VERBS = ['add', 'insert', 'new', 'tool'];

function itemWordScore(item: PaletteItem, word: string): number {
  if (item.kind === 'insert') {
    // Tools to insert match on name, type, keywords and description, but not
    // by letters in order across the long description.
    const s = scoreToolWord(item.tool, word);
    if (s >= 0) return s;
    return INSERT_VERBS.some((v) => v.startsWith(word)) ? 1 : -1;
  }
  const label = scoreMatch(item.label, word);
  const rest = scoreMatch(item.search, word);
  return Math.max(label >= 0 ? label * 2 : -1, rest);
}

const KIND_ORDER: Record<PaletteItem['kind'], number> = { tool: 0, container: 1, comment: 2, insert: 3 };

/**
 * Filter and order items for a query. Every word of the query must match.
 * Labels count double, so "join" finds the Join tool before tools whose
 * comment mentions a join. Tools to insert also match their keywords and
 * description, so "group by" offers Aggregate and "dedupe" offers Unique.
 */
export function rankPaletteItems(items: readonly PaletteItem[], query: string): PaletteItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    // With no query, keep every insertable tool reachable on a large canvas.
    const of = (kind: PaletteItem['kind'], max: number) => items.filter((i) => i.kind === kind).slice(0, max);
    return [...of('container', 20), ...of('tool', 25), ...of('comment', 10), ...of('insert', Infinity)];
  }
  const scored: { item: PaletteItem; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    let total = 0;
    for (const w of words) {
      const best = itemWordScore(item, w);
      if (best < 0) return;
      total += best;
    }
    if (item.kind === 'insert') total += toolPhraseBonus(item.tool, query);
    scored.push({ item, score: total, index });
  });
  scored.sort((a, b) => b.score - a.score || KIND_ORDER[a.item.kind] - KIND_ORDER[b.item.kind] || a.index - b.index);
  return scored.slice(0, PALETTE_RESULT_LIMIT).map((s) => s.item);
}
