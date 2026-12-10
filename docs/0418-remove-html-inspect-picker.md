# Remove the HTML Inspect Picker — Implementation Spec

> Status: Implemented
> Date: 2026-12-10
> Milestone: M-ACP — Harness convergence
> Removes: [spec 149](./0149-artifact-inline-feedback.md) (artifact inline feedback) · [spec 172](./0172-docs-browser-inline-feedback.md) (docs browser inline feedback)

## Problem

Two browser pages carry an inspect-style picker. In an HTML artifact (spec 149), pressing `c` (or clicking the `✦ comments` pill) highlights the element under the pointer. A click captures that element's selector and markup, and the user types a comment. On the `/doc` reader (spec 172), the same picker anchors a passage. In both, `s` POSTs the comment batch to a lane. The user asked to remove this inspect feature from HTML artifacts and from every HTML UI that has it.

## Solution

Delete the picker, its comment pins and composer, the two POST routes, and the two harness queues that turn a batch into a lane turn. Keep what is not inspect: the artifact page, its token, its `/artifact/state` live reload, the `/doc` live reload, and the `/doc` "generate artifact" pill (`a`, spec 174). Artifacts already on disk still contain the old overlay `<script>`, so `GET /artifact/<token>` swaps that block for the new reload-only script at serve time. Old artifacts in the gallery then lose the picker too.

## Research

- **Artifact scaffold** (`src-tauri/resources/artifact-scaffold.html:114-448`): one self-injecting `<script>` holds the pill, the hover highlight, the selector builder, the composer, pins in `sessionStorage`, the batch POST and the `/artifact/state` reload poll. The reload poll is the only part to keep.
- **On-disk artifacts**: `artifact_new` copies the scaffold into every artifact. Gallery rehydration (spec 173) brings artifacts back from earlier sessions, so a scaffold-only change leaves the picker visible on every existing artifact. Its send would then fail with `404`.
- **Names that stay**: `__KRYPTON_FEEDBACK__`, `feedbackToken` and `acp_revoke_artifact_feedback` are baked into on-disk files, parsed by rehydration (`parse_feedback_token`) and redacted by Xenon (`xenon.rs:348`). The token still gates `GET /artifact/<token>` and `/artifact/state`. Renaming any of them is churn with migration risk.
- **`/doc` overlay** (`src/loopback/kit/feedback-overlay/index.tsx`): one component holds both the comment picker (spec 172) and the artifact export pill (spec 174). They share only the `/doc-state` poll and the pill CSS.
- **Harness side** (`src/acp/acp-harness-view.ts:3094-3210`): the `acp-artifact-feedback-received` and `acp-docs-feedback-received` listeners feed `ArtifactFeedbackQueue` and `DocFeedbackQueue` (`src/acp/artifact-feedback.ts`). `DocArtifactRequestQueue` (spec 174) shares `BaseFeedbackQueue`, so the base class stays.
- **Security effect**: spec 170 recorded that the gallery exposes every artifact token, and that the token was also a turn-injection capability (`POST /artifact/feedback`). With that route gone, the token can only read and poll. The tokenless `/doc-feedback` write channel added to ADR-0010 also goes away.
- **E2E**: `e2e/cases/loopback-api-authorization.ts` uses `/doc-feedback` as its cross-origin probe and posts a forged `/artifact/feedback/<token>`. `/doc-artifact` is the same kind of tokenless JSON POST, so it replaces `/doc-feedback` as the probe.
- **Not this feature**: diff review comments (spec 158) and transcript annotation (spec 240) run in the native desktop UI, not in a browser page. The Execution Inspector (specs 315/319) is a desktop dialog for code-run cards and has no picker.

## Prior Art

| App | Implementation | Notes |
|-----|---------------|-------|
| Browser DevTools | Inspect mode: hover highlights, click selects a DOM node | the interaction this picker copied |
| crit / Vercel Toolbar comments | element-pinned comments on a live page, sent to a reviewer | spec 149's model |

**Krypton delta** — this is a removal. After it, artifacts and docs are read-only pages again, apart from the `/doc` artifact request (spec 174). A user who wants a change says so in the harness composer.

## Affected Files

