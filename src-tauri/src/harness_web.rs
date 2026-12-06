//! Krypton — Harness Web launcher (spec 410).
//!
//! `Leader W` / palette **Open Harness Web** starts the `krypton-web` proxy the
//! first time and reuses it afterwards. The proxy is a separate process on its
//! own loopback origin: it reads the control descriptor itself and forwards an
//! allowlist of control operations, so Krypton hands it nothing but a port and
//! where to find the page's assets. Krypton keeps the child's stdin open; the
//! proxy exits when that pipe closes, so it never outlives Krypton.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};

use crate::config::KryptonConfig;

/// How long a freshly spawned proxy may take to bind and report.
const READY_TIMEOUT: Duration = Duration::from_secs(5);
const BINARY_NAME: &str = "krypton-web";
/// The Vite dev server that serves `src/web/main.tsx` in debug builds.
const VITE_DEV_ORIGIN: &str = "http://localhost:1420";

/// The one line `krypton-web` prints on stdout once it is listening.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessWebReady {
    /// `http://127.0.0.1:<port>`, no trailing slash.
    pub url: String,
    /// Hex session token the page trades for `/api/*` access.
    pub session: String,
}

impl HarnessWebReady {
    /// Accept only what Krypton is willing to open in the OS browser.
    pub fn parse(line: &str) -> Result<Self, String> {
        let ready: Self = serde_json::from_str(line.trim())
            .map_err(|e| format!("krypton-web sent an unreadable ready line: {e}"))?;
        let port = ready
            .url
            .strip_prefix("http://127.0.0.1:")
            .and_then(|port| port.parse::<u16>().ok());
        if !matches!(port, Some(port) if port != 0) {
            return Err(format!(
                "krypton-web reported an unexpected URL: {}",
                ready.url
            ));
        }
        if ready.session.len() < 32 || !ready.session.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("krypton-web reported a malformed session token".to_string());
        }
        Ok(ready)
    }
}

struct Running {
    /// Owns the stdin pipe (closing it stops the proxy) and kills on drop.
    child: Child,
    ready: HarnessWebReady,
}

/// The single live proxy, if any.
#[derive(Default)]
pub struct HarnessWebProcess {
    inner: tokio::sync::Mutex<Option<Running>>,
}

impl HarnessWebProcess {
    /// The running proxy's address, spawning one when none is alive.
    pub async fn ensure(&self, app: &AppHandle) -> Result<HarnessWebReady, String> {
        let mut guard = self.inner.lock().await;
        if let Some(running) = guard.as_mut() {
            match running.child.try_wait() {
                Ok(None) => return Ok(running.ready.clone()),
                Ok(Some(status)) => log::warn!("krypton-web exited ({status}); starting a new one"),
                Err(error) => log::warn!("krypton-web state unknown ({error}); starting a new one"),
            }
            *guard = None;
        }
        let running = spawn(app).await?;
        let ready = running.ready.clone();
        *guard = Some(running);
        Ok(ready)
    }

    /// Stop the proxy on app exit. Best-effort: a proxy that is mid-spawn still
    /// exits on its own when Krypton's end of the stdin pipe closes.
    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.try_lock() {
            if let Some(mut running) = guard.take() {
                if let Err(error) = running.child.start_kill() {
                    log::debug!("krypton-web kill on exit: {error}");
                }
            }
        }
    }
}

/// Open Harness Web in the OS browser; returns the page URL (without the token).
#[tauri::command]
pub async fn harness_web_open(
    app: AppHandle,
    process: State<'_, Arc<HarnessWebProcess>>,
) -> Result<String, String> {
    let ready = process.ensure(&app).await?;
    let session_url = format!("{}/session/{}", ready.url, ready.session);
    open::that(&session_url).map_err(|e| format!("could not open the browser: {e}"))?;
    Ok(ready.url)
}

async fn spawn(app: &AppHandle) -> Result<Running, String> {
    let (controller_enabled, port) = {
        let config = app.state::<Arc<RwLock<KryptonConfig>>>();
        let config = config
            .read()
            .map_err(|_| "configuration is unavailable".to_string())?;
        (config.acp_controller.enabled, config.harness_web.port)
    };
    if !controller_enabled {
        return Err("Harness Web needs [acp_controller] enabled = true".to_string());
    }
    let binary = resolve_binary(app).ok_or_else(|| {
        format!("{BINARY_NAME} not found — rebuild Krypton (`make install`, or `make dev` for development)")
    })?;

    let mut command = Command::new(&binary);
    command.arg("--port").arg(port.to_string());
    if cfg!(debug_assertions) {
        command.arg("--dev-origin").arg(VITE_DEV_ORIGIN);
    } else {
        let assets = extract_assets(app)?;
        command.arg("--assets").arg(assets);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .map_err(|e| format!("could not start {}: {e}", binary.display()))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("{BINARY_NAME} has no stdout pipe"))?;
    let mut line = String::new();
    let read =
        tokio::time::timeout(READY_TIMEOUT, BufReader::new(stdout).read_line(&mut line)).await;
    match read {
        Ok(Ok(n)) if n > 0 => {}
        Ok(Ok(_)) => {
            return Err(format!(
                "{BINARY_NAME} exited before it was ready (is the Krypton control API running?)"
            ))
        }
        Ok(Err(error)) => return Err(format!("reading {BINARY_NAME} output: {error}")),
        Err(_) => {
            return Err(format!(
                "{BINARY_NAME} did not start within {READY_TIMEOUT:?}"
            ))
        }
    }
    let ready = HarnessWebReady::parse(&line)?;
    log::info!("Harness Web proxy listening on {}", ready.url);
    Ok(Running { child, ready })
}

