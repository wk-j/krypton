//! krypton-web — the Harness Web proxy (spec 410, ADR 0032).
//!
//! Serves the Harness Web page on its own loopback origin and forwards an
//! allowlist of control operations, plus the control event stream, to a running
//! Krypton. It reads the control bearer token from the `0600` runtime
//! descriptor like `kryptonctl` and never hands it to the browser: the page
//! authenticates with this process's own session token instead.
//!
//! Usage: `krypton-web --port <u16> (--assets <dir> | --dev-origin <url>)`.
//! Prints one `HarnessWebReady` JSON line on stdout once listening, logs to
//! stderr only, and exits when stdin reaches EOF (Krypton keeps that pipe open).

use std::io::Read;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use app_lib::control::{ControlReply, ControlRequest, RuntimeDescriptor};
use app_lib::harness_web::{valid_asset_name, HarnessWebReady};
use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, Path, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::Value;
use tokio::net::TcpListener;

/// The only control operations the page may run: spec 410's read/send/cancel,
/// plus spec 411's tool detail, permission answers and lane controls (ADR-0033
/// weighs what a leaked session can do with them), and spec 413's question
/// answers (ADR-0035). Memory, lane spawn/new,
/// Harness creation and attention stay in Krypton.
const WEB_OPERATIONS: &[&str] = &[
    "harness.list",
    "harness.diff_stat",
    "lane.list",
    "lane.transcript",
    "lane.send",
    "lane.cancel",
    "lane.tool_detail",
    "permission.list",
    "permission.resolve",
    "lane.models",
    "lane.model",
    "lane.permission_mode",
    "lane.restart",
    "lane.close",
    // spec 412 (ADR-0034): read-only items for the desktop rows, and the theme.
    "lane.items",
    "lane.image",
    "app.theme",
    // spec 413 (ADR-0035): answer the head ask-user question / elicitation.
    "question.answer",
    // spec 419 (ADR-0039): working-ticket dock, picker, issue actions & `#ticket` commands.
    "ticket.active",
    "ticket.list",
    "ticket.select",
    "ticket.action",
    "ticket.command",
];
/// A little over the control server's own 30 s round-trip timeout.
const OPERATION_TIMEOUT: Duration = Duration::from_secs(35);
/// Spec 415: allow up to 32 MiB JSON bodies on `/api/op` (4 images + 4 files
/// capped at 24 MiB raw / ~32 MiB base64). Other routes keep Axum's 2 MiB cap.
const MAX_OPERATION_BODY_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Assets {
    /// Release: the built page, extracted by Krypton.
    Dir(PathBuf),
    /// Debug: modules come from the Vite dev server at this origin.
    Dev(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Args {
    port: u16,
    assets: Assets,
}

/// Where the proxy forwards to.
#[derive(Debug, Clone)]
struct Upstream {
    /// `http://127.0.0.1:<port>/control/v1`
    url: String,
    token: String,
}

struct Proxy {
    session: String,
    port: u16,
    upstream: Upstream,
    assets: Assets,
    client: reqwest::Client,
}

#[tokio::main]
async fn main() {
    let code = match run().await {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("krypton-web: {error}");
            1
        }
    };
    // Exit outright: open SSE connections must not hold up shutdown.
    std::process::exit(code);
}

async fn run() -> Result<(), String> {
    let args = parse_args(std::env::args().skip(1))?;
    let upstream = read_descriptor()?;
    let listener = bind(args.port).await?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("reading the bound address: {e}"))?
        .port();
    let proxy = Arc::new(Proxy {
        session: random_hex(16)?,
        port,
        upstream,
        assets: args.assets,
        client: reqwest::Client::new(),
    });
    let ready = HarnessWebReady {
        url: format!("http://127.0.0.1:{port}"),
        session: proxy.session.clone(),
    };
    let line = serde_json::to_string(&ready).map_err(|e| e.to_string())?;
    // The only stdout write this process ever makes; Krypton reads exactly one line.
    println!("{line}");
    eprintln!("krypton-web: listening on {}", ready.url);

    let app = router(proxy);
    tokio::select! {
        served = axum::serve(listener, app) => served.map_err(|e| format!("server stopped: {e}")),
        () = stdin_closed() => Ok(()),
    }
}

