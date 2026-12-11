# Harness Web Ticket UI (Dock + Picker) — Implementation Spec

> Status: Implemented
> Date: 2026-12-11
> Milestone: M-harness-web — Harness Web
> Extends: [spec 410](./0410-harness-web.md), [spec 411](./0411-harness-web-v2.md), [spec 412](./0412-harness-web-desktop-transcript.md), [spec 414](./0414-harness-web-console-style.md) · Amends: ADR-0033 (by [ADR-0039](./adr/0039-harness-web-may-manage-tickets.md))

## Problem

Desktop ACP Harness has a working-ticket workflow built around two surfaces: the right-hand **Ticket Dock** (`TicketDock`, specs 238/331/342) displaying the active ticket and its six GitHub issue actions, and the **`#ticket` Picker** modal (`TicketPicker`, specs 194/203/238) listing local bundles and GitHub issues. Harness Web has neither surface: `ticket.active` is not exposed through `krypton-web`, there are no control operations to list, select, or run actions on tickets, and no live event notifies the browser when the active ticket or its actions change. Users have to switch back to Krypton to view, switch, or act on tickets.

## Solution

Bring both desktop Ticket surfaces to Harness Web while keeping `AcpHarnessView` / `HarnessTicketController` as the sole state authority (ADR-0007):

1. **Ticket Dock (right split pane):** Mount the real desktop `TicketDock` component (`src/acp/components/ticket-dock/`) inside `.acp-harness__dock > .acp-harness__ticket-dock`, reusing `harness-shared.css`, `ticket-dock.css`, and `dock-action.css` verbatim (spec 414 Rule 1). Toggle `.acp-harness--dock-active` on the root so the dashboard yields 352px (and overlays with a solid plate below 960px) identically to desktop.
2. **Ticket Picker modal:** Render `TicketPicker`'s exact desktop DOM (`.acp-harness__ticket-overlay`, `.acp-ticket__*`, styled by `ticket-picker.css` + `action-button.css`) in React with a real `<input>` inside `.acp-ticket__filter` so Thai/CJK IME input works (spec 414 Rule 2, matching `ListOverlay` and `QuestionPrompt`). Reuse the pure helpers `orderTicketPickerRows`, `filterTicketPickerRows`, `ticketPickerTabCounts`, `ticketPickerActionForKey`, and `ticketWorkActionDisabledReason`.
3. **Control API & SSE:** Expose `ticket.active` (extended with additive `github.repo`, `github.number`, and pre-computed `actions` states) and add four allowlisted operations — `ticket.list`, `ticket.select`, `ticket.action`, and `ticket.command` — plus one SSE event `ticket_changed`. Document the proxy allowlist expansion in ADR-0039.
4. **Built-in `#ticket` & issue-verb commands in the web composer:** Submitting `#ticket` opens the Ticket Picker, `#ticket panel` toggles the Ticket Dock, `#ticket <new|clear|refresh|note|status|work|link|unlink|<ref>>` executes via `ticket.command`, and no-arg `#analyze-github-issue` / `#fix-github-issue` / `#handle-github-issue` / `#post-github-comment` / `#tag-github-issue` / `#attach-issue-artifact` execute via `ticket.action`. Desktop-only local-path/UI subcommands (`add <path>`, `open`, `path`) are refused cleanly.

## Research

