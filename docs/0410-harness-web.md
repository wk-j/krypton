# Harness Web — Implementation Spec

> Status: Implemented
> Date: 2026-12-06
> Milestone: M-ACP — Harness convergence
> Extended by: [spec 411](./0411-harness-web-v2.md) (markdown, permissions, tool detail, lane controls; ADR-0033), [spec 412](./0412-harness-web-desktop-transcript.md) (the transcript drawn by the desktop row components; ADR-0034), [spec 414](./0414-harness-web-console-style.md) (the whole page dressed in the desktop harness parts, no loopback-kit styling; ADR-0036), [spec 415](./0415-harness-web-attachments.md) (images and file attachments; ADR-0037), [spec 419](./0419-harness-web-tickets.md) (Ticket Dock, Ticket Picker, and built-in `#ticket` commands; ADR-0039)

## Problem

The control API (specs 154, 175) can drive a running ACP Harness and stream its
events, but there is no web page that does so. To follow a lane or prompt it
from the OS browser, the user has to switch back to the Krypton window.

## Solution

Krypton gets a **Harness Web** page: a React app on its own loopback origin,
served by a small proxy process, `krypton-web`. Krypton starts the proxy the
first time the user opens the page (`Leader W` / palette **Open Harness Web**)
and stops it when Krypton exits. The proxy is a plain public client of
`/control/v1`. It reads the control token from the `0600` runtime descriptor and
never hands it to the browser. The browser authenticates to the proxy with the
proxy's own session token. The proxy forwards only an allowlist of five
operations and passes the SSE stream through unchanged. The Harness stays the
only owner of state (ADR-0007), and the control API does not change.

v1 lists lanes across every open Harness, shows the selected lane's transcript
updating live, sends a text prompt and cancels a turn.

## Research

- **The API is already built for this.** Spec 175 names "a separate web
  application" as its consumer and resolved its reachability question as
  *proxy-only by default*: `cors_origins = []`, and the web app's server reads
  the descriptor so the token stays off the browser. The control bearer token is
  full authority with no scopes (spec 154): `permission.resolve`,
  `lane.permission_mode bypass`, `memory.clear` and the rest.
- **Targeting.** `lane.list` fans out across every Harness, and each row carries
  `harnessId`, `cwd` and `displayName` (`control-bridge.ts:106`). Lane-scoped
  operations resolve the owning Harness from the unique `lane` display name
  (`control-bridge.ts:173`), so the page needs no Harness picker.
- **Caller rules carry over.** HTTP calls get caller `control_api`, so
  `lane.send` refuses `images` and treats a leading `@Lane` as a mention, the
  same as `kryptonctl send` (spec 154). A busy lane queues the prompt
  (`{status:'queued', queueDepth}`) and a full queue returns `queue_full`
  (`acp-harness-view.ts:2446`).
- **A client contract already exists.** Live Assist (spec 208) is the in-app
  projection of the same stream. It re-snapshots at authoritative boundaries
  (`streamNeedsSnapshot`) and appends `message_chunk`/`user_message_chunk` text
  in between (`streamText`). It reconciles the two with
  `liveAssistStreamDisposition`/`liveAssistAdoptedText` and groups activity with
  `groupLiveAssistTranscript`. These helpers are pure, but they live in files
  that import `@tauri-apps/api`, so they move to a Tauri-free module that both
  clients import.
- **Origin isolation is the security boundary.** ADR-0026 accepts that any
  script on the loopback-app origin can read that origin's stored session. That
  includes lane-authored HTML artifacts and raw HTML in repo markdown. A token
  that can prompt agents must not live there. `localStorage` is scoped by origin
  *including port* (and cookies are not; RFC 6265 §8.5), so a separate port is a
  separate trust domain.
- **Local servers need more than a loopback bind.** The Jupyter MCP Server CVEs
  show a DNS-rebinding page reaching a `127.0.0.1` listener. Its first fix (a
  string compare of `Host`) was bypassed by a forged header. Host validation
  only blocks rebinding. Authentication is a separate requirement.
- **`EventSource` cannot set headers.** That is why spec 175 accepts `?token=`.
  The page reads the stream with `fetch()` plus a `ReadableStream` SSE parser,
  so the session token travels only in an `Authorization` header and never in a
  URL or log.
- **Rendering.** The harness markdown renderer (`harness-markdown.ts`) imports
  `@tauri-apps/api` and highlight.js. Rendering agent-authored HTML on an origin
  that holds a lane-driving token raises the stakes of an XSS bug. v1 renders
  transcript text as React text nodes (`white-space: pre-wrap`), which cannot
  inject markup.
