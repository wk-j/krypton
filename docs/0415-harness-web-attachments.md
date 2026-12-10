# Harness Web Images & File Attachments — Implementation Spec

> Status: Implemented
> Date: 2026-12-10
> Milestone: M-harness-web — Harness Web
> Extends: [spec 410](./0410-harness-web.md), [spec 411](./0411-harness-web-v2.md), [spec 412](./0412-harness-web-desktop-transcript.md), [spec 414](./0414-harness-web-console-style.md) · Amends: ADR-0033 (by [ADR-0037](./adr/0037-harness-web-may-send-images-and-attachments.md))
> Extended by [spec 417](./0417-harness-web-transcript-images.md): sent and retained transcript images now use authenticated previews; the composer/send contract here is unchanged.

## Problem

Harness Web can only send plain text prompts. `lane.send` refuses `images` for `control_api` callers (spec 372 restricted them to `prompt_dialog`), neither `krypton-web` nor `control.rs` accepts payloads above Axum's 2 MiB default limit, and the web composer has no paste, drag-and-drop, file picker, or staging strip for images or files. Users must switch back to Krypton whenever they want to share a screenshot, log, or document with a lane.

## Solution

Add image and file attachment staging to the Harness Web composer (paste, drag-and-drop, and file picker) and teach `lane.send` to accept validated `images` and `files` over `/control/v1/operations`. Both `krypton-web` and `control.rs` raise the body limit to 32 MiB on their operation POST routes only. Before emitting `acp-control-request` to the Tauri webview, `control.rs` decodes, validates, magic-sniffs images, and writes all attachments to private temp directories under `/tmp`, replacing raw base64 with tiny Rust-minted descriptors so multi-megabyte payloads never travel through `WKWebView::evaluateJavaScript` and callers can never inject arbitrary local paths. `AcpHarnessView` delivers images as ACP `image` blocks, small UTF-8 text files as embedded `resource` blocks (when the lane supports embedded context, except `fx`), and all other files as `resource_link` blocks, while recording path-free/byte-free attachment metadata on `UserRow` so sent prompts never appear blank on Harness Web.

## Research

- **Existing image path in desktop (`src/acp/acp-harness-view.ts`):** Desktop stages up to `MAX_STAGED_IMAGES = 4` images (`MAX_IMAGE_BYTES = 5 MiB` each), saves them via `save_temp_image` into `/tmp/krypton-prompt-images/`, builds ACP `image` blocks `{ type: 'image', data, mimeType, uri }` in `buildUserBlocks()` (:9019), and attaches them to the user transcript row (`attachUserPromptImages` :14881).
- **`lane.send` caller gate (`acp-harness-view.ts:721-744, 2452-2494`):** `controlImages()` already validates and delivers `images` for `caller.source === 'prompt_dialog'` (spec 372), allows empty text when images are present, rejects images on remote Harnesses (`remoteRuntimeId !== null`), and queues them in `lane.queuedPrompts`. For `control_api`, `images` is currently rejected.
- **Axum body limit trap (`control.rs:601`, `krypton-web.rs:236`):** Neither router configures `DefaultBodyLimit`, so Axum's default 2 MiB cap rejects even a single 2 MiB PNG (~2.7 MiB base64). Raising `DefaultBodyLimit::max(32 MiB)` on `/api/op` and `/control/v1/operations` only keeps all other routes at 2 MiB.
- **WKWebView IPC bottleneck (`control.rs:275`):** `control.rs` forwards control requests via `app.emit("acp-control-request", ...)`, which serializes JSON through `evaluateJavaScript`. Pushing 4 × 5 MiB base64 (~27 MiB) through `emit()` risks stalling the Tauri UI. Materializing attachments to `/tmp` in Rust first shrinks the emitted event to < 1 KB and lets the frontend read images through the existing binary `read_image_file` command (`commands.rs:1129`, using `tauri::ipc::Response`) and small text files through a scoped temp reader.
- **Magic-byte sniffing already exists in Rust (`src-tauri/src/acp.rs:1646`):** `crate::acp::sniff_image_magic(&bytes)` already accepts PNG/JPEG/GIF/WebP only and ignores declared MIME types.
- **ACP file encoding (ACP spec & local Zed reference `/Users/wk/Source/zed/crates/agent_ui/src/message_editor.rs:2205-2246`):** Every ACP agent accepts `text` and `resource_link` blocks; agents advertising `embeddedContext` also accept embedded `resource` text blocks. Zed sends text attachments as `ContentBlock::Resource` when `supports_embedded_context` is true, and falls back to `ContentBlock::ResourceLink` otherwise. In Krypton, `fx` treats every resource URI as an `AGENTS.md` target (spec 359, `acp-harness-view.ts:9040`), so `fx` always gets `resource_link`.
- **Desktop styling & test rails (`staging-strip.css`, `harness-shared.css`, `console-markup.test.tsx`, `styles-ownership.test.ts`):** Desktop already defines `.acp-harness__staging`, `.acp-harness__staged-*`, and `.acp-harness--drag-over`. Any new `acp-harness__*` classes emitted by `src/web/` must live in a desktop sheet inside `@layer krypton.component` and be listed in that component's `def.blocks`.
- **Blank user-row problem at implementation time:** ADR-0034 originally excluded outbound image bytes and local image paths. Attachment metadata solved empty image/file-only rows; spec 417 later added retained-image previews through a separate authenticated operation.
- **Mention fan-out edge case (`acp-harness-view.ts:2676`):** `tryMentionFanOut` refuses images and silently flashes a chip instead of erroring. `lane.send` with attachments + a leading `@Lane` should return `invalid_request` explicitly so the web user sees the error and keeps their staged draft.