fn parse_args(mut args: impl Iterator<Item = String>) -> Result<Args, String> {
    let usage = "usage: krypton-web --port <u16> (--assets <dir> | --dev-origin <url>)";
    let mut port: Option<u16> = None;
    let mut assets: Option<Assets> = None;
    while let Some(flag) = args.next() {
        let value = args
            .next()
            .ok_or_else(|| format!("{flag} needs a value\n{usage}"))?;
        match flag.as_str() {
            "--port" => {
                port = Some(
                    value
                        .parse()
                        .map_err(|_| format!("invalid --port {value}\n{usage}"))?,
                )
            }
            "--assets" if assets.is_none() => assets = Some(Assets::Dir(PathBuf::from(value))),
            "--dev-origin" if assets.is_none() => {
                let origin = value.trim_end_matches('/');
                if !(origin.starts_with("http://localhost:")
                    || origin.starts_with("http://127.0.0.1:"))
                {
                    return Err(format!(
                        "--dev-origin must be a loopback http origin\n{usage}"
                    ));
                }
                assets = Some(Assets::Dev(origin.to_string()));
            }
            _ => return Err(usage.to_string()),
        }
    }
    match (port, assets) {
        (Some(port), Some(assets)) => Ok(Args { port, assets }),
        _ => Err(usage.to_string()),
    }
}

/// Same checks as `kryptonctl`: the descriptor exists, its pid is alive, and
/// its API major version is the one this binary speaks.
fn read_descriptor() -> Result<Upstream, String> {
    let path = app_lib::control::descriptor_path()?;
    let body = std::fs::read_to_string(&path).map_err(|_| {
        format!(
            "Krypton control descriptor not found at {} — is Krypton running with [acp_controller] enabled?",
            path.display()
        )
    })?;
    let descriptor: RuntimeDescriptor =
        serde_json::from_str(&body).map_err(|e| format!("invalid control descriptor: {e}"))?;
    if !app_lib::control::pid_is_live(descriptor.pid) {
        return Err(format!(
            "stale Krypton control descriptor (dead pid {})",
            descriptor.pid
        ));
    }
    let supported = app_lib::control::API_VERSION.split('.').next();
    if descriptor.api_version.split('.').next() != supported {
        return Err(format!(
            "unsupported control API version {} (krypton-web speaks {})",
            descriptor.api_version,
            app_lib::control::API_VERSION
        ));
    }
    Ok(Upstream {
        url: descriptor.url.trim_end_matches('/').to_string(),
        token: descriptor.token,
    })
}

/// Bind the configured loopback port, or an ephemeral one when it is busy.
async fn bind(port: u16) -> Result<TcpListener, String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    match TcpListener::bind(addr).await {
        Ok(listener) => Ok(listener),
        Err(error) if port != 0 => {
            eprintln!("krypton-web: port {port} unavailable ({error}); using an ephemeral port");
            TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
                .await
                .map_err(|e| format!("binding an ephemeral port: {e}"))
        }
        Err(error) => Err(format!("binding {addr}: {error}")),
    }
}

/// Resolves when stdin reaches EOF or fails — Krypton went away. A plain thread
/// does the blocking read, so it never holds up process exit.
async fn stdin_closed() {
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin();
        let mut buf = [0_u8; 256];
        while let Ok(n) = stdin.read(&mut buf) {
            if n == 0 {
                break;
            }
        }
        let _ = tx.send(());
    });
    let _ = rx.await;
}

