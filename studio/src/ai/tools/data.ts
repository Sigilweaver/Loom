/**
 * Data Inspection Tools
 *
 * Vercel AI SDK tool definitions for inspecting data - previews,
 * schemas, column metadata, file browsing.
 */

import { tool } from 'ai';
import { z } from 'zod';
import { useWorkflowStore } from '@state/workflowStore';
import { useSettingsStore } from '@state/settingsStore';
import {
  previewTool,
  getToolSchema,
  profileColumns,
} from '@api';
import { formatPreviewResult, formatCompactProfile, formatSchemaOnly, type ProfileColumn } from '../format';
import { SAMPLE_DATA_WITHHELD, sampleDataAllowed, shareableProfile } from '../dataSharing';
import { listFiles, listFileRoots, searchFiles, getSessionToken } from '@api/backend';
import { describeDatabaseSchema, previewDatabaseQuery } from '@api/backend';
import { getServerUrl } from '@api/serverUrl';
import { resolveConnectionUri } from '@api/connectionResolver';
import { useConnectionStore } from '@state/connectionStore';
import { getHubClient, hasHubClient, initHubClient } from '@api/hub';
import { createLogger } from '../../utils/logger';
import { defaultOutputSocket } from './toolTypes';

const logger = createLogger('AI:DataTools');

/**
 * Find a tool by ID, returning a helpful error if not found.
 * Lists available tool IDs so the agent can self-correct.
 */
function findToolOrError(toolId: string): { tool: ReturnType<typeof useWorkflowStore.getState>['tools'][number] } | { error: string } {
  const { tools } = useWorkflowStore.getState();
  const target = tools.find((t) => t.id === toolId);
  if (target) return { tool: target };

  const available = tools.map((t) => `  ${t.type} [${t.id}]`).join('\n');
  return {
    error: `Tool not found: "${toolId}". Available tools on canvas:\n${available || '  (canvas is empty)'}`,
  };
}

/**
 * Get browse token and server URL based on the current execution mode.
 *
 * - Hub mode: requests a single-use browse token from the Hub.
 * - External mode: uses the session token + configured backend URL.
 * - Bundled mode: uses session token or empty string + backend URL.
 */
async function getBrowseAuth(): Promise<{ token: string; serverUrl: string }> {
  const { executionMode, hub } = useSettingsStore.getState();

  if (executionMode === 'hub') {
    // Restore HubClient if lost (e.g. HMR reload)
    if (!hasHubClient() && hub.sessionToken && hub.url) {
      initHubClient({ url: hub.url, sessionToken: hub.sessionToken });
    }
    if (!hasHubClient()) {
      throw new Error('Hub client not available - check Hub connection in Settings');
    }
    const hubClient = getHubClient();
    const tokenResponse = await hubClient.requestToken();
    return { token: tokenResponse.token, serverUrl: tokenResponse.server_endpoint };
  }

  // External or bundled mode: use session token directly
  const token = getSessionToken() ?? '';
  return { token, serverUrl: getServerUrl() };
}

/**
 * List available data files on the server.
 */
export const listAvailableFiles = tool({
  description: 'List data files. Omit directory to see roots, or pass a root to list its files.',
  inputSchema: z.object({
    directory: z.string().optional().describe('A directory path from the roots list. Omit to list available root directories.'),
  }),
  execute: async ({ directory }) => {
    try {
      const { token, serverUrl } = await getBrowseAuth();

      if (!directory) {
        const roots = await listFileRoots(serverUrl, token);
        const rootList = Array.isArray(roots) ? roots : [];
        return {
          roots: rootList,
          count: rootList.length,
          hint: rootList.length > 0
            ? 'Pass a root as "directory" to list files'
            : 'No data directories found - check server data path configuration',
        };
      }
      const files = await listFiles(serverUrl, token, directory);
      const fileList = Array.isArray(files) ? files : [];
      return {
        directory,
        files: fileList,
        count: fileList.length,
        hint: fileList.length === 0
          ? `No data files found in "${directory}". Try a different directory or use search_files.`
          : undefined,
      };
    } catch (err) {
      logger.error('listAvailableFiles failed', err);
      return { error: err instanceof Error ? err.message : String(err) };
    }
  },
});

/**
 * Preview a tool's output data.
 * Returns compact CSV text instead of JSON to minimize token usage.
 */
