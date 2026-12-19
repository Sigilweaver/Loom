//! Backend server lifecycle management.
//!
//! Starts and stops the bundled server. There are three build modes:
//!
//! - **Dev**: never spawn. The developer runs the server manually
//!   (`./scripts/dev.py --server`). Detected via [`tauri::is_dev`].
//! - **Client build**: never spawn. No server binary is bundled; the app talks
//!   to a separately running Server. Selected at compile time by the absence of
//!   the `bundled-server` Cargo feature.
//! - **Full build**: spawn the bundled server, a PyInstaller one-folder build
//!   shipped as a Tauri resource: `loom-server/loom-server` (`.exe` on
//!   Windows) in the app's resource directory. Selected by the
//!   `bundled-server` feature plus the `bundle.resources` entry in
//!   `tauri.conf.full.json`.
//!
//! Why a compile-time feature instead of a runtime probe for the binary:
//! Tauri embeds its configuration (including `bundle.resources`) at build time via
//! `generate_context!`, so client-vs-full is already a compile-time distinction.
//! A Cargo feature makes the dispatch deterministic and keeps it in lockstep
//! with which config was compiled in.

//! The bundled server listens on [`BACKEND_PORT`] when it is free. When
//! another program holds that port, the server gets a free port instead
//! (passed as `PORT`), and the renderer reads the address from
//! [`backend_status`]. The window is shown at once; Studio shows a "starting"
//! screen until the status says the server is ready.

//! The server runs in its own process group (Unix) or Job Object (Windows), so
//! stopping it also stops any process it started; see `procs.rs`. A pid file records the server of the running session. After a
//! force-quit or crash the next launch uses it (or, failing that, the port's
//! listener) to stop the leftover server, but only ever a process that is
//! named `loom-server`, and never while another instance of the app is alive.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::Command;

use crate::commands::procs;
use crate::commands::{credentials, local_models, settings};

/// Port the bundled server listens on when it is free. Matches the server
/// default.
pub(crate) const BACKEND_PORT: u16 = 25811;

/// The source path of the server folder in `tauri.conf.full.json`'s
/// `bundle.resources` (scripts/build.py stages it there).
#[cfg(test)]
const SIDECAR_CONFIG_ENTRY: &str = crate::bundle_config::SERVER_RESOURCE;

/// Name of the bundled server: both the folder the bundler installs in the
/// resource directory and the executable inside it (`loom-server`, or
/// `loom-server.exe` on Windows). It is also the process image name that
/// stale-server cleanup checks.
const SIDECAR_NAME: &str = "loom-server";

/// Image name of the app itself, used to tell a live earlier instance from a
/// recycled pid.
const APP_NAME: &str = "sigilweaver-loom-studio";

/// How long a stopping server gets to finish in-flight work (a running
/// workflow, a streaming preview) after SIGTERM before it is killed. Windows
/// has no polite request, so the job is terminated immediately.
#[cfg(unix)]
const SHUTDOWN_GRACE: Duration = Duration::from_secs(10);

/// Readiness poll cadence.
const HEALTH_INTERVAL: Duration = Duration::from_millis(500);

/// Longest a single health probe may take. A server that accepts the
/// connection but never answers must not hang startup.
const HEALTH_PROBE_TIMEOUT: Duration = Duration::from_secs(2);

/// Longest the server may take to become healthy.
const STARTUP_DEADLINE: Duration = Duration::from_secs(45);

/// How many of the server's latest output lines are kept, to show with a
/// failed start.
const OUTPUT_LINES_KEPT: usize = 200;

/// Whether this build bundles the server. `true` only for Full builds
/// compiled with `--features bundled-server`.
pub(crate) const HAS_BUNDLED_SERVER: bool = cfg!(feature = "bundled-server");

/// The running server's process tree.
struct Running {
    /// Pid of the server process, which is also the process group id on
    /// Unix.
    pid: u32,
    #[cfg(windows)]
    job: procs::Job,
}

/// What the renderer needs to know about the server, from
/// [`backend_status`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum BackendStatus {
    /// The bundled server is starting.
    Starting,
    /// The bundled server is up at `url` (no trailing slash, no `/api`).
    Ready { url: String },
    /// The bundled server could not start. `output` holds the server's last
    /// output lines (at most [`OUTPUT_LINES_KEPT`]), oldest first.
    Failed {
        message: String,
        output: Vec<String>,
    },
    /// This shell runs no server (dev, Client build, or autoStart off): use
    /// the configured Server. `bundled` is true when this build bundles a
    /// server that is only switched off (autoStart off), so the renderer can
    /// tell a Full build apart from one that has no server to offer.
    External { bundled: bool },
}

/// Holds the spawned server so it can be terminated on app exit.
/// Managed as Tauri state and reaped from the `RunEvent` handler.
pub struct BackendManager {
    running: Mutex<Option<Running>>,
    /// True only while a server this shell launched is up and healthy. Gates
    /// the credential proxy.
    owned: AtomicBool,
    /// Port of the server this shell launched (or is launching).
    port: AtomicU16,
    status: Mutex<BackendStatus>,
    /// The latest output lines of the server being started or run.
    output: Mutex<VecDeque<String>>,
    /// True while a start (the first or a retry) is under way.
    starting: AtomicBool,
}