fn router(proxy: Arc<Proxy>) -> Router {
    Router::new()
        .route("/", get(document))
        .route("/session/{token}", get(session_landing))
        .route("/assets/{*name}", get(asset))
        .route("/favicon.png", get(favicon))
        .route(
            "/api/op",
            post(operation).layer(DefaultBodyLimit::max(MAX_OPERATION_BODY_BYTES)),
        )
        .route("/api/events", get(events))
        .layer(middleware::from_fn_with_state(proxy.clone(), guard))
        .with_state(proxy)
}

/// Every request: `Host` must name this listener (DNS rebinding), and `/api/*`
/// additionally needs a same-origin (or absent) `Origin` plus the session
/// bearer. Every response gets the security headers.
async fn guard(State(proxy): State<Arc<Proxy>>, request: Request, next: Next) -> Response {
    let mut response = match admit(&proxy, request.uri().path(), request.headers()) {
        None => next.run(request).await,
        Some(refused) => refused,
    };
    secure(&proxy, response.headers_mut());
    response
}

/// `None` admits the request; `Some` is the refusal to send instead.
fn admit(proxy: &Proxy, path: &str, headers: &HeaderMap) -> Option<Response> {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
    let allowed = [
        format!("127.0.0.1:{}", proxy.port),
        format!("localhost:{}", proxy.port),
    ];
    if !host.is_some_and(|host| allowed.iter().any(|ok| ok == host)) {
        return Some(refusal(
            StatusCode::MISDIRECTED_REQUEST,
            "misdirected_request",
            "unexpected Host header",
        ));
    }
    if !path.starts_with("/api/") {
        return None;
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        let own = [
            format!("http://127.0.0.1:{}", proxy.port),
            format!("http://localhost:{}", proxy.port),
        ];
        if !origin
            .to_str()
            .is_ok_and(|origin| own.iter().any(|ok| ok == origin))
        {
            return Some(refusal(
                StatusCode::FORBIDDEN,
                "forbidden_origin",
                "cross-origin request refused",
            ));
        }
    }
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    if !bearer.is_some_and(|token| constant_time_eq(token, &proxy.session)) {
        return Some(refusal(
            StatusCode::UNAUTHORIZED,
            "authentication_failed",
            "invalid session",
        ));
    }
    None
}

fn refusal(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(ControlReply::error(code, message, false))).into_response()
}

fn secure(proxy: &Proxy, headers: &mut HeaderMap) {
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if let Ok(csp) = HeaderValue::from_str(&content_security_policy(&proxy.assets)) {
        headers.insert(header::CONTENT_SECURITY_POLICY, csp);
    }
}

/// The loopback app's policy (`frontend_dist_asset`), plus no framing and no
/// forms. Debug builds also allow the Vite dev server and its HMR socket.
fn content_security_policy(assets: &Assets) -> String {
    let (script, connect, style, media) = match assets {
        Assets::Dir(_) => (
            "'self'".to_string(),
            "'self'".to_string(),
            "'self' 'unsafe-inline'".to_string(),
            "'self' data:".to_string(),
        ),
        Assets::Dev(origin) => {
            let socket = origin.replacen("http://", "ws://", 1);
            (
                format!("'self' {origin}"),
                format!("'self' {origin} {socket}"),
                format!("'self' 'unsafe-inline' {origin}"),
                format!("'self' data: {origin}"),
            )
        }
    };
    format!(
        "default-src 'none'; script-src {script}; style-src {style}; img-src {media} blob:; font-src {media}; connect-src {connect}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    )
}

async fn document(State(proxy): State<Arc<Proxy>>) -> Response {
    page(&proxy)
}

async fn session_landing(State(proxy): State<Arc<Proxy>>, Path(token): Path<String>) -> Response {
    if constant_time_eq(&token, &proxy.session) {
        page(&proxy)
    } else {
        StatusCode::NOT_FOUND.into_response()
    }
}

/// The app document. It carries no secret; `main.tsx` reads the session from
/// the landing path.
fn page(proxy: &Proxy) -> Response {
    // Debug: Vite injects the CSS each module imports. Release: one sheet.
    let stylesheet = match proxy.assets {
        Assets::Dir(_) => "<link rel=\"stylesheet\" href=\"/assets/web.css\">\n",
        Assets::Dev(_) => "",
    };
    let html = format!(
        "<!doctype html>\n<html lang=\"en\" data-scheme=\"dark\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<meta name=\"color-scheme\" content=\"dark\">\n<link rel=\"icon\" type=\"image/png\" href=\"/favicon.png\">\n<title>Harness Web · Krypton</title>\n{stylesheet}<script type=\"module\" src=\"/assets/web.js\"></script>\n</head>\n<body>\n<div id=\"harness-web\"><p class=\"acp-harness__empty\">Loading Harness Web…</p></div>\n</body>\n</html>\n"
    );
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], html).into_response()
}

