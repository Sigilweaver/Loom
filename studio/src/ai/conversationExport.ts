/**
 * Export an AI assistant conversation as readable Markdown.
 *
 * Unlike the debug chat log (which dumps the system prompt and every tool's
 * raw input and output), this is meant to be read or shared: the title,
 * times, each user and assistant turn, a one-line summary per tool call and
 * what each turn changed on the canvas.
 *
 * No provider settings are written. The configured API keys, common key and
 * token shapes, and values of secret-looking tool arguments are redacted.
 */

import { useAIStore, type ChatMessage, type ToolCallInfo } from '@state/aiStore';
import { useWorkflowStore } from '@state/workflowStore';
import { assertBuiltInAIEnabled } from './providers';
import { summarizeToolResult } from './agent';

export const REDACTED = '[redacted]';

/** Tool argument names whose values are never written. */
const SECRET_KEY = /(api[_-]?key|password|passwd|secret|token|authorization|credential|private[_-]?key)/i;

/** Key and token shapes redacted wherever they appear. */
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/g,
  /\b(?:ghp|gho|github_pat|xox[abp])_[A-Za-z0-9_-]{16,}/g,
];

const MAX_ARG_CHARS = 60;
const MAX_ARGS_SHOWN = 4;

export interface ConversationExport {
  title: string;
  workflowName?: string | undefined;
  messages: ChatMessage[];
  /** When the conversation started (ms); falls back to the first message. */
  createdAt?: number | undefined;
  exportedAt: Date;
  /** Exact values to redact (the configured API keys). */
  secrets?: readonly string[] | undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replace known secret values and key/token shapes with {@link REDACTED}. */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    // Very short values would redact ordinary words.
    if (secret && secret.length >= 6) out = out.replace(new RegExp(escapeRegExp(secret), 'g'), REDACTED);
  }
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

/** "2026-12-12 14:05" in local time. */
export function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A file name from the conversation title, safe on every OS. */
export function exportFileName(title: string, at: Date): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'conversation';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return `${slug}-${stamp}.md`;
}

function summarizeArgs(args: Record<string, unknown> | undefined): string {
  const entries = Object.entries(args ?? {});
  if (entries.length === 0) return '';
  const parts = entries.slice(0, MAX_ARGS_SHOWN).map(([k, v]) => {
    if (SECRET_KEY.test(k)) return `${k}: ${REDACTED}`;
    const raw = JSON.stringify(v) ?? String(v);
    return `${k}: ${raw.length > MAX_ARG_CHARS ? `${raw.slice(0, MAX_ARG_CHARS)}...` : raw}`;
  });
  const more = entries.length > MAX_ARGS_SHOWN ? `, +${entries.length - MAX_ARGS_SHOWN} more` : '';
  return ` (${parts.join(', ')}${more})`;
}

function toolCallLine(tc: ToolCallInfo): string {
  const result = tc.result === undefined ? '' : ` -> ${summarizeToolResult(tc.toolName, tc.result)}`;
  return `- \`${tc.toolName}\`${summarizeArgs(tc.args)}${result}`;
}

function messageBody(m: ChatMessage): string[] {
  const lines: string[] = [];
  if (m.segments && m.segments.length > 0) {
    for (const seg of m.segments) {
      if (seg.type === 'text') {
        if (seg.content.trim()) lines.push(seg.content.trim(), '');
      } else if (seg.toolCalls.length > 0) {
        lines.push('**Tool calls**', '', ...seg.toolCalls.map(toolCallLine), '');
      }
    }
    return lines;
  }
  if (m.content && m.content !== '(No response)') lines.push(m.content.trim(), '');
  if (m.toolCalls && m.toolCalls.length > 0) {
    lines.push('**Tool calls**', '', ...m.toolCalls.map(toolCallLine), '');
  }
  return lines;
}

function changesBody(changes: NonNullable<ChatMessage['changes']>): string[] {
  const lines: string[] = [];
  if (changes.added.length) lines.push(`- Added: ${changes.added.join(', ')}`);
  if (changes.removed.length) lines.push(`- Removed: ${changes.removed.join(', ')}`);
  if (changes.changed.length) lines.push(`- Changed: ${changes.changed.join(', ')}`);
  for (const t of changes.detail?.changedTools ?? []) {
    for (const f of t.fields) {
      const before = f.before ?? '(not set)';
      const after = f.after ?? '(removed)';
      lines.push(`  - ${t.label} \`${f.key}\`: ${before} -> ${after}`);
    }
  }
  if (changes.wiresAdded || changes.wiresRemoved) {
    lines.push(`- Connections: ${changes.wiresAdded} added, ${changes.wiresRemoved} removed`);
  }
  return lines.length > 0 ? ['**Changes on the canvas**', '', ...lines, ''] : [];
}

/** The conversation as Markdown. Pure: reads nothing from the stores. */
export function conversationToMarkdown(input: ConversationExport): string {
  const turns = input.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  const first = turns[0]?.timestamp ?? input.createdAt;
  const last = turns[turns.length - 1]?.timestamp;

  const lines: string[] = [`# ${input.title.trim() || 'Conversation'}`, ''];
  if (input.workflowName) lines.push(`- Workflow: ${input.workflowName}`);
  if (first !== undefined) lines.push(`- Started: ${formatTimestamp(first)}`);
  if (last !== undefined && last !== first) lines.push(`- Last message: ${formatTimestamp(last)}`);
  lines.push(`- Exported: ${formatTimestamp(input.exportedAt.getTime())}`);
  lines.push(`- Messages: ${turns.length}`);
  lines.push('', 'AI-generated content may be inaccurate. Review results before relying on them.', '');

  for (const m of turns) {
    lines.push('---', '');
    lines.push(`## ${m.role === 'user' ? 'You' : 'AI assistant'} - ${formatTimestamp(m.timestamp)}`, '');
    lines.push(...messageBody(m));
    if (m.role === 'user' && m.context) {
      lines.push('<details>', `<summary>${m.context.label}</summary>`, '', '```text', m.context.text, '```', '', '</details>', '');
    }
    if (m.role === 'assistant' && m.changes) lines.push(...changesBody(m.changes));
  }

  return `${redactSecrets(lines.join('\n').replace(/\n{3,}/g, '\n\n'), input.secrets).trimEnd()}\n`;
}

/** The active conversation of the current tab, ready to export. */
export function currentConversationExport(exportedAt: Date = new Date()): ConversationExport {
  const s = useAIStore.getState();
  const thread = s.threads.find((t) => t.id === s.activeThreadId);
  return {
    title: thread?.name ?? 'Conversation',
    workflowName: useWorkflowStore.getState().workflowMeta.name,
    messages: s.messages,
    createdAt: thread?.createdAt,
    exportedAt,
    secrets: [s.apiKey, s.expressionApiKey, s.auditApiKey].filter(Boolean),
  };
}

/**
 * Download the active conversation as a .md file. Refused while Built-in
 * Studio AI is off, like every other assistant action.
 *
 * @returns the file name
 */
export function downloadConversationMarkdown(): string {
  assertBuiltInAIEnabled();
  const data = currentConversationExport();
  const fileName = exportFileName(data.title, data.exportedAt);
  const blob = new Blob([conversationToMarkdown(data)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
  return fileName;
}