- **`TicketDock` is Tauri-free and prop-driven (`src/acp/components/ticket-dock/index.ts`):** It takes `TicketDockProps` (`ticket`, `workerName`, `laneName`, `laneStatus`, `workDisabledReason`, `actions`) and emits delegated `data-ticket-dock-action="hide" | "<verb>"` attributes plus `.acp-ticket-dock__issue-link` anchors. Its CSS (`ticket-dock.css`, `dock-action.css`) and placement rules (`.acp-harness--dock-active`, `.acp-harness__dock`, `.acp-harness__ticket-dock` in `harness-shared.css`) are already layered under `krypton.*` and ready for browser mounting.
- **Icon sprite already loaded:** `ensureHarnessSymbolDefs()` (`src/acp/harness-icons.ts`), already invoked by `desktop-transcript.ts`, includes every ticket icon (`panel-ticket`, `github`, `warn`, `issue-analyze`, `tool`, `issue-handle`, `issue-comment`, `issue-label`, `issue-attach`).
- **`ticket.active` already exists (`control.rs:88`, `harness-ticket-controller.ts:165-197`):** It returns a bounded, path-free `ActiveTicketSnapshot` (explicitly tested in `acp-harness-view.test.ts:1505` to omit `contextMarkdown`, `relativePath`, and `fetchedAt`). Adding `repo`/`number` under `github` and `actions: Record<TicketDockAction, DockActionState> | null` preserves those exclusions and gives `TicketDock` exact desktop parity — including live `running` and `done` action badges derived from `HarnessTicketController.runningActions`, `ticket.json` action logs, and `IssueBinding` phases.
- **Target lane matters on the web:** Desktop `runTicketDockAction` and `runTicketPickerAction` target `this.host.activeLane()`. On Harness Web, the user may view a different lane than desktop's active lane, so `ticket.select` and `ticket.action` must resolve `params.lane` via `host.controlLane(params)` and run in that lane.
- **Two-phase picker loading:** Desktop `openTicketPicker()` (`harness-ticket-controller.ts:524-607`) paints local bundles immediately, then enriches with `gh issue list` in the background while preserving the selected row across re-sorting. Exposing `source: 'local' | 'github'` on `ticket.list` lets Harness Web mirror this instant-open UX without blocking the modal on `gh`.
- **External GitHub link safety:** `TicketDock` renders `<a href="…" class="acp-ticket-dock__issue-link">` without `target="_blank"` (desktop intercepts clicks at the view root to call `open_url`). Harness Web must intercept clicks on `.acp-ticket-dock__issue-link`, validate via `agentLinkOpenAction(href) === 'external'`, and open in a new tab with `noopener,noreferrer` so the Harness Web tab never navigates away.
- **Remote Harness boundary:** Like `github.*` and attachments (spec 415), local ticket bundles and `gh` workspace commands do not apply on a remote Harness (`remoteRuntimeId !== null`). Ticket mutating/list ops return `unsupported_operation` on remote harnesses, and the web disables ticket actions for remote lanes.

### Alternatives considered

1. **Mount desktop `TicketPicker` directly instead of a React copy:** Rejected — desktop `TicketPicker` uses a non-input `<div class="acp-ticket__filter">` + `Caret` fed by raw `keydown`, which drops IME composition (Thai). Spec 413/414 already established the real-`<input>` pattern for web pickers and prompts.
2. **Send raw `#ticket` commands via `lane.send`:** Rejected — `lane.send` delivers user prompts to the agent, not desktop `#` commands, and cannot return structured picker rows or active ticket state.
3. **Expose `#ticket new / clear / note / status` in the same spec:** Deferred — neither desktop `TicketDock` nor `TicketPicker` has create/clear/note/status controls (those are `#ticket` CLI subcommands). Keeping this spec strictly scoped to the desktop Ticket UI surfaces avoids inventing non-desktop UI and minimizes the proxy's mutating surface.

## Prior Art

| App | Implementation | Notes |
|-----|---------------|-------|
| Linear / GitHub Issues sidebars | Right-hand inspector panel with status badge, assignee, linked PR/issue, and quick-action buttons; modal switcher (`Cmd+K`) for picking an issue. | Same split between persistent inspector dock and modal switcher. |
| VS Code Secondary Side Bar + Quick Open | Right panel toggles cleanly with zero leftover rail; Quick Open filters with a live `<input>`, arrows, `Enter`, and `Esc`. | Matches our toggleable 352px dock + filterable picker. |
| Krypton Desktop Harness (`TicketDock` + `TicketPicker`) | 352px right dock (`›` / `Esc` hides, 6 `DockActionButton`s with `running`/`done` badges) + `#ticket` modal (`Open`/`Closed` tabs, live filter, `Enter` Set, `⌘1` Analyze, `⌘2` Comment, `⌘3` Fix here). | Direct source of truth for visual styling, layout, and actions. |

**Krypton delta:** Matches desktop `TicketDock` pixel-for-pixel by mounting the actual desktop component, and matches `TicketPicker`'s visual design and shortcuts (`Tab`, `↑↓`/`⌃n⌃p`, `Enter`, `⌘1–3`, `Esc`) while upgrading the filter well to a real `<input>` for browser IME compatibility and adding `t` / `T` keys + `LaneHead` buttons since Harness Web has no `#` command bar or native titlebar.

## Affected Files

