use crate::config::KryptonConfig;
use crate::control::{ControlCaller, ControlReply, ControlRequest, ControlServer};
use crate::hook_server::HookServer;
use crate::pty::PtyManager;
use crate::ssh::SshManager;
use crate::theme::{FullTheme, ThemeEngine};
use crate::util::emit::EmitExt;
use crate::util::fs_err::IoErrExt;
use crate::util::lock::{lock_read, lock_write};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use tauri::{AppHandle, State};

static SHELL_PIDS: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();
static XENON_PUSH_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn shell_pids() -> &'static Mutex<HashMap<String, u32>> {
    SHELL_PIDS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessMemorySession {
    pub harness_id: String,
    pub hook_port: u16,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn spawn_pty(
    app_handle: AppHandle,
    pty_manager: State<'_, Arc<PtyManager>>,
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    shell: Option<String>,
    shell_args: Option<Vec<String>>,
) -> Result<u32, String> {
    let cfg = lock_read(&config, "Config")?;
    // Use provided shell/args, fall back to config, fall back to $SHELL
    let program = shell
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| cfg.shell.program.clone());
    let args = shell_args.unwrap_or_else(|| cfg.shell.args.clone());
    pty_manager.spawn(
        &app_handle,
        cols,
        rows,
        cwd,
        &program,
        &args,
        cfg.native_output.enabled,
    )
}

#[tauri::command]
pub fn get_pty_cwd(
    pty_manager: State<'_, Arc<PtyManager>>,
    session_id: u32,
) -> Result<Option<String>, String> {
    pty_manager.get_cwd(session_id)
}

#[tauri::command]
pub fn write_to_pty(
    pty_manager: State<'_, Arc<PtyManager>>,
    session_id: u32,
    data: Vec<u8>,
) -> Result<(), String> {
    pty_manager.write(session_id, &data)
}

#[tauri::command]
pub fn resize_pty(
    pty_manager: State<'_, Arc<PtyManager>>,
    session_id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    pty_manager.resize(session_id, cols, rows)
}

#[tauri::command]
pub fn get_config(config: State<'_, Arc<RwLock<KryptonConfig>>>) -> Result<KryptonConfig, String> {
    let cfg = lock_read(&config, "Config")?;
    Ok((*cfg).clone())
}

/// Resolve the active theme: load the theme specified by config.theme.name,
/// then apply any [theme.colors] overrides from config.
#[tauri::command]
pub fn get_theme(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    theme_engine: State<'_, Arc<ThemeEngine>>,
) -> Result<FullTheme, String> {
    let cfg = lock_read(&config, "Config")?;
    theme_engine.resolve_for_config(&cfg)
}

/// List all available theme names (built-in + custom).
#[tauri::command]
pub fn list_themes(theme_engine: State<'_, Arc<ThemeEngine>>) -> Vec<String> {
    theme_engine.list_names()
}

/// Reload config from disk. Updates the shared config state, applies sound
/// config, and emits `theme-changed` / `config-changed`. Invoked only by the
/// command palette — there is no filesystem watcher.
#[tauri::command]
pub fn reload_config(
    app_handle: AppHandle,
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    theme_engine: State<'_, Arc<ThemeEngine>>,
    sound: State<'_, crate::sound::SoundEngineState>,
    acp_wire: State<'_, Arc<crate::acp_wire::AcpWire>>,
) -> Result<(), String> {
    let new_config = crate::config::load_config_result()?;

    if let Ok(mut engine) = sound.lock() {
        engine.apply_config(new_config.sound.clone());
    }
    acp_wire.apply_config(&new_config.acp_wire);

    let theme_result = theme_engine.resolve_for_config(&new_config);
    {
        let mut cfg = lock_write(&config, "Config")?;
        *cfg = new_config.clone();
    }

    match theme_result {
        Ok(theme) => app_handle.emit_or_log("theme-changed", theme),
        Err(e) => log::error!("Theme resolve after config reload failed: {e}"),
    }
    app_handle.emit_or_log("config-changed", new_config);
    log::info!("Config reloaded from disk");
    Ok(())
}

/// Switch the active color theme. Resolves first so unknown names fail
/// without writing. Persists `theme.name` in krypton.toml when the file exists.
#[tauri::command]
pub fn set_theme(
    app_handle: AppHandle,
    name: String,
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    theme_engine: State<'_, Arc<ThemeEngine>>,
) -> Result<FullTheme, String> {
    let normalized = crate::config::sanitize_theme_name(&name);
    if normalized.is_empty() {
        return Err("Theme name is empty".to_string());
    }
    let mut theme = theme_engine.resolve(&normalized)?;
    theme.name = normalized.clone();

    let snapshot = {
        let mut cfg = lock_write(&config, "Config")?;
        cfg.theme.name = normalized.clone();
        theme_engine.apply_config_overrides(&mut theme, &cfg.theme.colors);
        cfg.clone()
    };

    if let Err(e) = crate::config::persist_theme_name(&normalized) {
        log::warn!("Failed to persist theme name: {e}");
    }

    app_handle.emit_or_log("theme-changed", theme.clone());
    app_handle.emit_or_log("config-changed", snapshot);
    log::info!("Color theme set to {normalized}");
    Ok(theme)
}

/// Open a URL or file path using the system default handler.
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    open::that(&url).map_err(|e| format!("Failed to open '{url}': {e}"))
}

/// Get the foreground process of a PTY session.
#[tauri::command]
pub fn get_foreground_process(
    pty_manager: State<'_, Arc<PtyManager>>,
    session_id: u32,
) -> Option<crate::pty::ProcessInfo> {
    pty_manager.get_foreground_process(session_id)
}

/// Whether a PTY session is at a password prompt (echo off, canonical mode).
/// Used by the keyboard overlay to hide keys (spec 271). Runs on the blocking
/// pool: the process poller can hold the session lock for several ms, and a
/// sync command would wait for it on the main thread and stall input delivery.
#[tauri::command]
pub async fn get_pty_secure_input(
    pty_manager: State<'_, Arc<PtyManager>>,
    session_id: u32,
) -> Result<Option<bool>, String> {
    let pty_manager = Arc::clone(&pty_manager);
    tauri::async_runtime::spawn_blocking(move || pty_manager.is_secure_input(session_id))
        .await
        .map_err(|e| format!("Task join error: {e}"))
}

/// Get JVM + OS resource stats for a Java process.
#[tauri::command]
pub fn get_java_stats(pid: u32) -> Result<crate::pty::JavaStats, String> {
    crate::pty::get_java_stats(pid)
}

/// Find a descendant process named "java" under a given parent PID.
/// Useful when Java is launched via mvn, gradle, or a wrapper script.
#[tauri::command]
pub fn find_java_pid(parent_pid: u32) -> Option<u32> {
    crate::pty::find_child_process_by_name(parent_pid, "java")
}

/// Find the Java server process (the one with a TCP listening port)
/// among descendants of a given PID. Returns PID, port, and main class.
#[tauri::command]
pub fn find_java_server(root_pid: u32) -> Option<crate::pty::JavaServerInfo> {
    crate::pty::find_java_server_pid(root_pid)
}

/// Find all Java server processes from a PTY session ID.
/// Searches the entire process tree from the session's shell PID downward.
/// Returns all java processes with listening ports (not just the first).
#[tauri::command]
pub fn find_java_server_for_session(
    pty_manager: State<'_, Arc<PtyManager>>,
    session_id: u32,
) -> Vec<crate::pty::JavaServerInfo> {
    let Some(shell_pid) = pty_manager.get_shell_pid(session_id) else {
        return Vec::new();
    };
    crate::pty::find_java_servers_pid(shell_pid)
}

/// Read a file's contents as a UTF-8 string.
/// Used by the AI agent tool to inspect source files.
#[tauri::command]
pub fn read_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).with_op("read_file")
}

/// Write a string to a file, creating parent directories if needed.
/// Used by the AI agent tool to write or overwrite source files.
#[tauri::command]
pub fn write_file(path: String, content: String) -> Result<(), String> {
    if let Some(parent) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(parent).with_op("write_file mkdir")?;
    }
    std::fs::write(&path, content).with_op("write_file")
}