/// The Krypton app icon, built into the binary so the tab is recognisable in
/// both release (asset dir) and debug (Vite) modes.
const FAVICON: &[u8] = include_bytes!("../../icons/128x128.png");

async fn favicon() -> Response {
    ([(header::CONTENT_TYPE, "image/png")], FAVICON).into_response()
}

async fn asset(State(proxy): State<Arc<Proxy>>, Path(name): Path<String>) -> Response {
    if !valid_asset_name(&name) {
        return StatusCode::NOT_FOUND.into_response();
    }
    match &proxy.assets {
        Assets::Dev(origin) => {
            // Only the entry is requested in debug; its imports resolve against
            // the Vite origin the redirect lands on (as the loopback app does).
            if name != "web.js" {
                return StatusCode::NOT_FOUND.into_response();
            }
            (
                StatusCode::TEMPORARY_REDIRECT,
                [(header::LOCATION, format!("{origin}/src/web/main.tsx"))],
            )
                .into_response()
        }
        Assets::Dir(dir) => match tokio::fs::read(dir.join(&name)).await {
            Ok(bytes) => ([(header::CONTENT_TYPE, content_type(&name))], bytes).into_response(),
            Err(_) => StatusCode::NOT_FOUND.into_response(),
        },
    }
}

fn content_type(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, ext)| ext) {
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("map" | "json") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        _ => "application/octet-stream",
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebOperation {
    operation_id: String,
    operation: String,
    #[serde(default)]
    params: Value,
}

/// POST /api/op → control `/operations`, for allowlisted operations only.
async fn operation(State(proxy): State<Arc<Proxy>>, body: Bytes) -> Response {
    let request: WebOperation = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(error) => {
            return refusal(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                &format!("bad operation body: {error}"),
            )
        }
    };
    if !WEB_OPERATIONS.contains(&request.operation.as_str()) {
        return refusal(
            StatusCode::FORBIDDEN,
            "forbidden_operation",
            &format!("{} is not available in Harness Web", request.operation),
        );
    }
    let forwarded = ControlRequest {
        operation_id: request.operation_id,
        operation: request.operation,
        params: request.params,
    };
    let reply = proxy
        .client
        .post(format!("{}/operations", proxy.upstream.url))
        .bearer_auth(&proxy.upstream.token)
        .timeout(OPERATION_TIMEOUT)
        .json(&forwarded)
        .send()
        .await;
    let upstream = match reply {
        Ok(upstream) => upstream,
        Err(error) => return unreachable(&error),
    };
    let status =
        StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    match upstream.bytes().await {
        Ok(bytes) => (status, [(header::CONTENT_TYPE, "application/json")], bytes).into_response(),
        Err(error) => unreachable(&error),
    }
}

