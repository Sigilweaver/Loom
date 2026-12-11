/**
 * Helpers for a tool config's `_emit` map.
 *
 * Once a config has an `_emit` map, `WorkflowSerializer` saves (and sends to
 * the Server) only the keys marked in it, plus a few structural keys and any
 * key that differs from the tool type's default. Without an `_emit` map it
 * saves every key. Code that writes a config therefore has to mark the keys
 * it changes, or the change can be dropped.
 */

import type { EmissionMap, ToolConfig } from "@domain/workflow/entities/workflow";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Structural equality for config values (JSON-like data). */
export function configValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => configValuesEqual(item, b[i]));
  }

  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    if (keysA.length !== Object.keys(b).length) return false;
    return keysA.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        configValuesEqual(a[key], b[key])
    );
  }

  return false;
}

/**
 * Mark every top-level key of `next` whose value differs from `previous`.
 *
 * For writers that merge new values into an existing config without going
 * through a config panel (e.g. the AI canvas tools). A config without an
 * `_emit` map is returned unchanged, since every key of it is saved anyway
 * and adding a map would start dropping the unmarked ones.
 */
export function markChangedConfigKeys(previous: ToolConfig, next: ToolConfig): ToolConfig {
  const baseEmit = next._emit ?? previous._emit;
  if (!baseEmit) return next;

  const emit: EmissionMap = { ...baseEmit };
  for (const [key, value] of Object.entries(next)) {
    if (key === "_emit") continue;
    if (!configValuesEqual(value, previous[key])) {
      emit[key] = true;
    }
  }
  return { ...next, _emit: emit };
}

/**
 * Build an `_emit` map that marks every key of a config, for a config that was
 * read from a saved workflow. Saved files carry no `_emit` map, and every key
 * in them was saved on purpose, so all of them stay saved once a later edit
 * starts an `_emit` map. Returns undefined for a config with no keys.
 */
export function emitMapForLoadedConfig(config: ToolConfig): EmissionMap | undefined {
  const keys = Object.keys(config).filter((key) => key !== "_emit");
  if (keys.length === 0) return undefined;
  return Object.fromEntries(keys.map((key) => [key, true]));
}