| File | Change |
|------|--------|
| `src-tauri/resources/artifact-scaffold.html` | Replace the overlay `<script>` with a ~25-line reload-only script (marker `// spec 418 — artifact live reload`); keep the `__KRYPTON_FEEDBACK__` config block |
| `src-tauri/src/hook_server.rs` | Remove `handle_artifact_feedback`, `handle_doc_feedback`, their routes and `FEEDBACK_*_MAX`; add `strip_legacy_artifact_overlay()`, called by `handle_artifact_get`; update the route-conflict test; add unit tests |
| `src/acp/acp-harness-view.ts` | Remove both feedback listeners, both queues, their unlisten/dispose/`dropLane` calls and imports |
| `src/acp/artifact-feedback.ts` | Remove `ArtifactFeedbackQueue` and `DocFeedbackQueue`; keep `BaseFeedbackQueue` and `DocArtifactRequestQueue` |
| `src/acp/types.ts` | Remove `DomAnchor`, `ArtifactComment`, `ArtifactFeedbackEnvelope`, `DocComment`, `DocFeedbackEnvelope` |
| `src/loopback/kit/feedback-overlay/index.tsx`, `.css`, `.test.tsx` | Keep only the artifact pill and the `/doc-state` reload; delete the picker, pins, composer, highlight and comment keys |
| `src/loopback/kit/index.ts` | Drop the `DocPin` type export |
| `src/loopback/surfaces/docs/index.tsx`, `docs.test.tsx` | Stop passing `scope` (the overlay no longer anchors passages); expect one pill, not two |
| `e2e/cases/loopback-api-authorization.ts`, `e2e/maps/loopback-auth.toml`, `e2e/README.md`, `.krypton/e2e/PLAN.md` | Probe `/doc-artifact` instead of `/doc-feedback`; drop the forged `/artifact/feedback` check |
| `docs/0149-…`, `docs/0172-…` | Status → `Removed (spec 418)` with a one-line banner |
| `docs/adr/0010-…`, `docs/0170-…`, `docs/0005-data-flow.md`, `docs/0171-…`, `docs/0223-…`, `docs/0355-…`, `docs/README.md` | Note the removal (ADR-0010 amendment; an update note under spec 170's turn-injection caveat); rename the e2e map node; add the index row |

## Design

### Artifact page

The scaffold keeps the theme toggle, the left-rail backstop and `window.__KRYPTON_FEEDBACK__ = { token, url }`. The new script arms only when the placeholders were substituted, as the old guard did. It polls `GET {url}/artifact/state/{token}` every 2.5 s, records the first hash, calls `location.reload()` when the hash changes, and stops for good on `404`, `410` or `registered: false`. It draws nothing: no pill, no keys, no `sessionStorage`.

### Legacy artifacts at serve time

```rust
/// Swap spec 149's overlay <script> for the scaffold's reload-only script.
fn strip_legacy_artifact_overlay(html: &str) -> Cow<'_, str>
```

1. Find `LEGACY_OVERLAY_MARKER = "spec 149 — artifact inline feedback overlay"`. If it is absent, return the bytes unchanged.
2. Take the nearest `<script` before the marker and the first `</script>` after it. If either is missing, return unchanged.
3. Replace that span with the reload script, cut once from `ARTIFACT_SCAFFOLD` by its own marker, so the two copies cannot drift.

`handle_artifact_get` applies this only to bytes that are valid UTF-8. The file on disk is never rewritten, so `/artifact/state` hashes, rehydration and Xenon publishing are unaffected.

### `/doc` reader

`FeedbackOverlay` renders one pill, the artifact pill from spec 174, with the same labels and states. The `/doc-state` poll stays; a moved hash reloads at once, because nothing can be open anymore. A `404` stops the poll. Keymap: only `a` (group `Doc artifact`). `c`, `s`, `j`, `k`, both `Escape` rows and `⌘↵` go away. `useModal` and the document-level `mousemove`/`click`/`scroll` listeners go away too.

### Harness

Neither event is emitted anymore, so both listeners and both queues are deleted. A lane no longer receives `<artifact-comment>` or `<doc-comment>` system turns or the "N comments received" notice. `DocArtifactRequestQueue` is untouched.

### Keybindings removed

| Key | Context | Was |
|-----|---------|-----|
| `c` / `s` / `j` / `k` | artifact page, `/doc` | arm picker / send batch / cycle pins |
| `Esc`, `⌘↵` | picker or composer | cancel / save comment |

## Edge Cases

- **A tab still open on an old artifact**: its next reload is served the stripped page, and unsent pins in `sessionStorage` are dropped. Before that, `s` gets `404` and the old script says `send failed (404)`.
- **A tab still open on an old `/doc` page**: `s` gets `404`, and the old bundle shows "doc no longer available". A refresh loads the new bundle.
- **An artifact whose lane rewrote the overlay block**: if the marker is gone, the page is served as-is. Its picker can no longer send anything.
- **An artifact whose lane edited code inside the block but kept the marker**: the whole block is replaced. It was Krypton's block, so lane code inside it is not preserved.
- **Xenon-published copies**: unchanged. Redaction already sets `__KRYPTON_FEEDBACK__ = null`, so the old overlay exits before drawing anything.

## Implementation Notes

Small deviations from the plan above, all forced by the removal:

- `FeedbackServeInfo` lost `title`, `harness_id` and `lane_label`: only the deleted handler read them. The two Rust tests that checked a token's owner now read the token registry, which still keys lane revocation on those fields.
- `FeedbackOverlay` lost its `scope` prop. The docs surface still requires the rendered article before it mounts the overlay.
- The reload script keeps polling after a network error, as the old overlay did. Only `404`, `410` and `registered: false` stop it.
- The "construct after the coordinator" ordering comment moved from the deleted artifact queue to `DocArtifactRequestQueue`, now the first browser→lane queue. Sibling comments in `diff-review.ts`, `review-response-queue.ts` and `types.ts` now name that queue.
- `docs/0174` stays as written: it records the design at the time, and spec 172's removal banner covers the change.

## Out of Scope

- Renaming `feedbackToken`, `__KRYPTON_FEEDBACK__`, `acp_revoke_artifact_feedback`, `FeedbackOverlay`, the `lb-feedback` classes or `artifact-feedback.ts`.
- The Execution Inspector button on code-run cards (specs 315/319). That includes Harness Web, which renders the button without a dialog behind it.
- Diff review comments (spec 158) and transcript annotation (spec 240), which run in the native UI.
- Rewriting artifact files on disk.

## Resources

N/A — purely internal removal; the prior-art rows restate specs 149 and 172.