/// GET /api/events → control `/events`, bytes passed through unchanged. When
/// the browser goes away axum drops this body, which drops the upstream stream.
async fn events(State(proxy): State<Arc<Proxy>>) -> Response {
    let reply = proxy
        .client
        .get(format!("{}/events", proxy.upstream.url))
        .bearer_auth(&proxy.upstream.token)
        .header(header::ACCEPT, "text/event-stream")
        .send()
        .await;
    let upstream = match reply {
        Ok(upstream) => upstream,
        Err(error) => return unreachable(&error),
    };
    if !upstream.status().is_success() {
        return refusal(
            StatusCode::BAD_GATEWAY,
            "upstream_refused",
            &format!("Krypton's event stream answered {}", upstream.status()),
        );
    }
    (
        [(header::CONTENT_TYPE, "text/event-stream")],
        Body::from_stream(upstream.bytes_stream()),
    )
        .into_response()
}

fn unreachable(error: &reqwest::Error) -> Response {
    let reply = ControlReply::error(
        "krypton_unreachable",
        format!("cannot reach Krypton's control API: {error}"),
        true,
    );
    (StatusCode::BAD_GATEWAY, Json(reply)).into_response()
}

fn constant_time_eq(candidate: &str, expected: &str) -> bool {
    if candidate.len() != expected.len() {
        return false;
    }
    candidate
        .bytes()
        .zip(expected.bytes())
        .fold(0_u8, |difference, (left, right)| {
            difference | (left ^ right)
        })
        == 0
}