| File | Change |
|------|--------|
| `src/acp/harness-view-types.ts` | Extend `ActiveTicketSnapshot` with optional `github.repo`, `github.number`, and `actions: Record<TicketDockAction, DockActionState> \| null`; add `TicketListReply`, `TicketSelectReply`, `TicketActionReply` |
| `src/acp/control-publish.ts` | Add `'ticket_changed'` to `ControlEventKind` |
| `src/acp/harness-ticket-controller.ts` | Populate `repo`, `number`, `actions` in `controlActiveTicket`; add `controlListTickets`, `controlSelectTicket`, `controlRunTicketAction`; parameterize `runTicketDockAction` by target lane; publish `ticket_changed` on ticket/worker/action updates |
| `src/acp/acp-harness-view.ts` | Route `ticket.list`, `ticket.select`, `ticket.action` in `handleControlOperation` (rejecting on `remoteRuntimeId`); publish `ticket_changed` via host adapter |
| `src-tauri/src/control.rs` | Add `"ticket.list"`, `"ticket.select"`, `"ticket.action"` to `ADVERTISED_OPERATIONS` |
| `src-tauri/src/bin/krypton-web.rs` | Add `"ticket.active"`, `"ticket.list"`, `"ticket.select"`, `"ticket.action"` to `WEB_OPERATIONS`; update allowlist unit tests |
| `src/web/ticket-dock.tsx` (new) | React host mounting desktop `TicketDock` inside `.acp-harness__dock > .acp-harness__ticket-dock`, delegated `hide`/`verb`/external-link click handler, `Esc`-to-hide |
| `src/web/ticket-picker.tsx` (new) | React modal rendering desktop `TicketPicker` DOM (`ticket-picker.css` + `action-button.css`), real `<input>` filter, two-phase local+GitHub load, `Open`/`Closed` tabs, 4 actions |
| `src/web/console.tsx` | Add `ticket [t]` (and when active, `dock [T]`) `HeadKey`s to `LaneHead` |
| `src/web/app.tsx`, `src/web/main.tsx`, `src/web/web.css` | Fetch active ticket per selected lane's harness, subscribe to `ticket_changed` / `issue_status`, persist dock visibility (`harness-web.ticket-dock`), wire `t`/`T` keys, mount `WebTicketDock` + `WebTicketPicker`, import `ticket-picker.css` + `action-button.css` |
| `src/web/console-markup.test.tsx`, `src/web/app.test.tsx`, new `src/web/ticket-dock.test.tsx`, `src/web/ticket-picker.test.tsx`, `src/acp/acp-harness-view.test.ts` | Tests for control ops, allowlist, dock rendering/actions, picker filtering/selection/actions, and markup rails |
| `docs/adr/0039-harness-web-may-manage-tickets.md`, `docs/0175-harness-web-control-api.md`, `docs/0410-harness-web.md`, `docs/README.md` | ADR and spec cross-references |

## Design

### Data Structures

```typescript
// src/acp/harness-view-types.ts (additive extension to ActiveTicketSnapshot)
export interface ActiveTicketSnapshot {
  harnessId: string;
  ticket: null | {
    id: string;
    title: string;
    status: LocalTicketStatus;
    github: null | {
      issueKey: string;
      issueUrl: string;
      repo?: string;
      number?: number;
      state?: string;
    };
    worker: null | { laneDisplayName: string };
    contextExcerpt: string | null;
    resourceCount: number;
    resources: Array<{ name: string; sizeBytes: number }>;
    analysis: null | { markdownCount: number; attachmentCount: number };
    lastProgressSummary: string | null;
    actions?: Readonly<Record<TicketDockAction, DockActionState>> | null;
  };
}

export interface TicketListReply {
  harnessId: string;
  source: 'local' | 'github';
  rows: TicketPickerRow[];
}

export interface TicketSelectReply {
  snapshot: ActiveTicketSnapshot;
  action: TicketPickerAction;
  started: boolean;
}

export interface TicketActionReply {
  started: boolean;
  verb: TicketDockAction;
  lane: string;
  ticketId: string;
}
```

### API / Commands

All four operations route via `targetHarness` (`params.lane`) and require a local (non-remote) Harness for `ticket.list` / `ticket.select` / `ticket.action`:

- **`ticket.active`** `{ lane: string }` → `ActiveTicketSnapshot` (existing op, now in `WEB_OPERATIONS`, extended with `github.repo`, `github.number`, and `actions`).
- **`ticket.list`** `{ lane: string; source?: 'local' | 'github' }` → `TicketListReply`
  - `source: 'local'` (default): lists local ticket bundles via `acp_list_ticket_bundles`, ordered by `orderTicketPickerRows`.
  - `source: 'github'`: runs `gh issue list --json number,title,labels,state,updatedAt,url --limit 50`, filters out issues already linked to a local bundle, and returns GitHub rows (or one `{ kind: 'unavailable', title: 'GitHub unavailable', labels: [], state: 'open' }` notice row if `gh` fails).
