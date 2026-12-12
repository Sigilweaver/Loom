/**
 * The inline "Ask AI" expression helper's generator: proposes an expression
 * with an explanation, never runs while Built-in Studio AI is off, and
 * behaves the same whatever the external agent switch says.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';

const current: { model: unknown } = { model: null };
const createModel = vi.fn(async () => current.model);
vi.mock('../providers', async (orig) => ({
  ...(await orig<typeof import('../providers')>()),
  createLanguageModel: (...args: unknown[]) => createModel(...(args as [])),
}));

import { generateExpression } from '../agent';
import { BuiltInAIDisabledError } from '../providers';
import { buildExpressionProposalPrompt } from '../prompts/expression';
import { useAIStore } from '@state/aiStore';

function replyModel(text: string) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: undefined },
      usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
      warnings: [],
    }) as never,
  });
}

function promptText(model: MockLanguageModelV4): string {
  return JSON.stringify(model.doGenerateCalls[0]!.prompt);
}

const columns = [
  { name: 'Age', dtype: 'Int64', nullable: true },
  { name: 'Fare', dtype: 'Float64' },
];

beforeEach(() => {
  createModel.mockClear();
  current.model = null;
  useAIStore.setState({
    enabled: true,
    externalAgentAccess: false,
    provider: 'openai-compatible',
    model: 'local',
    apiKey: '',
    useExpressionModel: false,
  });
});

describe('generateExpression (proposal)', () => {
  it.each([false, true])('refuses before any provider call while Built-in AI is off (external access %s)', async (external) => {
    useAIStore.setState({ enabled: false, externalAgentAccess: external });
    current.model = replyModel('{"expression":"pl.col(\\"Age\\") > 18","explanation":"x"}');
    await expect(generateExpression('adults', columns, 'Filter')).rejects.toBeInstanceOf(BuiltInAIDisabledError);
    expect(createModel).not.toHaveBeenCalled();
    expect((current.model as MockLanguageModelV4).doGenerateCalls).toHaveLength(0);
  });

  it.each([false, true])('returns an expression and an explanation (external access %s)', async (external) => {
    useAIStore.setState({ externalAgentAccess: external });
    const model = replyModel('{"expression":"pl.col(\\"Age\\") > 18  # Adults","explanation":"Keeps passengers older than 18."}');
    current.model = model;

    const result = await generateExpression('adults only', columns, 'Filter', ['is_null'], 'pl.col("Age") > 10');

    expect(result.error).toBeUndefined();
    expect(result.proposal).toEqual({
      expression: 'pl.col("Age") > 18  # Adults',
      explanation: 'Keeps passengers older than 18.',
    });
    const sent = promptText(model);
    expect(sent).toContain('Age (Int64, nullable)');
    expect(sent).toContain('adults only');
    expect(sent).toContain('Current Expression');
    expect(sent).toContain('explanation');
  });

  it('asks cloud providers for a structured reply', async () => {
    useAIStore.setState({ provider: 'anthropic', apiKey: 'k', model: 'm' });
    const model = replyModel('{"expression":"pl.col(\\"Fare\\") * 2","explanation":"Doubles the fare."}');
    current.model = model;
    const result = await generateExpression('double fare', columns, 'Formula');
    expect(result.proposal?.expression).toBe('pl.col("Fare") * 2');
    expect(model.doGenerateCalls[0]!.responseFormat?.type).toBe('json');
  });

  it('strips a code fence the model put inside the expression', async () => {
    current.model = replyModel(JSON.stringify({ expression: '```python\npl.col("Fare") + 1\n```', explanation: '' }));
    const result = await generateExpression('fare plus one', columns, 'Formula');
    expect(result.proposal).toEqual({ expression: 'pl.col("Fare") + 1', explanation: '' });
  });

  it('reports a reply that is not a proposal as an error', async () => {
    current.model = replyModel('pl.col("Age") > 18');
    const result = await generateExpression('adults', columns, 'Filter');
    expect(result.proposal).toBeUndefined();
    expect(result.error).toMatch(/valid JSON/);
  });

  it('reports an empty expression as an error', async () => {
    current.model = replyModel('{"expression":"   ","explanation":"nothing"}');
    const result = await generateExpression('adults', columns, 'Filter');
    expect(result.error).toBeTruthy();
  });

  it('says when no model is configured, without calling a provider', async () => {
    useAIStore.setState({ model: '' });
    const result = await generateExpression('adults', columns, 'Filter');
    expect(result.error).toMatch(/No model selected/);
    expect(createModel).not.toHaveBeenCalled();
  });
});

describe('buildExpressionProposalPrompt', () => {
  it('leaves out the current expression section when the editor is empty', () => {
    const prompt = buildExpressionProposalPrompt(columns, 'adults', 'Filter', undefined, '   ');
    expect(prompt).not.toContain('Current Expression');
    expect(prompt).toContain('"explanation"');
    expect(prompt).toContain('boolean');
  });

  it('bounds a very long current expression', () => {
    const prompt = buildExpressionProposalPrompt(columns, 'x', 'Formula', undefined, 'a'.repeat(10_000));
    expect(prompt.length).toBeLessThan(10_000);
    expect(prompt).toContain('[truncated]');
  });
});
