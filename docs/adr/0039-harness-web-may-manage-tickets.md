# Harness Web may inspect and manage working tickets

> Status: accepted
> Date: 2026-12-11
> Amends: ADR-0033

## Context

Desktop ACP Harness provides the Ticket Dock (`TicketDock`, specs 238/331/342), the `#ticket` Picker (`TicketPicker`, specs 194/203/238), and the built-in `#ticket` command family. Harness Web could not view, select, manage, or trigger issue actions on working tickets because `ticket.active` was excluded from `WEB_OPERATIONS` and no control operations existed to list, select, run issue actions, or run built-in `#ticket` commands. Spec 419 brings both desktop Ticket UI surfaces and the web-safe `#ticket` commands to Harness Web.

## Decision

1. **`WEB_OPERATIONS` adds five ticket operations:** `ticket.active` (read-only, already in `ADVERTISED_OPERATIONS`, extended additively with `github.repo`, `github.number`, and pre-computed `actions` states), `ticket.list` (read-only local bundles + optional `gh issue list`), `ticket.select`, `ticket.action`, and `ticket.command`. `ADVERTISED_OPERATIONS` adds the four new operations.
2. **State authority stays in Krypton (ADR-0007).** `HarnessTicketController` remains the sole owner of the active ticket, worker binding, running actions, and `ticket.json` updates; it publishes a harness-scoped `ticket_changed` SSE event whenever ticket state changes.
3. **No arbitrary local filesystem access.** `ticket.active` and `ticket.list` remain path-free (no `relativePath` or `contextMarkdown` crosses the wire). `ticket.command` refuses `#ticket add <path>`, `#ticket open`, and `#ticket path` with `unsupported_operation`. All ticket operations except `ticket.active` refuse remote Harnesses (`remoteRuntimeId !== null`).
4. **Safe link handling.** External GitHub issue links clicked in the mounted desktop `TicketDock` are intercepted in Harness Web, checked with `agentLinkOpenAction(href) === 'external'`, and opened with `noopener,noreferrer`.

**What a leaked session can now do.** A leaked Harness Web session can list local ticket summaries and GitHub issues for the open local repo, switch/create/clear/note/status/link/unlink local ticket bundles inside `.krypton/tickets/`, and trigger the six GitHub issue prompt verbs on a local lane. It cannot read arbitrary files from disk (`#ticket add` is refused), cannot read full `ticket.md` or local paths through the API, and cannot do anything an agent driven via `lane.send` + `permission.resolve` (ADR-0033) could not already do.

**Why that is acceptable.** The origin, Host, Origin, bearer, and CSP boundaries from ADR-0032/0033/0034 are unchanged. Every mutation is validated in Krypton before touching `.krypton/tickets/` or enqueuing a prompt, and `ticket.select` / `ticket.action` enforce the same `ticketWorkActionDisabledReason` lane-readiness checks as desktop.

## Considered Options

- **Keep tickets desktop-only.** Rejected by the user: Harness Web is meant to drive local lanes without switching back to Krypton.
- **Route `#ticket` through `lane.send`.** Rejected: `lane.send` delivers text to the agent, not harness commands, and cannot return structured picker/dock state.
- **Expose `#ticket add <path>` to the browser.** Rejected: accepting caller-supplied local paths violates ADR-0037's no-arbitrary-local-path rail.

## Consequences

- `WEB_OPERATIONS` grows by 5 operations (`ticket.active`, `ticket.list`, `ticket.select`, `ticket.action`, `ticket.command`); `ADVERTISED_OPERATIONS` grows by 4. Control API remains 1.x.
- `ControlEventKind` adds `'ticket_changed'`.
- Harness Web mounts the real desktop `TicketDock` component and renders desktop `TicketPicker` markup with a real `<input>` for IME support.

## Rails

Applies to: `src-tauri/src/bin/krypton-web.rs`, `src-tauri/src/control.rs`, `src/acp/harness-ticket-controller.ts`, `src/acp/acp-harness-view.ts`, `src/web/**`

- `ticket.active` and `ticket.list` must never return local filesystem paths (`relativePath`) or `contextMarkdown`.
- `ticket.command` must never execute `add`, `open`, or `path` for control callers.
- `ticket.list`, `ticket.select`, `ticket.action`, and `ticket.command` must reject remote Harnesses with `unsupported_operation`.
- `TicketDock` issue links clicked in Harness Web must be gated by `agentLinkOpenAction(href) === 'external'` and opened with `noopener,noreferrer`.
- ADR-0033's rails stand.
