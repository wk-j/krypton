# Harness Web Desktop Transcript — Implementation Spec

> Status: Implemented
> Date: 2026-12-06
> Milestone: M-harness-web — Harness Web
> Extends: spec 410, spec 411 · Amends: ADR-0033 (by ADR-0034)
> Extended by [spec 414](./0414-harness-web-console-style.md): the page shell left the loopback kit too. The page itself is now the `.acp-harness` root, the scroll host is its `.acp-harness__lane-body`, and the rows mount into a `display: contents` box inside it.
> Extended by [spec 417](./0417-harness-web-transcript-images.md): path-free image descriptors and authenticated retained-raster chunks; local markdown path resolution remains disabled.

## Problem

Harness Web draws its own transcript: React rows, its own markdown renderer (`src/web/markdown.tsx`), its own activity grouping and a lazy tool-detail panel. It looks and reads differently from the desktop harness. Every row kind the desktop gains (usage, notice, system command, fs review, question, execution card) has to be ported again to the web, or the web shows it as plain text.

## Solution

The transcript pane in Harness Web mounts the desktop row components themselves: `createTranscriptRow()` from `src/acp/components/transcript/rows.ts`, inside a `.acp-harness` stage. This is how the spec 381 gallery already mounts production rows in a browser.

- **Data:** a new read-only control op, `lane.items`, returns the lane's recent `HarnessTranscriptItem`s through an explicit field allowlist.
- **Streaming:** the page keeps the spec 208 stream contract it already uses. It takes a snapshot at boundaries, appends chunks to the live row in between, and seals the row on `stop`.
- **Theme:** a second new op, `app.theme`, gives the page the desktop's resolved theme and font, so rows paint in the user's real colours. Since spec 414 the whole page reads it, so its `[font] family` is every font on the page.

**Phase 0 comes first:** one sanitised `marked` path. The desktop rows' sealed markdown is not sanitised today (see Research). Fixing it is a prerequisite for putting those rows on the web, and it is a security fix for the desktop on its own.

Everything else from specs 410 and 411 stays as it is: the roster, composer, permission prompt, lane controls, diff stat and keys. Only the transcript pane changes.

## Research

**The rows already run in a browser.** The spec 381 gallery (`src/loopback/surfaces/harness/stage.ts`) does exactly this:
- It mounts production rows with `lane: null` and `resolveLocalImages: false`, through a kit `Island` that React never reaches into.
- It themes them from `/harness-gallery/theme.json` via `applyKryptonTheme()`.
- Its entry (`dist/app/harness.js`) is 244 KB plus shared chunks.

So bundling the rows, `harness-markdown.ts`, highlight.js and the row stylesheets outside the Tauri webview is proven.

**`lane: null` is enough for the rows.** Rows touch `props.lane` in three places only, and every one already handles null:
- **AssistantRow** mirrors its streaming parser onto the lane (`if (next.lane)` at assistant-row:314) and applies coordinator provenance (`:165`).
- **The rail** receives `lane` as an optional input.
- **The `Transcript` container** needs a full `HarnessLane` (`seenTranscriptIds`, `current*Id`, `transcriptWindow`). The web does not use it. It runs its own keyed `reconcile()` over `createTranscriptRow()`, which is what `Transcript` does inside.

**Tauri is imported but not called.**
- `harness-markdown.ts` imports `convertFileSrc` from `@tauri-apps/api/core`. It calls it only when `resolveLocalImages` is true. The gallery proves the import is harmless in a browser.
- No row component imports Tauri directly.

**Rows are paint-only.**
- Desktop interactions belong to `AcpHarnessView`: hint keys, tool expand, the Execution Inspector, GenUI panels, annotations and follow-up clicks. Rows never own live controls (CLAUDE.md constraint 10).
- On the web, interaction stays where spec 411 put it: in web-layer React (`PermissionPrompt`, lane controls).
- **Tool rows draw their output inline** (sections, diffs, git renderings, execution card). The full retained `ToolPayload` is therefore the detail, and the web no longer needs `lane.tool_detail`.

