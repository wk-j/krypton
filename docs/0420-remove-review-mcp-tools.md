# Remove Review MCP Tools — Implementation Spec

> Status: Implemented
> Date: 2026-12-11
> Milestone: M-ACP — Harness convergence
> Supersedes the MCP contracts in specs 146, 160, 162, 211, and 300; retains Review thread and archive support.

## Problem

Remove five specialized MCP tools: `mark_review_priority`, `review_outcome`, `review_new`, `review_register`, and `review_cancel`. Removing descriptors alone would leave prompts requesting unavailable tools, permission auto-allow entries, and a broken Review thread Guide completion path.

## Solution

Remove the five tools end to end, including dispatch, tool-only handlers, policy injection, and tool-specific tests. Keep ordinary peer review, harness-managed `#review pass` recording, existing Review Boards, and user-started Review threads. Remove the optional `board` modes of `#review` and `#review pass`; their summaries remain in turn text. Review threads keep host-issued bundles and complete through a host-owned turn-end finalization, without a replacement MCP tool.

## Research

- `src-tauri/src/hook_server.rs` owns descriptors, dispatch, categories, project-backed gating, tool-only event round trips, and the Review Board registry.
- Registry methods are not all tool-only: `review_new_for_thread`, `cancel_review_for_thread`, and `refresh_review` reuse allocation, cancellation, and registration internally. Removing those primitives would break non-MCP consumers.
- `src/acp/lane-context.ts` advertises `mark_review_priority` and `review_outcome`; `harness-permission-scan.ts` auto-allows them.
- `review.ts`, `review-loop.ts`, `polly.ts`, `salty.ts`, and `review-thread.ts` instruct lanes to call the tools.
- `AcpHarnessView` listens for the two reporting tools. `recordReviewOutcomeFor` also has a live producer in `HarnessReviewLoopController`, so the quality store and matrix are not dead code.
- Review threads currently require the `registered` event to mark their Guide ready. `refreshReview` updates counts but does not complete that frontend transition; merely deleting the Guide's registration instruction is insufficient.
- `mark_review_priority` supplies the per-lane review-priority store and its roll-up. Remove the producer-exclusive store, controls, and priority-specific rendering while preserving ordinary diff navigation and unrelated priority concepts.
- Removing priority-only telemetry fields/events changes the snapshot schema from v4 to v5; the bundled dashboard consumes v5. Old snapshots are not migrated.
- Existing pending-review cleanup cancels unregistered bundles at turn end. Thread finalization must finish before this cleanup and before an idle transition can start another turn.

## Prior Art

| Reference | Pattern |
|-----------|---------|
| Krypton spec 416 | Remove tools, prompt nudges, wiring, and dead code together; preserve user-authored files |
| Krypton specs 145 and 300 | Peer orchestration and concise turn-text synthesis remain useful without a generated Board |
| Existing Review thread flow | The host already issues and owns the bundle; the lane only needs the file path |

**Krypton delta:** This is internal API retirement, not a new interaction pattern. No external market research is needed.

## Affected Files

| Files | Change |
|-------|--------|
| `src-tauri/src/hook_server.rs` | Remove five tool schemas, dispatch branches, classifications, tool-only handlers/payload helpers/constants, and corresponding tests; retain internally used registry operations |
| `src-tauri/src/commands.rs` | Reuse the validated Review registry refresh/finalization path for host-owned Guide completion |
| `src/acp/lane-context.ts` and tests | Remove tool advertising and policy reminders |
| `src/acp/harness-permission-scan.ts`, `harness-view-types.ts`, and permission tests | Remove retired tool identities and any now-unused review permission family |
| `src/acp/acp-harness-view.ts` and tests | Remove reporting listeners/handlers and priority-only wiring; finalize thread Guides before pending cleanup |
| `src/acp/review.ts`, `review-loop.ts`, `harness-review-loop-controller.ts`, and tests | Remove Board-mode parsing/prompt branches; keep text summaries and automatic pass-round recording |
| `src/acp/review-thread.ts` and tests | Instruct Guide turns to write the issued file without MCP registration |
| `src/acp/polly.ts`, `salty.ts`, and their callers' tests | Remove self-report tool instructions; retain review synthesis |
| Review-priority store and consumers in diff, compositor, view bus, and workspace footer | Remove producer-exclusive state, transport, shortcuts, gauges, and overlays; retain ordinary diff behavior |
| `src/loopback/surfaces/tools/tools.test.tsx` | Replace retired-tool fixtures with supported tools where the test concerns generic rendering |
| Current architecture/data-flow docs, command help, and `docs/README.md` | Document retirement and updated Guide lifecycle; preserve old specs as history |