### Alternatives considered

1. **Send raw base64 all the way through `app.emit("acp-control-request")`:** Rejected — up to ~27 MiB through `WKWebView::evaluateJavaScript` stalls the desktop UI and forces duplicate decoding/validation in TS.
2. **Add a separate `/api/upload` multipart endpoint + upload-ID store:** Cleaner for huge streaming uploads, but adds a stateful upload registry, TTL cleanup, and a new proxy route outside `/api/op`. For a 32 MiB loopback cap (≤ 4 images + ≤ 4 files, ≤ 5 MiB each), materializing inside `control.rs`'s existing `lane.send` path keeps one atomic operation with zero orphan-upload state.
3. **Inline base64 `resource` blobs for binary files (PDF, ZIP):** Rejected — ACP adapters vary widely on `BlobResourceContents`, whereas writing to `/tmp/krypton-prompt-attachments/` and passing `resource_link` lets every agent inspect the file with its own tools.
4. **Serve full image thumbnails back to Harness Web transcript (`GET /api/image/...`):** Deferred in this spec. Spec 417 later adds a bounded authenticated `lane.image` operation instead of a general image/file route; path-free chips remain the fallback.

## Prior Art

| App | Implementation | Notes |
|-----|---------------|-------|
| opencode Web UI | Drag-and-drop onto composer, `+` upload button, and `Cmd+V`/`Ctrl+V` clipboard image paste; staged pills appear above/in the input before send | Same three entry points (paste, drop, picker) + pre-send staging strip |
| Zed Agent Panel | `message_editor.rs` encodes images as `ContentBlock::Image` (base64 + `file://` URI), text files as `ContentBlock::Resource` when `supports_embedded_context`, else `ContentBlock::ResourceLink` | Direct ground truth for ACP block selection |
| Krypton Desktop Harness | `StagingStrip` (`[thumb name x] N images · Esc to clear`), `.acp-harness--drag-over` dashed outline, max 4 images × 5 MiB, `Esc` clears staging before leaving composer | Exact visual and keyboard conventions reused on Harness Web |
| Krypton Smart Prompt Dialog (spec 372) | Sends `images` via `lane.send`, allows empty text when images are attached, rejects remote Harnesses | Same send validation semantics |

**Krypton delta:** Matches opencode's three browser input paths (paste, drop, picker) and Zed's ACP block mapping, dressed in Krypton Console's desktop `StagingStrip` (`DESIGN.md`) with keyboard-first `u` to attach and `Esc` to clear before leaving the composer. This spec added only outbound attachment metadata; spec 417 adds authenticated retained-image chunks. Local image paths never cross that image transport.

## Affected Files

