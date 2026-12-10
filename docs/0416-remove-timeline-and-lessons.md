# Remove Timeline & Global Lessons — Implementation Spec

> Status: Implemented
> Date: 2026-12-10
> Milestone: M-ACP — Harness convergence
> Retires: [ADR-0024](./adr/0024-lessons-are-global-harness-held-rules.md) (global lane lessons) · Related prior removals: [spec 393](./0393-remove-mimo.md), [spec 394](./0394-remove-junie-backend.md), [spec 399](./0399-remove-droid-backend.md)

## Problem

Krypton's `krypton-harness-bus` MCP server exposes **9 specialized tools** for Timeline (`timeline_record`, `timeline_list`, `timeline_merge`, `timeline_pending_resolve`, `timeline_conflict_list`, `timeline_conflict_record`, `timeline_conflict_checked`) and Global Lessons (`lesson_record`, `lesson_retire`) — roughly one third of all bus tools — and injects lesson lists, lesson deltas, timeline mode rules, legacy-pending reminders, and review/redirect lesson nudges into lane prompts. On modern frontier models, this scaffolding inflates every session's tool-schema and policy token overhead without improving task outcomes, while carrying ~235 KB of dedicated Rust backend code plus loopback UI and Xenon publishing glue.

## Solution

Perform a clean, full removal of both the **Timeline** and **Global Lessons** subsystems across Rust, TypeScript, loopback surfaces, and documentation, while keeping user files on disk (`~/.config/krypton/lessons/`, `<project>/.krypton/timeline/`) and existing TOML configs (`[acp_harness] lessons = ...`) completely safe and untouched.

## Research

- **Tool-surface & prompt footprint:**
  - `src-tauri/src/hook_server.rs` registers 7 `timeline_*` tools + 2 `lesson_*` tools (plus `without_disabled_lesson_tools`, tool category mappings, JSON handlers, loopback `/timeline` page & `/api/timeline` JSON route, and `timeline_record` conflict-check ack prompts).
  - `src/acp/lane-context.ts` carries `LessonLine`, `LessonsDelta`, `PolicyDelivery.lessons`, `diffLessons`, `gates.timeline`, `gates.timelineAutomaticRecording`, `gates.timelinePendingCount`, `gates.lessons`, legacy-pending turn header warnings, and policy paragraphs for both subsystems.
  - `src/acp/review-loop.ts` (`REVIEW_LESSON_NUDGE`) and `src/acp/inter-lane.ts` (`REDIRECT_LESSON_NUDGE`) append correction nudges asking lanes to call `lesson_record`.
- **Backend footprint (~235 KB):**
  - `src-tauri/src/timeline.rs` (150 KB), `src-tauri/src/timeline_conflicts.rs` (54 KB), `src-tauri/src/lessons.rs` (30 KB).
  - Tauri IPC commands in `lib.rs` / `commands.rs`: `list_lessons`, `timeline_settings`, `timeline_set_enabled`, `timeline_pending_count`.
  - Xenon publisher in `src-tauri/src/xenon.rs` (`"timeline"` in `RESOURCE_KINDS`, `collect_timeline`) and `src/acp/xenon-push.ts` (`'timeline'`, `xenonProjectUrl` timeline topic param).
- **Frontend & loopback footprint:**
  - Dedicated modules: `src/acp/harness-timeline-controller.ts` (+ test), `src/acp/timeline.ts` (+ test), `src/acp/lessons.ts` (+ test), `src/loopback/entries/timeline.ts`, `src/loopback/surfaces/timeline/` (`index.tsx`, `timeline.css`, `timeline.test.tsx`).
  - Wiring in `src/acp/acp-harness-view.ts`, `src/acp/harness-view-types.ts`, `src/acp/harness-view-host.ts`, `src/acp/hash-commands.ts` (`#timeline`, `#lesson`, `#lessons`, `#push`/`#xenon` help text), `src/workflows/prompts.ts` (`lessonDistillPrompt`, `timelineTracePrompt`, `timelineConflictsPrompt`), `src/acp/harness-permission-scan.ts` (auto-allow tool sets), `src/acp/harness-notice.ts` (`lesson` notice source), `src/command-palette.ts` (`lessons.open`), `src/compositor.ts` (`setLessonsEnabled`, `refreshLessons`), `src/loopback/surfaces.ts`, `src/loopback/surfaces/tools/index.tsx`.