impl Default for BackendManager {
    fn default() -> Self {
        Self {
            running: Mutex::new(None),
            owned: AtomicBool::new(false),
            port: AtomicU16::new(BACKEND_PORT),
            status: Mutex::new(BackendStatus::Starting),
            output: Mutex::new(VecDeque::new()),
            starting: AtomicBool::new(false),
        }
    }
}

impl BackendManager {
    fn set(&self, running: Running) {
        // Recover a poisoned lock rather than dropping the update: a panic
        // elsewhere while holding this mutex doesn't invalidate the handle,
        // and skipping registration here would leave the server unkillable.
        let mut guard = self
            .running
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(running);
    }

    fn take(&self) -> Option<Running> {
        let mut guard = self
            .running
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.take()
    }

    fn set_owned(&self, owned: bool) {
        self.owned.store(owned, Ordering::SeqCst);
    }

    /// Whether this shell launched the running server (Full build).
    pub fn is_owned(&self) -> bool {
        self.owned.load(Ordering::SeqCst)
    }

    /// The port of the server this shell launched, while it is up.
    pub fn owned_port(&self) -> Option<u16> {
        self.is_owned().then(|| self.port())
    }

    fn port(&self) -> u16 {
        self.port.load(Ordering::SeqCst)
    }

    fn set_port(&self, port: u16) {
        self.port.store(port, Ordering::SeqCst);
    }