- **Binary location.** `scripts/stage-remote-runtime.sh` already builds
  `kryptonctl` and stages it into `src-tauri/remote-binaries/<host>/`, which is
  bundled as a resource and runs in both `beforeDevCommand` and
  `beforeBuildCommand`. `resolve_kryptonctl_path` (`acp.rs`) finds it there.
  `krypton-web` rides along, so Krypton always launches the matching build and
  the Makefile (spec 408 attestation) is unchanged. Like `kryptonctl`, it reuses
  `app_lib::control::{ControlRequest, ControlReply, RuntimeDescriptor}`.
- **Assets.** Tauri embeds `dist/` in the Krypton binary (the loopback app
  serves `dist/app/` through `asset_resolver()`). A separate process cannot read
  that, so Krypton copies `dist/web/` to its app cache before each spawn.

### Alternatives considered

1. **A new loopback-app surface.** Rejected: it shares an origin with artifacts
   and repo markdown (ADR-0026).
2. **A listener inside the Krypton process on its own port.** Smaller: no second
   binary, and assets come from the embedded `frontendDist`. Not chosen, because
   the user picked a separate proxy process. That process can do only what the
   public control API allows, and a crash in it cannot take Krypton down.
3. **Direct browser calls with `cors_origins`.** Rejected: the full-authority
   control token would sit in the browser.
4. **`EventSource` with `?token=`.** Rejected: the token would end up in URLs
   and history.

## Prior Art

| App | Implementation | Notes |
|-----|---------------|-------|
| opencode | `opencode web` starts a local Hono server that serves the web UI and the HTTP API. The client subscribes to an SSE event stream. A password via env var is optional. | Closest match: one local server provides the UI, the API and SSE. |
| Jupyter Server | Binds localhost, mints a token at startup and prints `http://127.0.0.1:8888/?token=…`. The token is accepted from a header, URL or login form, then kept in a cookie. | Source of the one-time session-URL handoff. |
| code-server | Binds `127.0.0.1:8080` by default with password auth and rate limiting. The docs warn never to expose it without auth and TLS. | Loopback-only default. |
| Krypton Live Assist (spec 208) | Compact in-app projection: snapshots at status/stop/permission boundaries plus incremental chunks, reconciled by block key. | Same client contract; helpers reused. |
| Krypton Raycast (spec 205) | Reads `controller.json`, checks pid and API major version, POSTs with the bearer token. | The proxy reads the descriptor the same way. |

**Krypton delta**: Like Jupyter and opencode, one local server serves UI and API
and hands over a one-time session URL. Unlike Jupyter there is no cookie
(cookies are not port-isolated; the session lives in `localStorage`, as in
ADR-0026). Unlike opencode, the server owns no agent state and narrows the
control API to an allowlist. Keyboard-first: `j`/`k`, `i`, `Enter`, `Ctrl+C`,
and `Leader W` opens it.

## Affected Files

| File | Change |
|------|--------|
| `src-tauri/src/bin/krypton-web.rs` | New proxy binary: descriptor read, session token, Host/Origin/auth checks, op allowlist, SSE passthrough, asset serving, exit on stdin EOF |
| `src-tauri/src/harness_web.rs` | New: `HarnessWebReady`, `HarnessWebProcess` (spawn, reuse, kill), binary resolution, asset extraction, the `harness_web_open` command, `valid_asset_name` (shared with the proxy) |
| `src-tauri/src/lib.rs` | `mod harness_web`; manage `HarnessWebProcess`; register command; kill the child on `RunEvent::Exit` |
| `src-tauri/src/config.rs` | `HarnessWebConfig { port }` under `[harness_web]` |
| `scripts/stage-remote-runtime.sh`, `.gitignore` | Build and stage `krypton-web` beside `kryptonctl`; ignore the staged copy |
| `vite.web.config.ts`, `package.json` | New build to `dist/web/` (`web.js`, `web.css`, `chunks/`); `build` script runs it |
| `scripts/makefile_verifier.py` | Fingerprint `vite.web.config.ts` with the other build inputs |
| `src/web/main.tsx` | Entry: session landing or app mount |
| `src/web/api.ts` | `op()` and `streamEvents()` (fetch SSE parser) |
| `src/web/store.ts` | Roster/transcript/stream reducer built on `lane-stream.ts` |
| `src/web/app.tsx`, `src/web/transcript.tsx`, `src/web/composer.tsx`, `src/web/web.css` | UI |
| `src/acp/lane-stream.ts` | New Tauri-free home of the moved Live Assist helpers |
| `src/acp/live-assist-view.ts`, `src/acp/live-assist-client.ts` | Re-export the moved helpers; behaviour unchanged |
| `src/compositor.ts`, `src/input-router.ts`, `src/command-palette.ts`, `src/which-key.ts` | `openHarnessWeb()`, compositor `W`, palette entry, which-key entry |
| Tests | `krypton-web` (args, Host/Origin/session, allowlist, forwarding, SSE passthrough, assets) against a mock control server; `harness_web.rs` (ready line, asset names); `src/web/api.test.ts` (SSE parser); `src/web/store.test.ts` |
| `docs/adr/0032-harness-web-is-a-react-app-on-its-own-origin.md` | New ADR; ADR-0028's React rail amended |
| `CLAUDE.md` (Harness Web entry, constraint 6), `DESIGN.binance.md` (scope), `docs/0004-architecture.md`, `docs/0006-configuration.md`, `docs/README.md` | Docs |

