/**
 * Platform Abstraction Types
 * 
 * Platform-agnostic interfaces for native functionality.
 * Implementations exist for Tauri (desktop) and Web (limited).
 */

import type { AppSettings } from '../types/settings';
import type {
  ConnectionInfo,
  CreateConnectionInput,
  UpdateConnectionInput,
  ConnectionTestResult,
} from '../types/connections';

// =============================================================================
// File Operations
// =============================================================================

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface OpenDialogOptions {
  title?: string;
  defaultPath?: string;
  buttonLabel?: string;
  filters?: FileFilter[];
  properties?: ('openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles')[];
  message?: string;
}

export interface SaveDialogOptions {
  title?: string;
  defaultPath?: string;
  buttonLabel?: string;
  filters?: FileFilter[];
  message?: string;
}

export interface FileOperations {
  /**
   * Read a text file.
   *
   * Desktop shells only honour paths the user chose in a native open or save
   * dialog during this session (returned by showOpenDialog/showSaveDialog);
   * any other path is rejected.
   * @param filePath Absolute path returned by a dialog
   * @returns File contents as a string
   */
  readFile(filePath: string): Promise<string>;

  /**
   * Write text to a file. Subject to the same dialog-granted path rule as
   * readFile. Rejects if the write fails.
   * @param filePath Absolute path returned by a dialog
   * @param content Content to write
   */
  writeFile(filePath: string, content: string): Promise<void>;

  /**
   * Show a native open file dialog.
   * @param options Dialog options
   * @returns Selected file path, or null if cancelled
   */
  showOpenDialog(options?: OpenDialogOptions): Promise<string | null>;

  /**
   * Show a native save file dialog.
   * @param options Dialog options
   * @returns Selected file path, or null if cancelled
   */
  showSaveDialog(options?: SaveDialogOptions): Promise<string | null>;
}

// =============================================================================
// Settings Operations
// =============================================================================

export interface SettingsOperations {
  /**
   * Load application settings from persistent storage.
   */
  getSettings(): Promise<AppSettings>;

  /**
   * Save application settings to persistent storage.
   */
  setSettings(settings: AppSettings): Promise<void>;
}

// =============================================================================
// Bundled Server
// =============================================================================

/**
 * The desktop shell's view of the Server it runs (Full build). `ready` gives
 * the URL to use (no trailing slash, no `/api`): the port is 25811 unless
 * another program held it. `external` means this shell runs no Server, so
 * the configured Server URL applies; its `bundled` is true when the build has
 * a bundled Server that is only switched off (auto-start off), false when
 * there is none (Client build, browser, development), and absent when the
 * shell did not say.
 */
export type BackendStatus =
  | { state: 'starting' }
  | { state: 'ready'; url: string }
  | { state: 'failed'; message: string; output?: string[] }
  | { state: 'external'; bundled?: boolean };

/**
 * Whether the shell that reported `status` has a bundled Server at all, or
 * null when it did not say (an `external` status without `bundled`, as from
 * an older shell or a failed status call): the stored mode then stands.
 */
export function hasBundledServer(status: BackendStatus): boolean | null {
  if (status.state !== 'external') return true;
  return typeof status.bundled === 'boolean' ? status.bundled : null;
}

export interface BackendOperations {
  status(): Promise<BackendStatus>;
  /**
   * Start the bundled Server again after a failed start. Returns at once;
   * follow the new start with status(). Does nothing when the shell runs no
   * Server or the last start did not fail.
   */
  retry(): Promise<void>;
  /**
   * Origins (`scheme://host:port`) of the local model servers, such as Ollama
   * or LM Studio, that the user let the bundled Server's AI proxy reach.
   * Empty when the shell runs no Server or none were allowed.
   */
  localModelServers(): Promise<string[]>;
  /**
   * Save that list of origins. When it changed and the shell runs its Server,
   * the shell restarts the Server so the list applies, and this resolves with
   * the Server's status once the restart is over. Rejects with the shell's
   * reason when an entry is not the plain origin of a local address (the
   * rule of `hostKind` in `ai/localModels`), while the Server is starting or
   * restarting, or when the shell cannot do this at all.
   */
  setLocalModelServers(origins: string[]): Promise<BackendStatus>;
}

// =============================================================================
// Window Operations
// =============================================================================

export interface WindowOperations {
  /**
   * Tell the shell whether any open workflow has unsaved changes, so that
   * closing the window asks first. The desktop shell shows its own dialog;
   * a browser shows its standard "leave this page?" prompt.
   */
  setUnsavedChanges(dirty: boolean): Promise<void>;
}

