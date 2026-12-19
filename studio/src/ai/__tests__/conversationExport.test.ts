/**
 * Export Conversation as Markdown: readable turns, tool calls and changes
 * summarized, no keys or secrets, and refused while Built-in AI is off.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@state/aiStore';
import { useAIStore } from '@state/aiStore';
import { useWorkflowStore } from '@state/workflowStore';
import {
  REDACTED,
  conversationToMarkdown,
  currentConversationExport,
  downloadConversationMarkdown,
  exportFileName,
  formatTimestamp,
  redactSecrets,
} from '../conversationExport';
import { BuiltInAIDisabledError } from '../providers';

const t0 = new Date(2026, 11, 12, 9, 5).getTime();

const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', content: 'Keep adults only', timestamp: t0, context: { label: 'Sent with this request: the error', text: 'Error: column "age" not found' } },
  {
    id: 'a1',
    role: 'assistant',
    content: 'I added a filter.',
    timestamp: t0 + 60_000,
    segments: [
      { type: 'text', content: 'Adding a filter for adults.' },
      {
        type: 'tool-calls',
        toolCalls: [
          { toolName: 'add_tool', args: { type: 'Filter', config: { expression: 'pl.col("Age") > 18' } }, result: { data: 'Added Filter [f1]\nmore detail' } },
          { toolName: 'query_database', args: { connection: 'db', password: 'hunter22', sql: 'select 1' }, result: { error: 'denied' } },
        ],
      },
      { type: 'text', content: 'Done. Using key sk-abcdefghijklmnopqrstuvwx for nothing.' },
    ],
    changes: {
      added: ['Filter [f1]'],
      removed: [],
      changed: ['Input [in1]'],
      wiresAdded: 1,
      wiresRemoved: 0,
      detail: { changedTools: [{ label: 'Input [in1]', fields: [{ key: 'source', before: '"a.csv"', after: '"b.csv"' }] }], wiresAdded: [], wiresRemoved: [] },
    },
  },
  { id: 'x', role: 'tool', content: 'internal', timestamp: t0 + 61_000 },
];

describe('conversationToMarkdown', () => {
  const md = conversationToMarkdown({
    title: 'Adults filter',
    workflowName: 'Titanic',
    messages,
    exportedAt: new Date(t0 + 120_000),
    secrets: ['my-secret-api-key-123'],
  });

  it('has a title, times and the turns in order', () => {
    expect(md.startsWith('# Adults filter\n')).toBe(true);
    expect(md).toContain('- Workflow: Titanic');
    expect(md).toContain(`- Started: ${formatTimestamp(t0)}`);
    expect(md).toContain(`- Last message: ${formatTimestamp(t0 + 60_000)}`);
    expect(md).toContain('- Messages: 2');
    const you = md.indexOf(`## You - ${formatTimestamp(t0)}`);
    const ai = md.indexOf(`## AI assistant - ${formatTimestamp(t0 + 60_000)}`);
    expect(you).toBeGreaterThan(0);
    expect(ai).toBeGreaterThan(you);
    expect(md).not.toContain('internal');
  });

  it('summarizes tool calls and canvas changes', () => {
    expect(md).toContain('- `add_tool` (type: "Filter", config: {"expression":"pl.col(\\"Age\\") > 18"}) -> Added Filter [f1]');
    expect(md).not.toContain('more detail');
    expect(md).toContain('-> error: denied');
    expect(md).toContain('- Added: Filter [f1]');
    expect(md).toContain('- Changed: Input [in1]');
    expect(md).toContain('  - Input [in1] `source`: "a.csv" -> "b.csv"');
    expect(md).toContain('- Connections: 1 added, 0 removed');
    expect(md).toContain('<summary>Sent with this request: the error</summary>');
  });

  it('writes no secrets', () => {
    expect(md).not.toContain('hunter22');
    expect(md).toContain(`password: ${REDACTED}`);
    expect(md).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(md).not.toMatch(/provider|model:/i);
  });

  it('redacts the configured keys wherever they appear', () => {
    const leaked = conversationToMarkdown({
      title: 'k',
      messages: [{ id: '1', role: 'user', content: 'my key is my-secret-api-key-123 ok', timestamp: t0 }],
      exportedAt: new Date(t0),
      secrets: ['my-secret-api-key-123'],
    });
    expect(leaked).toContain(`my key is ${REDACTED} ok`);
  });
});

describe('helpers', () => {
  it('redacts key and token shapes', () => {
    expect(redactSecrets('Authorization: Bearer abcdefghijkl.mnop')).toBe(`Authorization: ${REDACTED}`);
    expect(redactSecrets('AIzaSyA1234567890abcdefghijklmn')).toBe(REDACTED);
    expect(redactSecrets('short', ['abc'])).toBe('short');
  });

  it('makes a safe file name', () => {
    expect(exportFileName('Joins / cleanup: v2?', new Date(2026, 11, 12))).toBe('joins-cleanup-v2-2026-12-12.md');
    expect(exportFileName('***', new Date(2026, 0, 3))).toBe('conversation-2026-01-03.md');
  });
});

describe('downloadConversationMarkdown', () => {
  const created: Blob[] = [];
  beforeEach(() => {
    created.length = 0;
    vi.stubGlobal('URL', Object.assign(Object.create(URL), {
      createObjectURL: vi.fn((b: Blob) => {
        created.push(b);
        return 'blob:x';
      }),
      revokeObjectURL: vi.fn(),
    }));
    useWorkflowStore.getState().newWorkflow({ name: 'Titanic' });
    useAIStore.getState().restoreSession(undefined);
    useAIStore.setState({ apiKey: 'main-key-should-not-appear' });
    useAIStore.getState().addMessage({ id: 'u', role: 'user', content: 'hello main-key-should-not-appear', timestamp: t0 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useAIStore.setState({ enabled: false, externalAgentAccess: false, apiKey: '' });
  });

  it.each([false, true])('is refused while Built-in AI is off (external access %s)', (external) => {
    useAIStore.setState({ enabled: false, externalAgentAccess: external });
    expect(() => downloadConversationMarkdown()).toThrow(BuiltInAIDisabledError);
    expect(created).toHaveLength(0);
  });

  it.each([false, true])('downloads the active conversation (external access %s)', async (external) => {
    useAIStore.setState({ enabled: true, externalAgentAccess: external });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const name = downloadConversationMarkdown();
    expect(click).toHaveBeenCalledOnce();
    expect(name).toMatch(/\.md$/);
    expect(created).toHaveLength(1);
    const text = await created[0]!.text();
    expect(text).toContain('- Workflow: Titanic');
    expect(text).toContain('hello [redacted]');
    expect(text).not.toContain('main-key-should-not-appear');
    click.mockRestore();
  });

  it('names the export after the conversation', () => {
    const data = currentConversationExport(new Date(t0));
    expect(data.title).toBe(useAIStore.getState().threads.find((t) => t.id === useAIStore.getState().activeThreadId)!.name);
  });
});