## Design

### Data Structures

```rust
// harness_web.rs — the one line krypton-web prints on stdout once bound.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessWebReady {
    pub url: String,     // "http://127.0.0.1:8767"
    pub session: String, // 128-bit random, hex; rotates per krypton-web process
}

pub struct HarnessWebProcess {
    inner: tokio::sync::Mutex<Option<Running>>, // Running { child, ready }
}

// krypton-web.rs
const WEB_OPERATIONS: &[&str] =
    &["harness.list", "lane.list", "lane.transcript", "lane.send", "lane.cancel"];
```

The browser side reuses the existing types from `live-assist-types.ts`
(`LiveAssistTranscriptItem`, `LiveAssistStreamEvent`) and the `lane.list` row
shape (`controlLaneList` in `acp-harness-view.ts`).

### API / Commands

**Tauri:** `harness_web_open() -> Result<String, String>` opens the session URL
in the OS browser and returns the page URL without the token, for the flash
chip.

**`krypton-web` CLI:** `krypton-web --port <u16> (--assets <dir> | --dev-origin <url>)`.
It binds `127.0.0.1:<port>`, falls back to an ephemeral port when that port is
busy, prints one `HarnessWebReady` line, and exits when stdin reaches EOF.

**`krypton-web` HTTP.** Every route first checks that `Host` is
`127.0.0.1:<port>` or `localhost:<port>` and answers `421` otherwise. No route
sends CORS headers. Every response carries `Cache-Control: no-store`,
`Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and a CSP
copied from the loopback app's, plus no forms and no framing (`default-src 'none';
script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src
'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action
'none'; frame-ancestors 'none'`). In `--dev-origin` mode `/assets/web.js` answers
`307` to `<dev-origin>/src/web/main.tsx`, and the CSP also allows that origin and
its HMR socket, as the loopback app does in debug builds.

| Method | Path | Auth | Behaviour |
|--------|------|------|-----------|
| GET | `/` | none | App document; it carries no secret |
| GET | `/session/<token>` | token in path | Same document if the token matches (constant-time compare), else `404` |
| GET | `/assets/<name>` | none | `web.js`, `web.css`, `chunks/<name>` from `--assets`; anything else `404` |
| GET | `/favicon.png` | none | The Krypton app icon (128 px), built into the binary |
| POST | `/api/op` | `Bearer <session>` | Body `{operationId, operation, params}`. An operation outside `WEB_OPERATIONS` gets `403 forbidden_operation`. Otherwise the body is forwarded to control `/operations` with the control token, and the `ControlReply` and status come back unchanged |
| GET | `/api/events` | `Bearer <session>` | Opens control `/events` with the header token and streams its bytes through. Closing the browser stream drops the upstream one |

`/api/*` also answers `403` when an `Origin` header is present and differs from
the proxy's own origin. A failed auth check reveals no state, as in spec 154.
The proxy's own refusals use the control error shape (`{ error: { code,
message, retryable } }`): `421 misdirected_request`, `403 forbidden_origin`,
`401 authentication_failed`, `400 invalid_request`, `403 forbidden_operation`,
and `502 krypton_unreachable` / `upstream_refused` when Krypton cannot be reached.

### Data Flow

Open:
```
1. Leader W / palette → compositor.openHarnessWeb() → invoke('harness_web_open')
2. Rust: live child → reuse its HarnessWebReady. Otherwise: [acp_controller]
   disabled → Err; resolve the binary → spawn it with stdin/stdout piped,
   kill_on_drop, --assets <app cache>/harness-web (release, freshly copied from
   the embedded dist/web/) or --dev-origin http://localhost:1420 (debug) →
   read one stdout line (5 s timeout)
3. krypton-web: read controller.json (pid alive, apiVersion major 1) → bind →
   mint session → print the ready line
4. Rust: open_url(<url>/session/<session>) → return <url> → flash chip
5. Browser landing: store the session in localStorage `krypton.web.session`,
   history.replaceState(null, '', '/') (drops the token without a reload)
6. App: lane.list → roster; select the first busy lane, else the row with
   active: true → lane.transcript → open /api/events (no filter)
```

Send and stream:
```
1. Composer Enter → POST /api/op lane.send {lane, text},
   operationId = crypto.randomUUID()
2. krypton-web: Host/Origin/auth → allowlist → control /operations → reply
3. Page shows the reply: started, or "queued (n)"
4. The Harness runs the turn and publishes status / *_chunk / tool_call / stop
5. The SSE passthrough delivers each event; the store reduces it:
   - streamText(event) for the selected lane → append to the streaming row
   - streamNeedsSnapshot(kind), tool_call or gap → re-snapshot lane.transcript
     (one in flight, one trailing), reconcile with liveAssistStreamDisposition /
     liveAssistAdoptedText
   - streamChangesRoster(kind) → re-pull lane.list
6. The stream ends or errors → reconnect with backoff 1 s → 5 s; the `ready`
   event → re-snapshot roster and lane
```

Cancel: `Ctrl+C` → `lane.cancel {lane}` when the lane's status is busy,
`needs_permission` or `awaiting_peer`.

### Keybindings

| Key | Context | Action |
|-----|---------|--------|
| `Leader W` | Compositor mode | Open Harness Web (starts the proxy on first use) |
| `j` / `k`, `↓` / `↑` | Web page, roster focused | Move lane selection (kit `RosterList`) |
| `i` / `Enter` | Web page, roster focused | Focus composer |
| `Enter` | Composer | Send |
| `Shift+Enter` | Composer | Newline |
| `Esc` | Composer | Return focus to roster |
| `Ctrl+C` | Web page | Cancel the selected lane's turn (same key as the Harness; `Cmd+C` stays copy) |

The compositor switch lowercases keys, so before this spec `Shift+W` also closed
the tab. `W` now branches to Harness Web (its slot in the reserved leader-key
list already existed); bare `w` still closes the tab.

### UI Changes

One page. It was first styled per `DESIGN.binance.md` from the loopback kit;
since spec 414 it follows `DESIGN.md` and is dressed in the desktop harness's
own parts and sheets (ADR-0036), in the user's `[font] family`. The parts below
name what each piece does; spec 414 names its desktop counterpart. It has no
`AppShell`: the shell links loopback-origin surfaces, which are a different
origin.

- **Roster** (`.harness-web__roster`, kit `RosterList`). Rows keep `lane.list`
  order, which is already grouped by Harness, and each row names its project
  (last two `cwd` segments) under the lane: display name, a status `Dot`, the
  queue depth when > 0, and a `remote` chip for spec 247 lanes.
- **Transcript** (`.harness-web__transcript`). Rows are keyed by `liveAssistBlockKey`,
  so a snapshot reconciles nodes in place, as Live Assist does. Kinds:
  `__row--user`, `__row--assistant`, and `__activity` (thought/tool/fs items
  grouped as "N steps", expandable). Text is plain `pre-wrap`, ≥ 13px,
  line-height 1.6. The transcript keeps the last 200 items, and a note points to
  Krypton for older history. It stays pinned to the bottom only if it was
  already there.
- **Status line** (`.harness-web__status`): lane status, model, permission
  mode. `needs_permission` reads "waiting for permission", or "waiting for an
  answer" when the head item is a question (spec 411 and spec 413 answer both
  from the page).
- **Composer** (`.harness-web__composer`): a textarea that sends on `Enter`.
  There is no Send button: key caps inside the box say `Enter send` (`Enter
  queue` while the lane is busy), and while a turn runs a clickable `Ctrl+C
  cancel` cap joins them. It is disabled while the lane is `starting`, `error` or
  `stopped`.
- **No title bar**: the transcript gets the height.
- **Sidebar toggle**: the status line starts with a `Hide lanes` / `Lanes` button
  (`b`). Hiding the lane sidebar gives the transcript the full width, and the
  browser remembers the choice (`localStorage`). `j`/`k` still switch lanes
  while it is hidden. With no lane open the sidebar always shows.
- **Connection pill** at the end of the bottom key-hint strip: `connecting`,
  `live`, `reconnecting`, `session ended`. Losing the stream shows a
  "Connection to Krypton lost — retrying" banner and reconnects with a 1 s → 5 s
  backoff.
- **Errors**: transient notices (operation errors, confirmations) are a kit
  `Banner` floating over the top-right corner (`.harness-web__toast`), so they
  take no row. Session ended and reconnecting stay inline banners. Kit
  `EmptyState` covers "no Harness open", and the kit `KbdHints` strip sits at
  the bottom.
- There is no left-edge accent rail (ADR-0027), and the only `infinite`
  animation is the text caret.

### Configuration

```toml
[harness_web]
port = 8767   # loopback port for krypton-web; busy → ephemeral; 0 = always
              # ephemeral. Load-time only. Needs [acp_controller] enabled = true.
```

## Edge Cases

- **Control API disabled**: `harness_web_open` errors with "Harness Web needs
  `[acp_controller] enabled = true`" and nothing is spawned.
- **Binary missing**: the error names `krypton-web` and suggests `make install`
  (`make dev` stages it through `stage:remote-runtime:dev`).
- **Krypton exits or crashes**: the child is killed on exit, or its stdin hits
  EOF and it exits. An open page shows `reconnecting` and "If Krypton
  restarted, reopen with Leader W". A page that gets `401` re-reads
  `localStorage` once (a newer landing may have stored a fresh session) before
  showing "Session ended — reopen with Leader W in Krypton".
- **Proxy dies while Krypton runs**: the next `harness_web_open` sees the dead
  child and spawns a fresh one with a new session.
- **Port busy**: an ephemeral port is used — a new origin, which the new session URL covers.
- **No Harness open**: `lane.list` is empty → `EmptyState`. A `lane_opened`
  event re-pulls the roster.
- **Selected lane closes**: `lane_closed` → re-pull the roster → select the
  next lane; the composer is disabled if none is left.
- **Busy lane**: the prompt queues and the page shows "queued (n)";
  `queue_full` and `lane_not_ready` show as banners.
- **Leading `@Lane` in a prompt**: treated as a Harness mention, the same as
  `kryptonctl send`.
- **Frontend not ready**: the operation times out (`504`) → banner. The SSE
  stays open and stays quiet (spec 175).
- **`gap`**: re-snapshot the roster and the selected lane.
- **Page opened mid-turn**: the snapshot shows the partial row and later chunks
  adopt into it through `liveAssistStreamDisposition`.
- **XSS**: there is no HTML or markdown rendering, and every string is a React
  text node.
- **Several tabs**: each tab uses the stored session and opens its own stream.
- **Cost when unused**: none. The proxy starts only when the page is opened,
  and each re-snapshot is one control round-trip, with at most one in flight.

## Open Questions

_All resolved with the user on 2026-12-06:_ same Mac only (loopback, as in spec
175); React plus the loopback kit, a third React exception (ADR 0032); Krypton
spawns the proxy on demand (`Leader W` / palette); v1 = lanes, live transcript,
send, cancel.

## Out of Scope

- Permission answers, attention queue, lane spawn/close/restart/model/permission
  mode, `harness.create`. They are not in `WEB_OPERATIONS`.
- Access from another machine or a phone, TLS, multi-user auth.
- Markdown or HTML rendering of transcript text; images and attachments.
- Terminal/PTY, compositor or config surfaces.
- Any change to the control API, `kryptonctl`, Raycast or the browser extension.

## Resources

- [Spec 175: Harness Web Control API](./0175-harness-web-control-api.md): operations, SSE contract, proxy-only default.
- [Spec 154: Harness Controller CLI](./0154-harness-controller-cli.md): descriptor, bearer auth, caller rules.
- [Spec 208: Live Assist](./0208-harness-live-assist-mode.md): snapshot plus stream reconciliation contract.
- [ADR-0026](./adr/0026-loopback-app-session-capability-in-local-storage.md): session-in-localStorage pattern and the loopback-origin exposure.
- [opencode server docs](https://opencode.ai/docs/server/) and [opencode issue 11616](https://github.com/anomalyco/opencode/issues/11616): local web UI plus API server with an SSE event stream.
- [Jupyter Server security](https://jupyter-server.readthedocs.io/en/latest/operators/security.html): startup token, session-URL handoff.
- [code-server guide](https://coder.com/docs/code-server/guide): loopback default bind, auth before exposure.
- [CVE-2026-77359](https://corgea.com/advisories/vulnerabilities/CVE-2026-77359) and [CVE-2026-137189](https://corgea.com/advisories/vulnerabilities/CVE-2026-137189): DNS rebinding against a loopback listener; Host check is not authentication.
- [MDN Server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events): `EventSource` cannot set headers, hence the fetch-based reader.