export const previewToolOutput = tool({
  description: 'Execute a tool and preview its output as CSV with typed headers. When the user has not enabled sample data sharing, returns the row count and schema only.',
  inputSchema: z.object({
    toolId: z.string().describe('The ID of the tool to preview.'),
    socketId: z.string().optional().describe('Output socket ID. Defaults to the default output (output-match for Join).'),
    limit: z.number().optional().describe('Max rows to return. Default 10.'),
  }),
  execute: async ({ toolId, socketId, limit }) => {
    const { tools, wires, workflowMeta } = useWorkflowStore.getState();
    const found = findToolOrError(toolId);
    if ('error' in found) return found;
    const targetTool = found.tool;

    const socket = socketId
      ?? defaultOutputSocket(targetTool)
      ?? 'Output';

    try {
      const effectiveLimit = limit ?? 10;
      const workflow = { version: '1.0', tools, wires, meta: workflowMeta };
      const result = await previewTool(toolId, workflow, socket, effectiveLimit);
      const rows = result.data?.slice(0, effectiveLimit) ?? [];
      const schema = result.data_schema?.columns ?? [];
      const rowCount = result.row_count ?? rows.length;

      if (!sampleDataAllowed()) {
        return { data: `${formatSchemaOnly(schema, rowCount)}\n${SAMPLE_DATA_WITHHELD}` };
      }
      return { data: formatPreviewResult(rows, schema, rowCount) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  },
});

/**
 * Get column metadata for a tool's output (schema only, no data).
 */
export const getColumnMetadata = tool({
  description: 'Get column names and types for a tool\'s output without executing. Faster than preview.',
  inputSchema: z.object({
    toolId: z.string().describe('The ID of the tool to inspect.'),
    socketId: z.string().optional().describe('Socket ID. Defaults to the default output (output-match for Join).'),
  }),
  execute: async ({ toolId, socketId }) => {
    const { tools, wires, workflowMeta } = useWorkflowStore.getState();
    const found = findToolOrError(toolId);
    if ('error' in found) return found;
    const targetTool = found.tool;

    const socket = socketId
      ?? defaultOutputSocket(targetTool)
      ?? 'Output';

    try {
      const workflow = { version: '1.0', tools, wires, meta: workflowMeta };
      const result = await getToolSchema(toolId, workflow, socket);
      return {
        columns: result.data_schema?.columns?.map((c) => ({
          name: c.name,
          dtype: c.dtype,
          nullable: c.nullable ?? false,
        })) ?? [],
        toolType: targetTool.type,
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  },
});

/**
 * Search for data files by name across all accessible directories.
 */
export const searchFilesTool = tool({
  description: 'Search for data files by name across all directories. Returns paths for Read tool config.',
  inputSchema: z.object({
    query: z.string().describe('Search text to match against filenames (e.g. "titanic", "sales_2024").'),
    extensions: z.string().optional().describe('Comma-separated extensions to filter (e.g. "csv,parquet"). Omit for all data formats.'),
  }),
  execute: async ({ query, extensions }) => {
    try {
      const { token, serverUrl } = await getBrowseAuth();
      const result = await searchFiles(serverUrl, token, query, extensions);
      return {
        results: result.results.map((r) => ({
          name: r.name,
          path: r.path,
          extension: r.extension,
          size: r.size,
          score: r.score,
        })),
      };
    } catch (err) {
      logger.error('searchFiles failed', err);
      return { error: err instanceof Error ? err.message : String(err) };
    }
  },
});

/**
 * Profile a tool's output data - get statistics (min, max, mean, nulls, top values, etc.)
 * Returns compact text profile instead of JSON to minimize token usage.
 */
export const profileToolData = tool({
  description: 'Get column statistics (nulls, uniques; and min, max, mean, top values when sample data sharing is on) for a tool\'s output. Returns compact text.',
  inputSchema: z.object({
    toolId: z.string().describe('The ID of the tool to profile.'),
    socketId: z.string().optional().describe('Output socket ID. Defaults to the default output (output-match for Join).'),
    columns: z.array(z.string()).optional().describe('Specific columns to profile. Omit to profile all columns.'),
  }),
  execute: async ({ toolId, socketId, columns }) => {
    const { tools, wires, workflowMeta } = useWorkflowStore.getState();
    const found = findToolOrError(toolId);
    if ('error' in found) return found;
    const targetTool = found.tool;

    const socket = socketId
      ?? defaultOutputSocket(targetTool)
      ?? 'Output';

    try {
      const workflow = { version: '1.0', tools, wires, meta: workflowMeta };
      const result = await profileColumns(toolId, workflow, socket, columns);

      // Build compact profile columns for the formatter
      const profileCols: ProfileColumn[] = Object.entries(result.columns).map(([name, profile]) => ({
        name,
        dtype: profile.dtype,
        count: profile.count,
        nulls: profile.null_count != null && profile.null_count > 0 ? profile.null_count : undefined,
        null_pct: profile.null_percent != null && profile.null_count != null && profile.null_count > 0
          ? Math.round(profile.null_percent * 10) / 10
          : undefined,
        unique: profile.unique_count,
        min: profile.min,
        max: profile.max,
        mean: profile.mean != null ? Math.round((profile.mean as number) * 100) / 100 : undefined,
        top_values: profile.top_values?.slice(0, 5).map((tv) => ({
          value: String(tv.value),
          count: tv.count,
        })),
      }));

      return {
        data: formatCompactProfile(result.row_count, result.column_count, shareableProfile(profileCols)) +
          (sampleDataAllowed() ? '' : `\n${SAMPLE_DATA_WITHHELD}`),
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  },
});

/**
 * List database connections available to the agent (client-managed only).
 */
export const listDatabaseConnections = tool({
  description: 'List configured database connections. Use the returned connectionId with describe_schema and query_database.',
  inputSchema: z.object({}),
  execute: async () => {
    try {
      const store = useConnectionStore.getState();
      if (!store.loaded) {
        await store.loadConnections();
      }
      const connections = useConnectionStore.getState().connections;
      return {
        connections: connections.map((c) => ({
          connectionId: c.id,
          name: c.name,
          type: c.type,
          host: c.host,
          database: c.database,
        })),
        hint: connections.length === 0
          ? 'No database connections configured. Add one in the Connections panel.'
          : undefined,
      };
    } catch (err) {
      logger.error('listDatabaseConnections failed', err);
      return { error: err instanceof Error ? err.message : String(err) };
    }
  },
});

/**
 * Introspect a database connection and list its tables and columns.
 */
export const describeSchema = tool({
  description: 'List tables and columns for a database connection so you can write correct SQL. Use list_database_connections first to get a connectionId.',
  inputSchema: z.object({
    connectionId: z.string().describe('A connectionId from list_database_connections.'),
  }),
  execute: async ({ connectionId }) => {
    try {
      const { uri, type } = await resolveConnectionUri(connectionId);
      const { token, serverUrl } = await getBrowseAuth();
      const result = await describeDatabaseSchema(serverUrl, token, uri, type);

      if (result.tables.length === 0) {
        return { tables: [], hint: 'No tables found in this database.' };
      }

      // Compact text: one line per table -> name(col:type, col:type)
      const schemaText = result.tables
        .map((t) => `${t.name}(${t.columns.map((c) => `${c.name}:${c.type}`).join(', ')})`)
        .join('\n');

      return { databaseType: type, tableCount: result.tables.length, schema: schemaText };
    } catch (err) {
      logger.error('describeSchema failed', err);
      return { error: err instanceof Error ? err.message : String(err) };
    }
  },
});

/**
 * Run a read-only SQL query against a database connection and preview rows.
 */
export const queryDatabase = tool({
  description: 'Run a read-only SELECT query against a database connection and preview the rows. Only SELECT is allowed. Use describe_schema first to learn table and column names.',
  inputSchema: z.object({
    connectionId: z.string().describe('A connectionId from list_database_connections.'),
    query: z.string().describe('A single read-only SELECT statement.'),
    limit: z.number().optional().describe('Max rows to return. Default 20.'),
  }),
  execute: async ({ connectionId, query, limit }) => {
    try {
      const { uri, type } = await resolveConnectionUri(connectionId);
      const { token, serverUrl } = await getBrowseAuth();
      const effectiveLimit = limit ?? 20;
      const result = await previewDatabaseQuery(serverUrl, token, uri, type, query, effectiveLimit);

      const rows = result.data ?? [];
      const schema = result.data_schema?.columns ?? [];
      if (!sampleDataAllowed()) {
        return { data: `Query OK. ${formatSchemaOnly(schema, result.returned_rows ?? rows.length)}\n${SAMPLE_DATA_WITHHELD}` };
      }
      return { data: formatPreviewResult(rows, schema, result.returned_rows ?? rows.length) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  },
});
