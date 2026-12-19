/**
 * Hub API Client
 *
 * Connects to the Sigilweaver Loom Hub for centralized workflow management,
 * server token acquisition, and connection access.
 *
 * Hub is the orchestration layer that:
 * - Authenticates users
 * - Issues server tokens for server operations
 * - Manages server-side connections
 * - Tracks workflow execution history
 * - Stores workflows with their revision history
 */

import { createLogger } from '../utils/logger';
import { errorDetailMessage } from './errorDetail';

const logger = createLogger('HubAPI');

/**
 * Hub connection configuration
 */
export interface HubConfig {
  /** Hub server URL */
  url: string;
  /** User's session token for Hub authentication */
  sessionToken: string | null;
}

/**
 * Server token response from Hub
 */
export interface ServerToken {
  /** JWT token to send to Server */
  token: string;
  /** Server endpoint URL to send the request to */
  server_endpoint: string;
  /** Seconds until token expires */
  expires_in: number;
}

/**
 * Hub connection types
 */
export type HubConnectionType = 'database' | 'filesystem';
export type HubDatabaseType = 'postgresql' | 'mysql' | 'sqlite' | 'mssql';
export type HubPathType = 'local' | 'unc';
export type HubConnectionStatus = 'healthy' | 'unhealthy' | 'error' | 'unknown';

/**
 * Database-specific config (present when type='database')
 */
export interface HubDatabaseConfig {
  db_type: HubDatabaseType;
  host: string;
  port: number;
  database: string;
}

/**
 * Filesystem-specific config (present when type='filesystem')
 */
export interface HubFilesystemConfig {
  path: string;
  path_type: HubPathType;
}

/**
 * Hub connection info (credential-free metadata)
 */
export interface HubConnectionInfo {
  id: string;
  name: string;
  type: HubConnectionType;
  description: string | null;
  read_only: boolean;
  status: HubConnectionStatus;
  last_checked: string | null;
  last_healthy: string | null;
  last_error: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  // Type-specific configs (only one will be present)
  database_config?: HubDatabaseConfig;
  filesystem_config?: HubFilesystemConfig;
}

/**
 * Server info from Hub
 */
export interface HubServerInfo {
  id: string;
  name: string;
  endpoint_url: string;
  status: string;
  version: string | null;
  last_poll: string | null;
  last_healthy: string | null;
  created_at: string;
}

/**
 * A workflow stored on the Hub (metadata only)
 */
export interface HubWorkflowSummary {
  /** The Hub's id for the stored workflow */
  id: string;
  name: string;
  description: string;
  author: string;
  /** The workflow's own id, from inside the file */
  workflow_id: string;
  folder_path: string;
  tags: string[];
  /** SHA-256 of the current file; changes with every new revision */
  checksum: string;
  /** Username of the owner (who uploaded it) */
  uploaded_by: string;
  created_at: string;
  updated_at: string;
}

/**
 * One saved revision of a Hub workflow
 */
export interface HubWorkflowRevision {
  id: string;
  workflow_id: string;
  revision_number: number;
  parent_revision_id: string | null;
  author: string;
  checksum: string;
  size_bytes: number;
  message: string;
  created_at: string;
}

/** The signed-in Hub user */
export interface HubUser {
  id: string;
  username: string;
  role: string;
}

/** Prefix of a personal API token made in the Hub web app */
export const HUB_API_TOKEN_PREFIX = 'lhub_';

/** Whether a token is a personal API token (rather than a sign-in session). */
export function isHubApiToken(token: string | null | undefined): boolean {
  return !!token && token.startsWith(HUB_API_TOKEN_PREFIX);
}

/** A Hub address in one form: no surrounding spaces or trailing slashes. */
export function normalizeHubUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/** Options for saving a workflow file to the Hub */
export interface HubWorkflowSaveOptions {
  /** File name sent with the upload; must end in .swwf */
  fileName: string;
  /** Note recorded on the new revision */
  message?: string | undefined;
}

/**
 * Custom error for Hub API errors
 */
export class HubError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public errorType?: string
  ) {
    super(message);
    this.name = 'HubError';
  }
}

/**
 * Hub API Client
 *
 * Provides methods for interacting with the Hub orchestration platform.
 */
export class HubClient {
  private url: string;
  private sessionToken: string | null;

  constructor(config: HubConfig) {
    this.url = normalizeHubUrl(config.url);
    this.sessionToken = config.sessionToken;
  }

  /** The Hub address this client talks to (see normalizeHubUrl). */
  get baseUrl(): string {
    return this.url;
  }

  /**
   * Update the session token (e.g., after login or token refresh)
   */
  setSessionToken(token: string | null): void {
    this.sessionToken = token;
  }

