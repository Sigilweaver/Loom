//! Credential management commands
//!
//! Secure storage for database connections. Connection metadata (name, host,
//! port, database, username) is stored in `tauri-plugin-store`, while the
//! password is stored separately in the OS-native credential store
//! (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux)
//! through that platform's `keyring-core` store. Passwords are never written to disk in cleartext.

use chrono::Utc;
use keyring_core::api::CredentialStoreApi;
use keyring_core::{Entry, Error as KeyringError};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;
use uuid::Uuid;

const CONNECTIONS_STORE: &str = "connections.json";

/// Service name used to namespace credentials in the OS keychain.
const KEYRING_SERVICE: &str = "app.sigilweaver.loom.studio.connections";

/// Session token for backend authentication (ephemeral, regenerated each launch)
static SESSION_TOKEN: Mutex<Option<String>> = Mutex::new(None);

// ---------------------------------------------------------------------------
// OS keychain helpers - the password is the only secret and lives only here.
// ---------------------------------------------------------------------------

/// An entry in this platform's credential store. The store is opened for each
/// entry: on Linux it holds a D-Bus session, which would go stale if the
/// Secret Service restarted while Studio runs.
fn store_entry(service: &str, account: &str) -> keyring_core::Result<Entry> {
    #[cfg(target_os = "linux")]
    let store = dbus_secret_service_keyring_store::Store::new()?;
    #[cfg(target_os = "macos")]
    let store = apple_native_keyring_store::keychain::Store::new()?;
    #[cfg(target_os = "windows")]
    let store = windows_native_keyring_store::Store::new()?;
    store.build(service, account, None)
}

fn keyring_entry(id: &str) -> Result<Entry, String> {
    store_entry(KEYRING_SERVICE, id).map_err(|e| format!("Failed to open keychain entry: {e}"))
}

fn store_password(id: &str, password: &str) -> Result<(), String> {
    keyring_entry(id)?
        .set_password(password)
        .map_err(|e| format!("Failed to store credential in keychain: {e}"))
}