Resolve exported-symbol references with LSP before changing their signatures or removing them. Shared worktree changes outside this removal remain untouched.

## Design

### MCP contract

1. None of the five names appears in `tools/list` for any harness capability combination or the generated tools reference.
2. Direct calls with an old tool name fail through the existing unknown-tool path. They cannot emit events, allocate bundles, record outcomes, or grant write permissions.
3. No aliases, tombstone tools, fallback dispatch, or replacement MCP tools.
4. Newly generated lane context and workflow prompts never request these calls.

### Review commands and historical content

- `#review` still fans out through `peer_send` and synthesizes into turn text.
- `#review pass` retains its loop, stop rules, structured result parsing, and host-recorded quality matrix rows.
- Retire the reserved `board` option in both commands and remove it from help/completion. A legacy invocation must produce an explicit unsupported-mode message, not silently review a different subject or interpret `board` as a lane.
- Preserve `.krypton/reviews/`, `.krypton/review-threads/`, existing transcript cards, Board parsing/reading/responding, archive browsing, and publication of existing bundles.

### Host-owned Review thread completion

1. The user starts or retries a Review thread. Existing host code issues its pending bundle and a Guide turn containing the snapshot and issued `review.md` path.
2. The lane writes the Guide using its ordinary edit tool. Existing issued-directory write confinement remains in effect.
3. On successful Guide-turn completion, the host validates the issued document through the existing safe registry/file validation path. A frontmatter-only seed is not a completed Guide.
4. Successful finalization performs the existing registered transition, updates the card and thread phase, and preserves first-registration-only auto-push behavior. It must not depend on an agent reporting completion or on a tool adapter exposing modified-file metadata.
5. Cancellation, turn failure, an unwritten seed, or failed validation closes the pending write grant and marks the Guide failed, preserving the snapshot and authored content for Retry Guide.
6. Finalization is awaited before pending cleanup or idle re-entry. A completion from an obsolete Guide must not mark a newer retry ready.

## Edge Cases and Verification

- Old tool calls: reject all five without side effects; assert descriptor absence across project-backed and non-project harnesses.
- Lane context with and without peers: no retired policy/tool names; peering and attention remain advertised.
- Ordinary review and pass loop: summaries still work; pass rounds still populate the quality matrix; no prompts call removed tools.
- Legacy Board-mode invocations: explicit unsupported-mode result.
- Review thread: completed Guide becomes ready once; untouched seed, failed/cancelled turn, invalid file, retry, and stale completion cannot falsely enable approval.
- Existing Board bundles/cards: still open and responses still persist; no data deletion or migration.
- Diff: normal hunks remain visible and navigable after priority-only features are removed.
- Run `npm run check`, the changed modules' and affected callers' focused Vitest files, and filtered Rust tests for tool catalog/dispatch and thread registry safety. Verify changed UI surfaces in the actual app when runtime access is available; report any visual verification limit.

## Open Questions

None for this proposal. Approval includes retiring agent-composed Board modes while preserving host-managed Review threads and historical Boards.

## Out of Scope

Other MCP tools, peer messaging, attention triage, ticket workflows, HTML artifacts, unrelated diff features, deleting historical data, and automatic commit/push.

## Resources

N/A — internal removal. Ground truth: the source paths above and specs 145, 146, 160, 162, 211, 270, 276, 300, and 416.