/// The bundled proxy (staged beside `kryptonctl` by `stage-remote-runtime.sh`),
/// else a Cargo build output for development.
fn resolve_binary(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(resources) = crate::util::resource_dir::resource_dir(app) {
        if let Some(path) = bundled_binary(&resources.join("remote-binaries")) {
            return Some(path);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(path) = exe.parent().map(|dir| dir.join(BINARY_NAME)) {
            if path.is_file() {
                return Some(path);
            }
        }
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    ["debug", "release"]
        .iter()
        .map(|profile| manifest.join("target").join(profile).join(BINARY_NAME))
        .find(|path| path.is_file())
}

/// `<remote-binaries>/<host target>/krypton-web`. Only the host target's
/// directory carries one, so the first file found is the right binary.
fn bundled_binary(remote_binaries: &Path) -> Option<PathBuf> {
    let targets = std::fs::read_dir(remote_binaries).ok()?;
    targets
        .flatten()
        .filter(|target| {
            target
                .file_name()
                .to_string_lossy()
                .contains(std::env::consts::ARCH)
        })
        .map(|target| target.path().join(BINARY_NAME))
        .find(|path| path.is_file())
}

/// Copy the page (`dist/web/`, embedded in Krypton's frontend) to the app cache
/// so the proxy can serve it. Replaced on every spawn: a newer build's chunk
/// names must not mix with an older build's.
fn extract_assets(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("no app cache directory: {e}"))?
        .join("harness-web");
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("clearing {}: {e}", dir.display()))?;
    }
    let resolver = app.asset_resolver();
    let names: Vec<String> = resolver
        .iter()
        .filter_map(|(key, _)| {
            key.as_ref()
                .strip_prefix("/web/")
                .filter(|name| valid_asset_name(name))
                .map(str::to_string)
        })
        .collect();
    if !names.iter().any(|name| name == "web.js") {
        return Err("this build has no Harness Web page (dist/web/web.js is missing)".to_string());
    }
    for name in names {
        let asset = resolver
            .get(format!("web/{name}"))
            .ok_or_else(|| format!("embedded asset web/{name} is unreadable"))?;
        let path = dir.join(&name);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("creating {}: {e}", parent.display()))?;
        }
        std::fs::write(&path, asset.bytes)
            .map_err(|e| format!("writing {}: {e}", path.display()))?;
    }
    Ok(dir)
}

/// `web.js`, `web.css`, `chunks/<name>` — never a path that leaves the asset
/// directory. Shared with the proxy, which serves the same names.
pub fn valid_asset_name(name: &str) -> bool {
    fn segment(part: &str) -> bool {
        !part.is_empty()
            && part != "."
            && part != ".."
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    }
    match name.split_once('/') {
        None => segment(name),
        Some(("chunks", rest)) => segment(rest),
        Some(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ready_line_round_trips() {
        let line =
            r#"{"url":"http://127.0.0.1:8767","session":"0123456789abcdef0123456789abcdef"}"#;
        let ready = HarnessWebReady::parse(line).expect("valid ready line");
        assert_eq!(ready.url, "http://127.0.0.1:8767");
    }

    #[test]
    fn ready_line_rejects_foreign_hosts_and_bad_tokens() {
        let token = "0123456789abcdef0123456789abcdef";
        for url in [
            "http://evil.test:8767",
            "http://127.0.0.1:0",
            "http://127.0.0.1:x",
            "https://127.0.0.1:8767",
            "http://127.0.0.1:8767/path",
        ] {
            let line = format!(r#"{{"url":"{url}","session":"{token}"}}"#);
            assert!(HarnessWebReady::parse(&line).is_err(), "{url} accepted");
        }
        let short = r#"{"url":"http://127.0.0.1:8767","session":"abc"}"#;
        assert!(HarnessWebReady::parse(short).is_err());
        let not_hex =
            r#"{"url":"http://127.0.0.1:8767","session":"zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"}"#;
        assert!(HarnessWebReady::parse(not_hex).is_err());
        assert!(HarnessWebReady::parse("not json").is_err());
    }

    #[test]
    fn asset_names_stay_inside_the_directory() {
        for ok in ["web.js", "web.css", "chunks/react-abc123.js"] {
            assert!(valid_asset_name(ok), "{ok} refused");
        }
        for bad in [
            "",
            "..",
            "chunks/..",
            "../web.js",
            "a/b.js",
            "chunks/a/b.js",
            "web js",
            "/web.js",
        ] {
            assert!(!valid_asset_name(bad), "{bad} accepted");
        }
    }
}
