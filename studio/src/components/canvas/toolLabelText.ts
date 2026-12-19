/**
 * What the canvas says under a tool: the user's own comment and the
 * one-line summary of the tool's settings.
 *
 * Shared by the label layer (CanvasComments), which draws the text, and the
 * tool node (WorkflowNode), which carries the full text as its tooltip and
 * for screen readers.
 */

import type { Tool } from '@domain/workflow/entities/workflow';
import { getToolSummary } from '@domain/workflow/services/toolSummary';
import { ownComment } from '@domain/workflow/services/commentGenerator';

/** Shown in place of a summary when a tool is not set up yet. */
export const NOT_SET_UP_TEXT = 'Not set up';

export interface ToolLabelVisibility {
  /** Settings > Comments > Show comments on canvas */
  commentsVisible: boolean;
  /** View setting: show settings summaries */
  summariesVisible: boolean;
}

export interface ToolLabelText {
  /** The user's own comment, or null when there is none to show. */
  comment: string | null;
  /**
   * The settings summary: null when hidden, "" when the tool is not set up
   * (shown as NOT_SET_UP_TEXT).
   */
  summary: string | null;
}

export function resolveToolLabelText(
  tool: Pick<Tool, 'type' | 'config' | 'comment'>,
  { commentsVisible, summariesVisible }: ToolLabelVisibility
): ToolLabelText {
  // An explicitly cleared comment ("") hides everything under the tool, as
  // it always has.
  if (tool.comment === '') return { comment: null, summary: null };

  const summary = summariesVisible ? getToolSummary(tool.type, tool.config) : null;
  // Text the old generator saved as the comment counts as no comment: the
  // summary says it now, and keeps up with the settings.
  const own = ownComment(tool)?.trim() ?? '';
  // A comment that only repeats the summary would say the same thing twice.
  const comment = commentsVisible && own !== '' && own !== summary ? own : null;
  return { comment, summary };
}

/** The full text, one part per line, for a tooltip or a screen reader. */
export function describeToolLabel(name: string, text: ToolLabelText): string {
  const lines = [name];
  if (text.comment) lines.push(text.comment);
  if (text.summary !== null) lines.push(text.summary || NOT_SET_UP_TEXT);
  return lines.join('\n');
}