// =============================================================================
// Authentication Operations
// =============================================================================

export interface AuthOperations {
  /**
   * Get the current session token for backend authentication.
   * In desktop mode, this is an ephemeral token generated at app launch.
   * In browser mode, this may be stored in localStorage or null.
   */
  getSessionToken(): Promise<string | null>;

  /**
   * Set a session token (primarily for browser mode configuration).
   */
  setSessionToken(token: string | null): void;
}

// =============================================================================
// Credential Storage Operations
// =============================================================================

export interface CredentialOperations {
  /**
   * Check if secure credential storage is available.
   * Returns false in browser mode or if OS keychain is unavailable.
   */
  isAvailable(): Promise<boolean>;

  /**
   * List all stored connections (without credentials).
   */
  list(): Promise<ConnectionInfo[]>;

  /**
   * Get a single connection by ID (without credentials).
   */
  get(id: string): Promise<ConnectionInfo | null>;

  /**
   * Create a new connection with encrypted credentials.
   */
  create(input: CreateConnectionInput): Promise<ConnectionInfo>;

  /**
   * Update an existing connection.
   */
  update(id: string, input: UpdateConnectionInput): Promise<ConnectionInfo>;

  /**
   * Delete a connection and its credentials.
   */
  delete(id: string): Promise<void>;

  /**
   * HTTP request to a Server on this computer in which `loom-connection://<id>`
   * references are replaced by the shell with real connection URIs, so
   * credentials never enter the renderer. Credentials echoed back in the
   * response are redacted. The shell refuses any target other than the
   * bundled server, or a loopback Server when it runs none. Rejects unless
   * `capabilities.credentialProxy`.
   *
   * There is deliberately no operation that returns a stored password.
   */
  fetch(url: string, init?: RequestInit): Promise<Response>;

  /**
   * Test a connection by attempting to connect.
   */
  test(id: string): Promise<ConnectionTestResult>;

  /**
   * The Hub sign-in remembered in the OS keychain (the token and the Hub it
   * is for), or null. Only meaningful when `capabilities.secureStorage` is
   * true.
   */
  getHubToken(): Promise<HubTokenEntry | null>;

  /**
   * Remember a Hub sign-in in the OS keychain, or forget it (null). There is
   * one slot: a new sign-in replaces the one before. Rejects when the
   * keychain cannot be used.
   */
  setHubToken(entry: HubTokenEntry | null): Promise<void>;
}

/** A remembered Hub sign-in: the token and the Hub address it was issued by. */
export interface HubTokenEntry {
  /** Hub address, without trailing slashes */
  hubUrl: string;
  token: string;
}

// =============================================================================
// Platform Capabilities
// =============================================================================

export interface PlatformCapabilities {
  /** Whether secure credential storage is available */
  secureStorage: boolean;
  /** Whether native file dialogs are available */
  nativeDialogs: boolean;
  /**
   * Whether the shell can inject stored credentials into requests to a
   * Server on this computer (see CredentialOperations.fetch). Client-owned
   * connections are usable only when this is true.
   */
  credentialProxy: boolean;
}

// =============================================================================
// Platform Adapter Interface
// =============================================================================

export type PlatformName = 'tauri' | 'web';

export interface PlatformAdapter {
  /** Platform identifier */
  readonly name: PlatformName;

  /** Platform capabilities */
  readonly capabilities: PlatformCapabilities;

  /** File system operations */
  readonly files: FileOperations;

  /** Application settings */
  readonly settings: SettingsOperations;

  /** Authentication */
  readonly auth: AuthOperations;

  /** Secure credential storage */
  readonly credentials: CredentialOperations;

  /** The Server the desktop shell runs, if any */
  readonly backend: BackendOperations;

  /** The app window: closing with unsaved changes */
  readonly window: WindowOperations;

  /**
   * Initialize the platform adapter.
   * Should be called once at app startup.
   */
  initialize(): Promise<void>;

  /**
   * Resolves once `capabilities` hold their final values. `initialize`
   * returns before the slow probes finish (the OS keyring can take seconds
   * to answer on a first run, or time out on Linux without a Secret
   * Service), so the first render never waits on them. Until then a
   * capability that needs a probe reads false. Await this before acting on
   * `secureStorage`.
   */
  capabilitiesReady(): Promise<void>;
}