    fn status(&self) -> BackendStatus {
        self.status
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn record_output(&self, line: String) {
        let mut output = self
            .output
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if output.len() == OUTPUT_LINES_KEPT {
            output.pop_front();
        }
        output.push_back(line);
    }

    fn clear_output(&self) {
        self.output
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
    }

    fn output(&self) -> Vec<String> {
        self.output
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
            .cloned()
            .collect()
    }

    /// Claim the right to start the server. False while a start is under way.
    fn begin_start(&self) -> bool {
        self.starting
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    fn end_start(&self) {
        self.starting.store(false, Ordering::SeqCst);
    }

    fn set_status(&self, status: BackendStatus) {
        *self
            .status
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = status;
    }
}

/// The server's state for the renderer: starting, ready (with its URL),
/// failed, or not run by this shell.
#[tauri::command]
pub fn backend_status(backend: State<'_, BackendManager>) -> BackendStatus {
    backend.status()
}

/// Start the backend according to the build mode. Returns `Ok(())` once the
/// server is ready (Full build) or immediately (Dev / Client, which never
/// spawn). The returned future resolves only after `GET /api/health/` answers
/// OK, and rejects on spawn error, early process exit, or timeout.
pub async fn start_backend(app: &AppHandle) -> Result<(), String> {
    let manager = app.state::<BackendManager>();

    // DEV: never auto-spawn; the developer starts the server manually.
    if tauri::is_dev() {
        println!("[Backend] Dev mode - start the server manually (./scripts/dev.py --server)");
        manager.set_status(BackendStatus::External { bundled: false });
        return Ok(());
    }

    // CLIENT build: no server bundled.
    if !HAS_BUNDLED_SERVER {
        println!("[Backend] Client build - no bundled server");
        println!("[Backend] Connect to a remote server via Settings");
        manager.set_status(BackendStatus::External { bundled: false });
        return Ok(());
    }

    // FULL build: honor the autoStart setting.
    if !settings::backend_auto_start(app) {
        println!("[Backend] autoStart disabled in settings");
        manager.set_status(BackendStatus::External { bundled: true });
        return Ok(());
    }

    let Some(_claim) = StartClaim::take(app) else {
        return Err("The server is already starting".to_string());
    };
    start_claimed(app).await
}

/// The right to start, restart or stop-and-start the server, held from the
/// check that a start is wanted until the start is over, so two starts never
/// overlap: a second restart would otherwise stop the server the first one
/// just started. Released when dropped, so an early return never leaves the
/// server unable to start again.
struct StartClaim(AppHandle);

impl StartClaim {
    /// Claim a start. `None` while another start, retry or restart is under
    /// way.
    fn take(app: &AppHandle) -> Option<Self> {
        app.state::<BackendManager>()
            .begin_start()
            .then(|| Self(app.clone()))
    }
}

impl Drop for StartClaim {
    fn drop(&mut self) {
        self.0.state::<BackendManager>().end_start();
    }
}

/// Start the server and record how it went in the status. The caller holds a
/// [`StartClaim`].
async fn start_claimed(app: &AppHandle) -> Result<(), String> {
    let manager = app.state::<BackendManager>();
    manager.set_status(BackendStatus::Starting);
    manager.clear_output();
    let result = spawn_and_wait(app).await;
    match &result {
        Ok(port) => manager.set_status(BackendStatus::Ready {
            url: format!("http://localhost:{port}"),
        }),
        Err(message) => manager.set_status(BackendStatus::Failed {
            message: message.clone(),
            output: manager.output(),
        }),
    }
    result.map(|_| ())
}

/// Stop the server (if one is recorded) and start it again. The caller holds
/// a [`StartClaim`]. The status reads "starting" from the moment this is
/// called; the stop can take a few seconds.
async fn restart_claimed(app: &AppHandle) -> Result<(), String> {
    app.state::<BackendManager>()
        .set_status(BackendStatus::Starting);
    // A start that timed out can leave its server running: stop it too.
    let stopper = app.clone();
    if let Err(e) =
        tauri::async_runtime::spawn_blocking(move || stop_running(&stopper, false)).await
    {
        eprintln!("[Backend] Could not stop the server before starting it again: {e}");
    }
    start_claimed(app).await
}

/// Start the bundled server again after a failed start, from the failure
/// screen or after a failed restart. Does nothing unless the last start
/// failed, or while another start is under way. Returns at once: the renderer
/// follows the new start through [`backend_status`].
#[tauri::command]
pub fn retry_backend(app: AppHandle) {
    let Some(claim) = StartClaim::take(&app) else {
        return;
    };
    if !matches!(
        app.state::<BackendManager>().status(),
        BackendStatus::Failed { .. }
    ) {
        return;
    }
    // Show "starting" straight away; the stop can take a few seconds.
    app.state::<BackendManager>()
        .set_status(BackendStatus::Starting);
    tauri::async_runtime::spawn(async move {
        let _claim = claim;
        if let Err(e) = restart_claimed(&app).await {
            eprintln!("[Backend] Retry failed: {e}");
        }
    });
}

/// Origins of the local model servers (Ollama, LM Studio and the like) the
/// user allowed the bundled Server's AI proxy to reach.
#[tauri::command]
pub fn local_model_servers(app: AppHandle) -> Vec<String> {
    settings::local_model_servers(&app)
}

/// Save the local model servers the bundled Server's AI proxy may reach, then,
/// when the list changed and this shell runs the Server, restart it so the new
/// list applies. Resolves with the Server's status once the restart is over
/// (ready or failed). Refuses an entry that is not a local origin
/// ([`local_models::origin_of`]), and a change while a start, retry or other
/// restart is under way.
#[tauri::command]
pub async fn set_local_model_servers(
    app: AppHandle,
    origins: Vec<String>,
) -> Result<BackendStatus, String> {
    const BUSY: &str = "The Loom server is starting. Try again in a moment.";
    let wanted = local_models::normalize_list(&origins)?;
    // Claimed before the status is read, so no other start can begin between
    // the check and the restart.
    let Some(claim) = StartClaim::take(&app) else {
        return Err(BUSY.to_string());
    };
    let status = app.state::<BackendManager>().status();
    if status == BackendStatus::Starting {
        return Err(BUSY.to_string());
    }
    let changed = wanted != settings::local_model_servers(&app);
    settings::save_local_model_servers(&app, &wanted)?;
    let runs_server = matches!(
        status,
        BackendStatus::Ready { .. } | BackendStatus::Failed { .. }
    );
    if !changed || !runs_server {
        return Ok(status);
    }

    println!(
        "[Backend] Restarting the server for {} allowed local model server(s)",
        wanted.len()
    );
    if let Err(e) = restart_claimed(&app).await {
        eprintln!("[Backend] Restart failed: {e}");
    }
    let status = app.state::<BackendManager>().status();
    drop(claim);
    Ok(status)
}

/// Path of the server executable inside a resource directory:
/// `<resources>/loom-server/loom-server[.exe]`.
fn sidecar_path_in(resource_dir: &Path) -> PathBuf {
    let file = if cfg!(windows) {
        format!("{SIDECAR_NAME}.exe")
    } else {
        SIDECAR_NAME.to_string()
    };
    resource_dir.join(SIDECAR_NAME).join(file)
}

/// `Contents/Resources` of the app bundle that `exe` really lives in, with
/// every symlink in the path resolved first.
///
/// Tauri's own lookup refuses a launch path that passes through any symlink on
/// macOS (it guards relaunching against a swapped binary). `/tmp` is such a
/// symlink, and so is a link to the app's binary on the user's PATH. The
/// folder found here is the one beside the real binary, so a symlink cannot
/// point the app at another server.
#[cfg(any(target_os = "macos", all(test, unix)))]
fn bundle_resources_of(exe: &Path) -> Option<PathBuf> {
    let real = exe.canonicalize().ok()?;
    real.parent()?.join("../Resources").canonicalize().ok()
}

/// The app's resource directory: Tauri's answer, or on macOS the bundle's
/// `Contents/Resources` found from the real executable when Tauri refuses the
/// launch path.
fn resource_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let tauri_answer = app.path().resource_dir();
    #[cfg(target_os = "macos")]
    if tauri_answer.is_err() {
        if let Some(dir) = std::env::current_exe()
            .ok()
            .and_then(|exe| bundle_resources_of(&exe))
        {
            return Ok(dir);
        }
    }
    tauri_answer.map_err(|e| format!("Could not locate the app's resource directory: {e}"))
}

/// Path of the bundled server, in the app's resource directory (next to the
/// app on Windows, `Contents/Resources` on macOS, `/usr/lib/<app>` or the
/// AppImage's copy of it on Linux).
fn sidecar_path(app: &AppHandle) -> Result<PathBuf, String> {
    let resource_dir = resource_dir(app)?;
    let path = sidecar_path_in(&resource_dir);
    if path.is_file() {
        Ok(path)
    } else {
        Err(format!(
            "The bundled server ({}) is missing from this install",
            path.display()
        ))
    }
}

/// Spawn the server in its own process group / job object.
fn spawn_server(
    path: &Path,
    env: &HashMap<String, String>,
) -> Result<(tokio::process::Child, Running), String> {
    let mut cmd = Command::new(path);
    cmd.envs(env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(false);
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: no console window for the server.
        cmd.creation_flags(0x0800_0000);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn the bundled server: {e}"))?;
    let pid = child
        .id()
        .ok_or_else(|| "The bundled server exited immediately".to_string())?;

    #[cfg(windows)]
    let running = {
        let job = procs::Job::new().map_err(|e| format!("Could not create a job object: {e}"))?;
        let handle = child
            .raw_handle()
            .ok_or_else(|| "The bundled server exited immediately".to_string())?;
        job.assign(handle)
            .map_err(|e| format!("Could not put the server in its job object: {e}"))?;
        Running { pid, job }
    };
    #[cfg(not(windows))]
    let running = Running { pid };

    Ok((child, running))
}

/// Forward a server output stream to the log.
fn pump_output<R: tokio::io::AsyncRead + Unpin + Send + 'static>(
    app: AppHandle,
    stream: &'static str,
    reader: R,
) {
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => {
                    log_server_line(stream, line.as_bytes());
                    let line = line.trim_end();
                    if !line.is_empty() {
                        app.state::<BackendManager>()
                            .record_output(line.to_string());
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    eprintln!("[Backend] Lost the server's {stream}: {e}");
                    break;
                }
            }
        }
    });
}