**There is no pure reducer from events to transcript.**
- Item assembly from canonical LaneEvents (ADR-0031) lives inside `AcpHarnessView`. Rebuilding items in the browser from events would mean forking that logic.
- So the wire carries the **finished items**, projected and allowlisted. This keeps one owner of item assembly.

**The desktop's sealed markdown path is not sanitised (blocker, found while researching).** `AssistantRow.paintSealed()` (assistant-row:259-270) and `rerenderAssistantMarkdownWithMarked()` (harness-markdown:227-243, the table fallback at seal) assign `md.parse(item.text)` to `innerHTML`; peek thought (`renderPeekThoughtMarkdown`) does the same. The comment says "already parsed and sanitised", but nothing sanitises: `marked@17` passes raw HTML and `javascript:` hrefs through unchanged (verified: `<img src=x onerror=…>`, `<meta http-equiv=refresh>`, `<style>` and `[x](javascript:…)` all come out verbatim). Only the streaming path (smd, text nodes) is safe. A row painted cold — a restored or reloaded transcript, the gallery, and **every row of this page's first snapshot** — takes the unsafe path. On the desktop `tauri.conf.json` has `"csp": null`, so an inline handler in agent text runs with Tauri IPC. On the web origin CSP `script-src 'self'` stops handlers and `javascript:`, but `<style>` (style-src allows inline) can restyle the page to spoof the permission prompt and `<meta http-equiv=refresh>` can navigate the tab away. So this spec cannot ship on the current renderer; Phase 0 fixes it for both surfaces.

**What the desktop item carries that must not cross the wire.**
- **`markdownHtml` and `markdownSource`:** an HTML string, rebuilt on the web from `text`.
- **`images`, `pendingImagePaths` and `imageOverflow`:** local paths and bytes.
- **`uiFences`:** compiled GenUI.
- **`svgFences`:** rebuilt from `text` by `decorateSvgFences` at seal.
- **View state:** `subagentExpanded`, `executionTarget`, `remoteCommandTarget`, stream counters, `resourcesScanned`.
- **Desktop-only feature:** `annotations`. (`followUps` was excluded too at first; see Implementation notes.)

**Size bounds already exist.**
- `HARNESS_TRANSCRIPT_CAP = 300` items per lane.
- Tool diffs are retained at most 8 files × 16 KiB per side (`harness-tool-retention.ts`).

**Alternative ruled out:** loading the desktop harness's whole `AcpHarnessView` in the browser. It is welded to Tauri `invoke`/`listen`, owns ACP clients, and would make the web page a second harness — the thing ADR-0032 forbids.

## Prior Art

| App | Implementation | Notes |
|-----|---------------|-------|
| VS Code (web / Codespaces) | The same workbench UI code runs in the desktop shell and the browser; a platform layer swaps native services for remote ones | Same idea: one component tree, a data seam underneath |
| Zed (collab) | Guests render the host's buffers with the same editor view; the host is the only owner of state, guests get projected snapshots plus ops | Matches "Krypton owns items; the web gets a projection" |
| Krypton spec 381 gallery | Production rows mounted in the loopback app via `Island` | The direct precedent in this repo |

**Krypton delta:**
- Same as convention: one renderer, many surfaces.
- Different: the web page never owns item state. It reads a projection, and rows stay paint-only. Interaction stays in the web layer behind ADR-0033's allowlist.

## Affected Files