- **`ticket.select`** `{ lane: string; ticketId?: string; issueUrl?: string; action?: TicketPickerAction }` → `TicketSelectReply`
  - Validates `action` ∈ `{'set-ticket', 'analyze-github-issue', 'post-github-comment', 'fix-github-issue'}` (default `'set-ticket'`).
  - Validates exactly one of `ticketId` (non-empty string, loaded via `acp_load_ticket_bundle`) or `issueUrl` (parsed via `parseIssueRef`).
  - If `action !== 'set-ticket'`, checks `ticketWorkActionDisabledReason(lane)` before mutating; rejects with `lane_busy` / `invalid_request` if the lane cannot take work or the selected ticket has no GitHub reference.
  - Activates the ticket, publishes `ticket_changed`, and if `action !== 'set-ticket'` starts the verb in `lane` via `trackCommandRun` + `runGithubIssuePromptVerb`.
- **`ticket.action`** `{ lane: string; verb: TicketDockAction }` → `TicketActionReply`
  - Validates `verb` ∈ `TICKET_DOCK_ACTIONS`.
  - Requires an active ticket with `github` link (`invalid_request` otherwise) and a ready target `lane` (`lane_busy` / `invalid_request` otherwise), plus the same in-flight `dockActionStartingLaneId` guard as desktop.
  - Starts the verb in `lane` via `trackCommandRun` + `runGithubIssuePromptVerb`.
- **`ticket.command`** `{ lane: string; args: string[] }` → `TicketCommandReply` (`{ message: string; snapshot: ActiveTicketSnapshot }`)
  - Executes the web-safe subset of built-in `#ticket` subcommands against the target lane's Harness: `new <title>`, `clear`, `refresh`, `note <text>`, `status <todo|in_progress|blocked|done>`, `work` (binds the target `lane`, not desktop `activeLane()`), `link <ref>`, `unlink`, and `<issue ref>`.
  - Rejects `add`, `open`, and `path` with `unsupported_operation` (no arbitrary local filesystem read or desktop-only viewer/clipboard actions from a browser origin).
  - Returns a human-readable confirmation message and the updated `ActiveTicketSnapshot`.

**SSE Event (`ControlEventKind`):**
- `'ticket_changed'` with payload `{ ticketId: string | null }` (harness-scoped, `lane: undefined`). Emitted whenever the active ticket is activated, cleared, reloaded, enriched, progressed, worker-claimed, or an action begins/cancels/ends/records.

### Data Flow

**Viewing & running a Ticket Dock action:**
```
1. Harness Web selects lane L → calls op('ticket.active', { lane: L })
2. AcpHarnessView → ticketCtl.controlActiveTicket({ lane: L }) returns snapshot + action states
3. Web adapts snapshot to TicketDockProps and updates mounted desktop TicketDock
4. User clicks "Analyze" → WebTicketDock catches [data-ticket-dock-action="analyze-github-issue"]
5. Web calls op('ticket.action', { lane: L, verb: 'analyze-github-issue' })
6. krypton-web checks Host/Origin/session + WEB_OPERATIONS → forwards to control.rs
7. HarnessTicketController starts verb in lane L, marks runningActions, publishes ticket_changed
8. SSE delivers ticket_changed → Web re-pulls ticket.active → button shows "running · L"
9. Turn ends → onTurnEnd records action in ticket.json → publishes ticket_changed → button shows "✓ HH:MM"
```

**Picking a ticket:**
```
1. User presses `t` or clicks `ticket [t]` in LaneHead → WebTicketPicker opens
2. Web calls op('ticket.list', { lane: L, source: 'local' }) → local rows appear immediately
3. In parallel, Web calls op('ticket.list', { lane: L, source: 'github' }) → merges & re-sorts while keeping cursor on the same row
4. User filters (real <input>), switches tabs (Tab), picks row, presses Enter (or ⌘1/⌘2/⌘3 / clicks action button)
5. Web calls op('ticket.select', { lane: L, ticketId | issueUrl, action })
6. Picker closes, dock auto-shows, snapshot updates from reply + ticket_changed SSE
```

### Keybindings

| Key | Context | Action |
|-----|---------|--------|
| `t` | Normal (lane selected, non-remote, no modal) | Open Ticket Picker |
| `T` (`Shift+T`) | Normal (active ticket exists, no modal) | Show / hide Ticket Dock |
| `Esc` | Focus inside Ticket Dock | Hide Ticket Dock |
| `Tab` | Ticket Picker open | Toggle Open / Closed tab |
| `↑` / `↓` / `Ctrl+N` / `Ctrl+P` | Ticket Picker open (including in filter input) | Move row cursor |
| `Enter` | Ticket Picker open | Set selected ticket as active |
| `⌘1` / `Ctrl+1` | Ticket Picker open | Set ticket + Analyze in selected lane |
| `⌘2` / `Ctrl+2` | Ticket Picker open | Set ticket + Post comment in selected lane |
| `⌘3` / `Ctrl+3` | Ticket Picker open | Set ticket + Fix here in selected lane |
| `Esc` | Ticket Picker open | Dismiss Ticket Picker |

