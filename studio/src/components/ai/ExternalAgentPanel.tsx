/**
 * External Agent Panel
 *
 * Shown under the External agent access switch while it is on: whether the
 * workflow is shared, when an agent last called in, the run permission, and
 * how to point Claude Code or Codex at the Loom MCP server.
 */

import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useAIStore } from '@state/aiStore';
import { Checkbox } from '@components/ui/Checkbox';
import { useAgentBridgeStatus } from '../../ai/externalAgentBridge';

const SERVER_DIR = '<path to Loom>/server';

export const SETUP_SNIPPETS: Array<{ id: string; label: string; text: string }> = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    text: `claude mcp add loom -- uv run --directory ${SERVER_DIR} --extra mcp loom-mcp`,
  },
  {
    id: 'codex',
    label: 'Codex (~/.codex/config.toml)',
    text: [
      '[mcp_servers.loom]',
      'command = "uv"',
      `args = ["run", "--directory", "${SERVER_DIR}", "--extra", "mcp", "loom-mcp"]`,
    ].join('\n'),
  },
];

function formatAgo(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(timestamp).toLocaleTimeString();
}

const CopyButton: React.FC<{ text: string; label: string }> = ({ text, label }) => {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="p-1 rounded text-theme-text-tertiary hover:text-theme-text-primary hover:bg-theme-surface-hover"
      aria-label={`Copy ${label} setup`}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
          (error: unknown) => {
            console.warn('[ExternalAgentPanel] Failed to copy setup snippet:', error);
          },
        );
      }}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
};

const ExternalAgentPanel: React.FC = () => {
  const allowRun = useAIStore((s) => s.externalAgentAllowRun);
  const updateAllowRun = useAIStore((s) => s.updateExternalAgentAllowRun);
  const { connected, connectionFile, agentLastSeen, lastAgentEdit, error } = useAgentBridgeStatus();

  return (
    <div className="ml-6 space-y-3 text-xs" data-testid="external-agent-panel">
      <div className="rounded border border-theme-border-primary px-3 py-2 space-y-1">
        <div data-testid="external-agent-status">
          {error ? (
            <span className="text-theme-status-error-text">Not shared: {error}</span>
          ) : connected ? (
            <span className="text-theme-text-primary">Sharing the open workflow with agents.</span>
          ) : (
            <span className="text-theme-text-tertiary">Connecting to the Loom Server...</span>
          )}
        </div>
        <div className="text-theme-text-tertiary">
          {agentLastSeen ? `Agent last connected ${formatAgo(agentLastSeen)}.` : 'No agent has connected yet.'}
          {lastAgentEdit && (
            <> Last agent edit {formatAgo(lastAgentEdit.at)}{lastAgentEdit.note ? `: ${lastAgentEdit.note}` : ''}.</>
          )}
        </div>
        {connectionFile && (
          <div className="text-theme-text-tertiary break-all">
            Connection file: <code>{connectionFile}</code>
          </div>
        )}
      </div>

      <Checkbox
        checked={allowRun}
        onCheckedChange={(checked) => updateAllowRun(checked === true)}
        label="Let agents run workflows"
        description="Running a whole workflow writes its outputs (files, database tables). Agents can always preview a tool's rows, which writes nothing."
      />

      <div className="space-y-2">
        <p className="text-theme-text-secondary">
          Add the Loom MCP server to your agent. It finds this Studio by itself while this switch is on.
          Only the active tab is shared, and every agent edit is one Undo step.
        </p>
        {SETUP_SNIPPETS.map((snippet) => (
          <div key={snippet.id} className="space-y-1">
            <div className="flex items-center justify-between text-theme-text-tertiary">
              <span>{snippet.label}</span>
              <CopyButton text={snippet.text} label={snippet.label} />
            </div>
            <pre className="whitespace-pre-wrap break-all rounded bg-theme-surface-page border border-theme-border-primary px-2 py-1.5 font-mono text-[11px] text-theme-text-primary">
              {snippet.text}
            </pre>
          </div>
        ))}
        <p className="text-theme-text-tertiary">
          See the External agents guide in the Loom docs for file mode, read-only mode and limits.
        </p>
      </div>
    </div>
  );
};

export default ExternalAgentPanel;