| File | Change |
|------|--------|
| `src/acp/harness-markdown.ts` (+ test) | Phase 0: `markdownToSafeHtml(text)` and `sanitizeMarkdownTree(root)` — element and attribute allowlist applied to every marked output before it reaches the DOM |
| `src/acp/components/assistant-row/index.ts`, `src/acp/lane-peek.ts` | Phase 0: `paintSealed`, the seal table fallback and peek thought go through `markdownToSafeHtml` |
| `src/acp/control-transcript-items.ts` (+ test) | New. `projectItem(item)` is the allowlist projection: it clips text, redacts artifact writes, and drops excluded fields |
| `src/acp/acp-harness-view.ts` | New `lane.items` case returning `{ items, live }` |
| `src/acp/control-bridge.ts` | `app.theme` answered by the bridge itself (not harness-targeted) from `get_theme` and `get_config().font` |
| `src-tauri/src/control.rs` | `ADVERTISED_OPERATIONS` += `lane.items`, `app.theme` |
| `src-tauri/src/bin/krypton-web.rs` | `WEB_OPERATIONS` += `lane.items`, `app.theme`; `lane.transcript` and `lane.tool_detail` stay allowed for older pages, but the page stops calling them; tests updated |
| `src/web/desktop-transcript.ts` (+ test) | New, vanilla. `DesktopTranscript` keeps a keyed row map, `reconcile()`, `appendChunk()`, `sealLive()` and `dispose()` |
| `src/web/transcript.tsx` | Becomes a thin `Island` host for `DesktopTranscript`, plus the empty and loading states |
| `src/web/app.tsx` | Uses `lane.items` and `app.theme`; stream handling feeds `DesktopTranscript`; the `e` expand key is dropped (rows draw output inline) |
| `src/web/store.ts` | `WebTranscriptItem`, `displayRows` and the activity grouping are removed; `WireItem` is added |
| `src/web/markdown.tsx`, `src/web/tool-detail.tsx` (+ tests) | Deleted (replaced by the desktop rows) |
| `src/web/web.css` | Drops the old row, markdown and tool styles; adds the `.harness-web__stage` scroll host |
| `src/web/main.tsx` | Imports `styles/materials.css`, `styles/harness-shared.css` and the layer order (as the gallery does) |
| `src/loopback/kit/lib/krypton-theme.ts` | Splits out `applyKryptonThemePayload(payload)` so the web can apply a payload it fetched itself |
| `docs/0410`, `docs/0411`, `docs/0175`, `docs/0004`, `docs/README.md`, ADR-0033 | Cross-references; ADR-0034 added |

## Design

### Phase 0 — one sanitised marked path (desktop and web)

Every place a harness row turns `marked` output into DOM calls one function:

```ts
// src/acp/harness-markdown.ts
/** marked → <template> → sanitizeMarkdownTree → innerHTML string. Never throws; falls back to escaped text. */
export function markdownToSafeHtml(text: string): string;
/** In place: unknown elements → their text; attributes outside the allowlist dropped; href/src through sanitizeHref/sanitizeSrc. */
export function sanitizeMarkdownTree(root: ParentNode): void;
```

- **Elements kept** (what marked GFM and highlight.js emit): `p h1–h6 ul ol li blockquote pre code span em strong del a img table thead tbody tr th td hr br input`.
- **Elements dropped with their content:** `script style iframe object embed`.
- **Every other element** (`meta link base form button textarea select svg math …`) is replaced by its text content.
- **Attributes kept:** `href src alt title class align start`, plus `type checked disabled` on `input`, and only when `type="checkbox"` (task lists).
- **Everything else is dropped,** including `style`, `id` and every `on*`.
- `href` goes through the existing `sanitizeHref`, and `src` through `sanitizeSrc`.
- **Callers:** `paintSealed`, `rerenderAssistantMarkdownWithMarked` and `peekThoughtMarkdownHtml`. The cached `item.markdownHtml` is therefore always sanitised output, so the "already sanitised" comment becomes true.
- **Rendering:** unchanged for normal markdown. SVG and mermaid fences still render through `decorateSvgFences` as `<img data:>`, because they are built from `text` after sanitising.
- **Figure cards on the web:** `DesktopTranscript` answers the card's own controls as the desktop does (specs 283, 294): the preview opens the shared image viewer (`HarnessImageViewer`, mounted on `document.body`; also used for raster images since spec 417), Source / Preview flips `showSource` and updates the row, Copy writes the fence source and reports through the page notice. While the viewer is open its keys (`=`/`-` zoom, `0` fit, `1` 100%, `hjkl` pan, `s` source, `Esc` close) are one modal binding on the page keymap, so the page's own keys pause.
- **Phase 0 stands alone:** it is a desktop security fix and can land before the rest of this spec.

