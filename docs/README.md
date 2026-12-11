# Docs

Implementation specs (`NNNN-name.md`, four-digit zero-padded) and architectural decisions (`adr/`).
Numbers are assigned in order; gaps were never used. `0008-open-questions.md` and `0009-glossary.md` do not exist.
290 and 291 were renumbered from duplicate 44 and 113 when the prefixes went four-digit.

## Start here

| Doc | What |
|-----|------|
| [0004-architecture.md](./0004-architecture.md) | System architecture, DOM, modules |
| [0005-data-flow.md](./0005-data-flow.md) | Keypress, resize, IPC, ACP flows |
| [0006-configuration.md](./0006-configuration.md) | TOML config reference |
| [0007-milestones.md](./0007-milestones.md) | Original M0–M9 phase plan |

## Latest specs

Listed by spec number. Older specs remain in this directory.

| # | Spec |
|---|------|
| 377 | [Commit Explainer Job Strip](./0377-commit-explainer-job-strip.md) |
| 378 | [Codex Guardian Review Row](./0378-codex-guardian-review-row.md) |
| 379 | [Connected Transcript Sources](./0379-connected-transcript-sources.md) |
| 380 | [ACP Lane Adapters](./0380-acp-lane-adapters.md) |
| 381 | [Harness Component Gallery](./0381-harness-component-gallery.md) |
| 382 | [Recessed Shortcut Keycaps](./0382-recessed-shortcut-keycaps.md) |
| 383 | [Tool Name Readouts](./0383-tool-name-readouts.md) |
| 384 | [Visible Background Task Strip](./0384-visible-background-task-strip.md) |
| 385 | [Connected Computer Command Bypass](./0385-connected-computer-command-bypass.md) |
| 386 | [Harness Remote Command Component](./0386-harness-remote-command-component.md) |
| 387 | [Harness System Command Components](./0387-harness-system-command-components.md) |
| 388 | [ACP Lane Model and Effort Memory](./0388-acp-lane-model-effort-memory.md) |
| 389 | [Remove ACP Harness Directives](./0389-remove-harness-directives.md) |
| 390 | [Header Band Progress](./0390-header-band-progress.md) |
| 391 | [Workspace Fire](./0391-workspace-fire.md) |
| 392 | [Titlebar Fire](./0392-titlebar-fire.md) |
| 393 | [Remove MiMo Integration](./0393-remove-mimo.md) |
| 394 | [Junie Backend Removal](./0394-remove-junie-backend.md) |
| 395 | [Workspace Backgrounds](./0395-workspace-backgrounds.md) |
| 396 | [Harness Git Panel](./0396-harness-git-panel.md) |
| 397 | [Active Background Task Strip](./0397-active-background-task-strip.md) |
| 398 | [OMP Async Bash Monitor](./0398-omp-async-bash-monitor.md) |
| 399 | [Droid Backend Removal](./0399-remove-droid-backend.md) |
| 400 | [Bug Trail — Pre-Fix Diagnosis on the System Map](./0400-bug-trail.md) |
| 401 | [Harness Session Info Panel](./0401-harness-session-info-panel.md) |
| 402 | [Harness Session MCP Connection](./0402-harness-session-mcp-connection.md) |
| 403 | [Compact Session Info Layout](./0403-compact-session-info-layout.md) |
| 404 | [Rails Dock — Check Rules and the Check Page](./0404-rails-check-enforced-rules.md) |
| 405 | [Git AI Commit Message and Key Hints](./0405-git-ai-commit-message-and-key-hints.md) |
| 406 | [Portable Workflow CLI](./0406-portable-workflow-cli.md) |
| 407 | [kwf E2E Runtime](./0407-kwf-e2e-runtime.md) |
| 408 | [Makefile Attestation](./0408-makefile-attestation.md) |
| 409 | [Hide Workspace Status Bar](./0409-hide-workspace-status-bar.md) |
| 410 | [Harness Web](./0410-harness-web.md) |
| 411 | [Harness Web v2: Markdown, Permissions, Tool Detail, Lane Controls](./0411-harness-web-v2.md) |
| 412 | [Harness Web Desktop Transcript](./0412-harness-web-desktop-transcript.md) |
| 413 | [Harness Web Questions](./0413-harness-web-questions.md) |
| 414 | [Harness Web Console Style](./0414-harness-web-console-style.md) |
| 415 | [Harness Web Images & File Attachments](./0415-harness-web-attachments.md) |
| 416 | [Remove Timeline & Global Lessons](./0416-remove-timeline-and-lessons.md) |
| 417 | [Harness Web Transcript Images](./0417-harness-web-transcript-images.md) |
| 418 | [Remove the HTML Inspect Picker](./0418-remove-html-inspect-picker.md) |
| 419 | [Harness Web Ticket UI (Dock + Picker + `#ticket`)](./0419-harness-web-tickets.md) |
| 420 | [Remove Review MCP Tools](./0420-remove-review-mcp-tools.md) |

## ADRs (38)

