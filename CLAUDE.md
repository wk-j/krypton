# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Krypton is a keyboard-driven terminal emulator with a skeuomorphic instrument-faceplate aesthetic (Krypton Console, `DESIGN.md`) built with **Rust + Tauri v2** (backend) and **TypeScript + xterm.js** (frontend). A single fullscreen, borderless, transparent Tauri window acts as an invisible shell. Terminal "windows" are DOM elements with custom chrome floating on transparent workspace surfaces.

**Critical terminology:**
- **Workspace** = virtual desktop (full-screen arrangement of terminal windows)
- **Window** = DOM-based terminal instance with custom chrome (NOT a native OS window)

## Development Commands

```sh
npm install              # Install frontend dependencies
npx tauri dev            # Run full app (Rust backend + Vite dev server)
npm run build            # Build frontend (tsc --noEmit, app bundle, loopback app bundle)
npm run check            # Type-check frontend only (tsc --noEmit)
npm test                 # Run frontend tests (vitest run)
npx vitest run src/x.test.ts  # Run a single test file
npx tauri build          # Build distributable app bundle
make dev                 # Shortcut for npx tauri dev
make build               # npx tauri build + kryptonctl and krypton-bridge binaries
make install             # Build + copy app to /Applications, CLIs to ~/.local/bin (macOS)
make clean               # cargo clean + rm -rf dist
```

### Rust backend (from src-tauri/)

```sh
cargo build              # Build backend
cargo clippy             # Lint — must pass with no warnings
cargo fmt                # Format (4-space indent)
cargo fmt -- --check     # Check formatting without writing
cargo test               # Run all tests
cargo test test_name     # Run a single test by name
cargo test -- --nocapture  # Show stdout/stderr in test output
```

## Architecture

The app has two halves that communicate over Tauri IPC:

**Rust backend** (`src-tauri/src/`) — manages PTY sessions (spawn, read, write, resize) via `portable-pty`, loads TOML config from `~/.config/krypton/krypton.toml`, and resolves themes (built-in + custom from `~/.config/krypton/themes/*.toml`). Config is read at startup; palette **Color Theme** (`set_theme`) and **Reload Config** apply without a restart. There is no filesystem watcher. State is shared through `Arc<RwLock<_>>` managed by Tauri.

**TypeScript frontend** (`src/`) — renders terminal windows using xterm.js inside custom faceplate chrome. The major subsystems are:

