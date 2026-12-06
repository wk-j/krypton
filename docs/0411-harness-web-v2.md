# Harness Web v2: Markdown, Permissions, Tool Detail, Lane Controls — Implementation Spec

> Status: Implemented
> Date: 2026-12-06
> Milestone: M-ACP — Harness convergence
> Amended (2026-12-06): working-tree diff stat — see [Diff stat](#diff-stat-amendment).
> Superseded in part by [spec 412](./0412-harness-web-desktop-transcript.md): the React markdown walker (`markdown.tsx`), tool steps (`tool-detail.tsx`) and the `e` key are gone; the transcript is drawn by the desktop row components. Permissions, lane controls and diff stat stand.
> Restyled by [spec 414](./0414-harness-web-console-style.md): the kit parts named below are gone. The pickers are the desktop model-picker plate with a filter well (same keys, `↑`/`↓` while the filter has focus), the kit buttons are head keys and pressable key legends, the permission card is the desktop `PERM` decision row, and `ConfirmDialog` is the desktop dialog plate. Behaviour is unchanged.

## Problem

Harness Web v1 (spec 410) works, but it shows agent replies as raw markdown
(`##`, `|---|` tables). It also can't answer a permission prompt, shows a tool
call only as "1 step", and can't change a lane's model or permission mode,
restart a lane or close one. For each of these the user has to switch back to
Krypton.

## Solution

Add four capabilities to the same page, behind the same proxy:

1. **Markdown**: parse with `marked.lexer()` (already a dependency) and walk
   the tokens into React elements. No HTML string is ever built, so
   `dangerouslySetInnerHTML` stays banned.
2. **Permissions**: a prompt above the composer resolves the oldest pending
   permission through `permission.list` / `permission.resolve`.
3. **Tool detail**: `lane.transcript` items gain a small `tool` summary. A new
   read-only operation, `lane.tool_detail`, returns one tool call's command,
   output and diffs, clipped. The page fetches it only when a step is expanded.
4. **Lane controls**: model picker (`lane.models` / `lane.model`), permission
   mode (`lane.permission_mode`), restart (`lane.restart`), close (`lane.close`).
   Close, restart and `bypass` each need an in-page confirmation.

`WEB_OPERATIONS` grows from 5 to 13 (14 with the diff-stat amendment). ADR-0033
records why that is acceptable.

## Research

- **The operations already exist.** `acp-harness-view.ts` `control()` already
  implements `permission.list` (requestId, tool title, options),
  `permission.resolve` (`accept`/`reject`, oldest only, otherwise `conflict`),
  `lane.models`, `lane.model`, `lane.permission_mode` (`normal`/`acceptEdits`/
  `bypass`), `lane.restart` and `lane.close`. All of them are in
  `ADVERTISED_OPERATIONS` (`control.rs`). The only missing piece is tool detail.
- **The transcript already carries permission context.** `lane.transcript`
  returns each item's `permission` (`PermissionPayload`: `id` = requestId,
  `toolName`, `subject`, `argsPreview`, `decision`). It does not return `tool`
  (`ToolPayload`: kind, subject, command, result, sections, diffs, exitCode).
  That payload can be large (diffs carry whole file texts). Sending it in every
  snapshot would multiply snapshot size, so it is fetched on demand instead.
- **Artifact writes are already redacted.** `ToolPayload.artifactRedaction`
  (spec 133) replaces artifact HTML with path, size and hash before it reaches
  the transcript model. `lane.tool_detail` passes the redaction through, so the
  web origin never receives artifact HTML.
- **Markdown without HTML strings.** `marked.lexer()` returns a typed token tree
  (heading, paragraph, list, table, code, blockquote, html, link, image, strong,
  em, codespan, del, br, text, escape). It was checked locally against marked
  17.0.6. Walking that tree into React elements is the same model
  react-markdown uses: raw HTML is escaped by default and only `rehype-raw`
  makes it live. Here `html` tokens render as text. Links go through an
  allowlist (`http:`, `https:`, `mailto:`). Images render as a link and are
  never loaded. The proxy CSP (`script-src 'self'`, `img-src 'self' data:`)
  stays as defense in depth: it blocks `javascript:` URLs and remote images
  even if the walker had a bug.
- **Keys.** The Krypton Harness answers permissions with `a` accept and `r`
  reject, and `A`/`R` apply to the whole turn (`handlePermissionKey`). Live
  Assist (spec 208) uses the same keys. `permission.resolve` has no whole-turn
  form, so the web page takes `a`/`r` only. Because `r` is reject, restart gets
  no single-letter key and lives in a lane-actions menu.