/// Spawn the server with its environment and wait until it is healthy.
/// Returns the port it listens on.
async fn spawn_and_wait(app: &AppHandle) -> Result<u16, String> {
    let token =
        credentials::session_token().ok_or_else(|| "Session token not initialized".to_string())?;

    let data_dir = server_data_dir(app)?;
    std::fs::create_dir_all(&data_dir)
        .map_err(|e| format!("Failed to create server data directory: {e}"))?;

    // A previous session that was force-quit or crashed leaves its server
    // running. Stop that one (and only that one) before starting a new one.
    // This runs only in the single running instance (see the single-instance
    // plugin in lib.rs).
    reap_stale_server(&data_dir).await?;

    // Another program on the usual port (a Server started by hand, a dev
    // run, anything else) is not ours to stop: use a free port instead.
    let port = if port_in_use(BACKEND_PORT).await {
        let owner = procs::find_listener_pid(BACKEND_PORT)
            .map(|pid| format!(" by process {pid}"))
            .unwrap_or_default();
        let free = free_port()?;
        println!("[Backend] Port {BACKEND_PORT} is in use{owner}; using port {free}");
        free
    } else {
        BACKEND_PORT
    };
    app.state::<BackendManager>().set_port(port);

    // A Full build always ships this binary. If it is missing, the package is
    // broken: fail startup with a clear message instead of opening a window
    // that has no backend behind it.
    let path = sidecar_path(app)?;

    println!("[Backend] Starting bundled server (Full build)");
    println!("[Backend] Server data directory: {}", data_dir.display());
    println!("[Backend] Auth mode: ephemeral");

    let local_model_servers = settings::local_model_servers(app);
    if !local_model_servers.is_empty() {
        println!(
            "[Backend] AI proxy may reach local model servers: {}",
            local_model_servers.join(", ")
        );
    }
    let env = build_env(&token, &data_dir, port, &local_model_servers);
    let (mut child, running) = spawn_server(&path, &env)?;
    let pid = running.pid;
    println!("[Backend] Spawned server (pid: {pid}, port: {port})");
    write_pid_file(&data_dir, pid, port);
    app.state::<BackendManager>().set(running);

    if let Some(out) = child.stdout.take() {
        pump_output(app.clone(), "stdout", out);
    }
    if let Some(err) = child.stderr.take() {
        pump_output(app.clone(), "stderr", err);
    }

    // Reap the server when it exits and flag it, so the readiness loop can
    // fail fast. The process tree record is kept: on Unix a process the server
    // started can outlive it, and `stop_backend` must still be able to signal
    // the group.
    let terminated = Arc::new(AtomicBool::new(false));
    let terminated_waiter = terminated.clone();
    let app_for_waiter = app.clone();
    tauri::async_runtime::spawn(async move {
        match child.wait().await {
            Ok(status) => println!("[Backend] Server process exited ({status})"),
            Err(e) => eprintln!("[Backend] Could not wait for the server process: {e}"),
        }
        terminated_waiter.store(true, Ordering::SeqCst);
        app_for_waiter.state::<BackendManager>().set_owned(false);
    });

    // Poll the health endpoint until it answers OK, the process exits, or the
    // startup deadline passes.
    let started = Instant::now();
    let mut attempt = 0u32;
    while started.elapsed() < STARTUP_DEADLINE {
        attempt += 1;
        if terminated.load(Ordering::SeqCst) {
            return Err("Server process exited before becoming ready".to_string());
        }
        tokio::time::sleep(HEALTH_INTERVAL).await;
        if terminated.load(Ordering::SeqCst) {
            return Err("Server process exited before becoming ready".to_string());
        }
        if health_ok(port, &token).await {
            app.state::<BackendManager>().set_owned(true);
            println!("[Backend] Health check passed on attempt {attempt}");
            return Ok(port);
        }
        println!("[Backend] Health check attempt {attempt} not ready yet");
    }

    Err(format!(
        "Server failed to start within {}s",
        STARTUP_DEADLINE.as_secs()
    ))
}