### Data Structures

```ts
// src/acp/control-transcript-items.ts
/** The allowlisted wire shape: a HarnessTranscriptItem minus every excluded field. */
export type WireItem = Pick<HarnessTranscriptItem,
  'id' | 'kind' | 'text' | 'createdAt' | 'status' | 'steer' | 'voice'
  | 'tool' | 'toolStartedAt' | 'toolEndedAt' | 'permission' | 'question'
  | 'fsActivity' | 'fsReview' | 'interLane' | 'providerError' | 'usage'
  | 'notice' | 'systemCommand' | 'telegramProvenance' | 'replyingToLaneMail'
  | 'artifact' | 'review' | 'resources' | 'resourceOverflow'>;

export interface LaneItemsReply {
  readonly items: readonly WireItem[];          // oldest → newest
  readonly live: {                              // lane.current*Id at the moment of the snapshot
    readonly user: string | null;
    readonly assistant: string | null;
    readonly thought: string | null;
  };
  readonly truncated: boolean;                  // older items were left out
}

export const ITEM_TEXT_LIMIT = 64 * 1024;       // per text field, head kept
export const ITEMS_BYTE_BUDGET = 2 * 1024 * 1024; // whole reply; oldest dropped first
```

`projectItem()` builds a new object field by field. It never spreads the source item, so a field added to `HarnessTranscriptItem` later stays off the wire until someone adds it here on purpose; a test enforces that. Inside it:
- `tool` reuses spec 411's artifact redaction: an artifact write keeps only `artifactRedaction` and its content is dropped.
- Tool section text is clipped to `TOOL_DETAIL_TEXT_LIMIT`.

### API / Commands

| Operation | Params | Reply | Target |
|-----------|--------|-------|--------|
| `lane.items` | `{ lane, limit? = 120 }` (1–300) | `LaneItemsReply` | harness (by lane) |
| `app.theme` | `{}` | `{ theme: ResolvedTheme, font: FontConfig }` (the same payload as `/harness-gallery/theme.json`) | bridge |

Both are read-only. Neither carries file contents, image bytes or HTML. Since spec 417, `lane.items` includes path-free `imagePreviews`; bytes are fetched separately through bounded `lane.image` reads.

### Data Flow

```
1. Page ready / SSE gap / lane switch
   → app.theme (once per ready; again on visibilitychange→visible)
   → lane.items {lane, limit:120}
   → DesktopTranscript.replace(reply): dispose all rows, reconcile fresh.
     A row is mounted with streaming=true iff its id is in reply.live.
2. SSE chunk (assistant / thought / user text) for the selected lane
   → DesktopTranscript.appendChunk(kind, text): live item.text += text
   → row.update({...props, item, streaming:true})   // LiveComponent.appendChunk paints only the new text
   No live row for that kind yet → step 3 (snapshot) brings it.
3. Boundary event (tool_call, tool status, permission_*, question, stop, …)
   → lane.items {lane, limit:30} (coalesced, one in flight)
   → DesktopTranscript.mergeTail(reply):
       for each tail item: row exists → if its id is no longer live, row.seal(props); row.update(props)
                           new id    → createTranscriptRow(props), insert in order
       ids older than the tail are never touched (sealed rows are static, constraint 10)
4. stop → step 3, then sealLive(): seal every row still marked live.
5. Lane switch or page hidden → dispose() every row (releases parsers, spinners, listeners).
```

