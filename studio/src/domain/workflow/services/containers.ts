/**
 * Pure helpers for tool containers: titled frames that group tools on the
 * canvas. Containers live in `workflowMeta.containers`, so they travel with
 * the workflow file and are covered by undo/redo snapshots.
 */
import type {
  Tool,
  ToolContainer,
  ToolContainerColor,
  Wire,
} from '@domain/workflow/entities/workflow';
import type { NodeRect } from './alignment';

/** Space between member tools and the container edge. */
export const CONTAINER_PADDING = 40;
/** Height of the container title bar, in flow units. */
export const CONTAINER_HEADER_HEIGHT = 28;
export const CONTAINER_MIN_WIDTH = 160;
export const CONTAINER_MIN_HEIGHT = 100;
/** Extra space below tools for their labels and comments. */
export const CONTAINER_LABEL_ALLOWANCE = 36;

export const CONTAINER_COLORS: readonly ToolContainerColor[] = [
  'blue', 'teal', 'green', 'amber', 'orange', 'red', 'pink', 'purple', 'gray',
];

/** Fixed hues that read on both light and dark canvases when used as a border and a faint fill. */
export const CONTAINER_COLOR_VALUES: Record<ToolContainerColor, string> = {
  gray: '#8a8f98',
  blue: '#3b82f6',
  teal: '#14b8a6',
  green: '#22c55e',
  amber: '#f59e0b',
  orange: '#f97316',
  red: '#ef4444',
  pink: '#ec4899',
  purple: '#a855f7',
};

export const CONTAINER_COLOR_LABELS: Record<ToolContainerColor, string> = {
  gray: 'Gray', blue: 'Blue', teal: 'Teal', green: 'Green', amber: 'Amber',
  orange: 'Orange', red: 'Red', pink: 'Pink', purple: 'Purple',
};

export function isContainerColor(value: unknown): value is ToolContainerColor {
  return typeof value === 'string' && (CONTAINER_COLORS as readonly string[]).includes(value);
}

let counter = 0;
export function newContainerId(): string {
  counter += 1;
  return `container-${Date.now().toString(36)}-${counter.toString(36)}`;
}

/** A frame that wraps the given tool rectangles with padding and a title bar. */
export function containerBoundsFor(rects: readonly NodeRect[]): Pick<ToolContainer, 'x' | 'y' | 'width' | 'height'> {
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  const x = left - CONTAINER_PADDING;
  const y = top - CONTAINER_PADDING - CONTAINER_HEADER_HEIGHT;
  return {
    x,
    y,
    width: Math.max(CONTAINER_MIN_WIDTH, right - left + CONTAINER_PADDING * 2),
    height: Math.max(
      CONTAINER_MIN_HEIGHT,
      bottom - top + CONTAINER_PADDING * 2 + CONTAINER_HEADER_HEIGHT + CONTAINER_LABEL_ALLOWANCE,
    ),
  };
}

/** Next unused default title, "Container 1", "Container 2" and so on. */
export function nextContainerTitle(containers: readonly ToolContainer[]): string {
  const used = new Set(containers.map((c) => c.title));
  let n = containers.length + 1;
  while (used.has(`Container ${n}`)) n += 1;
  return `Container ${n}`;
}

/**
 * Group tools into a new container. Tools leave any container they were in,
 * because a tool belongs to at most one container.
 */
export function groupIntoContainer(
  containers: readonly ToolContainer[],
  rects: readonly NodeRect[],
  options: { id?: string; title?: string; color?: ToolContainerColor } = {},
): { containers: ToolContainer[]; container: ToolContainer | null } {
  if (rects.length === 0) return { containers: [...containers], container: null };
  const ids = new Set(rects.map((r) => r.id));
  const container: ToolContainer = {
    id: options.id ?? newContainerId(),
    title: options.title ?? nextContainerTitle(containers),
    color: options.color ?? CONTAINER_COLORS[containers.length % CONTAINER_COLORS.length]!,
    ...containerBoundsFor(rects),
    toolIds: rects.map((r) => r.id),
  };
  const rest = containers.map((c) =>
    c.toolIds.some((t) => ids.has(t)) ? { ...c, toolIds: c.toolIds.filter((t) => !ids.has(t)) } : c,
  );
  return { containers: [...rest, container], container };
}

/** Remove a container and keep its tools on the canvas. */
export function ungroupContainer(containers: readonly ToolContainer[], id: string): ToolContainer[] {
  return containers.filter((c) => c.id !== id);
}

/** Take tools out of whatever container holds them. */
export function removeToolsFromContainers(
  containers: readonly ToolContainer[],
  toolIds: Iterable<string>,
): ToolContainer[] {
  const ids = new Set(toolIds);
  return containers.map((c) =>
    c.toolIds.some((t) => ids.has(t)) ? { ...c, toolIds: c.toolIds.filter((t) => !ids.has(t)) } : c,
  );
}

export type ContainerPatch = { [K in keyof Omit<ToolContainer, 'id'>]?: ToolContainer[K] | undefined };

/** Patch one container. A key set to undefined is removed, which clears optional flags. */
export function updateContainer(
  containers: readonly ToolContainer[],
  id: string,
  patch: ContainerPatch,
): ToolContainer[] {
  return containers.map((c) => {
    if (c.id !== id) return c;
    const next: Record<string, unknown> = { ...c };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    return next as unknown as ToolContainer;
  });
}

export function containerOfTool(containers: readonly ToolContainer[], toolId: string): ToolContainer | undefined {
  return containers.find((c) => c.toolIds.includes(toolId));
}

function centerInside(rect: NodeRect, c: ToolContainer): boolean {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return cx >= c.x && cx <= c.x + c.width && cy >= c.y + CONTAINER_HEADER_HEIGHT && cy <= c.y + c.height;
}

