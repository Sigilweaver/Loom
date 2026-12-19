/**
 * Comment Generator - a tool's auto-generated comment is its settings
 * summary. See `toolSummary.ts`, which has one summariser per tool type.
 *
 * Comment semantics:
 * - undefined → auto-generate from config
 * - ""        → user explicitly cleared (show nothing)
 * - "text"    → user-provided custom comment (show as-is)
 */

export { summarizeTool as generateComment } from "./toolSummary";