- **Reuse.** The kit `Switcher` (filterable overlay list with j/k/Enter/Esc and
  modal keymap) serves the model, mode and lane-action pickers. The kit
  `prose.css` (`.lb-prose`) styles rendered markdown. The `diff` package
  (`diffLines`, already used by `diff-block`) turns `oldText`/`newText` into a
  unified diff in the browser.

### Alternatives considered

1. **Put `tool` into every `lane.transcript` item.** Rejected: snapshots repeat
   on every boundary event and would carry every diff in the visible history.
2. **marked → HTML string → DOMPurify → `dangerouslySetInnerHTML`.** Rejected:
   it breaks the ADR-0032 rail, and its safety depends on sanitizer config.
3. **Add react-markdown.** It works, but pulls in the unified/remark tree (about
   40 packages) for what a ~150-line walker over the existing `marked` does.
4. **Leave `bypass` out of the page.** The user asked for lane controls. It is
   kept, behind a confirmation (see ADR-0033).

## Prior Art

| App | Implementation | Notes |
|-----|---------------|-------|
| opencode | Permission prompt offers **Allow once / Allow always / Reject**. The web/TUI client answers through `POST /permission/:id/reply`. Reject also rejects the session's other pending requests. | Same "answer from a remote client" shape |
| Zed agent panel | A permission is a tool card with **Allow once / Deny once / Always for…**; `cmd-y` allow once, `cmd-alt-z` reject once. Tool cards expand to input and output. | Inline card plus expandable detail |
| react-markdown | Renders markdown to React elements. Raw HTML is escaped unless `rehype-raw` is added. | Model for the token walker |
| Krypton Harness | `a`/`r` resolve the oldest permission, `A`/`R` for the turn. Model picker, `#mode`, restart and close are in-app. | Key letters reused |

**Krypton delta**: Like opencode and Zed, the prompt sits inline at the bottom
of the transcript and answers the oldest request. The page has no "always"
choice: `permission.resolve` only takes accept/reject, and a standing rule from
a browser tab is out of scope. Keyboard-first: every action has a key, and the
buttons are for mouse users.

## Affected Files

| File | Change |
|------|--------|
| `src/acp/control-tool-detail.ts` (+test) | New, pure: `toolSummary(item)` and `toolDetail(item)` projections, with clipping |
| `src/acp/acp-harness-view.ts` | `lane.transcript` adds `tool: ToolSummary \| null`; new `lane.tool_detail {lane, id}` case |
| `src-tauri/src/control.rs` | Add `lane.tool_detail` to `ADVERTISED_OPERATIONS` |
| `src-tauri/src/bin/krypton-web.rs` | `WEB_OPERATIONS` += 8 ops; tests updated |
| `src/web/markdown.tsx` (+test) | New: `Markdown({ text })`, a token → React walker with a safe-href rule |
| `src/web/permission.tsx` | New: `PermissionPrompt` (oldest request, Accept/Reject, "+N more") |
| `src/web/tool-detail.tsx` | New: `ToolStep` (expandable step; lazy `lane.tool_detail`; command, exit, output, diffs) |
| `src/web/lane-controls.tsx` | New: model, mode and lane-action pickers (kit `Switcher`) plus `ConfirmDialog` |
| `src/web/store.ts` (+test) | `WebTranscriptItem` (`tool`, `permission`), permission state, step labels |
| `src/web/app.tsx`, `transcript.tsx`, `web.css` | Wire the above in, new keys, hints |
| `docs/adr/0033-harness-web-may-answer-permissions-and-control-lanes.md` | New; amends ADR-0032's rails |
| `docs/0410-harness-web.md`, `docs/0175-harness-web-control-api.md`, `docs/README.md` | Cross-refs; `lane.tool_detail` documented |

## Design

### Data Structures

```ts
// control-tool-detail.ts: the wire shapes (camelCase JSON)
interface ToolSummary { kind: string; subject: string; status: string; exitCode: number | null }

interface ToolDetail extends ToolSummary {
  id: string;
  command: string;
  result: string;
  sections: { label: string; text: string }[];
  diffs: { path: string; oldText: string; newText: string }[]; // as retained
  startedAt: number | null;
  endedAt: number | null;
  artifact: { tail: string; size: number | null; hash: string | null; pending: boolean } | null;
  clipped: boolean; // any field was cut
}
// Retention (harness-tool-retention.ts) already caps diffs at 8 files × 16 KiB a side.
// The projection also clips command/result/section text to 32 KiB each (result keeps
// its tail, the others their head) and sets clipped = true when it cut anything.
```