| # | Decision |
|---|----------|
| 1 | [Attention triage is a non-blocking, self-reported router — not a gatekeeper, observer, or blocker](./adr/0001-attention-triage-self-reported-router.md) |
| 2 | [HTML artifacts open in the OS browser, not an in-app webview](./adr/0002-html-artifacts-open-in-os-browser.md) |
| 3 | [Code wiki lives in the target repo as markdown, not in the harness memory store](./adr/0003-code-wiki-lives-in-target-repo-not-harness-memory.md) |
| 4 | [The review quality matrix is an observation, not a score](./adr/0004-review-matrix-observation-not-score.md) |
| 5 | [Harness Controller uses authenticated loopback HTTP](./adr/0005-harness-controller-uses-authenticated-loopback-http.md) |
| 6 | [Harness Controller ships as `kryptonctl`](./adr/0006-harness-controller-ships-as-kryptonctl.md) |
| 7 | [Frontend remains the authority for harness control](./adr/0007-frontend-remains-authority-for-harness-control.md) |
| 8 | [The Diff Window refreshes on lane quiet points, not file watching](./adr/0008-diff-window-refreshes-on-lane-quiet-points.md) |
| 9 | [Diff review priority is lane-self-reported and may only fold, never hide or reorder](./adr/0009-diff-review-priority-is-lane-self-reported.md) |
| 10 | [Docs browser serves repo markdown over token-less loopback by path](./adr/0010-docs-browser-serves-repo-markdown-over-tokenless-loopback.md) |
| 11 | [Orchestrator is a privileged lane role with an acting console](./adr/0011-orchestrator-privileged-lane-and-acting-console.md) |
| 12 | [Verb composition is inline token substitution, resolved once into a single prompt — not a workflow engine](./adr/0012-verb-composition-is-inline-token-substitution.md) |
| 13 | [Telegram Controller has full harness authority](./adr/0013-telegram-controller-has-full-harness-authority.md) |
| 14 | [Telegram control is authorized by user and chat allowlists](./adr/0014-telegram-control-authorized-by-user-and-chat-allowlists.md) |
| 15 | [Telegram Bot Token lives in the OS credential vault](./adr/0015-telegram-bot-token-lives-in-os-credential-vault.md) |
| 16 | [Harness-generated resources publish to Xenon; Xenon never controls Krypton](./adr/0016-generated-resources-publish-to-xenon.md) |
| 17 | [The backend link indicator is coloured by fault, unlike the review depth gauges](./adr/0017-backend-link-is-coloured-by-fault.md) |
| 18 | [LLM usage is priced by Xenon at read time, not by Krypton](./adr/0018-llm-usage-is-priced-by-xenon-not-krypton.md) |
| 19 | [Per-turn usage is streamed telemetry, not a published resource](./adr/0019-usage-is-telemetry-not-a-published-resource.md) |
| 20 | [The status-bar diff stat polls; the Diff Window still does not](./adr/0020-diff-stat-polls-diff-window-does-not.md) |
| 21 | [Review-till-pass rounds are harness-sequenced; plain `#review` stays agent-orchestrated](./adr/0021-review-loop-rounds-are-harness-sequenced.md) |
| 22 | [Handoffs are the one resource Krypton pulls from Xenon, and only on a human command](./adr/0022-handoffs-are-the-one-resource-pulled-from-xenon.md) |
| 23 | [A handoff belongs to a work thread, not a lane](./adr/0023-a-handoff-belongs-to-a-work-thread-not-a-lane.md) |
| 24 | [Lessons are global rules the harness holds and injects into every lane](./adr/0024-lessons-are-global-harness-held-rules.md) *(retired, spec 416)* |
| 25 | [The Rails verifier is a harness-owned background checker, separate from attention triage](./adr/0025-rails-verifier-is-a-harness-owned-background-checker.md) |
| 26 | [The loopback app shell holds a session capability in localStorage](./adr/0026-loopback-app-session-capability-in-local-storage.md) |
| 27 | [No surface marks state with a left-edge accent rail](./adr/0027-no-left-edge-accent-rails.md) |
| 28 | [The loopback app is written in React; the Tauri app frontend stays framework-free](./adr/0028-loopback-app-uses-react.md) |
| 29 | [Rails scans every lockfile for known vulnerabilities as a manual check](./adr/0029-rails-scans-changed-lockfiles-for-known-vulnerabilities.md) |
| 30 | [The console faceplate is Krypton's one in-app visual identity](./adr/0030-console-faceplate-is-the-base-identity.md) |
| 31 | [The UI reads only canonical lane events; adapters own the ACP wire](./adr/0031-ui-reads-only-canonical-lane-events.md) |
| 32 | [Harness Web is a React app on its own origin, behind a proxy that holds the control token](./adr/0032-harness-web-is-a-react-app-on-its-own-origin.md) |
| 33 | [Harness Web may answer permissions, control lanes and render markdown](./adr/0033-harness-web-may-answer-permissions-and-control-lanes.md) |
| 34 | [Harness Web renders the desktop transcript rows](./adr/0034-harness-web-renders-the-desktop-transcript-rows.md) |
| 35 | [Harness Web may answer agent questions](./adr/0035-harness-web-may-answer-agent-questions.md) |
| 36 | [Harness Web follows Krypton Console, not the loopback kit](./adr/0036-harness-web-follows-krypton-console.md) |
| 37 | [Harness Web may send images and file attachments](./adr/0037-harness-web-may-send-images-and-attachments.md) |
| 38 | [Harness Web may read retained transcript images](./adr/0038-harness-web-may-read-retained-transcript-images.md) |
| 39 | [Harness Web may inspect and manage working tickets](./adr/0039-harness-web-may-manage-tickets.md) |

## Also

- [prototypes/](./prototypes/) — HTML design comparisons
- [wiki/](./wiki/) — code wiki
- [concepts/](./concepts/) — notes that are not specs
- [adr/](./adr/) — architectural decision records
- [images/](./images/) — screenshots
