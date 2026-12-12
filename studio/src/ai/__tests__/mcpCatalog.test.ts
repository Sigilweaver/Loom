/**
 * Keeps the external-agent tool catalog the Server ships in sync with Studio.
 *
 * Regenerate: UPDATE_MCP_CATALOG=1 bun run test src/ai/__tests__/mcpCatalog.test.ts
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TOOL_DEFINITIONS } from '@data/tools';
import { buildMcpToolCatalog, serializeMcpToolCatalog } from '../mcpCatalog';

const CATALOG_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../server/app/domain/agent_bridge/tool_catalog.json',
);

describe('external agent tool catalog', () => {
  const catalog = buildMcpToolCatalog();
  const serialized = serializeMcpToolCatalog(catalog);

  if (process.env.UPDATE_MCP_CATALOG) {
    writeFileSync(CATALOG_PATH, serialized);
  }

  it('covers every Studio tool type with its sockets and defaults', () => {
    expect(catalog.tools.map((t) => t.type).sort()).toEqual(TOOL_DEFINITIONS.map((d) => d.type).sort());
    for (const tool of catalog.tools) {
      expect(tool.sockets.length).toBeGreaterThan(0);
      expect(Object.keys(tool.defaultConfig).some((k) => k.startsWith('_'))).toBe(false);
    }
  });

  it('matches the copy checked in for the Server', () => {
    expect(existsSync(CATALOG_PATH), `missing ${CATALOG_PATH}; run with UPDATE_MCP_CATALOG=1`).toBe(true);
    const onDisk = readFileSync(CATALOG_PATH, 'utf8');
    expect(onDisk, 'tool_catalog.json is stale; run with UPDATE_MCP_CATALOG=1').toBe(serialized);
  });
});