- **Config compatibility:** `src-tauri/src/config.rs` does not use `#[serde(deny_unknown_fields)]`, so removing `AcpHarnessConfig.lessons` leaves user `~/.config/krypton/krypton.toml` files containing `lessons = true/false` parseable with no error.
- **Unrelated matches that MUST remain untouched:** GenUI's `Timeline` visualization block (`src/acp/genui/catalog.ts`, `src/acp/components/genui-catalog/data.{ts,css}`, `src/loopback/surfaces/genui/examples.ts`) and Mermaid's `timeline` diagram (`src/acp/harness-mermaid-fence.ts`) are chart/diagram primitives, not the removed Timeline subsystem.
- **Loopback Vite entry discovery:** `vite.loopback.config.ts` dynamically enumerates `src/loopback/entries/*.ts`, so deleting `entries/timeline.ts` cleanly drops the bundle entry without editing the Vite config.

### Alternatives considered

1. **Hide MCP tools & prompts only, keeping backend/UI code:** Rejected by user — leaves ~235 KB of dead Rust modules, loopback pages, and Xenon hooks to maintain.
2. **Delete user `.krypton/timeline/` or `~/.config/krypton/lessons/` on upgrade:** Rejected — violates Krypton's data-safety convention (specs 393/394/399). Existing markdown records stay readable on disk.

## Prior Art

| Reference | Approach | Notes |
|-----------|----------|-------|
| Anthropic — *Unhobbling agent harnesses* (Lance Martin, Dec 2026) | Remove overlapping specialized MCP tools, redundant verification rituals, and rigid policy injections as frontier models improve; keep hard security boundaries and human approvals | Direct motivation for pruning 9 bus tools and policy/nudge overhead |
| Krypton specs 393, 394, 399 (MiMo / Junie / Droid removals) | Full code removal across Rust + TS + UI + tests; never rewrite user config or delete user files on disk; keep old TOML keys harmlessly ignored | Exact data-safety and retirement pattern followed here |

**Krypton delta:** Removes both subsystems cleanly in one coordinated pass while preserving GenUI/Mermaid timeline diagrams, all remaining bus tools (handoffs, peering, artifacts, reviews, tickets, attention, computer), and all user-authored files on disk.

## Affected Files

| File | Change |
|------|--------|
| `src-tauri/src/timeline.rs`, `src-tauri/src/timeline_conflicts.rs`, `src-tauri/src/lessons.rs` | Delete |
| `src-tauri/src/lib.rs` | Remove `mod lessons`, `mod timeline`, `mod timeline_conflicts`, and IPC handlers (`list_lessons`, `timeline_*`) |
| `src-tauri/src/commands.rs` | Remove `list_lessons` and `kind == "timeline"` Xenon branch |
| `src-tauri/src/hook_server.rs` | Remove 7 `timeline_*` + 2 `lesson_*` MCP tool definitions, handlers, helper functions, lesson-enable flag/filter, `/timeline` page & `/api/timeline` JSON route, and related tests |
| `src-tauri/src/xenon.rs` | Remove `"timeline"` from `RESOURCE_KINDS`, `collect_timeline`, and timeline Xenon test |
| `src-tauri/src/config.rs`, `src/config.ts` | Remove `AcpHarnessConfig.lessons` (old TOML keys remain silently ignored by serde) |
| `src/acp/timeline.ts` (+ test), `src/acp/harness-timeline-controller.ts` (+ test), `src/acp/lessons.ts` (+ test) | Delete |
| `src/loopback/entries/timeline.ts`, `src/loopback/surfaces/timeline/` | Delete |
| `src/loopback/surfaces.ts`, `src/loopback/surfaces/tools/index.tsx` (+ test) | Remove `'timeline'` surface registration and `'lessons'`/`'timeline'` tool-group labels |
| `src/acp/lane-context.ts` (+ test) | Remove `LessonLine`, `LessonsDelta`, `diffLessons`, `PolicyDelivery.lessons`, timeline/lesson gates, legacy-pending header, and policy lines |
| `src/acp/acp-harness-view.ts` (+ test), `src/acp/harness-view-types.ts`, `src/acp/harness-view-host.ts` | Remove `timelineCtl`, lesson store/refresh/listeners, `#timeline`/`#lesson`/`#lessons` handlers, and timeline/lesson context wiring |
| `src/acp/hash-commands.ts` (+ test), `src/workflows/prompts.ts` (+ test), `src/acp/harness-prompts.test.ts` | Remove `#timeline`, `#lesson`, `#lessons` commands/prompts and `#push`/`#xenon` timeline references |
| `src/acp/review-loop.ts` (+ test), `src/acp/harness-review-loop-controller.ts`, `src/acp/inter-lane.ts` (+ test) | Remove `lessonNudge` / `REVIEW_LESSON_NUDGE` / `REDIRECT_LESSON_NUDGE` |
| `src/acp/harness-permission-scan.ts`, `src/acp/harness-notice.ts`, `src/acp/xenon-push.ts` (+ test) | Remove timeline/lesson auto-allow sets, `lesson` notice source, and Xenon timeline push/URL support |
| `src/command-palette.ts`, `src/compositor.ts` | Remove `lessons.open` palette command and `setLessonsEnabled`/`refreshLessons` hooks |
| Remaining tests (`help-overlay`, `action-button`, `lane-shell`, `prompt-dialog-send-integration`, `system-row`, `harness/examples/turn.ts`, etc.) | Update mocks/fixtures referencing removed lesson/timeline symbols |
| `docs/adr/0024-lessons-are-global-harness-held-rules.md`, `docs/0006-configuration.md`, `docs/README.md` | Mark ADR-0024 Superseded/Retired; remove `[acp_harness] lessons` from config doc; index spec 416 |