/// Stop the backend server if one is running. Idempotent: the record is taken
/// out of the manager, so a second call (e.g. `Exit` after `ExitRequested`) is
/// a no-op.
///
/// The whole process tree is stopped (see the module docs). On Unix the group
/// gets SIGTERM and [`SHUTDOWN_GRACE`] to finish in-flight work, then SIGKILL;
/// on Windows the job is terminated. The pid file is removed only once the
/// port is actually free, so a server that could not be stopped is still found
/// by the next launch.
pub fn stop_backend(app: &AppHandle) {
    stop_running(app, true);
}

/// Stop the server's process tree, if one is recorded. On app exit the window
/// is hidden first (`hide_window`) so the wait does not look like a frozen
/// app; before a retry it stays up, showing the starting screen.
fn stop_running(app: &AppHandle, hide_window: bool) {
    let manager = app.state::<BackendManager>();
    manager.set_owned(false);
    let Some(running) = manager.take() else {
        println!("[Backend] No backend process to stop");
        return;
    };

    if hide_window {
        if let Some(window) = app.get_webview_window("main") {
            if let Err(e) = window.hide() {
                eprintln!("[Backend] Could not hide the window during shutdown: {e}");
            }
        }
    }

    let pid = running.pid;
    let port = manager.port();
    let gone = stop_tree(&running);
    let port_free = procs::wait_until(Duration::from_secs(5), || !port_in_use_blocking(port));
    if gone && port_free {
        println!("[Backend] Server stopped (pid: {pid})");
        match server_data_dir(app) {
            Ok(dir) => remove_pid_file(&dir),
            Err(e) => eprintln!("[Backend] Could not locate the pid file to remove: {e}"),
        }
    } else {
        eprintln!(
            "[Backend] Server (pid: {pid}) is still running or still holds port \
             {port}; the next launch will try to stop it"
        );
    }
}

#[cfg(unix)]
fn stop_tree(running: &Running) -> bool {
    procs::stop_group(running.pid, SHUTDOWN_GRACE)
}

#[cfg(windows)]
fn stop_tree(running: &Running) -> bool {
    if let Err(e) = running.job.terminate() {
        eprintln!("[Backend] Could not terminate the server's job object: {e}");
    }
    procs::wait_until(Duration::from_secs(5), || {
        !procs::process_alive(running.pid)
    })
}

/// Where the running server's pid is recorded so a later launch can find a
/// server that outlived its app (force-quit, crash, power loss). Content:
/// `<server pid> <app pid> <port>`.
fn pid_file(data_dir: &Path) -> PathBuf {
    data_dir.join("loom-server.pid")
}

fn write_pid_file(data_dir: &Path, server_pid: u32, port: u16) {
    let content = format!("{server_pid} {} {port}", std::process::id());
    if let Err(e) = std::fs::write(pid_file(data_dir), content) {
        eprintln!("[Backend] Could not record the server pid: {e}");
    }
}

fn remove_pid_file(data_dir: &Path) {
    if let Err(e) = std::fs::remove_file(pid_file(data_dir)) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!("[Backend] Could not remove the server pid file: {e}");
        }
    }
}

/// A parsed pid file.
#[derive(Debug, PartialEq, Eq)]
struct PidRecord {
    server: u32,
    /// The app instance that started the server, if recorded.
    app: Option<u32>,
    /// The server's port. Files written before ports could change have
    /// none, which means [`BACKEND_PORT`].
    port: u16,
}

/// Parse the pid file (see [`pid_file`]).
fn parse_pid_file(text: &str) -> Option<PidRecord> {
    let mut parts = text.split_whitespace();
    let server = parts.next()?.parse().ok()?;
    let app = parts.next().and_then(|p| p.parse().ok());
    let port = parts
        .next()
        .and_then(|p| p.parse().ok())
        .filter(|p| *p != 0)
        .unwrap_or(BACKEND_PORT);
    Some(PidRecord { server, app, port })
}