  /**
   * Make an authenticated request to Hub
   */
  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
    responseType: 'json' | 'text' = 'json'
  ): Promise<T> {
    const url = `${this.url}${endpoint}`;

    // A form upload sets its own multipart Content-Type.
    const headers: Record<string, string> =
      options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' };

    if (this.sessionToken) {
      headers['Authorization'] = `Bearer ${this.sessionToken}`;
    } else {
      console.warn('[HubClient] No session token - request will be unauthenticated:', endpoint);
    }

    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          ...headers,
          ...options.headers,
        },
      });

      if (!response.ok) {
        let errorMessage = `HTTP ${response.status}: ${response.statusText}`;

        try {
          const errorData = await response.json();
          errorMessage = errorDetailMessage(errorData.detail, errorMessage);
        } catch {
          // Use status text if response isn't JSON
        }

        // Handle specific status codes
        if (response.status === 401) {
          logger.warn('Hub session expired or invalid');
        }

        throw new HubError(errorMessage, response.status);
      }

      // Some endpoints may return 204 No Content (e.g., logout).
      if (response.status === 204) {
        return undefined as T;
      }

      if (responseType === 'text') {
        return (await response.text()) as T;
      }

      // If the response has an empty body, treat it as undefined.
      const contentLength = response.headers.get('content-length');
      if (contentLength === '0') {
        return undefined as T;
      }

      return await response.json();
    } catch (error) {
      if (error instanceof HubError) {
        throw error;
      }

      const message = error instanceof Error ? error.message : String(error);
      throw new HubError(`Failed to connect to Hub: ${message}`, 0);
    }
  }

  // ===========================================================================
  // Authentication
  // ===========================================================================

  /**
   * Login to Hub with username and password
   */
  async login(username: string, password: string): Promise<{ token: string; user: { id: string; username: string; role: string } }> {
    const response = await this.request<{
      access_token: string;
      token_type: string;
      user: { id: string; username: string; role: string };
    }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });

    this.sessionToken = response.access_token;

    return {
      token: response.access_token,
      user: response.user,
    };
  }

  /**
   * Sign in with a personal API token made in the Hub web app. The token is
   * checked by asking the Hub who it belongs to; a token the Hub refuses is
   * not kept.
   */
  async loginWithToken(token: string): Promise<{ token: string; user: HubUser }> {
    const trimmed = token.trim();
    if (!isHubApiToken(trimmed)) {
      throw new HubError(
        `That is not a Hub API token. Tokens start with "${HUB_API_TOKEN_PREFIX}".`,
        0
      );
    }
    const previous = this.sessionToken;
    this.sessionToken = trimmed;
    try {
      const user = await this.getCurrentUser();
      return { token: trimmed, user };
    } catch (error) {
      this.sessionToken = previous;
      if (error instanceof HubError && error.statusCode === 401) {
        throw new HubError('The Hub did not accept this token. It may have expired or been revoked.', 401);
      }
      throw error;
    }
  }

  /**
   * Logout from Hub. A personal API token is only forgotten here: it stays
   * valid until it expires or is revoked in the Hub web app.
   */
  async logout(): Promise<void> {
    try {
      if (!isHubApiToken(this.sessionToken)) {
        await this.request('/api/v1/auth/logout', { method: 'POST' });
      }
    } finally {
      this.sessionToken = null;
    }
  }

  /**
   * Get current user info
   */
  async getCurrentUser(): Promise<HubUser> {
    return this.request('/api/v1/auth/me');
  }

  // ===========================================================================
  // Workflows
  // ===========================================================================

  /**
   * List the workflows the current user can open: their own, or every
   * workflow for auditors and above.
   */
  async listWorkflows(filters: { search?: string; folder?: string } = {}): Promise<HubWorkflowSummary[]> {
    const params = new URLSearchParams();
    if (filters.search) params.set('search', filters.search);
    if (filters.folder) params.set('folder', filters.folder);
    const query = params.toString();
    const response = await this.request<{ workflows: HubWorkflowSummary[]; total: number }>(
      `/api/v1/workflows${query ? `?${query}` : ''}`
    );
    return response.workflows;
  }

  /**
   * Get one workflow's metadata (its checksum tells whether it changed)
   */
  async getWorkflow(id: string): Promise<HubWorkflowSummary> {
    return this.request(`/api/v1/workflows/${encodeURIComponent(id)}`);
  }

  /**
   * A workflow's revisions, newest first
   */
  async listWorkflowRevisions(id: string): Promise<HubWorkflowRevision[]> {
    const response = await this.request<{ revisions: HubWorkflowRevision[]; total: number }>(
      `/api/v1/workflows/${encodeURIComponent(id)}/revisions`
    );
    return response.revisions;
  }

  /**
   * The .swwf file of one revision, as text
   */
  async downloadWorkflowRevision(id: string, revisionId: string): Promise<string> {
    return this.request<string>(
      `/api/v1/workflows/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revisionId)}/download`,
      {},
      'text'
    );
  }

  /**
   * The current .swwf file of a workflow, as text
   */
  async downloadWorkflow(id: string): Promise<string> {
    return this.request<string>(`/api/v1/workflows/${encodeURIComponent(id)}/download`, {}, 'text');
  }

  /**
   * Upload a workflow as a new Hub workflow (its first revision). The Hub
   * takes the name and description from inside the file.
   */
  async uploadWorkflow(
    content: string,
    options: HubWorkflowSaveOptions & { folderPath?: string | undefined; tags?: string[] | undefined }
  ): Promise<{ id: string; name: string }> {
    const form = workflowForm(content, options);
    form.append('folder_path', options.folderPath || '/');
    form.append('tags', (options.tags ?? []).join(','));
    return this.request('/api/v1/workflows', { method: 'POST', body: form });
  }

  /**
   * Save a workflow file as the next revision of a Hub workflow. Only its
   * owner can do this. The Hub does not check for a newer revision itself:
   * callers compare checksums first (see getWorkflow).
   */
  async updateWorkflow(
    id: string,
    content: string,
    options: HubWorkflowSaveOptions
  ): Promise<HubWorkflowSummary> {
    return this.request(`/api/v1/workflows/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: workflowForm(content, options),
    });
  }

  // ===========================================================================
  // Capabilities (Server Token Acquisition)
  // ===========================================================================

  /**
   * Request a server token for any operation
   *
   * This is the unified method for getting authorization to interact
   * with a Server. The returned token is opaque - all metadata is stored
   * server-side in Hub.
   *
   * @param serverId - ID of the server to target (optional, Hub picks if not specified)
   * @returns Server token with endpoint and expiration
   */
  async requestToken(serverId?: string): Promise<ServerToken> {
    logger.info('Requesting server token from Hub');

    const body = serverId ? { server_id: serverId } : {};
    const response = await this.request<ServerToken>('/api/v1/capabilities/token', {
      method: 'POST',
      body: JSON.stringify(body),
    });

    logger.info(`Got server token for ${response.server_endpoint}, expires in ${response.expires_in}s`);

    return response;
  }

  /**
   * List connections the current user has access to
   */
  async listConnections(): Promise<HubConnectionInfo[]> {
    const response = await this.request<{ connections: HubConnectionInfo[]; total: number }>('/api/v1/connections');
    return response.connections;
  }

  /**
   * Get a specific connection by ID
   */
  async getConnection(id: string): Promise<HubConnectionInfo> {
    return this.request(`/api/v1/connections/${id}`);
  }

  // ===========================================================================
  // Servers
  // ===========================================================================

  /**
   * List available servers
   */
  async listServers(): Promise<HubServerInfo[]> {
    const response = await this.request<{ servers: HubServerInfo[]; total: number }>('/api/v1/servers');
    return response.servers;
  }

  /**
   * Get a specific server by ID
   */
  async getServer(id: string): Promise<HubServerInfo> {
    return this.request(`/api/v1/servers/${id}`);
  }

  // ===========================================================================
  // Health
  // ===========================================================================

  /**
   * Check if Hub is reachable and healthy
   */
  async healthCheck(): Promise<{ status: string }> {
    return this.request('/api/v1/health');
  }
}

function workflowForm(content: string, options: HubWorkflowSaveOptions): FormData {
  const form = new FormData();
  form.append('file', new Blob([content], { type: 'application/json' }), options.fileName);
  form.append('message', options.message ?? '');
  return form;
}

// =============================================================================
// Singleton Management
// =============================================================================

let hubClient: HubClient | null = null;

/**
 * Initialize the Hub client with configuration
 */
export function initHubClient(config: HubConfig): HubClient {
  hubClient = new HubClient(config);
  return hubClient;
}

/**
 * Get the Hub client instance
 * @throws Error if Hub client is not initialized
 */
export function getHubClient(): HubClient {
  if (!hubClient) {
    throw new Error('Hub client not initialized. Call initHubClient first.');
  }
  return hubClient;
}

/**
 * Check if Hub client is initialized
 */
export function hasHubClient(): boolean {
  return hubClient !== null;
}

/**
 * Clear the Hub client (e.g., on logout)
 */
export function clearHubClient(): void {
  hubClient = null;
}