## Design

### Data Structures & API / Commands

- **Removed Tauri commands:** `list_lessons`, `timeline_settings`, `timeline_set_enabled`, `timeline_pending_count`.
- **Removed MCP tools (`krypton-harness-bus`):** `lesson_record`, `lesson_retire`, `timeline_record`, `timeline_list`, `timeline_merge`, `timeline_pending_resolve`, `timeline_conflict_list`, `timeline_conflict_record`, `timeline_conflict_checked`.
- **Removed loopback routes:** `/timeline`, `/api/timeline` (returns `404` naturally once routes are removed).
- **Removed hash commands & palette entries:** `#timeline`, `#lesson`, `#lessons`, palette `lessons.open`, `#push timeline`, `#xenon timeline`.
- **Simplified `lane-context.ts`:** `PolicyDelivery` drops `lessons: ReadonlyMap<string, string>`; `PolicyDecision` drops `lessons: LessonsDelta | null`; `LaneToolGates` drops `timeline`, `timelineAutomaticRecording`, `timelinePendingCount`, and `lessons`.

### Data Flow

```
Before:
  Turn start → composeLeadingContext()
    → injects timeline_* + lesson_* tool names, timeline policy, legacy-pending reminder,
      global lessons list (up to ~8k chars) or lesson delta
  Turn end / review / redirect → appends REVIEW_LESSON_NUDGE / REDIRECT_LESSON_NUDGE

After:
  Turn start → composeLeadingContext()
    → emits only active, remaining bus tools and concise lane policy (no timeline/lesson blocks)
  Turn end / review / redirect → no lesson nudges
```

### Data Safety

- Never delete or modify `~/.config/krypton/lessons/` or `<project>/.krypton/timeline/`.
- Never rewrite `~/.config/krypton/krypton.toml`; existing `lessons = true/false` keys are silently ignored at parse time.

## Edge Cases

- **Old `krypton.toml` with `lessons = false`:** Still parses cleanly (no `deny_unknown_fields` on `AcpHarnessConfig`).
- **Existing `~/.config/krypton/lessons/` or `.krypton/timeline/` on disk:** Untouched; users can still view/archive them manually.
- **GenUI `Timeline` component and Mermaid `timeline` diagram:** Completely unaffected — tests in `genui-catalog` and `harness-mermaid-fence` stay green.
- **Older saved transcripts with `notice.source === 'lesson'`:** If `HarnessNoticeSource` removes `'lesson'`, check `noticeSourceLabel` / `system-row` so unknown historical sources fall back gracefully (or keep string fallback safe).

## Open Questions

None — full removal and spec-first workflow confirmed by the user on 2026-12-10.

## Out of Scope

- Pruning or auditing other `krypton-harness-bus` tools (`ticket_*`, `artifact_*`, `review_*`, `attention_*`, `peer_*`, `handoff_set`).
- Changing GenUI's `Timeline` diagram component or Mermaid's `timeline` renderer.
- Changing Xenon server-side timeline support.

## Resources

- [Anthropic — Unhobbling agent harnesses (Lance Martin, 2026-12-08)](https://claude.dev/blog/unhobbling-agent-harnesses/) — motivation for removing specialized MCP tools and defensive prompt scaffolding
- [Spec 393](./0393-remove-mimo.md), [Spec 394](./0394-remove-junie-backend.md), [Spec 399](./0399-remove-droid-backend.md) — Krypton's full-removal and data-safety conventions
- [ADR-0024](./adr/0024-lessons-are-global-harness-held-rules.md) — original global-lessons architectural decision being retired
