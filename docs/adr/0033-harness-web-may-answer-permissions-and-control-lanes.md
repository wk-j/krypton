# Harness Web may answer permissions, control lanes and render markdown

> Status: accepted (amended by ADR-0034, ADR-0035)
> Date: 2026-12-06
> Amends: ADR-0032

## Context

ADR-0032 limited the `krypton-web` proxy to five operations (read lanes, send a
text prompt, cancel a turn) and banned markdown rendering on the Harness Web
origin. Its rails say widening the allowlist needs a spec that weighs what a
leaked session could then do. Spec 411 asks for four more capabilities:
markdown, permission answers, tool-call detail and lane controls.

## Decision

`WEB_OPERATIONS` adds `lane.tool_detail`, `harness.diff_stat` (line totals only), `permission.list`,
`permission.resolve`, `lane.models`, `lane.model`, `lane.permission_mode`,
`lane.restart` and `lane.close`. Agent markdown renders as React elements built
from `marked.lexer()` tokens.

**What a leaked session can now do.** Before: send prompts, which an agent in
`normal` mode still has to clear through permission prompts the user answers in
Krypton. Now: approve those prompts, or switch a lane to `bypass`, which comes
close to arbitrary command execution as the user, plus close or restart lanes.
That is close to the full control token's power. Still refused: memory, lane
spawn/new, Harness creation, attention, review, GitHub and Xenon operations.

**Why that is acceptable.** Getting the session still means running script on
`127.0.0.1:<harness-web port>`, or reading this user's browser profile. The
origin serves only the proxy's own bundle. It has no lane artifacts, no repo
markdown and no third-party script, and its CSP is `script-src 'self'`. Host,
Origin and bearer checks are unchanged. The one new XSS surface is markdown,
which never becomes an HTML string (see the rails). The user who opens the page
is the same user who can answer these prompts in Krypton.

**Friction where it matters.** `lane.close`, `lane.restart` and switching to
`bypass` each need an in-page confirmation, and Esc never confirms.

## Considered Options

- **Keep v1's five operations.** Rejected by the user: every permission prompt
  forces a switch back to Krypton.
- **Allow permissions but never `bypass`.** Not chosen: the user asked for lane
  controls. A confirmation covers the accidental-keypress risk, and `bypass` can
  already be reached from Krypton with one command.
- **marked → HTML → DOMPurify.** Rejected: its safety would depend on sanitizer
  configuration, and it needs `dangerouslySetInnerHTML`.

## Consequences

- The control API gains two read-only operations, `lane.tool_detail` and
  `harness.diff_stat`, and an
  additive `tool` summary on `lane.transcript` items. API version stays 1.x.
- ADR-0032's statement that "permission prompts still have to be answered in
  Krypton" no longer holds. Ask-user questions and elicitations still do.

## Rails

Applies to: `src-tauri/src/bin/krypton-web.rs`, `src/web/**`

- These replace ADR-0032's last rail. Its other rails stand.
- `src/web/` never uses `dangerouslySetInnerHTML` or builds an HTML string from
  agent text. Markdown goes token → React element. `html` tokens render as text.
- Link `href`s pass an allowlist (`http:`, `https:`, `mailto:`). Anything else
  renders without an `href`. Images never load; they render as links.
- `lane.close`, `lane.restart` and `lane.permission_mode` → `bypass` go through
  the page's confirmation dialog.
- `memory.*`, `lane.spawn`, `lane.new`, `harness.create` and `attention.*`
  stay outside `WEB_OPERATIONS`.