### UI Changes

- **Root class:** `.acp-harness` adds `acp-harness--dock-active` when `activeTicket !== null && ticketDockShown`.
- **Dock placement:** `<div className="acp-harness__dock" hidden={!dockShown}>` rendered as the second child of `.acp-harness__body` (beside `.acp-harness__dashboard`), hosting `<aside className="acp-harness__ticket-dock" tabIndex={-1} aria-label="Active ticket">` managed by desktop `TicketDock`.
- **LaneHead actions:** Add `ticket [t]` (disabled when `keysOff || lane.remote`) and, when an active ticket exists, `dock [T]` (`aria-expanded={dockShown}`) to `.acp-harness__lane-actions`.
- **Ticket Picker overlay:** `<aside className="acp-harness__ticket-overlay">` rendered at the `.acp-harness` root with desktop `ticket-picker.css` + `action-button.css` classes; `.acp-ticket__filter` wraps a real `<input className="harness-web__filter-input">` styled flush inside the filter well.
- **Footer hints:** Add `t ticket` (and `T dock` when a ticket is active) to `HINTS` in `app.tsx`.
- **Narrow viewports:** Inherits `harness-shared.css`'s `@container (max-width: 959px)` rule that overlays `.acp-harness__dock` cleanly over the dashboard.

## Edge Cases

- **Multiple open Harnesses:** Each Harness owns its own active ticket. Switching `selected` to a lane in a different `harnessId` immediately clears/re-fetches `ticket.active` for that lane's Harness. Ignoring stale async responses via a request generation / `selectedRef.current` check prevents cross-harness bleed.
- **Race when `gh` finishes after picker closes or lane switches:** Guarded by a picker open-token ref (same concept as desktop `isSameTicketPicker`); late GitHub responses are discarded.
- **Cursor stability when GitHub rows arrive:** Before re-sorting merged rows with `orderTicketPickerRows`, capture the currently highlighted row's identity (`ticketId ?? url ?? title`) and restore the cursor to it after sorting, matching desktop (`harness-ticket-controller.ts:576-589`).
- **Action clicked twice while binding awaits:** Server-side `dockActionStartingLaneId` guard plus client-side in-flight `acting` lock prevents duplicate turns.
- **GitHub issue link safety:** `TicketDock` renders raw `href`. The web click handler intercepts `.acp-ticket-dock__issue-link`, checks `agentLinkOpenAction(href) === 'external'`, and opens with `noopener,noreferrer`. Any non-http(s) URL is blocked.
- **Remote Harness lane:** `ticket` button and `t` shortcut are disabled; if called directly via API, `ticket.list`/`ticket.select`/`ticket.action` return `unsupported_operation`.
- **Action time freshness:** `TicketDock` formats `HH:MM` / `MM-DD` on desktop inside `controlActiveTicket` using `Date.now()`; every `ticket_changed` / `status` / `stop` / tab-visibility event refreshes `ticket.active`, keeping states current without timers.
- **Question / Permission active:** `t` / `T` are suppressed while a modal is open; when a permission or question prompt is waiting, `t` / `T` do not collide with `a`/`r`/`1-9`/`x`/`z`.

## Open Questions

None — approved on 2026-12-11 with built-in `#ticket` command support (`ticket.command` plus web-composer dispatch for `#ticket` and the six no-arg GitHub issue verbs).

## Out of Scope

- `#ticket add <path>` (arbitrary local filesystem path copy — refused for browser callers), `#ticket open` (desktop Markdown Viewer), and `#ticket path` (local path clipboard).
- Opening `ticket.md` or local analysis bundles inside Harness Web (desktop opens `ticket.md` in Markdown Viewer and analysis in the loopback app on `:8765`, which is a separate origin).
- Other right-dock tabs (`Session`, `Rails`, `Assistants`, `Git`) — only the Ticket dock is added here.

## Resources

- N/A — purely internal change built on Krypton's existing desktop `TicketDock` (`docs/0238-local-ticket-bundles.md`, `docs/0331-ticket-panel-titlebar-hide.md`, `docs/0342-ticket-panel-issue-actions.md`), `TicketPicker` (`docs/0194-working-ticket-picker.md`, `docs/0203-ticket-picker-actions.md`), and Harness Web architecture (`docs/0175-harness-web-control-api.md`, `docs/0410-harness-web.md`, `docs/0414-harness-web-console-style.md`).
