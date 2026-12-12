/**
 * "Diagnose with AI" for one validation or run error.
 *
 * Renders nothing when Built-in Studio AI is off, so the error views stay
 * free of AI controls in the Manual and External agent only modes.
 */

import React, { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { useAIStore } from '@state/aiStore';
import { diagnoseWithAI } from '../../ai/assistantActions';
import type { DiagnoseSource } from '../../ai/diagnose';

interface DiagnoseWithAIButtonProps {
  source: DiagnoseSource;
  message: string;
  toolId?: string | undefined;
  className?: string;
}

const DiagnoseWithAIButton: React.FC<DiagnoseWithAIButtonProps> = ({ source, message, toolId, className }) => {
  const enabled = useAIStore((s) => s.enabled);
  const isGenerating = useAIStore((s) => s.isGenerating);
  const [starting, setStarting] = useState(false);
  if (!enabled) return null;

  const busy = isGenerating || starting;
  return (
    <button
      type="button"
      onClick={async (e) => {
        e.stopPropagation();
        setStarting(true);
        try {
          await diagnoseWithAI({ source, message, toolId });
        } finally {
          setStarting(false);
        }
      }}
      disabled={busy}
      title={busy ? 'The assistant is busy. Wait for it to finish, or stop it.' : 'Ask the assistant for the cause and a fix. You approve each change.'}
      className={
        className ??
        'flex items-center gap-1 px-2 py-0.5 text-xs rounded border border-theme-border-primary text-theme-text-secondary hover:text-theme-text-primary hover:bg-theme-bg-hover disabled:opacity-50 disabled:cursor-not-allowed shrink-0'
      }
    >
      <Sparkles className="w-3 h-3" aria-hidden="true" />
      Diagnose with AI
    </button>
  );
};

export default DiagnoseWithAIButton;