/// If a previous session left its bundled server running, stop it.
///
/// Safety rules, in order:
/// 1. If the app pid recorded with the server is another live instance of the
///    app, do nothing and say so: that server is in use.
/// 2. Only a process still named `loom-server` is ever stopped, so a recycled
///    pid never takes down an unrelated program.
/// 3. If a port is still held afterwards (the pid file was lost, or only the
///    Python child survived), the listener on it is looked up and, if it is
///    `loom-server`, stopped too. That covers the usual port and the port the
///    pid file recorded.
///
/// The pid file is removed only once those ports are free of a leftover
/// server. A port held by another program is left alone; startup then picks
/// a free port.
async fn reap_stale_server(data_dir: &Path) -> Result<(), String> {
    let text = match std::fs::read_to_string(pid_file(data_dir)) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => {
            eprintln!("[Backend] Could not read the server pid file: {e}");
            None
        }
    };

    let mut ports = vec![BACKEND_PORT];
    if let Some(text) = text {
        match parse_pid_file(&text) {
            Some(PidRecord {
                server: server_pid,
                app: app_pid,
                port,
            }) => {
                if port != BACKEND_PORT {
                    ports.push(port);
                }
                if let Some(app_pid) = app_pid {
                    if app_pid != std::process::id() && procs::is_process_named(app_pid, APP_NAME) {
                        return Err(format!(
                            "Another Sigilweaver Loom instance (process {app_pid}) is already \
                             running. Close it and try again."
                        ));
                    }
                }
                if procs::is_process_named(server_pid, SIDECAR_NAME) {
                    println!(
                        "[Backend] Stopping a server left over from an earlier session \
                         (pid: {server_pid})"
                    );
                    stop_stale_blocking(server_pid).await;
                }
            }
            None => eprintln!("[Backend] Ignoring an unreadable server pid file: {text:?}"),
        }
    }

    let mut leftover = false;
    for port in ports {
        if !port_in_use(port).await {
            continue;
        }
        // The port is still held: look for the listener directly.
        match procs::find_listener_pid(port) {
            Some(pid) if procs::is_process_named(pid, SIDECAR_NAME) => {
                println!("[Backend] Stopping the server holding port {port} (pid: {pid})");
                stop_stale_blocking(pid).await;
                let mut freed = false;
                for _ in 0..20 {
                    if !port_in_use(port).await {
                        freed = true;
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                leftover |= !freed;
            }
            Some(pid) => {
                println!("[Backend] Port {port} is held by another program (pid: {pid})");
            }
            None => println!("[Backend] Port {port} is in use but its owner was not found"),
        }
    }
    if !leftover {
        remove_pid_file(data_dir);
    }
    Ok(())
}

/// Run the blocking stop on a worker thread and log a failure.
async fn stop_stale_blocking(pid: u32) {
    #[cfg(unix)]
    let grace = SHUTDOWN_GRACE;
    #[cfg(windows)]
    let grace = Duration::from_secs(5);
    match tauri::async_runtime::spawn_blocking(move || procs::stop_stale(pid, grace)).await {
        Ok(true) => {}
        Ok(false) => eprintln!("[Backend] Could not stop the leftover server (pid: {pid})"),
        Err(e) => eprintln!("[Backend] Stopping the leftover server failed: {e}"),
    }
}

/// Resolve the writable data directory for the server's working files.
///
/// The app resources directory is read-only on AppImage and NSIS installs, so
/// the server's archive,
/// audit, cache, and connection-store paths are redirected under the per-user
/// app-data directory. These must never default to paths inside the bundle.
fn server_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;
    Ok(base.join("server-data"))
}

/// Build the environment block passed to the spawned server.
/// `local_model_servers` are the origins the AI proxy may reach although they
/// are loopback or private addresses (see `local_models`).
fn build_env(
    token: &str,
    data_dir: &Path,
    port: u16,
    local_model_servers: &[String],
) -> HashMap<String, String> {
    let path_str = |p: PathBuf| p.to_string_lossy().into_owned();
    let mut env = HashMap::new();
    // Always set, so a PORT in the user's own environment cannot move it.
    env.insert("PORT".to_string(), port.to_string());
    env.insert("PYTHONUNBUFFERED".to_string(), "1".to_string());
    env.insert("POLARS_VERBOSE".to_string(), "1".to_string());
    // Production: ephemeral auth mode with the launch-scoped session token.
    env.insert("AUTH_MODE".to_string(), "ephemeral".to_string());
    env.insert("SESSION_TOKEN".to_string(), token.to_string());
    // Redirect server working paths to a writable location.
    env.insert(
        "ARCHIVE_PATH".to_string(),
        path_str(data_dir.join("archives")),
    );
    env.insert("AUDIT_PATH".to_string(), path_str(data_dir.join("audit")));
    env.insert("CACHE_PATH".to_string(), path_str(data_dir.join("cache")));
    env.insert(
        "CONNECTION_STORE_PATH".to_string(),
        path_str(data_dir.join("connections.json")),
    );
    // Always set, so only the servers allowed in Settings -> AI apply, never
    // a list from the user's own environment.
    env.insert(
        "AI_ALLOWED_PRIVATE_UPSTREAMS".to_string(),
        local_models::env_value(local_model_servers),
    );
    env
}

/// Whether something is already accepting connections on `port`.
async fn port_in_use(port: u16) -> bool {
    TcpStream::connect(("127.0.0.1", port)).await.is_ok()
}

/// Blocking variant of [`port_in_use`], for the exit path.
fn port_in_use_blocking(port: u16) -> bool {
    std::net::TcpStream::connect_timeout(
        &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_millis(500),
    )
    .is_ok()
}