| File | Change |
|------|--------|
| `src-tauri/src/bin/krypton-web.rs` | Raise `DefaultBodyLimit::max(32 MiB)` on `/api/op` only; test large body pass-through and > 32 MiB rejection |
| `src-tauri/src/control.rs` | Raise `DefaultBodyLimit::max(32 MiB)` on `/control/v1/operations`; validate & materialize `lane.send` `images`/`files` into `/tmp/krypton-prompt-{images,attachments}/` (`0700`/`0600`) before `app.emit`; strip caller `path`; unit tests |
| `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs` | New scoped command `read_staged_attachment_text(path)` (canonicalized strictly inside `/tmp/krypton-prompt-attachments/`, max 256 KiB UTF-8) |
| `src/acp/harness-view-types.ts` | Add `StagedFile`, `PromptAttachmentSummary`; extend `QueuedPrompt.files?` and `HarnessTranscriptItem.attachments?` |
| `src/acp/acp-harness-view.ts` | Accept Rust-materialized `images`/`files` on `lane.send` for `control_api`; reject `@Lane` + attachments with `invalid_request`; build ACP `image`/`resource`/`resource_link` blocks in `buildUserBlocks()`; populate `item.attachments` |
| `src/acp/control-transcript-items.ts` | Add `attachments` to `PROJECTED_FIELDS` (path-free, byte-free metadata only) |
| `src/acp/components/staging-strip/staging-strip.css`, `index.ts` | Add `.acp-harness__staged-badge` (registered in `def.blocks`) for non-image file tiles in the staging strip |
| `src/acp/components/user-row/index.ts`, `user-row.css` (new) | Render compact `.acp-harness__user-attachments` chips for `item.attachments` (omitting image chips when desktop `ImageStrip` already paints them); register blocks in `def.blocks` |
| `src/web/attachments.ts` (+ test) | New pure/browser helper: read `File`/`Blob` → `WebStagedAttachment`, client-side PNG/JPEG/GIF/WebP magic sniff, size/count validation, `formatBytes` |
| `src/web/composer.tsx` (+ test) | Render desktop `StagingStrip` markup (image thumbnails + file badges + remove `x`), attach key/button + hidden `<input type="file" multiple>`, paste handler, `Esc` clears staged items first |
| `src/web/app.tsx` (+ test), `src/web/main.tsx`, `src/web/web.css` | Per-lane staged attachment state, root drag-and-drop with `.acp-harness--drag-over`, `u` shortcut to open file picker, pass `images`/`files` to `lane.send`, import `staging-strip.css` + `user-row.css` |
| `docs/adr/0037-harness-web-may-send-images-and-attachments.md` | New ADR amending ADR-0033 with threat model and rails |
| `docs/0175-harness-web-control-api.md`, `docs/0410-harness-web.md`, `docs/README.md` | Document `lane.send` `images`/`files` contract and index spec 415 / ADR-0037 |

## Design

### Data Structures

```typescript
// src/acp/harness-view-types.ts
export interface StagedFile {
  path: string;        // always inside /tmp/krypton-prompt-attachments/
  name: string;        // sanitized basename, e.g. "error.log"
  mimeType: string;    // e.g. "text/plain", "application/pdf"
  bytes: number;
  isText: boolean;     // valid UTF-8 without NUL bytes
}

/** Path-free, byte-free summary safe for `lane.items` (ADR-0034). */
export interface PromptAttachmentSummary {
  readonly kind: 'image' | 'file';
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: number;
}

// src/web/attachments.ts
export type WebStagedAttachment =
  | {
      readonly id: string;
      readonly kind: 'image';
      readonly name: string;
      readonly mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
      readonly bytes: number;
      readonly data: string;       // base64
      readonly previewUrl: string; // data:<mime>;base64,… for StagingStrip thumb
    }
  | {
      readonly id: string;
      readonly kind: 'file';
      readonly name: string;
      readonly mimeType: string;
      readonly bytes: number;
      readonly data: string;       // base64
    };
```

```rust
// src-tauri/src/control.rs — wire limits & materialized descriptors
const MAX_OPERATION_BODY_BYTES: usize = 32 * 1024 * 1024;
const MAX_STAGED_IMAGES: usize = 4;
const MAX_STAGED_FILES: usize = 4;
const MAX_ATTACHMENT_BYTES: usize = 5 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES: usize = 24 * 1024 * 1024;
const INLINE_TEXT_FILE_MAX_BYTES: usize = 256 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MaterializedImage {
    path: String,      // /tmp/krypton-prompt-images/<ts>-<rand>.<ext>
    mime_type: String, // magic-sniffed only
    name: String,
    bytes: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MaterializedFile {
    path: String,      // /tmp/krypton-prompt-attachments/<ts>-<rand>/<safe-name>
    mime_type: String,
    name: String,
    bytes: usize,
    is_text: bool,
}
```

### API / Commands

**Control API `lane.send` (additive, API stays 1.x):**

```typescript
// Request params from HTTP (`control_api`)
{
  lane: string;
  text: string; // may be "" when images or files is non-empty
  images?: Array<{ data: string /* base64 */; mimeType?: string; name?: string }>;
  files?: Array<{ data: string /* base64 */; mimeType?: string; name: string }>;
}
```

