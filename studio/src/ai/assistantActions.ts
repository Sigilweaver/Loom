/**
 * Start a one-click assistant request (Diagnose, Explain) from anywhere in
 * Studio: show the AI tab, then send the request with its context.
 *
 * Does nothing when Built-in Studio AI is off, so no LLM request can start
 * from a stray click.
 */

import { useAIStore } from '@state/aiStore';
import { useUIStore } from '@state/uiStore';
import { sendAgentMessage } from './agent';
import { buildDiagnoseRequest, type DiagnoseTarget, type AssistantRequest } from './diagnose';
import { buildExplainRequest, type ExplainOptions } from './explain';

/** Whether a one-click request can start now. */
export function assistantActionsAvailable(): boolean {
  const s = useAIStore.getState();
  return s.enabled && !s.isGenerating;
}

export async function runAssistantRequest(request: AssistantRequest): Promise<boolean> {
  if (!assistantActionsAvailable()) return false;
  useUIStore.getState().setLeftPaneTab('ai');
  await sendAgentMessage(request.prompt, request.options);
  return true;
}

export async function diagnoseWithAI(target: DiagnoseTarget): Promise<boolean> {
  if (!assistantActionsAvailable()) return false;
  return runAssistantRequest(await buildDiagnoseRequest(target));
}

export async function explainWithAI(options: ExplainOptions): Promise<boolean> {
  return runAssistantRequest(buildExplainRequest(options));
}