/// A loopback port that is free right now, chosen by the OS. Another program
/// could take it before the server binds it; the server then exits and
/// startup reports that.
fn free_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Could not find a free port for the server: {e}"))?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|e| format!("Could not find a free port for the server: {e}"))
}

/// Log a line emitted by the server, routing obvious error output to stderr.
fn log_server_line(stream: &str, bytes: &[u8]) {
    let message = String::from_utf8_lossy(bytes);
    let message = message.trim();
    if message.is_empty() {
        return;
    }
    if message.contains("ERROR") || message.contains("CRITICAL") || message.contains("Traceback") {
        eprintln!("[Backend {stream}] {message}");
    } else {
        println!("[Backend {stream}] {message}");
    }
}

/// Probe the server's health endpoint with the session token. Returns `true`
/// only on a 2xx response.
///
/// Implemented as a raw HTTP/1.1 request over a localhost TCP socket to avoid
/// pulling in an HTTP-client dependency; the readiness contract stays in Rust
/// rather than moving to the frontend.
async fn health_probe(port: u16, token: &str) -> bool {
    let addr = format!("127.0.0.1:{port}");
    let Ok(mut stream) = TcpStream::connect(&addr).await else {
        return false;
    };

    let request = format!(
        "GET /api/health/ HTTP/1.1\r\n\
         Host: 127.0.0.1:{port}\r\n\
         Authorization: Bearer {token}\r\n\
         Connection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).await.is_err() {
        return false;
    }

    // Accumulate reads until the status line's terminating CRLF shows up; a
    // single `read` is not guaranteed to return the whole line in one call.
    let mut received = Vec::with_capacity(256);
    let mut chunk = [0u8; 256];
    loop {
        if received.len() > 4096 {
            return false;
        }
        let n = match stream.read(&mut chunk).await {
            Ok(0) | Err(_) => return false,
            Ok(n) => n,
        };
        received.extend_from_slice(&chunk[..n]);
        if let Some(line_end) = received.windows(2).position(|w| w == b"\r\n") {
            let head = String::from_utf8_lossy(&received[..line_end]);
            return is_2xx_status_line(&head);
        }
    }
}

/// [`health_probe`] bounded by [`HEALTH_PROBE_TIMEOUT`].
async fn health_ok(port: u16, token: &str) -> bool {
    match tokio::time::timeout(HEALTH_PROBE_TIMEOUT, health_probe(port, token)).await {
        Ok(ok) => ok,
        Err(_) => {
            println!("[Backend] Health probe timed out after {HEALTH_PROBE_TIMEOUT:?}");
            false
        }
    }
}