fn random_hex(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0_u8; bytes];
    getrandom::getrandom(&mut buf)
        .map_err(|e| format!("no randomness for the session token: {e}"))?;
    Ok(buf.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    const SESSION: &str = "0123456789abcdef0123456789abcdef";
    const CONTROL_TOKEN: &str = "control-secret";

    #[derive(Default)]
    struct Seen {
        operations: Vec<(Option<String>, Value)>,
    }

    /// A stand-in for Krypton's control server: records operations, answers
    /// `lane.list`, and streams two SSE frames.
    async fn mock_control() -> (String, Arc<Mutex<Seen>>) {
        let seen = Arc::new(Mutex::new(Seen::default()));
        let record = seen.clone();
        let app = Router::new()
            .route(
                "/control/v1/operations",
                post(move |headers: HeaderMap, Json(body): Json<Value>| {
                    let record = record.clone();
                    async move {
                        let auth = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        record.lock().expect("lock").operations.push((auth, body));
                        Json(serde_json::json!({ "result": [{ "displayName": "Claude-1" }] }))
                    }
                })
                .layer(DefaultBodyLimit::max(MAX_OPERATION_BODY_BYTES)),
            )
            .route(
                "/control/v1/events",
                get(|headers: HeaderMap| async move {
                    let authorized = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        == Some("Bearer control-secret");
                    if !authorized {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    (
                        [(header::CONTENT_TYPE, "text/event-stream")],
                        "event: ready\ndata: {}\n\nevent: status\ndata: {\"kind\":\"status\"}\n\n",
                    )
                        .into_response()
                }),
            );
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock");
        let addr = listener.local_addr().expect("mock addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}/control/v1"), seen)
    }

    async fn start_proxy(upstream: String, assets: Assets) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind proxy");
        let port = listener.local_addr().expect("proxy addr").port();
        let proxy = Arc::new(Proxy {
            session: SESSION.to_string(),
            port,
            upstream: Upstream {
                url: upstream,
                token: CONTROL_TOKEN.to_string(),
            },
            assets,
            client: reqwest::Client::new(),
        });
        let app = router(proxy);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        port
    }

    fn op_body(operation: &str) -> String {
        serde_json::json!({ "operationId": "t-1", "operation": operation, "params": {} })
            .to_string()
    }

    #[test]
    fn parses_arguments() {
        let args = |list: &[&str]| parse_args(list.iter().map(|s| s.to_string()));
        assert_eq!(
            args(&["--port", "8767", "--assets", "/tmp/web"]),
            Ok(Args {
                port: 8767,
                assets: Assets::Dir(PathBuf::from("/tmp/web"))
            })
        );
        assert_eq!(
            args(&["--dev-origin", "http://localhost:1420/", "--port", "0"]),
            Ok(Args {
                port: 0,
                assets: Assets::Dev("http://localhost:1420".to_string())
            })
        );
        assert!(args(&["--port", "8767"]).is_err());
        assert!(args(&["--port", "x", "--assets", "/tmp"]).is_err());
        assert!(args(&["--port", "1", "--dev-origin", "https://evil.test"]).is_err());
        assert!(args(&[
            "--port",
            "1",
            "--assets",
            "/a",
            "--dev-origin",
            "http://localhost:1"
        ])
        .is_err());
        assert!(args(&["--port"]).is_err());
    }

    #[test]
    fn compares_tokens_whole() {
        assert!(constant_time_eq(SESSION, SESSION));
        assert!(!constant_time_eq("0123", SESSION));
        assert!(!constant_time_eq(&SESSION.replace('0', "1"), SESSION));
    }

    #[test]
    fn dev_policy_allows_only_the_vite_origin() {
        let csp = content_security_policy(&Assets::Dev("http://localhost:1420".to_string()));
        assert!(csp.contains("script-src 'self' http://localhost:1420;"));
        assert!(csp.contains("ws://localhost:1420"));
        let release = content_security_policy(&Assets::Dir(PathBuf::from("/x")));
        assert!(release.contains("script-src 'self';"));
        assert!(release.contains("frame-ancestors 'none'"));
        for policy in [&csp, &release] {
            assert!(policy
                .split("; ")
                .any(|rule| rule.starts_with("img-src ") && rule.ends_with(" blob:")));
            assert!(policy
                .split("; ")
                .filter(|rule| !rule.starts_with("img-src "))
                .all(|rule| !rule.contains("blob:")));
            assert!(!policy.contains("img-src *"));
        }
    }

    #[tokio::test]
    async fn refuses_a_foreign_host() {
        let (upstream, _) = mock_control().await;
        let port = start_proxy(upstream, Assets::Dev("http://localhost:1420".into())).await;
        let response = reqwest::Client::new()
            .get(format!("http://127.0.0.1:{port}/"))
            .header(header::HOST, "attacker.test")
            .send()
            .await
            .expect("request");
        assert_eq!(response.status().as_u16(), 421);
    }

    #[tokio::test]
    async fn serves_the_page_and_guards_the_landing() {
        let (upstream, _) = mock_control().await;
        let port = start_proxy(upstream, Assets::Dev("http://localhost:1420".into())).await;
        let client = reqwest::Client::new();
        let page = client
            .get(format!("http://127.0.0.1:{port}/"))
            .send()
            .await
            .expect("page");
        assert_eq!(page.status().as_u16(), 200);
        assert_eq!(
            page.headers()
                .get(header::REFERRER_POLICY)
                .and_then(|v| v.to_str().ok()),
            Some("no-referrer")
        );
        let html = page.text().await.expect("body");
        assert!(html.contains("/assets/web.js"));
        assert!(html.contains("href=\"/favicon.png\""));
        let icon = client
            .get(format!("http://127.0.0.1:{port}/favicon.png"))
            .send()
            .await
            .expect("favicon");
        assert_eq!(icon.status().as_u16(), 200);
        assert_eq!(
            icon.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("image/png")
        );
        assert!(icon
            .bytes()
            .await
            .expect("icon body")
            .starts_with(b"\x89PNG"));
        let landing = client
            .get(format!("http://localhost:{port}/session/{SESSION}"))
            .send()
            .await
            .expect("landing");
        assert_eq!(landing.status().as_u16(), 200);
        let wrong = client
            .get(format!(
                "http://127.0.0.1:{port}/session/{}",
                "f".repeat(32)
            ))
            .send()
            .await
            .expect("wrong landing");
        assert_eq!(wrong.status().as_u16(), 404);
        let redirect = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("client")
            .get(format!("http://127.0.0.1:{port}/assets/web.js"))
            .send()
            .await
            .expect("asset");
        assert_eq!(redirect.status().as_u16(), 307);
        assert_eq!(
            redirect
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok()),
            Some("http://localhost:1420/src/web/main.tsx")
        );
    }

    #[tokio::test]
    async fn serves_release_assets_by_name_only() {
        let dir = std::env::temp_dir().join(format!("krypton-web-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("chunks")).expect("mkdir");
        std::fs::write(dir.join("web.js"), "console.log(1)").expect("write");
        let (upstream, _) = mock_control().await;
        let port = start_proxy(upstream, Assets::Dir(dir.clone())).await;
        let client = reqwest::Client::new();
        let js = client
            .get(format!("http://127.0.0.1:{port}/assets/web.js"))
            .send()
            .await
            .expect("js");
        assert_eq!(js.status().as_u16(), 200);
        assert_eq!(
            js.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("text/javascript; charset=utf-8")
        );
        let escape = client
            .get(format!(
                "http://127.0.0.1:{port}/assets/chunks/..%2F..%2Fweb.js"
            ))
            .send()
            .await
            .expect("escape");
        assert_eq!(escape.status().as_u16(), 404);
        let page = client
            .get(format!("http://127.0.0.1:{port}/"))
            .send()
            .await
            .expect("page");
        assert!(page.text().await.expect("body").contains("/assets/web.css"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn api_needs_the_session_and_a_same_origin() {
        let (upstream, seen) = mock_control().await;
        let port = start_proxy(upstream, Assets::Dev("http://localhost:1420".into())).await;
        let client = reqwest::Client::new();
        let url = format!("http://127.0.0.1:{port}/api/op");
        let anonymous = client
            .post(&url)
            .body(op_body("lane.image"))
            .send()
            .await
            .expect("anon");
        assert_eq!(anonymous.status().as_u16(), 401);
        let wrong = client
            .post(&url)
            .bearer_auth("nope")
            .body(op_body("lane.image"))
            .send()
            .await
            .expect("wrong");
        assert_eq!(wrong.status().as_u16(), 401);
        let cross = client
            .post(&url)
            .bearer_auth(SESSION)
            .header(header::ORIGIN, "http://127.0.0.1:8765")
            .body(op_body("lane.image"))
            .send()
            .await
            .expect("cross");
        assert_eq!(cross.status().as_u16(), 403);
        assert!(
            seen.lock().expect("lock").operations.is_empty(),
            "a refused call reached Krypton"
        );
    }

    #[tokio::test]
    async fn forwards_allowlisted_operations_with_the_control_token() {
        let (upstream, seen) = mock_control().await;
        let port = start_proxy(upstream, Assets::Dev("http://localhost:1420".into())).await;
        let reply = reqwest::Client::new()
            .post(format!("http://127.0.0.1:{port}/api/op"))
            .bearer_auth(SESSION)
            .header(header::ORIGIN, format!("http://127.0.0.1:{port}"))
            .body(op_body("lane.list"))
            .send()
            .await
            .expect("op");
        assert_eq!(reply.status().as_u16(), 200);
        let body: Value = reply.json().await.expect("json");
        assert_eq!(body["result"][0]["displayName"], "Claude-1");
        let seen = seen.lock().expect("lock");
        let (auth, forwarded) = &seen.operations[0];
        assert_eq!(auth.as_deref(), Some("Bearer control-secret"));
        assert_eq!(forwarded["operation"], "lane.list");
        assert_eq!(forwarded["operationId"], "t-1");
    }

    #[tokio::test]
    async fn forwards_the_spec_411_412_and_413_operations() {
        let (upstream, seen) = mock_control().await;
        let port = start_proxy(upstream, Assets::Dev("http://localhost:1420".into())).await;
        let added = [
            "harness.diff_stat",
            "lane.tool_detail",
            "permission.list",
            "permission.resolve",
            "lane.models",
            "lane.model",
            "lane.permission_mode",
            "lane.restart",
            "lane.close",
            "lane.items",
            "lane.image",
            "app.theme",
            "question.answer",
            "ticket.active",
            "ticket.list",
            "ticket.select",
            "ticket.action",
            "ticket.command",
        ];
        for operation in added {
            let reply = reqwest::Client::new()
                .post(format!("http://127.0.0.1:{port}/api/op"))
                .bearer_auth(SESSION)
                .body(op_body(operation))
                .send()
                .await
                .expect("op");
            assert_eq!(reply.status().as_u16(), 200, "{operation} was refused");
        }
        let seen = seen.lock().expect("lock");
        let forwarded: Vec<&str> = seen
            .operations
            .iter()
            .filter_map(|(_, body)| body["operation"].as_str())
            .collect();
        assert_eq!(forwarded, added);
    }

    #[tokio::test]
    async fn refuses_operations_outside_the_allowlist() {
        let (upstream, seen) = mock_control().await;
        let port = start_proxy(upstream, Assets::Dev("http://localhost:1420".into())).await;
        for operation in [
            "memory.clear",
            "memory.get",
            "lane.spawn",
            "lane.new",
            "harness.create",
            "attention.resolve",
            "github.dispatch-issue",
        ] {
            let reply = reqwest::Client::new()
                .post(format!("http://127.0.0.1:{port}/api/op"))
                .bearer_auth(SESSION)
                .body(op_body(operation))
                .send()
                .await
                .expect("op");
            assert_eq!(reply.status().as_u16(), 403, "{operation} was not refused");
            let body: Value = reply.json().await.expect("json");
            assert_eq!(body["error"]["code"], "forbidden_operation");
        }
        assert!(seen.lock().expect("lock").operations.is_empty());
    }

    #[tokio::test]
    async fn passes_the_event_stream_through() {
        let (upstream, _) = mock_control().await;
        let port = start_proxy(upstream, Assets::Dev("http://localhost:1420".into())).await;
        let response = reqwest::Client::new()
            .get(format!("http://127.0.0.1:{port}/api/events"))
            .bearer_auth(SESSION)
            .send()
            .await
            .expect("events");
        assert_eq!(response.status().as_u16(), 200);
        assert_eq!(
            response
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("text/event-stream")
        );
        let text = response.text().await.expect("stream");
        assert!(text.contains("event: ready") && text.contains("event: status"));
    }

    #[tokio::test]
    async fn reports_an_unreachable_krypton() {
        // Nothing listens on the upstream port.
        let port = start_proxy(
            "http://127.0.0.1:9/control/v1".into(),
            Assets::Dev("http://localhost:1420".into()),
        )
        .await;
        let reply = reqwest::Client::new()
            .post(format!("http://127.0.0.1:{port}/api/op"))
            .bearer_auth(SESSION)
            .body(op_body("lane.list"))
            .send()
            .await
            .expect("op");
        assert_eq!(reply.status().as_u16(), 502);
        let body: Value = reply.json().await.expect("json");
        assert_eq!(body["error"]["code"], "krypton_unreachable");
    }

    #[tokio::test]
    async fn forwards_large_lane_send_bodies_above_default_2mib_limit() {
        let (upstream, seen) = mock_control().await;
        let port = start_proxy(upstream, Assets::Dev("http://localhost:1420".into())).await;
        let big = "A".repeat(3 * 1024 * 1024);
        let payload = serde_json::json!({
            "operationId": "op-big",
            "operation": "lane.send",
            "params": { "lane": "Claude-1", "text": "", "images": [{ "data": big }] }
        })
        .to_string();
        let reply = reqwest::Client::new()
            .post(format!("http://127.0.0.1:{port}/api/op"))
            .bearer_auth(SESSION)
            .header(header::CONTENT_TYPE, "application/json")
            .body(payload)
            .send()
            .await
            .expect("big op");
        assert_eq!(reply.status().as_u16(), 200);
        let recorded = seen.lock().expect("lock");
        assert_eq!(recorded.operations.len(), 1);
        assert_eq!(recorded.operations[0].1["operation"], "lane.send");
    }
}