```rust
// krypton-web.rs
const WEB_OPERATIONS: &[&str] = &[
    "harness.list", "lane.list", "lane.transcript", "lane.send", "lane.cancel",
    "lane.tool_detail", "permission.list", "permission.resolve",
    "lane.models", "lane.model", "lane.permission_mode", "lane.restart", "lane.close",
];
```

Still refused: `harness.create`, `lane.spawn`, `lane.new`, `memory.*`,
`attention.*`, `review.*`, `diff.*`, `github.*`, `xenon.*`, `peer.list`,
`artifact.list`, `ticket.active`.

### API

`lane.tool_detail { lane, id }` → `ToolDetail`. Errors: `unknown_lane`;
`not_found` when the item is missing or is not a tool row. It is read-only and
works on any lane status. No other control API change; `lane.transcript` only
gains the optional `tool` field (additive, API stays 1.x).

### Data Flow

Permission:
```
1. permission_request / permission_resolved / status event, or a roster row
   with pendingPermissions changing → coalesced permission.list for the selected lane
2. PermissionPrompt shows list[0]: tool title, plus subject and argsPreview from
   the transcript item whose permission.id === requestId
3. a / Accept → permission.resolve {lane, requestId, action:'accept'}; r / Reject → 'reject'
4. Reply → re-pull permission.list; `conflict` / `permission_not_found` → re-pull and banner
```

Tool detail:
```
1. The snapshot item carries tool {kind, subject, status, exitCode} → the step reads "Bash · git status · exit 0"
2. The user expands the step (<details> toggle) → lane.tool_detail {lane, id}
3. Detail is cached per (id, status); a status change refetches it while it is open
4. Diffs: diffLines(oldText, newText) → unified lines (+/− classes), computed on expand only
```

Lane controls:
```
m → lane.models → Switcher (current model marked) → Enter → lane.model {modelId}
p → Switcher [normal, acceptEdits, bypass] → bypass → ConfirmDialog → lane.permission_mode
x → Switcher [Change model…, Permission mode…, Restart lane, Close lane]
    → Restart/Close → ConfirmDialog → lane.restart / lane.close
Every reply → refreshRoster(); errors → banner
```

### Keybindings

| Key | Context | Action |
|-----|---------|--------|
| `a` / `r` | Page, not in an input, permission pending | Accept / reject the oldest permission |
| `m` | Page, not in an input | Model picker for the selected lane |
| `p` | Page, not in an input | Permission-mode picker |
| `x` | Page, not in an input | Lane actions (model, mode, restart, close) |
| `e` | Page, not in an input | Expand/collapse every step group in view |
| `Enter` / `Esc` | Confirm dialog | Confirm / cancel (Esc never confirms) |
| `j`/`k`, `Enter`, `Esc` | Picker | Kit `Switcher` keys |

Existing v1 keys (`j`/`k`, `i`, `Enter`, `Shift+Enter`, `Esc`, `Ctrl+C`) are
unchanged. The `KbdHints` strip shows `a`/`r` only while a permission is pending.

When a new request arrives while focus is in an **empty** composer, focus leaves the
box so `a`/`r` work at once (no Esc first), and returns when every request is
answered. A half-written prompt keeps focus: Esc, then `a`/`r`. Either way `a`/`r`
stay inert for 400 ms after the prompt appears, so a key already on its way cannot
answer a request the user has not read.

### UI Changes

- **Markdown**: assistant and thought rows render `<div class="lb-prose
  lb-prose--wide harness-web__md">`; user rows stay plain `pre-wrap` (what the
  user typed). Code blocks are `<pre><code>` with no highlighting. Tables scroll
  horizontally inside the row. A streaming row re-renders markdown from its
  full text on every update; rows are memoized by text.
- **Permission prompt** (`.harness-web__permission`): above the composer, full
  1px accent border, no left rail. Shows "Permission · <tool>", the subject,
  `argsPreview` in a `<pre>` clipped to 12 lines, kit buttons **Accept (a)** and
  **Reject (r)**, and "+N more waiting" when more requests are queued.
- **Steps**: each step in an activity group is its own `<details
  class="harness-web__step">`. The summary reads `<kind> · <subject> · <status
  or exit N>`. The body holds the command (`$ …`), output `<pre>` (max-height
  40vh, scrolls), sections, diffs (`.harness-web__diff-line--add/--del`), the
  artifact redaction note and a "clipped — full output in Krypton" note.
