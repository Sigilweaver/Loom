/**
 * Comment Generator - a tool's auto-generated comment is its settings
 * summary. See `toolSummary.ts`, which has one summariser per tool type.
 *
 * Comment semantics:
 * - undefined → auto-generate from config
 * - ""        → user explicitly cleared (show nothing)
 * - "text"    → user-provided custom comment (show as-is)
 *
 * A saved comment that is exactly what the old generator wrote for the
 * tool's config (see `legacyAutoComment.ts`) counts as auto-generated, so
 * workflows from older versions do not show it next to the new summary.
 */

import type { Tool } from "@domain/workflow/entities/workflow";
import { isLegacyAutoComment } from "./legacyAutoComment";

export { summarizeTool as generateComment } from "./toolSummary";

/**
 * The tool's comment as the user means it: `undefined` when it has none of
 * its own (including old auto-generated text), `""` when cleared, otherwise
 * the comment.
 */
export function ownComment(tool: Pick<Tool, "type" | "config" | "comment">): string | undefined {
  const { comment } = tool;
  if (comment === undefined || comment === "") return comment;
  return isLegacyAutoComment(tool.type, tool.config, comment) ? undefined : comment;
}
