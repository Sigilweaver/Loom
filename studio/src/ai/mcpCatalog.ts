/**
 * Tool catalog for external agents.
 *
 * The Loom MCP server (server/app/mcp) runs without Studio, but an outside
 * agent needs what Studio knows about each tool type: its display name,
 * sockets, default config, field descriptions and an example. This module
 * builds that catalog from Studio's own registries, and a test writes it to
 * `server/app/domain/agent_bridge/tool_catalog.json` and fails when the
 * checked-in copy is stale, the same way `serverToolContract.json` keeps
 * the other direction in sync.
 *
 * Regenerate after changing a tool definition, schema or example:
 *
 *     UPDATE_MCP_CATALOG=1 bun run test src/ai/__tests__/mcpCatalog.test.ts
 */

import { TOOL_DEFINITIONS } from '@data/tools';
import { getToolConfigSchema, type FieldSchema } from '@data/toolConfigSchemas';
import { TOOL_CONFIG_EXAMPLES } from './prompts/toolReference';

export const MCP_CATALOG_VERSION = 1;

export interface McpCatalogTool {
  type: string;
  name: string;
  category: string;
  description: string;
  blocking: boolean;
  sockets: Array<{ id: string; direction: 'input' | 'output'; type?: string; multiple?: boolean }>;
  /** Default config without Studio editor state (keys starting with `_`). */
  defaultConfig: Record<string, unknown>;
  fields: Record<string, FieldSchema>;
  examples: Record<string, unknown>[];
  notes?: string;
  docsUrl?: string;
}

export interface McpCatalog {
  version: number;
  note: string;
  tools: McpCatalogTool[];
}

function withoutEditorState(config: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(config).filter(([key]) => !key.startsWith('_')));
}

export function buildMcpToolCatalog(): McpCatalog {
  const examples = new Map(TOOL_CONFIG_EXAMPLES.map((e) => [e.type, e]));
  const tools = [...TOOL_DEFINITIONS]
    .sort((a, b) => a.type.localeCompare(b.type))
    .map((def): McpCatalogTool => {
      const schema = getToolConfigSchema(def.type);
      const example = examples.get(def.type);
      const entry: McpCatalogTool = {
        type: def.type,
        name: def.name,
        category: def.category,
        description: schema?.description ?? '',
        blocking: def.blocking === true,
        sockets: def.sockets.map((s) => ({
          id: s.id,
          direction: s.direction,
          ...(s.type !== undefined ? { type: s.type } : {}),
          ...(s.multiple !== undefined ? { multiple: s.multiple } : {}),
        })),
        defaultConfig: withoutEditorState(def.defaultConfig as Record<string, unknown>),
        fields: schema?.fields ?? {},
        examples: example?.examples ?? [],
      };
      if (example?.notes) entry.notes = example.notes;
      if (def.docsUrl) entry.docsUrl = def.docsUrl;
      return entry;
    });
  return {
    version: MCP_CATALOG_VERSION,
    note: 'Generated from Studio by src/ai/__tests__/mcpCatalog.test.ts. Do not edit by hand.',
    tools,
  };
}

/** The catalog as the checked-in file holds it (stable key order, trailing newline). */
export function serializeMcpToolCatalog(catalog: McpCatalog): string {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}