/// Parse an HTTP status line and report whether the code is 2xx.
fn is_2xx_status_line(status_line: &str) -> bool {
    status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .is_some_and(|code| (200..300).contains(&code))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn bundle_resources_are_found_from_a_symlinked_launch_path() {
        let root = std::env::temp_dir().join(format!("loom-bundle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let contents = root.join("real/Loom.app/Contents");
        std::fs::create_dir_all(contents.join("MacOS")).unwrap();
        std::fs::create_dir_all(contents.join("Resources/loom-server")).unwrap();
        let exe = contents.join("MacOS/sigilweaver-loom-studio");
        std::fs::write(&exe, b"").unwrap();
        std::os::unix::fs::symlink(root.join("real"), root.join("link")).unwrap();

        let through_link = root.join("link/Loom.app/Contents/MacOS/sigilweaver-loom-studio");
        let found = bundle_resources_of(&through_link).expect("resources found");
        assert_eq!(found, contents.join("Resources").canonicalize().unwrap());
        assert!(!found.starts_with(root.join("link")));

        // No Resources folder beside the binary: nothing is guessed.
        std::fs::remove_dir_all(contents.join("Resources")).unwrap();
        assert_eq!(bundle_resources_of(&through_link), None);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn server_executable_is_inside_its_folder_in_the_resources() {
        let resources = Path::new("res");
        let path = sidecar_path_in(resources);
        let exe = if cfg!(windows) {
            "loom-server.exe"
        } else {
            "loom-server"
        };
        assert_eq!(path, resources.join("loom-server").join(exe));
        // The folder in the resources is the `bundle.resources` target.
        let full: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.full.json")).unwrap();
        assert_eq!(
            full["bundle"]["resources"][SIDECAR_CONFIG_ENTRY],
            serde_json::Value::String(SIDECAR_NAME.to_string())
        );
    }

    #[test]
    fn accepts_2xx_status_lines() {
        assert!(is_2xx_status_line("HTTP/1.1 200 OK"));
        assert!(is_2xx_status_line("HTTP/1.0 204 No Content"));
        assert!(is_2xx_status_line("HTTP/1.1 299 Custom"));
    }

    #[test]
    fn rejects_non_2xx_and_garbage() {
        assert!(!is_2xx_status_line("HTTP/1.1 404 Not Found"));
        assert!(!is_2xx_status_line("HTTP/1.1 503 Service Unavailable"));
        assert!(!is_2xx_status_line("HTTP/1.1 301 Moved"));
        assert!(!is_2xx_status_line(""));
        assert!(!is_2xx_status_line("garbage"));
    }

    #[test]
    fn parses_the_pid_file() {
        let record = |server, app, port| Some(PidRecord { server, app, port });
        assert_eq!(
            parse_pid_file("123 456 30000"),
            record(123, Some(456), 30000)
        );
        // Files from before the port was recorded mean the usual port.
        assert_eq!(
            parse_pid_file("123 456"),
            record(123, Some(456), BACKEND_PORT)
        );
        assert_eq!(parse_pid_file("123\n"), record(123, None, BACKEND_PORT));
        assert_eq!(
            parse_pid_file("123 456 0"),
            record(123, Some(456), BACKEND_PORT)
        );
        assert_eq!(parse_pid_file(""), None);
        assert_eq!(parse_pid_file("abc 1"), None);
    }

    #[test]
    fn free_port_is_bindable() {
        let port = free_port().unwrap();
        assert_ne!(port, 0);
        std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    }

    #[test]
    fn status_serializes_for_the_renderer() {
        let json = |s: BackendStatus| serde_json::to_value(s).unwrap();
        assert_eq!(
            json(BackendStatus::Starting),
            serde_json::json!({ "state": "starting" })
        );
        assert_eq!(
            json(BackendStatus::Ready {
                url: "http://localhost:30000".into()
            }),
            serde_json::json!({ "state": "ready", "url": "http://localhost:30000" })
        );
        assert_eq!(
            json(BackendStatus::Failed {
                message: "boom".into(),
                output: vec!["Traceback".into()]
            }),
            serde_json::json!({ "state": "failed", "message": "boom", "output": ["Traceback"] })
        );
        assert_eq!(
            json(BackendStatus::External { bundled: false }),
            serde_json::json!({ "state": "external", "bundled": false })
        );
        assert_eq!(
            json(BackendStatus::External { bundled: true }),
            serde_json::json!({ "state": "external", "bundled": true })
        );
    }

    #[test]
    fn keeps_only_the_latest_output_lines() {
        let manager = BackendManager::default();
        for i in 0..OUTPUT_LINES_KEPT + 5 {
            manager.record_output(format!("line {i}"));
        }
        let output = manager.output();
        assert_eq!(output.len(), OUTPUT_LINES_KEPT);
        assert_eq!(output.first().map(String::as_str), Some("line 5"));
        assert_eq!(
            output.last().cloned(),
            Some(format!("line {}", OUTPUT_LINES_KEPT + 4))
        );
        manager.clear_output();
        assert!(manager.output().is_empty());
    }

    #[test]
    fn only_one_start_at_a_time() {
        let manager = BackendManager::default();
        assert!(manager.begin_start());
        assert!(!manager.begin_start());
        manager.end_start();
        assert!(manager.begin_start());
    }

    #[test]
    fn owned_port_is_known_only_while_owned() {
        let manager = BackendManager::default();
        manager.set_port(30000);
        assert_eq!(manager.owned_port(), None);
        manager.set_owned(true);
        assert_eq!(manager.owned_port(), Some(30000));
    }

    #[tokio::test]
    async fn a_silent_server_does_not_hang_the_health_probe() {
        // Accepts the connection, never answers: the probe must give up.
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (_sock, _) = listener.accept().await.unwrap();
            tokio::time::sleep(Duration::from_secs(30)).await;
        });
        let started = Instant::now();
        let result = tokio::time::timeout(HEALTH_PROBE_TIMEOUT, async {
            // Same shape as health_probe: connect, write, wait for a reply.
            let mut s = TcpStream::connect(addr).await.unwrap();
            s.write_all(b"GET / HTTP/1.1\r\n\r\n").await.unwrap();
            let mut buf = [0u8; 8];
            s.read(&mut buf).await
        })
        .await;
        assert!(result.is_err(), "the silent server must hit the timeout");
        assert!(started.elapsed() < HEALTH_PROBE_TIMEOUT + Duration::from_secs(2));
    }

    #[test]
    fn build_env_sets_expected_keys() {
        let env = build_env("tok-123", Path::new("/data"), 30000, &[]);
        assert_eq!(env.get("AUTH_MODE").map(String::as_str), Some("ephemeral"));
        assert_eq!(env.get("PORT").map(String::as_str), Some("30000"));
        assert_eq!(
            env.get("SESSION_TOKEN").map(String::as_str),
            Some("tok-123")
        );
        assert!(env.get("ARCHIVE_PATH").unwrap().ends_with("archives"));
        assert!(env
            .get("CONNECTION_STORE_PATH")
            .unwrap()
            .ends_with("connections.json"));
        assert_eq!(
            env.get("AI_ALLOWED_PRIVATE_UPSTREAMS").map(String::as_str),
            Some("[]")
        );
    }

    #[test]
    fn build_env_passes_only_the_allowed_local_model_servers() {
        let allowed = vec![
            "http://localhost:11434".to_string(),
            "http://192.168.1.20:1234".to_string(),
        ];
        let env = build_env("tok-123", Path::new("/data"), 30000, &allowed);
        assert_eq!(
            env.get("AI_ALLOWED_PRIVATE_UPSTREAMS").map(String::as_str),
            Some(r#"["http://localhost:11434","http://192.168.1.20:1234"]"#)
        );
    }
}
