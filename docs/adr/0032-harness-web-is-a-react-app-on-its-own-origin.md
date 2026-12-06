# Harness Web is a React app on its own origin, behind a proxy that holds the control token

> Status: accepted (amended by ADR-0033, ADR-0036)
> Date: 2026-12-06

## Context

Spec 410 adds Harness Web: a browser page that lists lanes, follows one lane's transcript live, sends prompts and cancels turns. It drives the authenticated control API (`/control/v1`, specs 154 and 175). That API's bearer token is full authority with no scopes: whoever holds it can also answer permission prompts, switch a lane to `bypass`, clear memory and close lanes.

The loopback app (spec 341) already serves browser pages from `127.0.0.1:8765`. That origin also serves lane-authored HTML artifacts and raw HTML in repo markdown, and ADR-0026 accepts that any script there can read the origin's stored session. A page that can prompt agents cannot keep its credential on that origin.

## Decision

Harness Web runs on its own loopback origin (`127.0.0.1:8767` by default). A separate proxy process, `krypton-web`, serves it:

- **Krypton spawns it on demand** (`Leader W`, palette **Open Harness Web**) and keeps its stdin open. The proxy exits when that pipe closes, so it never outlives Krypton.
- **The proxy is a plain public client of the control API.** It reads the `0600` runtime descriptor like `kryptonctl` and never sends the control token to the browser. It forwards only `harness.list`, `lane.list`, `lane.transcript`, `lane.send` and `lane.cancel`; every other operation gets `403 forbidden_operation`. The event stream passes through unchanged.
- **The browser holds a session token instead.** The proxy mints it per process. Krypton opens `/session/<token>` once; the page stores the token in this origin's `localStorage` (port-scoped, as ADR-0026 explains) and sends it as a bearer header. It reads the event stream with `fetch()`, not `EventSource`, so the token never appears in a URL. There is no cookie and no CORS.
- **Every request must name the listener in `Host`** (`421` otherwise), which blocks DNS rebinding. `/api/*` also refuses a foreign `Origin`.
- **The page is React** (`src/web/`), built from the loopback kit and styled per `DESIGN.binance.md`. It is a third React exception to the "no frontend frameworks" rule, after the loopback app (ADR-0028) and the Raycast extension. Like them, it runs outside the app webview.
- **Transcript text renders as React text nodes.** No markdown or HTML parsing happens on an origin that holds a lane-driving token.

This amends ADR-0028's React rail: `src/web/` may import `react` and `react-dom`.

## Considered Options

- **A new loopback-app surface.** Rejected: it shares the origin with artifacts and repo markdown (ADR-0026), which could read its token.
- **A listener inside the Krypton process on its own port.** Smaller: no second binary, and assets come straight from the embedded frontend. Not chosen, because the user picked a separate proxy. The proxy can do only what the public control API allows, and a crash in it cannot take Krypton down.
- **Browser calls straight to the control API (`cors_origins`).** Rejected: the full-authority control token would sit in the browser.
- **`EventSource` with `?token=`.** Rejected: the token would land in URLs, history and logs.
- **Vanilla TypeScript.** Rejected by the user: the page would re-implement the list, keymap and status pieces the loopback kit already has.

## Consequences

- `krypton-web` is staged beside `kryptonctl` in `src-tauri/remote-binaries/<host>/` by `scripts/stage-remote-runtime.sh`, so the installed app and `tauri dev` always launch the build that matches them. The Makefile does not change.
- The page's assets are `dist/web/`, embedded in Krypton's frontend. Before each spawn Krypton copies them to `<app cache>/harness-web/`, and the proxy serves that copy. Debug builds load `src/web/main.tsx` from the Vite dev server instead.
- The page can only read lanes, send text prompts and cancel turns. Permission prompts still have to be answered in Krypton. Widening the page means widening the proxy's allowlist, which is a security decision, not a UI change.
- Access from other machines is impossible by construction: both listeners bind `127.0.0.1`.

## Rails

Applies to: `src-tauri/src/bin/krypton-web.rs`, `src-tauri/src/harness_web.rs`, `src/web/**`

- `krypton-web` forwards only the operations in `WEB_OPERATIONS`; adding one needs a spec that weighs what a leaked session could then do.
- The control bearer token never leaves `krypton-web`: no response body, header or log line carries it, and the page never receives it.
- Every `krypton-web` route checks `Host` before anything else; `/api/*` also checks `Origin` and the session bearer with a whole-token constant-time compare. No route sends CORS headers.
- The session token lives only in the Harness Web origin's `localStorage` (`krypton.web.session`): never in a cookie, and in a URL only on the one-time `/session/<token>` landing, which the page replaces with `/`.
- `src/web/` renders agent text as React text nodes: no `dangerouslySetInnerHTML`, no markdown or HTML rendering.