- **Compositor** (`compositor.ts`) — window lifecycle, layout management, Quick Terminal overlay, tab/pane management. Owns the window map (`windows: Map<WindowId, KryptonWindow>`) and the session routing map (`sessionMap: Map<SessionId, SessionLocation>` for O(1) routing of PTY output to the correct pane).
- **Input Router** (`input-router.ts`) — modal keyboard system; the modes are the `Mode` enum in `src/types.ts`. Leader key (`Cmd+P`) enters Compositor mode; Escape returns to Normal. Single-action compositor keys auto-return to Normal after execution. The `customKeyHandler` intercepts keys BEFORE xterm.js processes them — returning `false` prevents xterm.js from seeing the key.
- **Layout Engine** (`layout.ts`) — window geometry for each `LayoutMode` (`src/types.ts`). The modes and their behaviour are described in `docs/0004-architecture.md`.
- **Sound Engine** (`sound.ts`) — thin frontend wrapper that calls Rust backend (`sound.rs`), which uses `rodio` on a dedicated audio thread with WAV packs bundled as Tauri resources.
- **Animation** (`animation.ts`) — WAAPI-based transitions (morph, slide, crossfade) with keyboard input buffering during animations.
- **UI Component Kernel** (`src/ui/`) — a small, framework-free component layer used by the harness: `Component`/`LiveComponent` (own a node, update in place via a declared dependency tuple, dispose what you attached), `reconcile()` (one keyed, node-identity-preserving list diff), `RenderScheduler` (region invalidation coalesced into one frame), `el()` (typed element builder) and `LayoutHost` (named slots + a declarative placement table). Harness surfaces live one-per-directory under `src/acp/components/<name>/` — class, stylesheet, scheme overrides and test together — listed in `src/acp/components/registry.ts`. Specs [301](docs/0301-harness-ui-components.md) and [302](docs/0302-harness-component-catalog.md).
- **ACP Harness Peering** (`src/acp/`, served by `src-tauri/src/hook_server.rs`) — user-directed inter-lane messaging (a lane status bus, per-lane inboxes drained on the next `idle` turn, and `peer_send`/`peer_list` MCP tools) plus a family of read-only loopback observability surfaces (lane-monitor dashboard, artifact gallery, docs browser) the OS browser can open. Memory is handoff-only, peering can cross harness views, and `#review` rides `peer_send`. Each capability — the peering model, cross-harness directory, review tooling, diff-priority hints, and every loopback surface — is specified per-feature under `docs/` with decisions in `docs/adr/` (see `docs/README.md` for the index). **Those specs/ADRs are authoritative; do not restate their implementation detail here** — keep this file to durable, cross-cutting guidance only.
- **Loopback App** (`src/loopback/`, served by `src-tauri/src/loopback_app.rs` + `hook_server.rs`) — every browser page the loopback server serves is one document of one Vite app: Rust builds the document (`AppPage`), the code is `src/loopback/entries/<entry>.ts`, every page carries the shell (Home link, `` ` `` switcher, `?` keys), and pages are React components built from the kit in `src/loopback/kit/` (one root on `#lb-shell`; reader bodies stay Rust-rendered and React never owns them). A new browser page is a new surface + entry there, never a self-contained HTML file; Krypton opens pages with `openLoopback(path)`. Specs [341](docs/0341-loopback-app.md), [361](docs/0361-loopback-app-react.md); ADRs 0026, 0028.
- **Harness Web** (`src/web/`, proxy `src-tauri/src/bin/krypton-web.rs`) — the one browser page that can drive lanes (prompts, cancels, permission answers, lane controls). It never joins the loopback app: that origin also serves lane-authored artifacts and repo markdown (ADR-0026), so Harness Web runs on its own loopback origin behind the `krypton-web` proxy, which Krypton spawns on demand. The proxy holds the control token and forwards only an allowlist of control operations; widening that list is a security decision. It follows `DESIGN.md`, not the loopback kit: the page is dressed in the desktop harness's own parts and sheets, transcript rows included. Specs [410](docs/0410-harness-web.md), [411](docs/0411-harness-web-v2.md), [412](docs/0412-harness-web-desktop-transcript.md), [413](docs/0413-harness-web-questions.md), [414](docs/0414-harness-web-console-style.md); ADRs 0032, 0033, 0034, 0035, 0036.

Another standalone piece lives outside the app build: the **Raycast extension** (`raycast/`) — its own npm project driving the authenticated control API (`/control/v1`); React is required by Raycast. Spec: `docs/0205-raycast-extension.md`.

### IPC Pattern

- **Commands** (request/response), core examples: `spawn_pty`, `write_to_pty`, `resize_pty`, `get_config`, `get_theme`, `list_themes`, `set_theme`, `reload_config`, `open_url`, `get_pty_cwd`. The full list is the `generate_handler![...]` call in `lib.rs`.
- **Events** (streaming), core examples: `pty-output` (terminal data), `theme-changed`, `config-changed` (`set_theme` / `reload_config`), `pty-progress`, `process-changed`
- All Rust commands return `Result<T, String>` for IPC serialization. Register in `lib.rs` via `.invoke_handler(tauri::generate_handler![...])`.
- Frontend uses `invoke()` (`@tauri-apps/api/core`) for commands and `listen()` (`@tauri-apps/api/event`) for events.

### Config & Themes

- User config: `~/.config/krypton/krypton.toml` (optional; never created or rewritten by Krypton except `[theme] name` — missing file = built-in defaults)
- Built-in themes: `krypton-dark`, `krypton-light`, `legacy-radiance`
- Custom themes: `~/.config/krypton/themes/*.toml`
- Theme colors applied as `--krypton-*` CSS custom properties on `document.documentElement`
- A theme file may also carry a free-form `[tokens]` table; each entry becomes a `--<key>` property applied after the built-ins, so it can override one component without a schema change. Keys are validated and values pass a CSS-function allowlist at load — spec [303](docs/0303-themeable-component-tokens.md).
- Palette **Color Theme** calls `set_theme` (no restart). File edits apply on **Reload Config** or the next launch — no filesystem watcher.
- Cascade layer order is declared once in `src/styles/layers.css`: `krypton.base` (shell sheets) → `krypton.component` (a component's own block) → `krypton.scheme` (its light/dark overrides) → `krypton.theme`. **Unlayered rules outrank every layered rule**, so a component sheet must author inside a `krypton.*` layer; `src/acp/components/styles-ownership.test.ts` enforces that, and that a sheet only declares rules gated on a block its directory owns.
- Every surface reads the `--mat-*` material tokens (plate, well, key, lamp — graphite dark, aluminium light), declared once on the root in `src/styles/materials.css`; no other sheet declares them. Gradient tokens are composed from colour-stop tokens there, so a theme's `[tokens]` can recolour the material through the allowlist. Spec [366](docs/0366-console-faceplate-ui.md).

## Architecture Constraints

1. **Keyboard-first:** Every feature must have a keyboard shortcut. Mouse is secondary
2. **One primary native workspace window:** Terminal/compositor windows are DOM elements. The only native-window exception is the macOS `live-assist` auxiliary webview from spec 208; it is a compact projection of a running ACP Harness and must never host terminals, tabs, panes, or its own ACP client.
3. **Backend role:** PTY management, session pool, config/theme loading, raw byte forwarding. No VT parsing in Rust (xterm.js handles it)
4. **Frontend role:** Compositor, window chrome, layout engine, input routing, animations, mode system
5. **No CSS frameworks.** Vanilla CSS with BEM naming (`.krypton-window__titlebar`, `.krypton-window--focused`)
6. **No frontend frameworks in the Tauri app frontend.** Vanilla TypeScript with direct DOM manipulation (`src/`, including `src/ui/` and the harness). Three exceptions run outside the app webview and use React: the loopback app (`src/loopback/`, ADR 0028), Harness Web (`src/web/`, ADR 0032) and the Raycast extension. `src/pencil-view.ts` lazy-loads React only to host Excalidraw
7. **CSS layout:** `position: absolute` + `transform: translate()` for window positioning (avoids layout thrashing)
8. **Performance:** Keypress-to-render < 16ms, animations at 60 FPS, idle CPU < 1%
9. **No L-shaped corner brackets.** Two-side HUD ticks (`border-top`+`border-left` 10px arms, `┌┐└┘` chrome) are banned on every surface: windows, vault, agent, harness, toasts, overlays. Full 1px border or nothing. Window chrome already dropped them; do not reintroduce.
10. **Harness transcript: no repaint after a turn ends.** A sealed transcript row must be visually static. Since spec 301 the rules are enforced by the component kernel (`src/ui/`) rather than by hand, and the ones that remain are about not going around it:
    - A row component's `readDeps()` is the whole diff. It is `abstract` on purpose: state the values `paint()` actually reads. A missing entry is a silently stale row; a value `paint()` itself writes makes every later update a forced repaint (dev builds assert deps are stable across `paint()`).
    - `LiveComponent.seal()` is the ONLY live→static transition. It re-derives every wrapper class from state, so `acp-harness__msg--streaming` (whose label is a backlit live legend) can never be left behind by name. Never remove that class by hand.
    - Late async state (Git refs, images, usage, memory) calls `update()` on the owning sub-component. Never reach into a sealed row's DOM from outside it.
    - Turn-end and per-event paths (`stop`, `usage`, `finishTurn`, `sealStreaming`) seal rows and patch chrome; a seal invalidates no scheduler region, and they must not call `render()`.
    - No `infinite` CSS animation anywhere except a text caret, the terminal cursor or the selection-mode cursor (DESIGN.md Motion); live state is a steady lit lamp.
    - The named inline-panel exception is GenUI (spec 310). `AcpHarnessView` owns the movable panel node; rows own only their cards/slots. Opening or using the panel never enters `AssistantRow.bodyDeps()` or repaints the sealed row. Re-seat the same node after every transcript commit; close without taking focus when its lane/row disappears. Do not give a row ownership of live controls or generalize this exception.
    - The Execution Inspector (spec 319) is a view-owned modal overlay, not a row slot: opening, updating or closing it never writes row DOM. Execution summary updates go through the owning `ExecutionCard`, not arbitrary DOM writes.

## Platform Gotchas

- **NO `backdrop-filter: blur()`** — causes window freeze on transparent WKWebView on macOS (see platform gotcha in `docs/0004-architecture.md`)
- **macOS fullscreen:** Set position+size manually, NOT using fullscreen API (breaks transparency)
- **macOS focus fix:** Window must be `always_on_top(true)` then immediately `always_on_top(false)` in setup
- **Process detection:** Uses `tcgetpgrp()` on Unix; different API on Windows
- **Environment variables in release:** macOS GUI apps don't inherit shell env vars. `get_env_var` falls back to spawning a login shell with `printenv` (not shell-specific variable syntax) to stay compatible with bash/zsh/fish
- **macOS GUI bundle starts with fds 0/1/2 closed.** The first `openpty()` would otherwise return master fds 0/1/2, and subsequent `log::*` / `eprintln!` / panic output to stderr would land on a PTY master — appearing as fake keystrokes in the first spawned shell. `lib.rs::ensure_std_fds()` reserves 0/1/2 with `/dev/null` at startup. See `docs/0004-architecture.md` "macOS GUI Bundle stdio Hijacks PTY Master"
- Both `<html>` and `<body>` must have `background: transparent`

## Code Style

### Rust
- **Error handling:** `Result<T, E>` with `?` operator. `.expect("meaningful message")` only for unrecoverable init failures. Never `.unwrap()` outside tests
- **Logging:** `log` crate macros (`info!`, `warn!`, `error!`, `debug!`). Debug-only plugins guarded by `cfg!(debug_assertions)`
- All serializable types need `serde` with `derive` feature

### TypeScript
- Strict mode, 2-space indent, semicolons, single quotes
- Explicit types on function parameters and return values. Avoid `any` — use `unknown` and narrow
- Import order: 1) external packages, 2) Tauri API, 3) xterm.js, 4) local modules (blank line between groups)
- Wrap `invoke()` calls in try/catch. Graceful degradation for optional features