- Caller-supplied `path` is ignored/rejected on HTTP `control_api` (only `prompt_dialog` passes in-process `StagedImage.path`).
- Validation errors return `400 invalid_request`: too many images (> 4), too many files (> 4), item > 5 MiB, total > 24 MiB, invalid base64, non-PNG/JPEG/GIF/WebP magic bytes in `images`, empty `text` with no attachments, remote Harness (`local attachments are unavailable in a remote Harness`), or leading `@Lane` mention combined with attachments.
- **`krypton-web.rs`:** `WEB_OPERATIONS` list is unchanged (`lane.send` is already allowlisted). Only `/api/op` receives `DefaultBodyLimit::max(32 MiB)`.

**New Tauri command:**

```rust
#[tauri::command]
pub async fn read_staged_attachment_text(path: String) -> Result<String, String>
```

Canonicalizes `path`, verifies it is a regular file inside canonical `/tmp/krypton-prompt-attachments/`, checks `len <= 256 KiB`, and reads UTF-8 text. Never reads outside that temp root.

### Data Flow

```
1. User pastes image/file, drops file(s) on the page, or clicks Attach (`u`) and picks file(s).
2. Browser (`attachments.ts`) reads File bytes, magic-sniffs images (PNG/JPEG/GIF/WebP),
   enforces caps (4 images, 4 files, 5 MiB each, 24 MiB total), and stages per selected lane.
   If `lane.remote`, shows an error notice and skips staging.
3. User presses Enter (with or without text):
   app.tsx calls `op('lane.send', { lane, text, images, files })`.
4. krypton-web checks Host / Origin / session bearer / WEB_OPERATIONS (32 MiB cap on /api/op)
   and forwards the JSON body to control.rs `/control/v1/operations`.
5. control.rs validates caps, decodes base64, magic-sniffs images, sanitizes filenames,
   writes files with 0700/0600 permissions to `/tmp/krypton-prompt-{images,attachments}/`,
   replaces `params.images`/`params.files` with lightweight MaterializedImage/MaterializedFile
   descriptors, and emits `acp-control-request`.
6. AcpHarnessView reads image bytes via `read_image_file(path)` into `StagedImage[]`,
   keeps `StagedFile[]`, and calls `sendUserPrompt()` (or enqueues on busy lane).
7. `buildUserBlocks()` emits:
   - `image` block `{ type: 'image', data, mimeType, uri: file://... }` for each image
   - `resource` text block (when `file.isText && file.bytes <= 256 KiB && lane.supportsEmbeddedContext && lane.backendId !== 'fx'`)
     or `resource_link` block `{ type: 'resource_link', uri: file://..., name, mimeType, size }` for each file
   - `text` block for non-empty prompt text
8. `appendTranscript()` attaches `stagedImages` (desktop ImageStrip) and `attachments`
   (`PromptAttachmentSummary[]`). On the next `lane.items` tail read, Harness Web's
   `UserRow` renders the attachment chips and clears the lane's staged list on success.
```

### Keybindings

| Key | Context | Action |
|-----|---------|--------|
| `u` | Web page, not in an input, no modal open | Open file picker for the selected lane |
| `Cmd+V` / `Ctrl+V` | Web page / composer | Paste image or file from clipboard into staging (plain text pastes into textarea as usual) |
| `Esc` | Composer with staged attachments | Clear staged attachments (second `Esc` leaves composer, matching desktop `acp-harness-view.ts:4924`) |

### UI Changes

- **Staging strip (above `.acp-harness__input-line` inside `.acp-harness__composer`):**
  Uses desktop `.acp-harness__staging` markup from `staging-strip.css`:
  - Image tile: `.acp-harness__staged-image` > `<img class="acp-harness__staged-thumb">` + `.acp-harness__staged-label` (`name · size`) + `<button class="acp-harness__staged-remove">x</button>`.
  - File tile: `.acp-harness__staged-image` > `<span class="acp-harness__staged-badge">EXT</span>` (extension upper-cased, e.g. `LOG`, `PDF`, `TS`) + `.acp-harness__staged-label` (`name · size`) + `<button class="acp-harness__staged-remove">x</button>`.
  - Trailing `.acp-harness__staging-hint`: `N attached · Esc to clear`.
- **Attach control in `.acp-harness__composer-tools`:**
  Pressable key legend `attach u` beside `Enter send` (hidden/disabled when composer is disabled or lane is `remote`). Triggers `<input type="file" multiple hidden>`.
- **Drag-over state:**
  Root `.acp-harness.harness-web` toggles desktop `.acp-harness--drag-over` (dashed `--mat-lit` outline) on `dragenter`/`dragover` when `dataTransfer.types` includes `'Files'`.
- **Sent user row (`UserRow`, `user-row.css`):**
  Below the user text node, renders `.acp-harness__user-attachments` with compact `.acp-harness__user-attachment` chips (`[IMG] screenshot.png · 142 KB` or `[FILE] error.log · 12 KB`). On desktop, `kind === 'image'` chips are omitted when `ImageStrip` already renders that row's live thumbnails.

### Configuration

None. Limits match existing desktop constants (`MAX_STAGED_IMAGES = 4`, `MAX_IMAGE_BYTES = 5 MiB`).

## Edge Cases

- **Remote Harness (`lane.remote === true`):** Browser refuses staging with a toast; `AcpHarnessView` also enforces `invalid_request` server-side.
- **Lane does not advertise `supportsImages`:** Same as desktop and spec 372 — send proceeds (desktop flashes a warning chip).
- **SVG or spoofed `.png` file:** Browser magic-sniff classifies non-PNG/JPEG/GIF/WebP files as `kind: 'file'` (never rendered as `<img src>` in the staging strip, preventing SVG-in-img issues); Rust also magic-sniffs every `images` entry and rejects invalid bytes with `400 invalid_request`.
- **Duplicate pastes or same filename:** Each staged tile gets a unique client ID; Rust writes every attachment under its own `<ts>-<rand>` subdirectory so two `notes.txt` files never collide.
- **Path traversal in filename (`../../.zshrc`, null bytes, Windows backslashes):** Rust extracts only the final filename segment, strips control chars / leading dots / path separators, truncates to 80 chars, and falls back to `attachment.bin`.
- **Send fails (`lane_not_ready`, `queue_full`, network error):** Staged attachments and draft text stay intact so the user does not lose pasted screenshots.
- **Busy lane:** Attachments enqueue with `QueuedPrompt { text, images, files }` and drain on idle; temp files remain on disk until the session finishes.
- **Per-lane staging & lane close:** Staging state is stored in `Map<string, WebStagedAttachment[]>` keyed by `lane.displayName`; switching lanes preserves drafts/attachments, and closing a lane drops its entry.
- **Nested dragleave events:** Track a drag-enter depth counter so dragging across child DOM nodes does not flicker `.acp-harness--drag-over`.
- **Payload over 32 MiB:** Axum returns `413 Payload Too Large`; `api.ts` surfaces a clear `OperationError` notice instead of silently failing.

## Open Questions

_Resolved with the user on 2026-12-10:_ implement images (max 4) and general files (max 4, 5 MiB each, 24 MiB total), initially with path-free/byte-free attachment chips. Spec 417 subsequently permits retained raster previews through a separate authenticated operation.

## Out of Scope

- Transcript thumbnails are specified separately in spec 417. `resolveLocalImages` stays `false`, and desktop `item.images` stays off `lane.items`; path-free `imagePreviews` descriptors replace it on the wire.
- Desktop Harness drag-and-drop for non-image files (the new `StagedFile` / `UserRow` plumbing supports it cleanly later, but changing desktop drop UX is a separate spec).
- `@file` repo path autocomplete in the web composer.
- Drag-and-drop folders (directories are ignored with a notice).
- Editing or removing attachments inside an already-queued prompt.

## Resources

- [Spec 372: Prompt Dialog → Harness Lanes](./0372-prompt-dialog-harness-lanes.md) — `lane.send` image validation, empty-text rule, remote-harness refusal
- [Spec 281: Harness Inline Images](./0281-harness-inline-images.md) — magic-byte sniffing, `read_image_file`, `ImageStrip`
- [Spec 410](./0410-harness-web.md), [411](./0411-harness-web-v2.md), [412](./0412-harness-web-desktop-transcript.md), [414](./0414-harness-web-console-style.md) — Harness Web proxy, allowlist, desktop transcript, and Console styling
- [ADR-0032](./adr/0032-harness-web-is-a-react-app-on-its-own-origin.md), [ADR-0033](./adr/0033-harness-web-may-answer-permissions-and-control-lanes.md), [ADR-0034](./adr/0034-harness-web-renders-the-desktop-transcript-rows.md) — origin isolation and wire rails
- [Agent Client Protocol — Content Blocks](https://agentclientprotocol.com/) — `image`, `resource`, and `resource_link` prompt block contract
- Local Zed source `/Users/wk/Source/zed/crates/agent_ui/src/message_editor.rs` (`L2205-2246`) — ACP `Resource` vs `ResourceLink` fallback based on `supports_embedded_context`
- [opencode Web UI](https://opencode.ai/docs/) — prior art for clipboard paste, drag-and-drop, and upload button in a local coding-agent web UI
