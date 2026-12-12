/**
 * AI Modes
 *
 * Two independent switches: Built-in Studio AI and External Agent Access.
 * Together they give four modes (manual, external agent only, built-in only,
 * both). This section shows both switches, says which mode is active and
 * what each one means.
 */

import React from 'react';
import { useAIStore, getAIMode, AI_MODE_INFO, type AIMode } from '@state/aiStore';
import { Checkbox } from '@components/ui/Checkbox';

const MODE_ORDER: AIMode[] = ['manual', 'external', 'builtin', 'both'];

export interface AIModesSectionProps {
  /** Shown under the External Agent Access switch while it is on. */
  externalAgentDetails?: React.ReactNode;
}

const AIModesSection: React.FC<AIModesSectionProps> = ({ externalAgentDetails }) => {
  const enabled = useAIStore((s) => s.enabled);
  const externalAgentAccess = useAIStore((s) => s.externalAgentAccess);
  const updateEnabled = useAIStore((s) => s.updateEnabled);
  const updateExternalAgentAccess = useAIStore((s) => s.updateExternalAgentAccess);
  const mode = getAIMode({ enabled, externalAgentAccess });

  return (
    <div className="space-y-3" data-testid="ai-modes">
      <div className="space-y-3">
        <Checkbox
          checked={enabled}
          onCheckedChange={(checked) => updateEnabled(checked === true)}
          label="Built-in Studio AI"
          description="The in-app chat and the expression, filter and formula helpers, using your own LLM provider and API key. Off means no AI buttons and no LLM requests from Studio."
        />
        <Checkbox
          checked={externalAgentAccess}
          onCheckedChange={(checked) => updateExternalAgentAccess(checked === true)}
          label="External agent access (MCP)"
          description="Lets an agent you run yourself, such as Claude Code or Codex, inspect, edit and run the open workflow through the Loom MCP server. Needs no API key in Studio."
        />
        {externalAgentAccess && externalAgentDetails}
      </div>

      <div className="rounded border border-theme-border-primary bg-theme-surface-page px-3 py-2 text-xs space-y-2">
        <div>
          <span className="text-theme-text-tertiary">Current mode: </span>
          <span className="font-medium text-theme-text-primary" data-testid="ai-mode-label">{AI_MODE_INFO[mode].label}</span>
        </div>
        <ul className="space-y-1.5">
          {MODE_ORDER.map((m) => (
            <li
              key={m}
              className={m === mode ? 'text-theme-text-primary' : 'text-theme-text-tertiary'}
              aria-current={m === mode ? 'true' : undefined}
            >
              <span className="font-medium">{AI_MODE_INFO[m].label}:</span> {AI_MODE_INFO[m].description}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

export default AIModesSection;