/**
 * After tools are dragged, put each one in the expanded container its center
 * landed in (the most recently created one when frames overlap), or take it
 * out of its container when it was dragged outside.
 */
export function reassignDroppedTools(
  containers: readonly ToolContainer[],
  rects: readonly NodeRect[],
): ToolContainer[] {
  let next = [...containers];
  for (const rect of rects) {
    const current = containerOfTool(next, rect.id);
    if (current && centerInside(rect, current)) continue;
    const target = [...next].reverse().find((c) => !c.collapsed && centerInside(rect, c));
    if (current?.id === target?.id) continue;
    next = next.map((c) => {
      if (c.id === current?.id) return { ...c, toolIds: c.toolIds.filter((t) => t !== rect.id) };
      if (c.id === target?.id) return { ...c, toolIds: [...c.toolIds, rect.id] };
      return c;
    });
  }
  return next;
}

/**
 * After a container is resized, its members are the tools whose centers sit
 * inside it. Tools it picks up leave their previous container.
 */
export function refitMembership(
  containers: readonly ToolContainer[],
  id: string,
  rects: readonly NodeRect[],
): ToolContainer[] {
  const container = containers.find((c) => c.id === id);
  if (!container) return [...containers];
  const inside = rects.filter((r) => centerInside(r, container)).map((r) => r.id);
  const insideSet = new Set(inside);
  return containers.map((c) => {
    if (c.id === id) return { ...c, toolIds: inside };
    return c.toolIds.some((t) => insideSet.has(t))
      ? { ...c, toolIds: c.toolIds.filter((t) => !insideSet.has(t)) }
      : c;
  });
}

/** Drop references to tools that no longer exist. Returns the same array when nothing changes. */
export function pruneContainers(
  containers: readonly ToolContainer[],
  toolIds: ReadonlySet<string>,
): readonly ToolContainer[] {
  let changed = false;
  const next = containers.map((c) => {
    const kept = c.toolIds.filter((t) => toolIds.has(t));
    if (kept.length === c.toolIds.length) return c;
    changed = true;
    return { ...c, toolIds: kept };
  });
  return changed ? next : containers;
}

/** Tools hidden because their container is collapsed. */
export function collapsedToolIds(containers: readonly ToolContainer[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const c of containers ?? []) if (c.collapsed) c.toolIds.forEach((t) => out.add(t));
  return out;
}

/** Tools left out of runs because their container is muted. */
export function mutedToolIds(containers: readonly ToolContainer[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const c of containers ?? []) if (c.muted) c.toolIds.forEach((t) => out.add(t));
  return out;
}

/**
 * The tools and wires that a Studio run or Preview All should send, with
 * muted containers' tools, and every wire touching them, left out.
 */
export function excludeMutedTools(
  tools: readonly Tool[],
  wires: readonly Wire[],
  containers: readonly ToolContainer[] | undefined,
): { tools: Tool[]; wires: Wire[]; mutedCount: number } {
  const muted = mutedToolIds(containers);
  if (muted.size === 0) return { tools: [...tools], wires: [...wires], mutedCount: 0 };
  const keptTools = tools.filter((t) => !muted.has(t.id));
  return {
    tools: keptTools,
    wires: wires.filter((w) => !muted.has(w.from.tool) && !muted.has(w.to.tool)),
    mutedCount: tools.length - keptTools.length,
  };
}

/** Validation messages for an untrusted `meta.containers` value (empty when valid or absent). */
export function validateContainers(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return ['Field "meta.containers" must be an array if present'];
  const errors: string[] = [];
  value.forEach((c, i) => {
    const where = `meta.containers[${i}]`;
    if (!c || typeof c !== 'object') {
      errors.push(`${where} must be an object`);
      return;
    }
    const r = c as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id) errors.push(`${where}.id must be a non-empty string`);
    if (typeof r.title !== 'string') errors.push(`${where}.title must be a string`);
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (typeof r[key] !== 'number' || !Number.isFinite(r[key])) errors.push(`${where}.${key} must be a number`);
    }
    if (!Array.isArray(r.toolIds) || !r.toolIds.every((t) => typeof t === 'string')) {
      errors.push(`${where}.toolIds must be an array of tool ids`);
    }
  });
  return errors;
}

/**
 * Normalize a loaded `meta.containers` value: unknown colors fall back to
 * gray and sizes are clamped to the minimum. Invalid entries are dropped.
 */
export function normalizeContainers(value: unknown): ToolContainer[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rawList =
    validateContainers(value).length > 0
      ? value.filter((c) => validateContainers([c]).length === 0)
      : value;
  const seenIds = new Set<string>();
  const claimedTools = new Set<string>();
  const out: ToolContainer[] = [];
  for (const raw of rawList) {
    const normalized = normalizeOne(raw);
    if (seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    const ownedTools = normalized.toolIds.filter((id) => {
      if (claimedTools.has(id)) return false;
      claimedTools.add(id);
      return true;
    });
    out.push({ ...normalized, toolIds: ownedTools });
  }
  return out;
}

function normalizeOne(raw: unknown): ToolContainer {
  const r = raw as ToolContainer;
  const out: ToolContainer = {
    id: r.id,
    title: r.title,
    color: isContainerColor(r.color) ? r.color : 'gray',
    x: r.x,
    y: r.y,
    width: Math.max(CONTAINER_MIN_WIDTH, r.width),
    height: Math.max(CONTAINER_MIN_HEIGHT, r.height),
    toolIds: [...new Set(r.toolIds)],
  };
  if (r.collapsed) out.collapsed = true;
  if (r.muted) out.muted = true;
  return out;
}
