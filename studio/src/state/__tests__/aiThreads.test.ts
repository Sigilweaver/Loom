/**
 * Named conversations per workflow tab.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { useAIStore, loadPersistedThreads, threadNameFromPrompt, type ChatMessage } from '../aiStore';
import { useWorkflowStore } from '../workflowStore';

const msg = (id: string, role: ChatMessage['role'], content: string): ChatMessage => ({ id, role, content, timestamp: Date.now() });

function workflowId(): string {
  return useWorkflowStore.getState().workflowMeta.workflowId;
}

beforeEach(() => {
  localStorage.clear();
  useWorkflowStore.getState().newWorkflow();
  useAIStore.setState({ isGenerating: false });
  // A tab opened on a fresh workflow.
  useAIStore.getState().restoreSession(undefined);
});

describe('conversations', () => {
  it('names a conversation from its first message', () => {
    useAIStore.getState().addMessage(msg('1', 'user', 'Build a workflow that joins orders to customers by id\nand more'));
    useAIStore.getState().addMessage(msg('2', 'user', 'second'));
    const [thread] = useAIStore.getState().threads;
    expect(thread!.name).toBe('Build a workflow that joins orders to...');
    expect(threadNameFromPrompt('  short  ')).toBe('short');
  });

  it('keeps each conversation separate when switching', () => {
    const s = useAIStore.getState();
    s.addMessage(msg('1', 'user', 'first chat'));
    const firstId = useAIStore.getState().activeThreadId;
    expect(useAIStore.getState().newThread()).toBe(true);
    expect(useAIStore.getState().messages).toEqual([]);
    useAIStore.getState().addMessage(msg('2', 'user', 'second chat'));
    const secondId = useAIStore.getState().activeThreadId;

    expect(useAIStore.getState().switchThread(firstId)).toBe(true);
    expect(useAIStore.getState().messages.map((m) => m.content)).toEqual(['first chat']);
    expect(useAIStore.getState().switchThread(secondId)).toBe(true);
    expect(useAIStore.getState().messages.map((m) => m.content)).toEqual(['second chat']);
    expect(useAIStore.getState().getThreads().map((t) => t.name).sort()).toEqual(['first chat', 'second chat']);
  });

  it('refuses to change conversations while a turn runs', () => {
    useAIStore.getState().addMessage(msg('1', 'user', 'a'));
    const firstId = useAIStore.getState().activeThreadId;
    useAIStore.getState().newThread();
    useAIStore.setState({ isGenerating: true });
    expect(useAIStore.getState().newThread()).toBe(false);
    expect(useAIStore.getState().switchThread(firstId)).toBe(false);
    expect(useAIStore.getState().deleteThread(useAIStore.getState().activeThreadId)).toBe(false);
    useAIStore.setState({ isGenerating: false });
  });

  it('renames, and a renamed conversation keeps its name', () => {
    const id = useAIStore.getState().activeThreadId;
    useAIStore.getState().renameThread(id, '  Revenue checks  ');
    useAIStore.getState().addMessage(msg('1', 'user', 'first message'));
    expect(useAIStore.getState().threads[0]!.name).toBe('Revenue checks');
    useAIStore.getState().renameThread(id, '   ');
    expect(useAIStore.getState().threads[0]!.name).toBe('Revenue checks');
  });

  it('deleting the active conversation moves to another', () => {
    useAIStore.getState().addMessage(msg('1', 'user', 'keep me'));
    useAIStore.getState().newThread();
    useAIStore.getState().addMessage(msg('2', 'user', 'delete me'));
    expect(useAIStore.getState().deleteThread(useAIStore.getState().activeThreadId)).toBe(true);
    expect(useAIStore.getState().threads).toHaveLength(1);
    expect(useAIStore.getState().messages.map((m) => m.content)).toEqual(['keep me']);
  });

  it('travels with the tab snapshot', () => {
    useAIStore.getState().addMessage(msg('1', 'user', 'one'));
    useAIStore.getState().newThread();
    useAIStore.getState().addMessage(msg('2', 'user', 'two'));
    const snap = useAIStore.getState().snapshotSession();
    expect(snap.threads).toHaveLength(2);

    useWorkflowStore.getState().newWorkflow();
    useAIStore.getState().restoreSession(undefined);
    expect(useAIStore.getState().threads).toHaveLength(1);
    expect(useAIStore.getState().messages).toEqual([]);

    useAIStore.getState().restoreSession(snap);
    expect(useAIStore.getState().threads).toHaveLength(2);
    expect(useAIStore.getState().messages.map((m) => m.content)).toEqual(['two']);
  });

  it('accepts a snapshot from before conversations existed', () => {
    useAIStore.getState().restoreSession({
      messages: [msg('1', 'user', 'old')],
      sessionUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      stoppedAtLimit: false,
      error: null,
    });
    expect(useAIStore.getState().threads).toHaveLength(1);
    expect(useAIStore.getState().messages.map((m) => m.content)).toEqual(['old']);
  });
});

describe('saved conversations', () => {
  it('are saved per workflow and come back when the workflow is opened again', () => {
    useAIStore.getState().addMessage(msg('1', 'user', 'about this workflow'));
    const id = workflowId();
    expect(loadPersistedThreads(id)?.threads[0]?.messages).toHaveLength(1);

    // Another workflow in a new tab starts empty.
    useWorkflowStore.getState().newWorkflow();
    useAIStore.getState().restoreSession(undefined);
    expect(useAIStore.getState().messages).toEqual([]);

    // Opening the first workflow again in a new tab brings its conversation back.
    const meta = useWorkflowStore.getState().workflowMeta;
    useWorkflowStore.getState().loadWorkflow([], [], { ...meta, workflowId: id });
    useAIStore.getState().restoreSession(undefined);
    expect(useAIStore.getState().messages.map((m) => m.content)).toEqual(['about this workflow']);
  });

  it('a fresh tab on the same workflow does not wipe them; clearing does', () => {
    useAIStore.getState().addMessage(msg('1', 'user', 'saved'));
    const id = workflowId();
    useAIStore.getState().newThread();
    expect(loadPersistedThreads(id)?.threads).toHaveLength(1);
    useAIStore.getState().switchThread(useAIStore.getState().threads[0]!.id);
    useAIStore.getState().clearChat();
    expect(loadPersistedThreads(id)).toBeNull();
  });

  it('empty conversations are not saved', () => {
    useAIStore.getState().newThread();
    expect(loadPersistedThreads(workflowId())).toBeNull();
  });
});