Rows are created with `lane: null`, `projectDir` from `harness.list`, `resolveLocalImages: false`, and `isNew: false` on the first snapshot (no enter animation for history) and `true` after it.

### Keybindings

No new keys. `e` (expand all activity) is removed: tool rows draw their output inline, as on the desktop. Every other spec 410/411 key is unchanged.

### UI Changes

```
.harness-web__stage            ← React-owned scroll host (Island host)
  .acp-harness                 ← stage root, the gallery's scoping
    .acp-harness__lane-body    ← rows are direct children, desktop DOM unchanged
```

- The page shell (roster, status line, composer, overlays) stayed on the loopback kit and `DESIGN.binance.md`; spec 414 moved it to the desktop parts as well.
- The transcript stage paints in Krypton Console (`DESIGN.md`) from the theme `app.theme` returns. This is the same split the spec 381 gallery uses.
- Auto-scroll sticks to the bottom unless the user has scrolled up, as today.
- Desktop hint legends that a row paints (for example the execution hint) are hidden with one rule scoped to `.harness-web__stage`, because the web has no hint mode.
- While the selected lane is `busy` and the event stream is live, a steady green lamp with `Processing…` sits above the composer, even before any transcript chunk arrives. It disappears when the lane leaves `busy` or the stream disconnects; permission and peer waits keep their distinct status labels.

### Implementation notes (deviations from the approved text)