#[tauri::command]
pub fn create_harness_memory(
    project_dir: Option<String>,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<HarnessMemorySession, String> {
    let hook_port = hook_server.get_port();
    if hook_port == 0 {
        return Err(hook_server.unavailable_reason());
    }
    let harness_id = hook_server.create_harness_memory(project_dir);
    Ok(HarnessMemorySession {
        harness_id,
        hook_port,
    })
}

/// Spec 293: delete the handoff bound to `(harnessId, lane)` and drop the
/// binding; no-op when the lane is unbound.
#[tauri::command]
pub fn clear_harness_memory_lane(
    app_handle: AppHandle,
    harness_id: String,
    lane: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<(), String> {
    hook_server.clear_harness_memory_lane(&harness_id, &lane)?;
    hook_server.emit_handoff_changed(&app_handle, &harness_id, None);
    Ok(())
}

/// Spec 293: bind `(harnessId, lane)` to handoff `id` (a lane that resumed a
/// handoff continues that thread). `id` need not exist locally.
#[tauri::command]
pub fn handoff_bind(
    app_handle: AppHandle,
    harness_id: String,
    lane: String,
    id: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<(), String> {
    hook_server.handoff_bind(&harness_id, &lane, &id)?;
    hook_server.emit_handoff_changed(&app_handle, &harness_id, None);
    Ok(())
}

/// Spec 293: drop the `(harnessId, lane)` binding (`#new`, `#restart`, close).
#[tauri::command]
pub fn handoff_unbind(
    app_handle: AppHandle,
    harness_id: String,
    lane: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<(), String> {
    hook_server.handoff_unbind(&harness_id, &lane)?;
    hook_server.emit_handoff_changed(&app_handle, &harness_id, None);
    Ok(())
}

#[tauri::command]
pub fn get_app_cwd() -> Result<String, String> {
    std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| format!("get_app_cwd: {e}"))
}

/// Spec 293: the handoffs of the project store this harness shares, newest
/// first, each with the requesting harness's lanes bound to it.
#[tauri::command]
pub fn list_harness_memory(
    harness_id: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<Vec<crate::hook_server::HandoffEntry>, String> {
    hook_server.list_harness_memory(&harness_id)
}

#[tauri::command]
pub fn dispose_harness_memory(
    harness_id: String,
    hook_server: State<'_, Arc<HookServer>>,
    connected_computers: State<'_, Arc<crate::connected_computers::ConnectedComputerManager>>,
) -> Result<(), String> {
    connected_computers.revoke_harness(&harness_id);
    hook_server.dispose_harness_memory(&harness_id);
    Ok(())
}

/// Frontend reply for an in-flight bus tool call (peer_send, peer_list).
/// `request_id` matches the value Rust emitted on the request event;
/// `result` is the value the agent will receive as the tool result.
#[tauri::command]
pub fn acp_bus_reply(
    request_id: String,
    result: serde_json::Value,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<(), String> {
    let completed = hook_server.complete_bus_reply(&request_id, result);
    if !completed {
        // Not fatal: the Rust side may have already timed out and dropped
        // the sender. Log so we can spot frontend / Rust drift.
        log::warn!(
            "acp_bus_reply: no pending request {} (already timed out or unknown id)",
            request_id
        );
    }
    Ok(())
}

/// Frontend push of a harness-wide telemetry snapshot for the lane-monitor
/// dashboard (spec 168). Opaque JSON is cached per harness with a monotonic
/// version guard on the Rust side.
#[tauri::command]
pub fn acp_publish_telemetry(
    harness_id: String,
    version: u64,
    snapshot: serde_json::Value,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<(), String> {
    hook_server.store_telemetry(&harness_id, version, snapshot);
    Ok(())
}

#[tauri::command]
pub fn acp_control_reply(
    request_id: String,
    reply: ControlReply,
    control_server: State<'_, Arc<ControlServer>>,
) -> Result<(), String> {
    if !control_server.complete(&request_id, reply) {
        log::warn!("acp_control_reply: unknown or timed-out request {request_id}");
    }
    Ok(())
}

/// Push a live harness event from the frontend (the state authority) to the
/// control server's SSE subscribers. Best-effort; no-op when nobody is
/// listening. See `docs/0175-harness-web-control-api.md`.
#[tauri::command]
pub fn acp_control_publish(
    app_handle: AppHandle,
    event: crate::control::ControlStreamEvent,
    control_server: State<'_, Arc<ControlServer>>,
) -> Result<(), String> {
    if let Some(event) = control_server.publish(event) {
        crate::live_assist::forward_stream_event(&app_handle, &event);
    }
    Ok(())
}

#[tauri::command]
pub async fn live_assist_dispatch(
    app_handle: AppHandle,
    control_server: State<'_, Arc<ControlServer>>,
    operation_id: String,
    operation: String,
    params: serde_json::Value,
) -> Result<ControlReply, String> {
    if !crate::live_assist::operation_allowed(&operation) {
        return Ok(ControlReply::error(
            "unsupported_operation",
            format!("Live Assist cannot call {operation}"),
            false,
        ));
    }
    let control_server = control_server.inner().clone();
    Ok(control_server
        .dispatch(
            &app_handle,
            ControlRequest {
                operation_id,
                operation,
                params,
            },
            ControlCaller::live_assist(),
        )
        .await)
}

#[tauri::command]
pub async fn live_assist_toggle(app_handle: AppHandle) -> Result<(), String> {
    crate::live_assist::toggle(app_handle).await
}

#[tauri::command]
pub async fn live_assist_hide(app_handle: AppHandle) -> Result<(), String> {
    crate::live_assist::hide(app_handle).await
}

/// The Live Assist webview painted its first frame. Only the summon that created
/// the webview is waiting on this; every later summon shows the window directly.
#[tauri::command]
pub async fn live_assist_ready(app_handle: AppHandle) -> Result<(), String> {
    crate::live_assist::present_pending(app_handle).await
}

/// spec 145: collect git working-tree state (diff + untracked excerpts +
/// diffstat) for the lane's cwd. Shared by the user-triggered `#review` command
/// (which forwards the diff/doc subject to reviewers) and attention triage
/// (which uses `diffstat` for a flagged decision's blast-radius). `untrackedAll`
/// (spec 337, the Rails verifier) lists each new file on its own instead of one
/// row per untracked directory; omitted or false keeps the `#review` payload.
#[tauri::command]
pub fn acp_collect_review_git_state(
    cwd: String,
    untracked_all: Option<bool>,
) -> Result<serde_json::Value, String> {
    Ok(crate::hook_server::collect_git_state_public(
        Some(&cwd),
        untracked_all.unwrap_or(false),
    ))
}

/// spec 155: collect the [[Working diff]] for the Diff Window — `git diff -M`
/// (or `--staged`) with untracked files appended as synthesized additions.
/// Single IPC call per refresh; shares git primitives with the `#review`
/// collection above so both surfaces agree on what the working diff is.
#[tauri::command]
pub fn collect_working_diff(cwd: String, staged: bool) -> Result<crate::git::WorkingDiff, String> {
    crate::git::collect_working_diff(&cwd, staged)
}

/// spec 351: re-run a plain `git diff` for a native diff card when the
/// terminal rows hold no parseable diff (e.g. a `delta` pager). The
/// validation in `git::git_diff_rerun_args` decides what may run; the git
/// process can take up to 5 s, so it runs on the blocking pool.
#[tauri::command]
pub async fn native_git_diff(cwd: String, cmdline: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::native_git_diff(&cwd, &cmdline))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn native_git_status(
    cwd: String,
    cmdline: String,
) -> Result<crate::git::NativeGitStatus, String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::native_git_status(&cwd, &cmdline))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 375: one page of history for the Commit Browser. The git process can
/// take up to 5 s, so it runs on the blocking pool.
#[tauri::command]
pub async fn git_log_page(
    cwd: String,
    skip: u32,
    limit: u32,
) -> Result<crate::git::GitLogPage, String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::git_log_page(&cwd, skip, limit))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 375: the first-parent diff of one commit for the Commit Browser's `d`.
#[tauri::command]
pub async fn git_commit_diff(cwd: String, sha: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::git_commit_diff(&cwd, &sha))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 396: porcelain status for the harness Git dock. The git process can
/// take up to 5 s, so it runs on the blocking pool.
#[tauri::command]
pub async fn git_panel_status(cwd: String) -> Result<crate::git::GitPanelStatus, String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::git_panel_status(&cwd))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 405: capped index-only context for AI commit drafting.
#[tauri::command]
pub async fn git_panel_commit_context(cwd: String) -> Result<crate::git::GitCommitContext, String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::git_panel_commit_context(&cwd))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 396: `git add -- <paths>` for the Git dock.
#[tauri::command]
pub async fn git_panel_stage(cwd: String, paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::git_panel_stage(&cwd, paths))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 396: `git restore --staged` for the Git dock.
#[tauri::command]
pub async fn git_panel_unstage(cwd: String, paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::git_panel_unstage(&cwd, paths))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 396: restore a worktree path or clean an untracked one.
#[tauri::command]
pub async fn git_panel_discard(cwd: String, path: String, kind: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::git_panel_discard(&cwd, path, kind))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 396: commit the index from the Git dock.
#[tauri::command]
pub async fn git_panel_commit(
    cwd: String,
    message: String,
) -> Result<crate::git::GitPanelCommit, String> {
    tauri::async_runtime::spawn_blocking(move || crate::git::git_panel_commit(&cwd, message))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 375: where a lane writes the explainer of commit `sha`. The knowledge
/// dir is read from config on every call so Reload Config applies.
#[tauri::command]
pub async fn knowledge_write_path(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    sha: String,
) -> Result<String, String> {
    let raw_dir = {
        let cfg = lock_read(&config, "Config")?;
        cfg.knowledge.dir.clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let dir = crate::knowledge::resolve_dir(&raw_dir)?;
        crate::knowledge::write_path(&dir, &cwd, &sha)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 376: validate the commit and hand out a fresh scratch dir for the
/// background explainer agent.
#[tauri::command]
pub async fn knowledge_job_prepare(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    sha: String,
) -> Result<crate::knowledge::KnowledgeJob, String> {
    let raw_dir = {
        let cfg = lock_read(&config, "Config")?;
        cfg.knowledge.dir.clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let dir = crate::knowledge::resolve_dir(&raw_dir)?;
        crate::knowledge::job_prepare(&dir, &cwd, &sha)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 376: copy the agent's `explainer.md` into the knowledge dir.
#[tauri::command]
pub async fn knowledge_store(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    sha: String,
) -> Result<String, String> {
    let raw_dir = {
        let cfg = lock_read(&config, "Config")?;
        cfg.knowledge.dir.clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let dir = crate::knowledge::resolve_dir(&raw_dir)?;
        crate::knowledge::store(&dir, &cwd, &sha)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 375: every explainer in the knowledge dir, for the Commit Browser's
/// row lamps. A missing dir is an empty list.
#[tauri::command]
pub async fn knowledge_list(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
) -> Result<crate::knowledge::KnowledgeIndex, String> {
    let raw_dir = {
        let cfg = lock_read(&config, "Config")?;
        cfg.knowledge.dir.clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        crate::knowledge::resolve_dir(&raw_dir).map(|dir| crate::knowledge::list(&dir))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// spec 270: preview and freeze one review round without a worktree.
#[tauri::command]
pub fn review_thread_preview(cwd: String, base: String) -> Result<serde_json::Value, String> {
    let snapshot = crate::review_threads::preview(&cwd, &base)?;
    Ok(serde_json::json!({
        "fingerprint": snapshot.fingerprint,
        "baseRef": snapshot.base_ref,
        "baseOid": snapshot.base_oid,
        "files": snapshot.files,
        "omitted": snapshot.omitted,
    }))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn review_thread_create(
    app_handle: AppHandle,
    hook_server: State<'_, Arc<HookServer>>,
    cwd: String,
    harness_id: String,
    parent_backend_id: String,
    parent_session_id: String,
    parent_lane_name: String,
    base: String,
    fingerprint: String,
) -> Result<serde_json::Value, String> {
    let thread = crate::review_threads::create(
        &cwd,
        &base,
        &fingerprint,
        &parent_backend_id,
        &parent_session_id,
        &parent_lane_name,
    )?;
    let board = match hook_server.review_new_for_thread(
        &harness_id,
        &parent_lane_name,
        &format!("Review {}", thread.id),
        &format!(
            "Review thread {} · snapshot {}",
            thread.id, thread.snapshot_hash
        ),
    ) {
        Ok(board) => board,
        Err(error) => {
            let _ = crate::review_threads::remove(&cwd, &thread.id);
            return Err(error);
        }
    };
    let board_fields = || -> Result<(&str, &str, &str), String> {
        Ok((
            board["id"].as_str().ok_or("review id missing")?,
            board["slug"].as_str().ok_or("review slug missing")?,
            board["dir"].as_str().ok_or("review dir missing")?,
        ))
    };
    let (review_id, slug, dir) = match board_fields() {
        Ok(fields) => fields,
        Err(error) => {
            if let Some(id) = board["id"].as_str() {
                let _ = hook_server.cancel_review_for_thread(&harness_id, &parent_lane_name, id);
            }
            let _ = crate::review_threads::remove(&cwd, &thread.id);
            return Err(error);
        }
    };
    if let Err(error) = crate::review_threads::attach_board(&cwd, &thread.id, review_id, slug, dir)
    {
        let _ = hook_server.cancel_review_for_thread(&harness_id, &parent_lane_name, review_id);
        let _ = crate::review_threads::remove(&cwd, &thread.id);
        return Err(error);
    }
    app_handle.emit_or_log(
        "acp-harness-review",
        serde_json::json!({
            "harnessId": harness_id,
            "laneLabel": parent_lane_name,
            "id": review_id,
            "slug": slug,
            "dir": dir,
            "path": board["path"],
            "tail": board["tail"],
            "title": board["title"],
            "threadId": thread.id,
            "state": "pending",
        }),
    );
    Ok(serde_json::json!({
        "threadId": thread.id,
        "reviewId": review_id,
        "reviewSlug": slug,
        "reviewDir": dir,
        "reviewPath": board["path"],
        "snapshotHash": thread.snapshot_hash,
        "omitted": thread.omitted,
    }))
}

#[tauri::command]
pub fn review_thread_reissue_guide(
    app_handle: AppHandle,
    hook_server: State<'_, Arc<HookServer>>,
    cwd: String,
    harness_id: String,
    thread_id: String,
) -> Result<serde_json::Value, String> {
    let read = crate::review_threads::read(&cwd, &thread_id)?;
    if read.thread.phase != "guide_failed" {
        return Err("Guide can only be retried after a failed turn".to_string());
    }
    let lane_label = &read.thread.parent_lane_name;
    let board = hook_server.review_new_for_thread(
        &harness_id,
        lane_label,
        &format!("Review {}", thread_id),
        &format!(
            "Review thread {} · snapshot {}",
            thread_id, read.thread.snapshot_hash
        ),
    )?;
    let board_fields = || -> Result<(&str, &str, &str), String> {
        Ok((
            board["id"].as_str().ok_or("review id missing")?,
            board["slug"].as_str().ok_or("review slug missing")?,
            board["dir"].as_str().ok_or("review dir missing")?,
        ))
    };
    let (review_id, slug, dir) = match board_fields() {
        Ok(fields) => fields,
        Err(error) => {
            if let Some(id) = board["id"].as_str() {
                let _ = hook_server.cancel_review_for_thread(&harness_id, lane_label, id);
            }
            return Err(error);
        }
    };
    if let Err(error) = crate::review_threads::attach_board(&cwd, &thread_id, review_id, slug, dir)
    {
        let _ = hook_server.cancel_review_for_thread(&harness_id, lane_label, review_id);
        return Err(error);
    }
    app_handle.emit_or_log(
        "acp-harness-review",
        serde_json::json!({
            "harnessId": harness_id,
            "laneLabel": lane_label,
            "id": review_id,
            "slug": slug,
            "dir": dir,
            "path": board["path"],
            "tail": board["tail"],
            "title": board["title"],
            "threadId": thread_id,
            "state": "pending",
        }),
    );
    Ok(serde_json::json!({
        "reviewId": review_id,
        "reviewSlug": slug,
        "reviewDir": dir,
        "reviewPath": board["path"],
    }))
}

#[tauri::command]
pub fn review_thread_cancel_guide(
    app_handle: AppHandle,
    hook_server: State<'_, Arc<HookServer>>,
    cwd: String,
    harness_id: String,
    lane_label: String,
    thread_id: String,
    review_id: String,
) -> Result<(), String> {
    review_thread_finalize_guide(
        app_handle,
        hook_server,
        cwd,
        harness_id,
        lane_label,
        thread_id,
        review_id,
        false,
    )?;
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn review_thread_finalize_guide(
    app_handle: AppHandle,
    hook_server: State<'_, Arc<HookServer>>,
    cwd: String,
    harness_id: String,
    lane_label: String,
    thread_id: String,
    review_id: String,
    successful: bool,
) -> Result<serde_json::Value, String> {
    let mut value = hook_server.finalize_review_thread_guide(
        &cwd,
        &harness_id,
        &lane_label,
        &thread_id,
        &review_id,
        successful,
    )?;
    value["harnessId"] = serde_json::json!(harness_id);
    value["laneLabel"] = serde_json::json!(lane_label);
    if value["finalized"] == true {
        app_handle.emit_or_log("acp-harness-review", value.clone());
    }
    Ok(value)
}

#[tauri::command]
pub fn review_thread_list(cwd: String) -> Result<Vec<crate::review_threads::ReviewThread>, String> {
    crate::review_threads::list(&cwd)
}

#[tauri::command]
pub fn review_thread_read(
    cwd: String,
    thread_id: String,
) -> Result<crate::review_threads::ThreadRead, String> {
    crate::review_threads::read(&cwd, &thread_id)
}

#[tauri::command]
pub fn review_thread_save_draft(
    cwd: String,
    thread_id: String,
    comments: Vec<crate::review_threads::ReviewLineComment>,
) -> Result<(), String> {
    crate::review_threads::save_draft(&cwd, &thread_id, comments)
}

#[tauri::command]
pub fn review_thread_check(
    cwd: String,
    thread_id: String,
) -> Result<crate::review_threads::ThreadCheck, String> {
    crate::review_threads::check(&cwd, &thread_id)
}

#[tauri::command]
pub fn review_thread_submit(
    cwd: String,
    thread_id: String,
    verdict: String,
    summary: String,
    response: serde_json::Value,
    accept_omitted: bool,
) -> Result<crate::review_threads::ReviewVerdict, String> {
    crate::review_threads::submit(
        &cwd,
        &thread_id,
        &verdict,
        &summary,
        response,
        accept_omitted,
    )
}

#[tauri::command]
pub fn review_thread_mark_delivery(
    cwd: String,
    thread_id: String,
    verdict_id: String,
    state: String,
) -> Result<(), String> {
    crate::review_threads::mark_delivery(&cwd, &thread_id, &verdict_id, &state)
}

/// spec 220: total uncommitted line volume for the window status bar's diff
/// readout — `+added -removed` vs `HEAD` for the repo containing `cwd`. Polled
/// a few seconds apart per repo, so it deliberately returns totals rather than
/// the diff `collect_working_diff` above builds.
#[tauri::command]
pub fn working_diff_stat(
    cwd: String,
) -> Result<krypton_remote_protocol::diff_stat::WorkingDiffStat, String> {
    krypton_remote_protocol::diff_stat::working_diff_stat(&cwd)
}

/// spec 207: collect lightweight, deterministic Git status and line counts for
/// assistant-response file references. No unified diff or assistant-provided
/// count data enters this path.
#[tauri::command]
pub fn collect_reference_git_state(
    cwd: String,
    paths: Vec<String>,
) -> Result<crate::git::ReferenceGitSnapshot, String> {
    crate::git::collect_reference_git_state(&cwd, paths)
}

#[tauri::command]
pub fn list_harness_mcp_stats(
    harness_id: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<Vec<crate::hook_server::McpLaneStatsEntry>, String> {
    Ok(hook_server.list_harness_mcp_stats(&harness_id))
}

/// spec 133: cancel all still-pending artifacts for a lane at turn-end / lane
/// teardown. Pending artifacts carry a write grant, so they must not outlive the
/// turn. Returns the cancelled artifact ids.
#[tauri::command]
pub fn acp_cancel_pending_artifacts(
    harness_id: String,
    lane_label: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Vec<String> {
    hook_server.cancel_pending_artifacts(&harness_id, &lane_label)
}

/// spec 149: forward-only revoke of a lane's artifact feedback tokens on lane
/// close / `#new`. After this, the browser's feedback page reports `410 revoked`
/// (the lane was reset). `#restart` does NOT call this — the respawned session
/// keeps the channel. Returns the number of tokens revoked.
#[tauri::command]
pub fn acp_revoke_artifact_feedback(
    harness_id: String,
    lane_label: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> usize {
    hook_server.revoke_feedback_tokens_for_lane(&harness_id, &lane_label)
}

/// spec 173: list a harness's rehydrated/live artifact entries (shaped like the
/// `acp-harness-artifact` registered event) so the frontend can replay them into
/// its mirror on startup. Rehydration runs in `register_harness`, before the
/// frontend's event listener is attached, so init-time events are lost — the
/// frontend pulls instead.
#[tauri::command]
pub fn acp_list_harness_artifacts(
    harness_id: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Vec<serde_json::Value> {
    hook_server.list_harness_artifacts(&harness_id)
}

/// spec 133: re-stat/re-hash a live artifact after the harness observes a
/// write/edit to its path, refreshing the card's size/hash. Errors (e.g. the
/// edit grew the file past the cap) make the card unavailable rather than
/// silently opening.
#[tauri::command]
pub fn acp_refresh_artifact(
    harness_id: String,
    lane_label: String,
    id: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<serde_json::Value, String> {
    hook_server.refresh_artifact(&harness_id, &lane_label, &id)
}

/// spec 211: cancel all still-pending Review Boards for a lane at turn-end /
/// lane teardown. A pending review carries a write grant over its bundle
/// directory, so it must not outlive the turn. Registered reviews are untouched —
/// the bundle is a durable record. Returns the cancelled review ids.
#[tauri::command]
pub fn acp_cancel_pending_reviews(
    harness_id: String,
    lane_label: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Vec<String> {
    hook_server.cancel_pending_reviews(&harness_id, &lane_label)
}

/// spec 211: re-read `review.md` after the harness observes a write to it,
/// refreshing the card's block/finding/decision counts without a lane round-trip.
#[tauri::command]
pub fn acp_refresh_review(
    harness_id: String,
    lane_label: String,
    id: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<serde_json::Value, String> {
    hook_server.refresh_review(&harness_id, &lane_label, &id)
}

/// spec 211: every review bundle under a harness's project dir, newest first.
/// A DIRECTORY WALK of `.krypton/reviews/`, not a registry read — which is why a
/// bundle from a previous session or a previous app run is still findable.
#[tauri::command]
pub fn list_review_bundles(
    harness_id: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Vec<serde_json::Value> {
    hook_server.list_review_bundles(&harness_id)
}

/// spec 211: read one bundle's raw `review.md` + `response.md`. The frontend
/// parses them; the backend only guards the path. `dir` must be an existing
/// bundle directory under some harness's `.krypton/reviews/`.
#[tauri::command]
pub fn read_review_bundle(
    dir: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<serde_json::Value, String> {
    hook_server.read_review_bundle(&dir)
}

/// spec 211: move a bundle's `response.md` aside to `response.md.bak` when the
/// Board finds a frontmatter it cannot read. A missing file is a no-op.
#[tauri::command]
pub fn backup_review_response(
    dir: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<serde_json::Value, String> {
    hook_server.backup_review_response(&dir)
}

/// spec 211: atomically write a bundle's `response.md`. The frontend never gets
/// raw filesystem access, so the Board's debounced autosave routes through here.
/// `contents` is the fully-serialized file (frontmatter + generated body).
#[tauri::command]
pub fn write_review_response(
    dir: String,
    contents: String,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<serde_json::Value, String> {
    hook_server.write_review_response(&dir, &contents)
}

/// Legacy spec-128/129 triage mirror. Since spec 130, attention tools are
/// default-on for every harness-memory-capable lane; this command remains for
/// backward compatibility and diagnostics.
#[tauri::command]
pub fn acp_set_lane_triage_equipped(
    harness_id: String,
    lane_label: String,
    equipped: bool,
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<(), String> {
    hook_server.set_lane_triage_equipped(&harness_id, &lane_label, equipped);
    Ok(())
}

#[tauri::command]
pub fn save_temp_image(data: String, mime_type: String) -> Result<String, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data)
        .map_err(|e| format!("save_temp_image: base64 decode: {e}"))?;
    let ext = match mime_type.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        _ => "png",
    };
    let dir = std::path::PathBuf::from("/tmp/krypton-prompt-images");
    std::fs::create_dir_all(&dir).with_op("save_temp_image mkdir")?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let path = dir.join(format!("{ts}.{ext}"));
    std::fs::write(&path, bytes).with_op("save_temp_image write")?;
    Ok(path.to_string_lossy().into_owned())
}

/// Per-image cap for the harness image strip (spec 281). Mirrors
/// `IMAGE_MAX_BYTES` in `src/acp/harness-images.ts`.
const READ_IMAGE_MAX_BYTES: u64 = 10 * 1024 * 1024;

/// Resolve, bound, and magic-sniff one local image. Returns the bytes only
/// when they are png/jpeg/gif/webp — a `.png` name on a non-image file fails.
fn read_image_bytes(path: &str) -> Result<Vec<u8>, String> {
    let expanded = match path.strip_prefix("~/") {
        Some(rest) => dirs::home_dir()
            .ok_or_else(|| "not found".to_string())?
            .join(rest),
        None => std::path::PathBuf::from(path),
    };
    if !expanded.is_absolute() {
        return Err("not absolute".into());
    }
    let canonical = std::fs::canonicalize(&expanded).map_err(|_| "not found".to_string())?;
    let meta = std::fs::metadata(&canonical).map_err(|_| "not found".to_string())?;
    if !meta.is_file() {
        return Err("not found".into());
    }
    if meta.len() > READ_IMAGE_MAX_BYTES {
        return Err("too large".into());
    }
    let bytes = std::fs::read(&canonical).map_err(|_| "not found".to_string())?;
    if crate::acp::sniff_image_magic(&bytes).is_none() {
        return Err("not an image".into());
    }
    Ok(bytes)
}

/// Raw bytes of a local image for the ACP harness image strip (spec 281).
/// Errors: "not found", "not absolute", "too large", "not an image".
#[tauri::command]
pub async fn read_image_file(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tokio::task::spawn_blocking(move || read_image_bytes(&path))
        .await
        .map_err(|e| format!("read_image_file task: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Spec 415: max bytes for inlining a staged UTF-8 text attachment into an ACP
/// embedded `resource` block. Larger files ride as `resource_link`.
const STAGED_ATTACHMENT_TEXT_MAX_BYTES: u64 = 256 * 1024;

fn read_staged_attachment_text_sync(path: &str, root: &std::path::Path) -> Result<String, String> {
    let canonical_root = std::fs::canonicalize(root).map_err(|_| "not found".to_string())?;
    let canonical = std::fs::canonicalize(path).map_err(|_| "not found".to_string())?;
    if !canonical.starts_with(&canonical_root) {
        return Err("path outside staged attachments directory".into());
    }
    let meta = std::fs::metadata(&canonical).map_err(|_| "not found".to_string())?;
    if !meta.is_file() {
        return Err("not found".into());
    }
    if meta.len() > STAGED_ATTACHMENT_TEXT_MAX_BYTES {
        return Err("too large".into());
    }
    let bytes = std::fs::read(&canonical).map_err(|_| "not found".to_string())?;
    if bytes.contains(&0) {
        return Err("not text".into());
    }
    String::from_utf8(bytes).map_err(|_| "not utf8".to_string())
}

/// Read one staged UTF-8 text attachment materialized by `control.rs` under
/// `/tmp/krypton-prompt-attachments/` (spec 415). Never reads outside that dir.
#[tauri::command]
pub async fn read_staged_attachment_text(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        read_staged_attachment_text_sync(
            &path,
            std::path::Path::new(crate::control::PROMPT_ATTACHMENTS_DIR),
        )
    })
    .await
    .map_err(|e| format!("read_staged_attachment_text task: {e}"))?
}

/// Result returned by capture_screen: the saved path and base64-encoded PNG.
#[derive(serde::Serialize)]
pub struct CaptureResult {
    pub path: String,
    pub data: String,
}

/// Invoke macOS's interactive screen-capture tool and return the captured PNG.
/// The `screencapture -i` crosshair overlay appears on top of all windows;
/// no Krypton window state is modified. Returns None if the user cancels (Esc).
#[tauri::command]
pub async fn capture_screen() -> Result<Option<CaptureResult>, String> {
    use base64::Engine;
    let dir = std::path::PathBuf::from("/tmp/krypton-prompt-images");
    std::fs::create_dir_all(&dir).with_op("capture_screen mkdir")?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let path = dir.join(format!("{ts}.png"));
    let path_str = path.to_string_lossy().into_owned();

    // Run screencapture on a blocking thread so the async runtime stays free.
    tokio::task::spawn_blocking({
        let p = path_str.clone();
        move || {
            std::process::Command::new("screencapture")
                .args(["-x", "-i", "-t", "png", &p])
                .status()
        }
    })
    .await
    .map_err(|e| format!("capture_screen task: {e}"))?
    .map_err(|e| format!("capture_screen cmd: {e}"))?;

    // No file means the user pressed Esc (cancelled).
    let bytes = match std::fs::read(&path) {
        Ok(b) if !b.is_empty() => b,
        _ => return Ok(None),
    };

    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(Some(CaptureResult {
        path: path_str,
        data,
    }))
}

/// Read a single environment variable.
/// First checks the process environment, then falls back to spawning a login
/// shell to resolve it — this is necessary on macOS where GUI apps launched
/// from Finder/Spotlight don't inherit the user's shell profile.
#[tauri::command]
pub fn get_env_var(name: String) -> Option<String> {
    if let Ok(val) = std::env::var(&name) {
        return Some(val);
    }

    // Fallback: ask the user's default shell for the variable.
    // Validate name contains only safe characters to prevent shell injection.
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    // Use printenv which works regardless of shell syntax (fish vs bash/zsh)
    let output = std::process::Command::new(&shell)
        .args(["-l", "-c", &format!("printenv {}", name)])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;

    let val = String::from_utf8(output.stdout).ok()?.trim().to_string();
    if val.is_empty() {
        None
    } else {
        Some(val)
    }
}

/// Return the user's configured shell program and args from krypton.toml.
/// Falls back to $SHELL (then /bin/sh) if config is unavailable.
#[tauri::command]
pub fn get_default_shell(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
) -> Result<(String, Vec<String>), String> {
    let cfg = lock_read(&config, "Config")?;
    Ok((cfg.shell.program.clone(), cfg.shell.args.clone()))
}

/// Run a short-lived command and return its combined stdout+stderr.
/// Used by dashboard overlays to gather data (e.g., git status) without
/// creating a PTY session. Capped at 10 MB output limit.
/// Runs on a blocking thread pool to avoid stalling the Tauri IPC dispatcher.
/// Returns an error string on non-zero exit or spawn failure.
#[tauri::command]
pub async fn run_command(
    program: String,
    args: Vec<String>,
    cwd: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_command_blocking(&program, &args, cwd.as_deref())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// Synchronous command execution (runs on blocking thread pool).
fn run_command_blocking(
    program: &str,
    args: &[String],
    cwd: Option<&str>,
) -> Result<String, String> {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to run '{}': {}", program, e))?;

    let total_len = output.stdout.len() + output.stderr.len();
    if total_len > 10 * 1024 * 1024 {
        return Err("Command output exceeded 10 MB limit".to_string());
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    // Combine stdout and stderr
    let mut combined = stdout.into_owned();
    if !stderr.is_empty() {
        if !combined.is_empty() && !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str(&stderr);
    }

    if output.status.success() {
        Ok(combined)
    } else {
        let code = output
            .status
            .code()
            .map_or("signal".to_string(), |c| c.to_string());
        if combined.is_empty() {
            Err(format!("exit code {code}"))
        } else {
            Err(combined)
        }
    }
}

#[tauri::command]
pub async fn run_shell(id: String, command: String, cwd: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || run_shell_blocking(&id, &command, cwd.as_deref()))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub fn kill_shell(id: String) -> Result<(), String> {
    let pid = shell_pids().lock().unwrap().remove(&id);
    let Some(pid) = pid else {
        return Err(format!("no shell with id {id}"));
    };
    #[cfg(unix)]
    unsafe {
        if libc::kill(pid as libc::pid_t, libc::SIGTERM) != 0 {
            return Err(format!("kill failed: {}", std::io::Error::last_os_error()));
        }
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .output()
            .map_err(|e| format!("taskkill failed: {e}"))?;
    }
    Ok(())
}

fn run_shell_blocking(id: &str, command: &str, cwd: Option<&str>) -> Result<String, String> {
    use std::io::Read;

    let mut cmd = std::process::Command::new("sh");
    cmd.arg("-c").arg(command);
    // A Finder/Dock launch gets a sparse PATH; use the login-shell env so
    // user-installed tools (e.g. ~/.local/bin) resolve like in a terminal.
    for (k, v) in crate::pty::login_env_pairs() {
        cmd.env(k, v);
    }
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn shell: {e}"))?;
    let pid = child.id();
    shell_pids().lock().unwrap().insert(id.to_string(), pid);

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let stdout_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(s) = stdout_pipe.as_mut() {
            let _ = s.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(s) = stderr_pipe.as_mut() {
            let _ = s.read_to_end(&mut buf);
        }
        buf
    });

    let status_result = child.wait();
    shell_pids().lock().unwrap().remove(id);
    let stdout_bytes = stdout_thread.join().unwrap_or_default();
    let stderr_bytes = stderr_thread.join().unwrap_or_default();

    let status = status_result.map_err(|e| format!("wait failed: {e}"))?;

    let total_len = stdout_bytes.len() + stderr_bytes.len();
    if total_len > 10 * 1024 * 1024 {
        return Err("Shell output exceeded 10 MB limit".to_string());
    }

    krypton_remote_protocol::shell::shell_outcome(&status, &stdout_bytes, &stderr_bytes)
}

/// Execute a read-only SQL query against a SQLite database and return rows as JSON.
/// Used by dashboard overlays to read from local databases (e.g., OpenCode).
/// Opens the database in read-only mode; rejects write statements.
/// Runs on a blocking thread pool to avoid stalling the Tauri IPC dispatcher.
#[tauri::command]
pub async fn query_sqlite(
    db_path: String,
    query: String,
    params: Vec<serde_json::Value>,
) -> Result<Vec<serde_json::Map<String, serde_json::Value>>, String> {
    tauri::async_runtime::spawn_blocking(move || query_sqlite_blocking(&db_path, &query, &params))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// Synchronous SQLite query implementation (runs on blocking thread pool).
fn query_sqlite_blocking(
    db_path: &str,
    query: &str,
    params: &[serde_json::Value],
) -> Result<Vec<serde_json::Map<String, serde_json::Value>>, String> {
    use rusqlite::types::Value as SqlValue;
    use rusqlite::{Connection, OpenFlags};
    use std::path::Path;

    // Validate database file exists
    if !Path::new(db_path).exists() {
        return Err(format!("Database not found: {db_path}"));
    }

    // Reject write statements (defense in depth — also opened read-only)
    let trimmed = query.trim_start().to_uppercase();
    for forbidden in &[
        "INSERT", "UPDATE", "DELETE", "DROP", "ALTER", "CREATE", "REPLACE",
    ] {
        if trimmed.starts_with(forbidden) {
            return Err(format!("Write statements are not allowed: {forbidden}..."));
        }
    }

    // Open in read-only mode with busy timeout
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("Failed to open database: {e}"))?;

    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| format!("Failed to set busy timeout: {e}"))?;

    // Prepare and execute
    let mut stmt = conn
        .prepare(query)
        .map_err(|e| format!("SQL prepare error: {e}"))?;

    // Bind parameters
    let sql_params: Vec<SqlValue> = params
        .iter()
        .map(|v| match v {
            serde_json::Value::Null => SqlValue::Null,
            serde_json::Value::Bool(b) => SqlValue::Integer(if *b { 1 } else { 0 }),
            serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    SqlValue::Integer(i)
                } else if let Some(f) = n.as_f64() {
                    SqlValue::Real(f)
                } else {
                    SqlValue::Null
                }
            }
            serde_json::Value::String(s) => SqlValue::Text(s.clone()),
            _ => SqlValue::Text(v.to_string()),
        })
        .collect();

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = sql_params
        .iter()
        .map(|v| v as &dyn rusqlite::types::ToSql)
        .collect();

    let column_names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();

    let rows = stmt
        .query_map(param_refs.as_slice(), |row| {
            let mut map = serde_json::Map::new();
            for (i, name) in column_names.iter().enumerate() {
                let val: SqlValue = row.get(i)?;
                let json_val = match val {
                    SqlValue::Null => serde_json::Value::Null,
                    SqlValue::Integer(n) => serde_json::Value::Number(n.into()),
                    SqlValue::Real(f) => serde_json::Value::Number(
                        serde_json::Number::from_f64(f).unwrap_or_else(|| 0.into()),
                    ),
                    SqlValue::Text(s) => serde_json::Value::String(s),
                    SqlValue::Blob(b) => {
                        serde_json::Value::String(format!("<blob {} bytes>", b.len()))
                    }
                };
                map.insert(name.clone(), json_val);
            }
            Ok(map)
        })
        .map_err(|e| format!("SQL query error: {e}"))?;

    // Collect up to 1000 rows
    let mut result = Vec::new();
    for row in rows {
        let row = row.map_err(|e| format!("Row read error: {e}"))?;
        result.push(row);
        if result.len() >= 1000 {
            break;
        }
    }

    Ok(result)
}

// ─── SSH Session Multiplexing ──────────────────────────────────────

/// Report the current working directory of a remote SSH session.
/// Called by the frontend when it receives an OSC 7 escape sequence
/// from a terminal. The hostname parameter (extracted from the OSC 7
/// URI) is used to distinguish local vs remote CWD updates — only
/// remote hostnames are stored.
#[tauri::command]
pub fn set_ssh_remote_cwd(
    ssh_manager: State<'_, Arc<SshManager>>,
    session_id: u32,
    cwd: String,
    hostname: String,
) {
    ssh_manager.set_remote_cwd(session_id, cwd, &hostname);
}

/// Detect an SSH session in the focused terminal's process tree.
/// Returns connection metadata (user, host, port) if an active SSH
/// process is found, or None if the terminal isn't running SSH.
#[tauri::command]
pub fn detect_ssh_session(
    pty_manager: State<'_, Arc<PtyManager>>,
    ssh_manager: State<'_, Arc<SshManager>>,
    session_id: u32,
) -> Option<crate::ssh::SshConnectionInfo> {
    ssh_manager.detect(session_id, &pty_manager)
}

/// Clone an SSH session by spawning a new PTY with an ssh command
/// that reuses the existing connection via ControlMaster multiplexing.
/// If `remote_cwd` is provided (from frontend CWD probing or OSC 7
/// tracking), the cloned session starts in that remote directory.
/// Returns the new PTY session ID.
#[tauri::command]
pub fn clone_ssh_session(
    app_handle: AppHandle,
    pty_manager: State<'_, Arc<PtyManager>>,
    ssh_manager: State<'_, Arc<SshManager>>,
    session_id: u32,
    cols: u16,
    rows: u16,
    remote_cwd: Option<String>,
) -> Result<u32, String> {
    let info = ssh_manager
        .detect(session_id, &pty_manager)
        .ok_or_else(|| "No SSH session detected in this terminal".to_string())?;

    // Use provided remote_cwd (from frontend probe), or look up the
    // last-known CWD tracked via OSC 7.
    let cwd = remote_cwd.or_else(|| ssh_manager.get_remote_cwd(session_id));

    let (program, args) = ssh_manager.build_clone_command(&info, cwd.as_deref());

    log::info!(
        "Cloning SSH session {} -> {}@{}:{} cwd={:?} via ControlMaster",
        session_id,
        info.user,
        info.host,
        info.port,
        cwd,
    );

    pty_manager.spawn(&app_handle, cols, rows, None, &program, &args, false)
}

// ─── Claude Code Hook Server ───────────────────────────────────────

/// Get the port the hook server is listening on (0 if not started).
#[tauri::command]
pub fn get_hook_server_port(hook_server: State<'_, Arc<HookServer>>) -> u16 {
    hook_server.get_port()
}

/// Spec 341: the URL Krypton opens for a loopback page `path` — the session
/// landing that hands the browser shell its capability, then forwards to `path`.
#[tauri::command]
pub fn loopback_url(
    hook_server: State<'_, Arc<HookServer>>,
    path: String,
) -> Result<String, String> {
    hook_server.loopback_url(&path)
}

/// Return the capability URL for the read-only Terminal Control monitor.
#[tauri::command]
pub fn get_termctrl_monitor_url(hook_server: State<'_, Arc<HookServer>>) -> Result<String, String> {
    hook_server.termctrl_monitor_url()
}

/// Spec 288: set the ACP wire capture mode (`off` | `meta` | `full`).
/// Runtime only; Reload Config re-applies `[acp_wire].capture`.
#[tauri::command]
pub fn acp_wire_set_mode(
    acp_wire: State<'_, Arc<crate::acp_wire::AcpWire>>,
    mode: String,
) -> Result<String, String> {
    let mode = crate::acp_wire::parse_mode(&mode)?;
    acp_wire.set_mode(mode);
    log::info!(
        "ACP wire capture set to {}",
        crate::acp_wire::mode_name(mode)
    );
    Ok(crate::acp_wire::mode_name(mode).to_string())
}

/// Spec 288: empty the ACP wire ring and correlation table.
#[tauri::command]
pub fn acp_wire_clear(acp_wire: State<'_, Arc<crate::acp_wire::AcpWire>>) {
    acp_wire.clear();
}

/// Spec 288: capability URL for the ACP wire profiler page, plus the current
/// capture mode so the caller can decide whether to enable capture first.
#[tauri::command]
pub fn get_acp_wire_url(hook_server: State<'_, Arc<HookServer>>) -> Result<AcpWireUrl, String> {
    Ok(AcpWireUrl {
        url: hook_server.acp_wire_url()?,
        mode: crate::acp_wire::mode_name(hook_server.acp_wire.mode()).to_string(),
    })
}

#[derive(serde::Serialize)]
pub struct AcpWireUrl {
    url: String,
    mode: String,
}

/// Return the capability URL for the Hurl web client, bound to `cwd`.
#[tauri::command]
pub fn get_hurl_web_url(
    hook_server: State<'_, Arc<HookServer>>,
    cwd: String,
) -> Result<String, String> {
    hook_server.hurl_web_url(&cwd)
}

/// Spec 329: the read-only e2e explorer URL for a project root.
#[tauri::command]
pub fn get_e2e_web_url(
    hook_server: State<'_, Arc<HookServer>>,
    root: String,
) -> Result<String, String> {
    hook_server.e2e_web_url(&root)
}

/// Update the active agent model preset for the running session.
/// In-memory only — the user's `krypton.toml` is never rewritten. To make
/// the change permanent, edit `[agent] active` in the config file.
#[tauri::command]
pub fn set_agent_active(
    name: String,
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
) -> Result<(), String> {
    let mut cfg = lock_write(&config, "Config")?;
    if !cfg.agent.models.iter().any(|m| m.name == name) {
        return Err(format!("Unknown model preset \"{name}\""));
    }
    cfg.agent.active = name;
    Ok(())
}

/// Copy the Claude Code hook configuration snippet to the system clipboard
/// and return it. Users paste this into their ~/.claude/settings.json.
#[tauri::command]
pub fn get_hook_server_config_snippet(
    hook_server: State<'_, Arc<HookServer>>,
) -> Result<String, String> {
    let port = hook_server.get_port();
    if port == 0 {
        return Err(hook_server.unavailable_reason());
    }

    let snippet = serde_json::json!({
        "hooks": {
            "PreToolUse": [{
                "matcher": ".*",
                "hooks": [{
                    "type": "http",
                    "url": format!("http://127.0.0.1:{port}/hook"),
                    "timeout": 5
                }]
            }],
            "PostToolUse": [{
                "matcher": ".*",
                "hooks": [{
                    "type": "http",
                    "url": format!("http://127.0.0.1:{port}/hook"),
                    "timeout": 5
                }]
            }],
            "Notification": [{
                "matcher": ".*",
                "hooks": [{
                    "type": "http",
                    "url": format!("http://127.0.0.1:{port}/hook"),
                    "timeout": 5
                }]
            }],
            "SessionStart": [{
                "matcher": ".*",
                "hooks": [{
                    "type": "http",
                    "url": format!("http://127.0.0.1:{port}/hook"),
                    "timeout": 5
                }]
            }],
            "Stop": [{
                "matcher": ".*",
                "hooks": [{
                    "type": "http",
                    "url": format!("http://127.0.0.1:{port}/hook"),
                    "timeout": 5
                }]
            }]
        }
    });

    let text =
        serde_json::to_string_pretty(&snippet).map_err(|e| format!("Failed to serialize: {e}"))?;

    // Copy to system clipboard via pbcopy (macOS)
    if let Ok(mut child) = std::process::Command::new("pbcopy")
        .stdin(std::process::Stdio::piped())
        .spawn()
    {
        if let Some(mut stdin) = child.stdin.take() {
            use std::io::Write;
            let _ = stdin.write_all(text.as_bytes());
        }
        let _ = child.wait();
        log::info!("Claude hook config copied to clipboard (port {port})");
    } else {
        log::warn!("pbcopy not available, returning snippet without clipboard copy");
    }

    Ok(text)
}

// ─── File Manager ─────────────────────────────────────────────────

/// A single entry from a directory listing.
#[derive(serde::Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub modified: u64,
    pub permissions: String,
    pub symlink_target: Option<String>,
}

/// List the contents of a directory, returning structured file entries.
/// Directories are sorted first, then files, both alphabetically.
#[tauri::command]
pub fn list_directory(path: String, show_hidden: bool) -> Result<Vec<FileEntry>, String> {
    use ignore::gitignore::Gitignore;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use std::time::UNIX_EPOCH;

    let dir = Path::new(&path);
    if !dir.is_dir() {
        return Err(format!("Not a directory: {path}"));
    }

    // Build a gitignore matcher by walking up to the repo root
    let gitignore = {
        let mut gi = None;
        let mut ancestor = Some(dir);
        while let Some(d) = ancestor {
            let gi_path = d.join(".gitignore");
            if gi_path.is_file() {
                let (built, _) = Gitignore::new(&gi_path);
                gi = Some(built);
                break;
            }
            if d.join(".git").exists() {
                break;
            }
            ancestor = d.parent();
        }
        gi
    };

    let mut entries = Vec::new();
    let read_dir = fs::read_dir(dir).map_err(|e| format!("list_directory: {e}"))?;

    for entry in read_dir {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };

        let name = entry.file_name().to_string_lossy().to_string();

        // Skip hidden files unless show_hidden is true
        if !show_hidden && name.starts_with('.') {
            continue;
        }

        // Skip gitignored entries
        let entry_path = entry.path();
        let is_dir_hint = entry_path.is_dir();
        if let Some(ref gi) = gitignore {
            if gi.matched(&entry_path, is_dir_hint).is_ignore() {
                continue;
            }
        }

        let path_str = entry_path.to_string_lossy().to_string();

        // Use symlink_metadata to detect symlinks without following them
        let lmeta = match fs::symlink_metadata(&entry_path) {
            Ok(m) => m,
            Err(_) => continue,
        };

        let is_symlink = lmeta.file_type().is_symlink();

        // Follow symlink for size/is_dir, fall back to symlink metadata if broken
        let meta = if is_symlink {
            fs::metadata(&entry_path).unwrap_or_else(|_| lmeta.clone())
        } else {
            lmeta.clone()
        };

        let is_dir = meta.is_dir();
        let size = meta.len();
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let mode = lmeta.permissions().mode();
        let permissions = format_unix_permissions(mode);

        let symlink_target = if is_symlink {
            fs::read_link(&entry_path)
                .ok()
                .map(|t| t.to_string_lossy().to_string())
        } else {
            None
        };

        entries.push(FileEntry {
            name,
            path: path_str,
            is_dir,
            is_symlink,
            size,
            modified,
            permissions,
            symlink_target,
        });
    }

    // Sort: directories first, then alphabetically (case-insensitive)
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(entries)
}

/// Format a Unix mode_t as a rwx permission string.
fn format_unix_permissions(mode: u32) -> String {
    let mut s = String::with_capacity(9);
    let flags = [
        (0o400, 'r'),
        (0o200, 'w'),
        (0o100, 'x'),
        (0o040, 'r'),
        (0o020, 'w'),
        (0o010, 'x'),
        (0o004, 'r'),
        (0o002, 'w'),
        (0o001, 'x'),
    ];
    for (bit, ch) in flags {
        s.push(if mode & bit != 0 { ch } else { '-' });
    }
    s
}

/// Find the Java server process by matching the terminal's CWD.
/// Finds all java processes system-wide whose CWD equals the terminal's,
/// then returns the one with a TCP listening port.
#[tauri::command]
pub fn find_java_server_by_cwd(
    pty_manager: State<'_, Arc<PtyManager>>,
    session_id: u32,
) -> Option<crate::pty::JavaServerInfo> {
    let cwd = pty_manager.get_cwd(session_id).ok()??;
    crate::pty::find_java_server_by_cwd(&cwd)
}

/// Recursively list all files under `root`, respecting .gitignore rules.
/// Returns relative paths (relative to `root`). Capped at 50,000 entries.
#[tauri::command]
pub fn search_files(root: String, show_hidden: bool) -> Result<Vec<String>, String> {
    use ignore::WalkBuilder;
    use std::path::Path;

    let root_path = Path::new(&root);
    if !root_path.is_dir() {
        return Err(format!("Not a directory: {root}"));
    }

    const MAX_FILES: usize = 50_000;
    let mut files = Vec::new();

    let walker = WalkBuilder::new(root_path)
        .hidden(!show_hidden)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .build();

    for entry in walker {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };

        // Skip directories — we only want files
        let Some(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            continue;
        }

        let path = entry.path();
        if let Ok(rel) = path.strip_prefix(root_path) {
            files.push(rel.to_string_lossy().to_string());
        }

        if files.len() >= MAX_FILES {
            break;
        }
    }

    files.sort_unstable();
    Ok(files)
}

/// Bulk-read multiple files. Returns one entry per input path in the same order.
/// Empty string on read failure or join error. Invalid UTF-8 is decoded with
/// `String::from_utf8_lossy` to preserve replacement-char semantics from the
/// existing `cat`-based readVaultFile path.
#[tauri::command]
pub async fn read_vault_files(paths: Vec<String>) -> Vec<String> {
    use tokio::task;

    let handles: Vec<_> = paths
        .into_iter()
        .map(|p| {
            task::spawn_blocking(move || match std::fs::read(&p) {
                Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                Err(_) => String::new(),
            })
        })
        .collect();

    let mut out = Vec::with_capacity(handles.len());
    for h in handles {
        out.push(h.await.unwrap_or_default());
    }
    out
}

/// Return modification time (seconds since Unix epoch) for each absolute path.
/// Missing/unreadable entries return 0.
#[tauri::command]
pub fn stat_files(paths: Vec<String>) -> Vec<u64> {
    use std::fs;
    use std::time::UNIX_EPOCH;

    paths
        .into_iter()
        .map(|p| {
            fs::metadata(&p)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0)
        })
        .collect()
}

// ─── Xenon publisher (spec 212) ────────────────────────────────────

/// Push harness-generated resources to the configured Xenon server.
///
/// `kind` narrows to one resource family; omitting it covers the kinds listed
/// in `[xenon].auto_push` (all kinds when that is empty). `slug` narrows to a
/// single resource. `force` overrides the secret pre-scan — only ever set from
/// an explicit `#push --force`, never automatically.
#[tauri::command]
pub async fn xenon_push(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    kind: Option<String>,
    slug: Option<String>,
    force: Option<bool>,
    attention: Option<Vec<serde_json::Value>>,
    mut handoffs: Option<Vec<serde_json::Value>>,
) -> Result<crate::xenon::PushReport, String> {
    // Automatic review/attention pushes and manual pushes share one queue file
    // per project. Keep publication and its queue update in one ordered turn.
    let _push_guard = XENON_PUSH_LOCK
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await;
    let xenon_config = {
        let cfg = lock_read(&config, "Config")?;
        cfg.xenon.clone()
    };

    let cwd_path = std::path::PathBuf::from(&cwd);
    let publisher = crate::xenon::Publisher::new(&xenon_config, &cwd_path, force.unwrap_or(false))?;

    let kinds: Vec<String> = match &kind {
        Some(one) => {
            if !crate::xenon::KINDS.contains(&one.as_str()) {
                return Err(format!(
                    "unknown kind {one}; expected one of {}",
                    crate::xenon::KINDS.join(", ")
                ));
            }
            vec![one.clone()]
        }
        None if !xenon_config.auto_push.is_empty() => xenon_config.auto_push.clone(),
        None => crate::xenon::KINDS.iter().map(|k| k.to_string()).collect(),
    };

    // spec 224: rendered daily notes may live outside the project (an Obsidian
    // vault), so the directory is resolved from config here rather than guessed
    // by the collector.
    let daily_dir = {
        let cfg = lock_read(&config, "Config")?;
        crate::journal::notes_dir(&cwd_path, &cfg.daily_note.output_dir)
    };

    let mut resources = Vec::new();
    for kind in &kinds {
        if kind == "attention" {
            // Attention flags never touch disk — the frontend hands them over.
            resources.extend(crate::xenon::attention_resources(
                &cwd_path,
                attention.clone().unwrap_or_default(),
            )?);
            continue;
        }
        if kind == "handoff" {
            // Handoffs live in the harness's project store — the frontend hands
            // them over; `slug` narrows to exactly one handoff id.
            let mut found =
                crate::xenon::handoff_resources(&cwd_path, handoffs.take().unwrap_or_default())?;
            if let Some(want) = slug.as_deref() {
                found.retain(|resource| resource.manifest.slug == want);
            }
            resources.extend(found);
            continue;
        }
        resources.extend(crate::xenon::collect(
            &cwd_path,
            kind,
            slug.as_deref(),
            &daily_dir,
        )?);
    }

    let mut report = crate::xenon::PushReport {
        base_url: publisher.base_url().to_string(),
        project: publisher.project().to_string(),
        ..Default::default()
    };
    for resource in resources {
        let item = publisher.push_resource(resource).await;
        match &item.outcome {
            crate::xenon::PushOutcome::Pushed { .. } => report.pushed += 1,
            crate::xenon::PushOutcome::Unchanged { .. } => report.unchanged += 1,
            crate::xenon::PushOutcome::Blocked { .. } => report.blocked += 1,
            crate::xenon::PushOutcome::Failed { retryable, .. } => {
                report.failed += 1;
                if *retryable {
                    report.queued += 1;
                }
            }
        }
        report.items.push(item);
    }

    let queue = crate::xenon::merge_queue(crate::xenon::read_queue(&cwd_path), &report.items);
    crate::xenon::write_queue(&cwd_path, &queue).map_err(|e| {
        format!("Xenon push may have completed, but retry status was not saved: {e}")
    })?;
    Ok(report)
}

#[tauri::command]
pub fn xenon_status(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
) -> Result<crate::xenon::XenonStatus, String> {
    let xenon_config = {
        let cfg = lock_read(&config, "Config")?;
        cfg.xenon.clone()
    };
    let cwd_path = std::path::PathBuf::from(&cwd);
    let base_url = crate::xenon::normalize_base_url(&xenon_config.base_url);

    let token = if base_url.is_empty() {
        "unconfigured"
    } else {
        match crate::xenon::load_token(&base_url) {
            Ok(Some(_)) => "configured",
            Ok(None) => "missing",
            Err(_) => "unavailable",
        }
    };

    Ok(crate::xenon::XenonStatus {
        enabled: xenon_config.enabled,
        configured: xenon_config.enabled && !base_url.is_empty() && token == "configured",
        project: crate::xenon::derive_project(&cwd_path, &xenon_config.project),
        base_url,
        token,
        queued: crate::xenon::read_queue(&cwd_path).len(),
        auto_push: xenon_config.auto_push,
    })
}

/// spec 213: probe the Xenon link for the workspace footer's backend-link
/// segment. Distinct from `xenon_status`, which reports *configuration* and
/// never touches the network — a server that is down and a healthy one are
/// indistinguishable through that command.
///
/// Returns `state: "off"` rather than `Err` when Xenon is disabled or
/// unconfigured; `Err` is reserved for a poisoned config lock.
#[tauri::command]
pub async fn xenon_probe(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
) -> Result<crate::xenon::LinkReport, String> {
    let xenon_config = {
        let cfg = lock_read(&config, "Config")?;
        cfg.xenon.clone()
    };
    Ok(crate::xenon::probe(&xenon_config, std::path::Path::new(&cwd)).await)
}

/// Spec 293: recent handoffs published for this project, for `#resume`. Never
/// `Err` except on a poisoned config lock — an unreachable or disabled Xenon is
/// `available: false` (with a reason unless Xenon is simply off).
#[tauri::command]
pub async fn xenon_handoff_list(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    limit: Option<usize>,
) -> Result<crate::xenon::XenonHandoffList, String> {
    let xenon_config = {
        let cfg = lock_read(&config, "Config")?;
        cfg.xenon.clone()
    };
    Ok(crate::xenon::list_remote_handoffs(
        &xenon_config,
        std::path::Path::new(&cwd),
        limit.unwrap_or(10),
    )
    .await)
}

/// Spec 293: one published handoff by full id or unique prefix, with its body.
#[tauri::command]
pub async fn xenon_handoff_fetch(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    reference: String,
) -> Result<crate::xenon::RemoteHandoff, String> {
    let xenon_config = {
        let cfg = lock_read(&config, "Config")?;
        cfg.xenon.clone()
    };
    crate::xenon::fetch_remote_handoff(&xenon_config, std::path::Path::new(&cwd), &reference).await
}

// ─── LLM usage log (spec 214) ──────────────────────────────────────

/// Record one completed prompt turn.
///
/// Appends to the local log first and only then wakes the sender, so a crash
/// between the two costs nothing: the row is on disk and the cursor has not
/// moved. Called without `await` from `finishTurn`, so it must stay cheap —
/// one `create_dir_all`, one append, one notify.
#[tauri::command]
pub fn usage_record(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    outbox: State<'_, Arc<crate::usage_log::UsageOutbox>>,
    cwd: String,
    record: crate::usage_log::TurnRecord,
) -> Result<(), String> {
    let enabled = {
        let cfg = lock_read(&config, "Config")?;
        cfg.usage_log.enabled
    };
    if !enabled {
        return Ok(());
    }
    crate::usage_log::record(&outbox, std::path::Path::new(&cwd), record)
}

/// Roll up one day of recorded turns for `#usage`. Reads the local log only, so
/// it answers with the server unreachable — which is exactly when someone asks.
#[tauri::command]
pub fn usage_today(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    date: Option<String>,
) -> Result<crate::usage_log::UsageRollup, String> {
    let enabled = {
        let cfg = lock_read(&config, "Config")?;
        cfg.usage_log.enabled
    };
    let cwd_path = std::path::PathBuf::from(&cwd);
    let date = date.unwrap_or_else(|| {
        crate::usage_log::day_stamp(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0),
        )
    });
    Ok(crate::usage_log::rollup(&cwd_path, &date, enabled))
}

/// Drain the outbox now instead of waiting out the sender's backoff — for use
/// straight after fixing a token or a base URL.
#[tauri::command]
pub fn usage_flush(
    outbox: State<'_, Arc<crate::usage_log::UsageOutbox>>,
    cwd: String,
) -> Result<usize, String> {
    let cwd_path = std::path::PathBuf::from(&cwd);
    let pending = crate::usage_log::unsent_count(&cwd_path);
    outbox.note_project(&cwd_path);
    outbox.wake();
    Ok(pending)
}

// ─── Developer daily note (spec 223) ───────────────────────────────

/// Append one journal event.
///
/// Called without `await` from harness capture points, so it must stay cheap:
/// one `create_dir_all`, one append. It returns `Ok(())` when capture is
/// disabled rather than an error — a config switch is not a failure, and the
/// caller has no useful way to react to one.
#[tauri::command]
pub fn journal_append(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    event: crate::journal::JournalEvent,
    tz_offset_minutes: i32,
) -> Result<(), String> {
    let (enabled, retain_days) = {
        let cfg = lock_read(&config, "Config")?;
        (cfg.daily_note.enabled, cfg.daily_note.retain_days)
    };
    if !enabled {
        return Ok(());
    }
    let path = std::path::Path::new(&cwd);
    crate::journal::prune_once(path, retain_days, tz_offset_minutes);
    crate::journal::append(path, &event, tz_offset_minutes)
}

/// Join every source for one local day into a digest the frontend renders.
///
/// Read-only, so it answers with the network down and the harness idle. `date`
/// defaults to today in the caller's zone — the frontend owns the offset
/// because only it knows which zone the human is actually in.
#[tauri::command]
pub fn daily_note_build(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    date: Option<String>,
    tz_offset_minutes: i32,
) -> Result<crate::journal::DayDigest, String> {
    let extra = {
        let cfg = lock_read(&config, "Config")?;
        cfg.daily_note.extra_projects.clone()
    };
    let date = date.unwrap_or_else(|| crate::journal::today_local(tz_offset_minutes));
    crate::journal::build_digest(std::path::Path::new(&cwd), &date, tz_offset_minutes, &extra)
}

/// spec 225: where a lane should write its brief of `date`.
///
/// Resolved here rather than in the frontend because `[daily_note].output_dir`
/// may be an absolute vault path outside the project. Errors when the file
/// there was written by hand — the caller then briefs reply-only rather than
/// handing a lane a path it would overwrite.
#[tauri::command]
pub fn daily_write_path(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    date: String,
) -> Result<String, String> {
    let output_dir = {
        let cfg = lock_read(&config, "Config")?;
        cfg.daily_note.output_dir.clone()
    };
    crate::journal::daily_write_path(std::path::Path::new(&cwd), &output_dir, &date)
}

/// spec 225: the day's file as it exists, for opening in the Markdown Viewer.
///
/// Errors when the day was never written — reading and commissioning are
/// separate acts, and only a harness lane can do the second.
#[tauri::command]
pub fn daily_read_path(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    cwd: String,
    date: String,
) -> Result<String, String> {
    let output_dir = {
        let cfg = lock_read(&config, "Config")?;
        cfg.daily_note.output_dir.clone()
    };
    crate::journal::daily_read_path(std::path::Path::new(&cwd), &output_dir, &date)
}

/// Store (or, with an empty string, clear) the Xenon bearer token in the OS
/// credential vault. The token is never written to the TOML config.
#[tauri::command]
pub fn xenon_set_token(
    config: State<'_, Arc<RwLock<KryptonConfig>>>,
    token: String,
) -> Result<(), String> {
    let base_url = {
        let cfg = lock_read(&config, "Config")?;
        crate::xenon::normalize_base_url(&cfg.xenon.base_url)
    };
    if base_url.is_empty() {
        return Err("set [xenon].base_url before storing a token".to_string());
    }
    crate::xenon::store_token(&base_url, &token)
}

#[cfg(test)]
mod tests {
    use super::read_image_bytes;

    fn temp_file(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("krypton-read-image-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join(name);
        std::fs::write(&path, bytes).expect("write temp file");
        path
    }

    #[test]
    fn read_image_bytes_returns_only_magic_sniffed_images() {
        let png = temp_file("ok.png", b"\x89PNG\r\n\x1a\nrest");
        assert_eq!(
            read_image_bytes(png.to_str().unwrap()).unwrap(),
            b"\x89PNG\r\n\x1a\nrest"
        );
        // The extension is never trusted: a text file named .png is refused.
        let fake = temp_file("fake.png", b"#!/bin/sh\necho secret\n");
        assert_eq!(
            read_image_bytes(fake.to_str().unwrap()).unwrap_err(),
            "not an image"
        );
    }

    #[test]
    fn read_image_bytes_rejects_relative_missing_and_directories() {
        assert_eq!(read_image_bytes("shot.png").unwrap_err(), "not absolute");
        assert_eq!(
            read_image_bytes("/definitely/not/here.png").unwrap_err(),
            "not found"
        );
        let dir = temp_file("probe.png", b"GIF89a")
            .parent()
            .unwrap()
            .to_path_buf();
        assert_eq!(
            read_image_bytes(dir.to_str().unwrap()).unwrap_err(),
            "not found"
        );
    }
}