## Agent Skills

Skills in `.claude/skills/` define repeatable workflows. Load the appropriate skill when its trigger conditions are met:

- **`/design-first`** — Before writing code for a new feature or significant change (3+ files or 2+ subsystems), write an implementation spec at `docs/<NNNN>-<feature-name>.md` (four-digit zero-padded), present it, and wait for explicit user approval. Skip for bug fixes, one-line changes, doc-only changes, or when user says "just do it".
- **`/external-source-reference`** — Single reference router for the local external-source repos that are ground truth for Krypton: **pi-mono** (`@mariozechner/pi-agent-core`, `pi-ai`, `pi-coding-agent` at `/Users/wk/Source/pi-mono`), **zed** (Zed editor ACP/MCP/agent-server/model prior art at `/Users/wk/Source/zed`), and **obsidian-clipper** (Obsidian Web Clipper browser clipping, Markdown extraction, template rendering, highlights, and Obsidian handoff at `/Users/wk/Source/obsidian-clipper`). Load when working on `src/agent/` / agent events / tools / model-provider changes (pi-mono), ACP harness questions about how Zed implements the ACP client, MCP `context_servers` forwarding, external agent servers, or model selection (zed), or clipping/import flows, template engines, browser-extension surfaces, highlights, reader mode, and Obsidian URI/CLI handoff (obsidian-clipper). The skill routes to `pi-mono.md`, `zed.md`, or `obsidian-clipper.md`.
- **`/perf-checklist`** — Performance audit for each window/view implementation. Run against a single view (`/perf-checklist agent-view`) or all views (`/perf-checklist all`). Checks DOM rendering, event lifecycle, animation, memory, layout, rendering budget, and streaming content.

## Documentation

- `DESIGN.md` — Visual identity spec for Krypton Console, the skeuomorphic instrument faceplate every app surface uses (materials, parts, colour and state, motion). Load when adding UI components, modifying chrome, or verifying visual consistency. Validate with `npx @google/design.md lint DESIGN.md`
- `DESIGN.binance.md` — Shared visual identity and kit catalog for the **loopback app opened in the OS browser** (every `src/loopback/` surface plus the artifact scaffold): Binance-dark exchange aesthetic. Load when styling or adding a loopback page. Harness Web (`src/web/`) is not covered: it follows `DESIGN.md`.
- `docs/README.md` — Spec and ADR index
- `docs/0004-architecture.md` — System architecture, DOM structure, module responsibilities
- `docs/0005-data-flow.md` — How keystrokes, resize, and workspace switching flow through the system
- `docs/0006-configuration.md` — Full TOML config reference with examples
- Treat docs as the authoritative spec. If implementation diverges from spec, update the docs