- **The allowlist is a little wider.** It also keeps harmless inline formatting that agents write as raw HTML: `b i u s sub sup kbd mark small`, with no attributes beyond the allowlist. Besides the elements listed above, it drops with their content: `template noscript title frame frameset`.
- **Phase 0 covers every `md.parse` site under `src/acp/`.** That adds three sites to the ones named above: Live Assist (`live-assist-markdown.ts`), the off-screen seal capture in `acp-harness-view.ts`, and lane mail (`inter-lane-row`). `harness-markdown-sanitize.test.ts` fails if a new `md.parse(` call appears outside `harness-markdown.ts`.
- **Field exhaustiveness is checked at compile time.** `EXCLUDED_FIELDS` sits next to `PROJECTED_FIELDS`, and a type assertion makes `tsc` fail when `HarnessTranscriptItem` gains a field that neither list names.
- **Stream handling:**
  - `thought_chunk` is appended to the live thought row, as well as message chunks.
  - A chunk carrying `parentToolId` (a subagent's) is skipped, because only a snapshot updates its tool card.
  - `tool_call_update` also triggers a tail read.
  - A chunk with no live row triggers a tail read instead of being dropped.
- **Agent links:** a click is delegated at the stage. `http`, `https` and `mailto` links open in a new tab (`noopener`). Anything else stays inert, so the page never navigates away.
- **Theme:** `app.theme` is read again on `ready` and whenever the tab becomes visible.
- **Bundle size:** `web.js` is 1.4 MB (457 KB gzip). Most of that is highlight.js with every language, the same as on the desktop. Mermaid and its diagram types load as lazy `chunks/`, which the asset extraction already serves.
- **Follow-ups (spec 323) on the web**, added after the first cut, which had left them off the wire:
  - **On the wire:** `followUps` is now projected, with `hintLabel` always null, because the hint label belongs to the desktop's hint layer.
  - **Arrival:** follow-ups arrive seconds after the seal. `patchFollowUps` publishes a new `follow_ups` control event (`{ itemId }`), and the page re-reads the tail on it.
  - **Rendering:** the row's rail is synced alone through `AssistantRow.syncFollowUps()`, the same call the desktop makes, so the sealed row is not repainted.
  - **What a click does, delegated at the stage:**
    - `prompt` sends to the lane (`lane.send`); its paste icon fills the composer instead.
    - `open` opens an http(s) URL in a new tab.
    - `run` copies the command, because the web cannot run it.
  - **Keyboard:** `f` opens the shared Switcher with the latest reply's follow-ups. A prompt is listed twice: once to send, once to paste.
- **Tests added:** `harness-markdown-sanitize.test.ts`, `control-transcript-items.test.ts` and `src/web/desktop-transcript.test.ts`.

## Edge Cases

- **Chunk for a row the page has not mounted** (a stream started between snapshots): dropped. The next boundary snapshot brings the item with its full text.
- **Chunk after the snapshot already included it:** `live` marks which rows take appends. A row whose item came in sealed never takes chunks, so text is not doubled.
- **Lane restarted or closed while open:** `lane.items` returns `not_found`. The pane shows "Lane is gone" and keeps the roster (as spec 411).
- **Item removed on the desktop** (a steer that missed and was re-queued): `mergeTail` disposes rows whose id is inside the tail window but missing from the reply.
- **Very large tool output:** clipped by `ITEM_TEXT_LIMIT` and `TOOL_DETAIL_TEXT_LIMIT`. Over the byte budget, the oldest items are dropped and `truncated` is set. The pane shows "Older history is in Krypton".
- **Assistant markdown with raw HTML:** streaming-markdown writes it as text nodes. Every sealed or cold path goes through `markdownToSafeHtml` (Phase 0). SVG and mermaid fences become inert `<img src="data:…">`. CSP (`script-src 'self'`, `img-src 'self' data: blob:`, `object-src`, `base-uri` and `form-action` all `'none'`) is the second layer on the web origin (ADR-0034, amended for browser-owned raster Blob URLs by spec 417).
- **A markdown image with an `https:` URL:** sanitiser keeps it, and the web CSP `img-src 'self' data: blob:` blocks the load, so there are no tracking pixels. The desktop behaviour is unchanged.
- **Local image references in markdown:** `resolveLocalImages: false`, so they render as their alt-text fallback. `convertFileSrc` is never called.
- **Theme changed on the desktop while the page is open:** re-applied on the next `ready` or visibility change. There is no push (`theme-changed` is not on the control stream).
- **Older Krypton** without `lane.items` (the web bundle is newer than the app): the page reports `unsupported operation` with the hint "Update Krypton". There is no fallback renderer. Keeping two renderers is what this spec removes.

## Open Questions

None. Resolved while writing:
- **Reuse `Transcript` with a synthesized `HarnessLane`?** No. A custom keyed reconcile over `createTranscriptRow()` needs no fake lane state.
- **Keep the React renderer as a fallback?** No (see Older Krypton above).

## Out of Scope

- GenUI panels, the Execution Inspector, annotations and hint mode on the web.
- Transcript raster images were outside this spec's original scope; [spec 417](./0417-harness-web-transcript-images.md) adds retained-image previews without enabling local markdown image resolution.
- Answering questions (`question` rows) from the web. Spec 413 adds this with a separate prompt; the rows stay display-only.
- **Other desktop surfaces that assign `md.parse()` to `innerHTML`** follow the same unsanitised pattern under `"csp": null`: `agent-view.ts`, `inline-ai.ts`, `file-manager-ai.ts`, `markdown-view-ai.ts`, `markdown-view.ts` and `review-board/render.ts`. `markdownToSafeHtml` is the fix for them too, but that is a separate change.
- Lane chrome (header, footer, rail) from the desktop. The web keeps its own roster and status line.

## Resources

- [VS Code — Visual Studio Code for the Web](https://code.visualstudio.com/docs/editor/vscode-web): one workbench codebase across desktop and browser behind a platform seam.
- [Zed — Collaboration](https://zed.dev/docs/collaboration): the host owns state, guests render the same views from replicated state.
- Krypton spec 381 (`docs/0381-harness-component-gallery.md`): production rows in a browser, the theme payload, and stylesheet scoping.
- Krypton spec 301/302: the row kernel contract (`readDeps`, `seal`, `reconcile`).
- Krypton spec 208: the Live Assist stream contract (snapshot plus chunk appends).