- **Status line**: model, mode and queue become kit buttons that open the
  matching picker (mouse path). "needs_permission" now reads "waiting for
  permission" and the prompt is right there.
- **ConfirmDialog**: overlay (kit `overlay.css`, `useModal`) with the action
  text ("Close Claude-1? Its session ends." / "Switch Claude-1 to bypass? Tools
  run without asking."), **Confirm (Enter)** and **Cancel (Esc)**.

### Diff stat (amendment)

The page shows each project's uncommitted line volume, as Krypton's window
status bar does (spec 220: working tree against `HEAD`, staged + unstaged +
untracked).

- **API**: `harness.diff_stat { harnessId }` → spec 220's `WorkingDiffStat`
  (`repoRoot`, `files`, `added`, `removed`, `truncated`), or `null` when the
  project is not a git repo. The Harness answers through the same backend call
  as the status bar (`working_diff_stat`, or `remote_harness_request diff_stat`
  for an SSH Harness). It is read-only, returns totals and never diff text.
- **Refresh**: on load, on `ready`/`gap`, when the roster's Harness set changes,
  on every `stop` event, and every 4 s while the page is visible (spec 220's
  cadence; paused while the tab is hidden). One request per open Harness, at
  most one round in flight.
- **UI**: `DiffStat` (`src/web/diff-stat.tsx`) reuses `diffStatBadge`, so
  formatting (`+1.2k`) and the title (`… across N files`, partial-count caveat)
  match the status bar. It shows in the status line after the lane status and on
  each roster row after the project. A clean tree shows nothing.

## Edge Cases

- **Permission answered in Krypton first**: `permission_resolved` → re-pull;
  if the reply was `permission_not_found`, it is re-pulled without a banner.
- **Several permissions**: only the oldest is answerable (the control rule); the
  prompt shows the queue count.
- **Lane closed from the page**: `lane_closed` → roster re-pull → `pickLane`
  selects the next lane (v1 behaviour).
- **Restart while busy**: allowed (same as Krypton); the confirm text says the
  turn will stop.
- **Model list empty** (adapter advertises none): the picker shows "This lane
  reports no models" and stays open until Esc.
- **Tool item evicted** (the 300-item `HARNESS_TRANSCRIPT_CAP`) or lane restarted: `not_found` →
  the step shows "detail no longer available".
- **Huge output or diff**: clipped by retention and the projection (see
  Data Structures); the browser never diffs more than 8 files × 16 KiB a side.
- **Remote lane** (spec 247): all operations route through the owning Harness
  unchanged.
- **Malicious markdown** (`<script>`, `[x](javascript:…)`, `![](http://evil)`):
  shown as text, a link with no href, and a link that is not loaded.
- **Streaming unclosed fence**: the lexer treats the rest as code until the
  fence closes; the next update re-lexes the full text.

## Open Questions

None. Scope (all four capabilities) was confirmed by the user on 2026-12-06.
`bypass` stays in, behind a confirmation.

## Out of Scope

- Accept-all / reject-all for the turn, "always allow" rules. Ask-user
  questions and elicitations were added later by spec 413.
- `lane.spawn`, `lane.new`, `harness.create`, memory, attention, review,
  GitHub operations.
- Syntax highlighting, images and attachments, editing a sent prompt.
- Any change to `kryptonctl`, Raycast or the loopback app.

## Resources

- [Spec 410: Harness Web](./0410-harness-web.md): the v1 page, proxy and session model this extends.
- [Spec 175: Harness Web Control API](./0175-harness-web-control-api.md): operations and the SSE contract.
- [ADR-0032](./adr/0032-harness-web-is-a-react-app-on-its-own-origin.md): the rails this amends.
- [opencode permissions docs](https://opencode.ai/docs/permissions/): allow once / always / reject, and the reply endpoint.
- [Zed tool permissions](https://zed.dev/docs/ai/tool-permissions): permission card options; keymap in local zed `assets/keymaps/default-macos.json`.
- [react-markdown (npm)](https://www.npmjs.com/package/react-markdown): escaped-by-default HTML, the model for the walker.
- [HackerOne: Secure Markdown Rendering in React](https://www.hackerone.com/blog/secure-markdown-rendering-react-balancing-flexibility-and-safety): why to avoid `dangerouslySetInnerHTML` plus a sanitizer.
- marked 17.0.6 `lexer()` token types: verified locally in `node_modules/marked`.