fn get_password(id: &str) -> Result<Option<String>, String> {
    match keyring_entry(id)?.get_password() {
        Ok(pw) => Ok(Some(pw)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(e) => Err(format!("Failed to read credential from keychain: {e}")),
    }
}

fn delete_password(id: &str) -> Result<(), String> {
    match keyring_entry(id)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(KeyringError::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete credential from keychain: {e}")),
    }
}

// ---------------------------------------------------------------------------
// Hub sign-in token. Studio keeps it here only while "Remember login" is on;
// otherwise it lives in memory for the session. The stored text is opaque to
// the shell: Studio writes the token together with the Hub address it is for.
// ---------------------------------------------------------------------------

/// Service name for the remembered Hub token, apart from connection secrets.
const HUB_KEYRING_SERVICE: &str = "app.sigilweaver.loom.studio.hub";
const HUB_KEYRING_ACCOUNT: &str = "session-token";

fn hub_token_entry() -> Result<Entry, String> {
    store_entry(HUB_KEYRING_SERVICE, HUB_KEYRING_ACCOUNT)
        .map_err(|e| format!("Failed to open keychain entry: {e}"))
}

/// The remembered Hub sign-in, if any.
#[tauri::command]
pub async fn get_hub_token() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| match hub_token_entry()?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(e) => Err(format!("Failed to read Hub token from keychain: {e}")),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Remember the Hub sign-in, or forget it when `token` is null.
#[tauri::command]
pub async fn set_hub_token(token: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = hub_token_entry()?;
        match token {
            Some(token) => entry
                .set_password(&token)
                .map_err(|e| format!("Failed to store Hub token in keychain: {e}")),
            None => match entry.delete_credential() {
                Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
                Err(e) => Err(format!("Failed to delete Hub token from keychain: {e}")),
            },
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Database connection types
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum DatabaseType {
    Postgresql,
    Mysql,
    Sqlite,
    Mssql,
}

/// Stored connection metadata (password lives in the OS keychain, not here)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredConnection {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub db_type: DatabaseType,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub username: String,
    // Password is stored in the OS keychain, never serialized to the store.
    // `skip_serializing` keeps it out of connections.json; `default` lets us
    // still read any legacy plaintext value so it can be migrated on load.
    #[serde(skip_serializing, default)]
    pub password: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Public connection info (without credentials)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub db_type: DatabaseType,
    pub owner: String,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Resolved connection: what the credential proxy needs to build a connection
/// URI. Rust-side only; it is never returned over IPC, so it is not
/// serializable.
#[derive(Debug, Clone)]
pub struct ResolvedConnection {
    pub db_type: DatabaseType,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub username: String,
    pub password: String,
}

/// Input for creating a connection
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateConnectionInput {
    pub name: String,
    #[serde(rename = "type")]
    pub db_type: DatabaseType,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub username: String,
    pub password: String,
}

/// Input for updating a connection
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateConnectionInput {
    pub name: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
}

/// Connection test result
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionTestResult {
    pub success: bool,
    pub message: String,
}

impl StoredConnection {
    fn to_info(&self) -> ConnectionInfo {
        ConnectionInfo {
            id: self.id.clone(),
            name: self.name.clone(),
            db_type: self.db_type.clone(),
            owner: "client".to_string(),
            host: self.host.clone(),
            port: self.port,
            database: self.database.clone(),
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
        }
    }

    fn to_resolved(&self, password: String) -> ResolvedConnection {
        ResolvedConnection {
            db_type: self.db_type.clone(),
            host: self.host.clone(),
            port: self.port,
            database: self.database.clone(),
            username: self.username.clone(),
            password,
        }
    }
}

/// Initialize session token on app startup
pub fn initialize_session(_app: &AppHandle) -> Result<(), String> {
    let token = Uuid::new_v4().to_string();
    let mut session = SESSION_TOKEN.lock().map_err(|e| e.to_string())?;
    *session = Some(token.clone());
    println!("[Credentials] Generated ephemeral session token");
    Ok(())
}

/// Get the current session token for backend auth
#[tauri::command]
pub async fn get_session_token() -> Result<Option<String>, String> {
    let session = SESSION_TOKEN.lock().map_err(|e| e.to_string())?;
    Ok(session.clone())
}

/// Read the current session token from Rust (for wiring into the spawned
/// server's environment). Returns `None` if the session has not been
/// initialized. The token is a plain `Option<String>`, so a poisoned lock
/// (a panic elsewhere while it was held) still holds a valid value: recover it
/// and say so rather than reporting "not initialized".
pub fn session_token() -> Option<String> {
    let guard = SESSION_TOKEN.lock().unwrap_or_else(|poisoned| {
        eprintln!("[Credentials] Session token lock was poisoned; recovering it");
        poisoned.into_inner()
    });
    guard.clone()
}

/// Check if secure credential storage is available.
///
/// Passwords live in the OS-native credential store (Keychain / Credential
/// Manager / Secret Service) via its keyring-core store. On Linux without a running
/// Secret Service (no desktop keyring) that store does not exist, so probe it
/// instead of assuming: check that new passwords have a place to go
/// ([`can_save_passwords`]), then look up a never-used entry, which answers
/// "no entry" when the store works and fails otherwise.
///
/// The probe can be slow (a first unlock of the login keychain, or a D-Bus
/// call that times out when no Secret Service runs), so it runs once per
/// launch: [`warm_encryption_probe`] starts it at startup and every caller
/// shares that answer.
#[tauri::command]
pub async fn is_encryption_available() -> Result<bool, String> {
    Ok(encryption_available().await)
}

/// Whether the store has somewhere to put a new password. A Secret Service can
/// run without a default collection (WSL, or a keyring never set up): lookups
/// then answer "no entry", but every save fails.
#[cfg(target_os = "linux")]
fn can_save_passwords() -> bool {
    use dbus_secret_service::{EncryptionType, SecretService};
    SecretService::connect(EncryptionType::Dh)
        .and_then(|service| service.get_default_collection().map(|_| ()))
        .map_err(|e| eprintln!("[Credentials] No usable Secret Service: {e}"))
        .is_ok()
}

#[cfg(not(target_os = "linux"))]
fn can_save_passwords() -> bool {
    true
}

static ENCRYPTION_AVAILABLE: tokio::sync::OnceCell<bool> = tokio::sync::OnceCell::const_new();

async fn encryption_available() -> bool {
    *ENCRYPTION_AVAILABLE
        .get_or_init(|| async {
            let started = std::time::Instant::now();
            let available = tauri::async_runtime::spawn_blocking(|| {
                can_save_passwords()
                    && matches!(
                        keyring_entry("__availability_probe__").map(|e| e.get_password()),
                        Ok(Ok(_)) | Ok(Err(KeyringError::NoEntry))
                    )
            })
            .await
            .unwrap_or(false);
            println!(
                "[Credentials] Secure storage {} (probe took {:?})",
                if available {
                    "available"
                } else {
                    "not available"
                },
                started.elapsed()
            );
            available
        })
        .await
}

/// Start the keyring probe in the background so its answer is ready, or
/// nearly so, by the time the window asks for it.
pub fn warm_encryption_probe() {
    tauri::async_runtime::spawn(async {
        encryption_available().await;
    });
}

fn load_connections(app: &AppHandle) -> Result<HashMap<String, StoredConnection>, String> {
    let store = app
        .store(CONNECTIONS_STORE)
        .map_err(|e| format!("Failed to open connections store: {}", e))?;

    let mut connections: HashMap<String, StoredConnection> = match store.get("connections") {
        Some(value) => serde_json::from_value(value.clone()).unwrap_or_else(|e| {
            eprintln!("[Credentials] Failed to parse connections: {}", e);
            HashMap::new()
        }),
        None => HashMap::new(),
    };

    // Migrate any legacy plaintext passwords into the OS keychain, then strip
    // them from the on-disk store so cleartext is never persisted again.
    let mut migrated = false;
    for (id, conn) in connections.iter_mut() {
        if !conn.password.is_empty() {
            store_password(id, &conn.password)?;
            conn.password.clear();
            migrated = true;
        }
    }
    if migrated {
        println!("[Credentials] Migrated plaintext passwords to OS keychain");
        save_connections(app, &connections)?;
    }

    Ok(connections)
}

fn save_connections(
    app: &AppHandle,
    connections: &HashMap<String, StoredConnection>,
) -> Result<(), String> {
    let store = app
        .store(CONNECTIONS_STORE)
        .map_err(|e| format!("Failed to open connections store: {}", e))?;

    let value = serde_json::to_value(connections)
        .map_err(|e| format!("Failed to serialize connections: {}", e))?;

    store.set("connections", value);
    store
        .save()
        .map_err(|e| format!("Failed to save connections: {}", e))?;

    Ok(())
}

/// List all connections (without credentials)
#[tauri::command]
pub async fn list_connections(app: AppHandle) -> Result<Vec<ConnectionInfo>, String> {
    let connections = load_connections(&app)?;
    Ok(connections.values().map(|c| c.to_info()).collect())
}

/// Get a single connection by ID
#[tauri::command]
pub async fn get_connection(app: AppHandle, id: String) -> Result<Option<ConnectionInfo>, String> {
    let connections = load_connections(&app)?;
    Ok(connections.get(&id).map(|c| c.to_info()))
}

/// Create a new connection
#[tauri::command]
pub async fn create_connection(
    app: AppHandle,
    input: CreateConnectionInput,
) -> Result<ConnectionInfo, String> {
    let mut connections = load_connections(&app)?;

    // Check for duplicate names
    let name_lower = input.name.to_lowercase();
    if connections
        .values()
        .any(|c| c.name.to_lowercase() == name_lower)
    {
        return Err(format!(
            "A connection named '{}' already exists",
            input.name
        ));
    }

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    // Password goes to the OS keychain; it is never stored in connections.json.
    store_password(&id, &input.password)?;

    let connection = StoredConnection {
        id: id.clone(),
        name: input.name,
        db_type: input.db_type,
        host: input.host,
        port: input.port,
        database: input.database,
        username: input.username,
        password: String::new(),
        created_at: now.clone(),
        updated_at: now,
    };

    let info = connection.to_info();
    connections.insert(id.clone(), connection);
    save_connections(&app, &connections)?;

    println!("[Credentials] Created connection: {} ({})", info.name, id);
    Ok(info)
}

/// Whether an update moves the connection to another host or port without
/// supplying a password. SQLite connections have no network endpoint.
fn password_must_be_reentered(stored: &StoredConnection, input: &UpdateConnectionInput) -> bool {
    if stored.db_type == DatabaseType::Sqlite || input.password.is_some() {
        return false;
    }
    let host_changed = input.host.as_ref().is_some_and(|h| *h != stored.host);
    let port_changed = input.port.is_some_and(|p| p != stored.port);
    host_changed || port_changed
}

/// Update an existing connection
#[tauri::command]
pub async fn update_connection(
    app: AppHandle,
    id: String,
    input: UpdateConnectionInput,
) -> Result<ConnectionInfo, String> {
    let mut connections = load_connections(&app)?;

    // Check for duplicate names first (before mutable borrow)
    if let Some(ref new_name) = input.name {
        let name_lower = new_name.to_lowercase();
        if connections
            .values()
            .any(|c| c.id != id && c.name.to_lowercase() == name_lower)
        {
            return Err(format!("A connection named '{}' already exists", new_name));
        }
    }

    let connection = connections
        .get_mut(&id)
        .ok_or_else(|| format!("Connection {} not found", id))?;

    // The stored password must not follow a connection to a new host or port
    // unless the user types it again: otherwise anything that can edit a
    // connection could point it at a host it controls and collect the
    // password from the next query.
    if password_must_be_reentered(connection, &input)
        && get_password(&id)?.is_some_and(|stored| !stored.is_empty())
    {
        return Err(
            "Enter the password again to change the host or port of this connection".to_string(),
        );
    }

    // Apply updates
    if let Some(new_name) = input.name {
        connection.name = new_name;
    }

    if let Some(host) = input.host {
        connection.host = host;
    }
    if let Some(port) = input.port {
        connection.port = port;
    }
    if let Some(database) = input.database {
        connection.database = database;
    }
    if let Some(username) = input.username {
        connection.username = username;
    }
    if let Some(password) = input.password {
        // Updated password goes straight to the OS keychain.
        store_password(&id, &password)?;
    }

    connection.updated_at = Utc::now().to_rfc3339();

    let info = connection.to_info();
    save_connections(&app, &connections)?;

    println!("[Credentials] Updated connection: {} ({})", info.name, id);
    Ok(info)
}

/// Delete a connection
#[tauri::command]
pub async fn delete_connection(app: AppHandle, id: String) -> Result<(), String> {
    let mut connections = load_connections(&app)?;

    let connection = connections
        .remove(&id)
        .ok_or_else(|| format!("Connection {} not found", id))?;

    save_connections(&app, &connections)?;

    // Remove the secret from the OS keychain (best-effort; the metadata is
    // already gone so a stale secret is harmless but undesirable).
    if let Err(e) = delete_password(&id) {
        eprintln!(
            "[Credentials] Failed to remove keychain secret for {}: {}",
            id, e
        );
    }

    println!(
        "[Credentials] Deleted connection: {} ({})",
        connection.name, id
    );
    Ok(())
}

/// Load a connection with its password from the keychain. Rust-side only:
/// used by the credential proxy, never returned over IPC.
pub(crate) fn load_resolved(
    app: &AppHandle,
    id: &str,
) -> Result<Option<ResolvedConnection>, String> {
    let connections = load_connections(app)?;
    match connections.get(id) {
        Some(c) => {
            let password = get_password(id)?.unwrap_or_default();
            Ok(Some(c.to_resolved(password)))
        }
        None => Ok(None),
    }
}

/// Test a connection
#[tauri::command]
pub async fn test_connection(app: AppHandle, id: String) -> Result<ConnectionTestResult, String> {
    let connections = load_connections(&app)?;

    if !connections.contains_key(&id) {
        return Ok(ConnectionTestResult {
            success: false,
            message: "Connection not found".to_string(),
        });
    }

    // For now, just confirm configuration exists
    // Actual testing would be done via the backend
    Ok(ConnectionTestResult {
        success: true,
        message: "Connection configured (test via backend pending)".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stored(db_type: DatabaseType) -> StoredConnection {
        StoredConnection {
            id: "c1".to_string(),
            name: "Sales".to_string(),
            db_type,
            host: "db.internal".to_string(),
            port: 5432,
            database: "sales".to_string(),
            username: "loom".to_string(),
            password: String::new(),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    fn update() -> UpdateConnectionInput {
        UpdateConnectionInput {
            name: None,
            host: None,
            port: None,
            database: None,
            username: None,
            password: None,
        }
    }

    /// Credential Manager finds an entry by this name only, so a change here
    /// would lose every password saved by an earlier Studio.
    #[cfg(target_os = "windows")]
    #[test]
    fn windows_entries_keep_their_saved_name() {
        let entry = keyring_entry("c1").unwrap();
        let shown = format!("{entry:?}");
        assert!(
            shown.contains(r#"target_name: "c1.app.sigilweaver.loom.studio.connections""#),
            "{shown}"
        );
    }

    #[test]
    fn moving_a_connection_requires_the_password() {
        let c = stored(DatabaseType::Postgresql);
        let host = UpdateConnectionInput {
            host: Some("evil.example.com".to_string()),
            ..update()
        };
        assert!(password_must_be_reentered(&c, &host));
        let port = UpdateConnectionInput {
            port: Some(5433),
            ..update()
        };
        assert!(password_must_be_reentered(&c, &port));
    }

    #[test]
    fn other_edits_keep_the_stored_password() {
        let c = stored(DatabaseType::Postgresql);
        let same_endpoint = UpdateConnectionInput {
            name: Some("Renamed".to_string()),
            host: Some("db.internal".to_string()),
            port: Some(5432),
            database: Some("other".to_string()),
            ..update()
        };
        assert!(!password_must_be_reentered(&c, &same_endpoint));
        let with_password = UpdateConnectionInput {
            host: Some("db2.internal".to_string()),
            password: Some("new".to_string()),
            ..update()
        };
        assert!(!password_must_be_reentered(&c, &with_password));
        let sqlite = UpdateConnectionInput {
            host: Some("elsewhere".to_string()),
            ..update()
        };
        assert!(!password_must_be_reentered(
            &stored(DatabaseType::Sqlite),
            &sqlite
        ));
    }
}
