# Harness Web Transcript Images — Implementation Spec

> Status: Implemented
> Date: 2026-12-10
> Milestone: M-harness-web — Harness Web
> Extends: specs 412 and 415. Approved on 2026-12-10; amends ADR-0034's image-byte exclusion for authenticated, retained transcript raster images.

## Problem

Harness Web previously displayed an `IMG` attachment chip after sending a screenshot, not the screenshot itself. The agent received the image, but the browser could not inspect it in the conversation. That implementation deliberately followed the image exclusion in specs 412/415 and ADR-0034; this change adds the missing capability rather than repairing CSS.

## Solution

Project path-free image descriptors with `lane.items`, then fetch only visible images through a new authenticated, bounded `lane.image` operation. Reuse the desktop `ImageStrip` and image viewer. Keep local-path resolution disabled, and never accept a path or URL from the browser as an image source.

Use bounded base64 chunks over the existing operation transport rather than adding a public file route or sending multi-megabyte payloads through Tauri IPC. The tradeoff is several requests for a large image. Reuse each desktop image's existing Blob instead of decoding its source again.

## Research (pre-implementation baseline)

- `src/acp/control-transcript-items.ts:18-36,116-123` projects attachment summaries but excludes `images`, `pendingImagePaths`, and `imageOverflow`. `projectItem()` copies only attachment kind/name/MIME/size.
- `src/web/desktop-transcript.ts:137-143,300-309` mounts rows with `resolveLocalImages: false` and gives the viewer an empty image list.
- `src/acp/components/user-row/index.ts:23-33,111-135` renders attachment chips when desktop images are absent. This explains the reported `IMG` chip.
- `src/acp/harness-images.ts:108-149,193-204` already validates raster bytes and creates a Blob URL. Retaining the same Blob reference permits bounded `Blob.slice()` reads without another full image allocation.
- `src/acp/components/transcript-row/index.ts:53-60,77-84,119-134` currently includes the image signature in row dependencies despite the child-only-update comment. Image downloads must update the owning child without repainting sealed text; implementation must repair this seam, not reach into row DOM from the web controller.
- `src-tauri/src/bin/krypton-web.rs:267-309,317-354,437-478` enforces Host/Origin/session checks and an operation allowlist. Production CSP permits only same-origin/data images; Blob previews require adding `blob:` to `img-src` only.
- Spec 415 explicitly deferred transcript thumbnails. Its IPC research rules out putting a whole image into each snapshot or control reply.
- Initial browser relay discovery failed; a separate headless WebKit browser is available for rendering verification. Fixture-backed rendering proof is distinct from a live desktop/Tauri IPC check.

### Alternatives

- **Only retain composer previews:** rejected; images would disappear on reload and images sent from desktop would remain invisible.
- **Inline base64 in `lane.items`:** rejected; repeated snapshots would duplicate bytes and consume the 2 MiB transcript budget.
- **General file endpoint or caller-provided path:** rejected; it would grant filesystem access beyond retained transcript content.
- **One whole-image operation reply:** rejected; the existing Tauri reply boundary would carry a multi-megabyte string.

## Prior Art

| App | Verified convention | Krypton decision |
|-----|---------------------|------------------|
| VS Code Chat | Images attach as context; the documented image preview can lead to Mark Up | Provide a thumbnail and inspectable preview, without adding image editing |
| Krypton desktop Harness | Raster `ImageStrip`, modal viewer, 10 MiB per image and 64 MiB retained lane budget | Reuse the same rendering, limits, and viewer keys |

VS Code's documentation establishes image inspection UX, not its transport implementation. Krypton intentionally keeps its authenticated loopback transport and keyboard-first Console styling.

## Affected Files

| Files | Change |
|-------|----------------|
| `src/acp/harness-view-types.ts`, `harness-images.ts` and image fixtures/tests | Retain the existing Blob and a content revision while live; clear them on release |
| `src/acp/control-transcript-items.ts` and its test | Add explicit, path-free wire image descriptors; keep desktop `images` excluded |
| New `src/acp/control-transcript-images.ts` and test; `acp-harness-view.ts` | Validate and serve one retained image chunk; add `lane.image` dispatch |
| `src-tauri/src/control.rs`, `src-tauri/src/bin/krypton-web.rs` and their relevant tests | Advertise/allow `lane.image`; permit image Blob URLs without widening script/connect policy |
| `src/acp/components/transcript-row/index.ts`, `user-row/index.ts`, `tool-row/index.ts`, `guardian-review-row/index.ts`, `image-strip/index.ts` and their tests/styles | Child-only image/attachment synchronization, no sealed body repaint, accessible thumbnail activation |
| New `src/web/transcript-images.ts` and test; `desktop-transcript.ts` and its test | Visibility-driven loading, URL lifecycle, shared strip/viewer integration |
| `src/web/transcript.tsx` | Pass the selected lane identity to image loading |
| `src/web/app.tsx` and its test | Let focused image controls consume Enter/Space before composer/question shortcuts |
| `docs/0175-harness-web-control-api.md`, specs 412/415, ADR-0034, new amendment ADR, `docs/README.md` | Document the approved exception and index it; remove contradictory current-contract statements while retaining historical rationale |

## Design

### Data Structures

```typescript
// Desktop only. The Blob is the same object used for URL.createObjectURL().
// Add to HarnessImage; neither field is projected directly.
blob: Blob | null;
contentId: string | null; // minted when bytes become live; replaced with new bytes

// WireItem gains a separately constructed optional field, not a spread of images.
interface WireImagePreview {
  readonly imageId: string;
  readonly contentId: string | null;
  readonly state: 'loading' | 'live' | 'released' | 'rejected' | 'missing';
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null;
  readonly bytes: number;
  readonly source: 'agent' | 'user' | 'tool';
}
// WireItem.imagePreviews?: readonly WireImagePreview[]
```

No path, desktop object URL, dedupe key, or raw rejection text crosses this image projection. Labels are generated in the browser (`Image 1`, etc.); file attachment summaries retain their existing names. Redacted artifact tool rows expose no image descriptors. Construct descriptors field by field, and account for their JSON size in the existing snapshot budget.

### API / Commands

```typescript
// POST /api/op: operation = 'lane.image'
interface ImageChunkParams {
  lane: string;
  itemId: string;
  imageId: string;
  contentId: string;
  offset: number; // integer byte offset, 0 <= offset < total bytes
}
interface ImageChunkReply {
  imageId: string;
  contentId: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  totalBytes: number;
  offset: number;
  data: string; // base64 of at most 256 KiB raw bytes
}
```

Resolve the lane with the existing control bridge. Require that the item and image belong to that lane, are not artifact-redacted, and still retain the requested live Blob/revision. Return `invalid_request` for invalid offsets/fields, `not_found` for absent or unavailable content, and `conflict` for changed content. Never read a file, reload a released desktop image, or fetch a remote URL for this operation. Check ownership/revision again after asynchronous byte extraction before returning. Each reply is at most approximately 350 KiB plus metadata; there is no caller-controlled chunk size.

### Data Flow and Lifecycle

1. Desktop image creation keeps the validated Blob plus a fresh `contentId`; existing budget eviction/replacement/disposal clears the reference and revokes its URL.
2. `lane.items` returns descriptors alongside unchanged attachment summaries. Browser metadata is stored separately from desktop image objects and reconciled explicitly; never add descriptors to `PROJECTED_FIELDS` as though they were desktop fields.
3. A descriptor entering the scroll viewport queues a load; at most two images load concurrently, with one chunk request per image in flight. Generate local loading image objects for the shared strip before painting the row, so attachment-chip suppression is consistent.
4. Fetch sequential chunks into one bounded output buffer, validate identity/revision/offset/MIME/total and exact chunk lengths on every reply, then magic-sniff the assembled bytes. Reject totals below 1 byte or above 10 MiB and unsupported formats before creating the preview Blob URL. Do not automatically restart on conflict.
5. Synchronize only the owning `ImageStrip` when bytes arrive. Move image signature tracking out of row body dependencies; row `update()` synchronizes image children independently. User attachment synchronization likewise stays outside body repaint dependencies. Existing text nodes and sealed assistant DOM keep their identity.
6. Click or keyboard activation opens the existing viewer over the browser's local image list. File-open actions remain unavailable; no path is fabricated. Generated SVG/mermaid figure behavior remains unchanged.
7. Snapshot changes replace only changed descriptors. Each `(lane, itemId, imageId, contentId)` is a distinct load key. Lane switch, row removal, content replacement, or disposal cancels queued work and ignores late replies before any DOM write; no cross-lane image can attach to the next transcript.
8. Keep at most 64 MiB of live browser image bytes for the selected lane, evicting oldest non-open previews. A visible evicted preview offers explicit retry instead of repeatedly reloading itself. Revoke every owned URL on eviction/disposal and refresh/close the viewer when its target disappears.
9. `loading` descriptors can become live on the next normal snapshot; terminal unavailable states show a noninteractive status tile. No new polling loop or desktop filesystem scan is introduced.

### Keybindings and UI

Reuse desktop thumbnail tiles and the existing modal viewer. Make image activation controls focusable with accessible names; `Tab` then `Enter`/`Space` opens the image. Existing viewer `Esc`, zoom, fit, pan, and next/previous keys apply. No new shell layout or CSS framework; compact thumbnails fit wide and narrow screens. File chips remain unchanged. Images absent from older snapshots keep their existing chip fallback.

### Security and Compatibility

Authenticated sessions may read validated raster bytes already retained in the addressed lane's transcript, including user/agent/tool images. A leaked web session therefore gains those image contents in addition to text; it still cannot supply a path or read arbitrary files. Keep Host/Origin/bearer checks, no-store, artifact redaction, and markdown sanitization unchanged. Add `blob:` only to `img-src`, not to script, connect, or font sources; remote tracking images remain blocked. Older servers return an unsupported-operation notice and retain chips, not a second renderer.

## Verification and Edge Cases

- Image-only and image-plus-text prompts: thumbnail decodes; file chips remain; no duplicate image chip. Reload and desktop-originated screenshots also render.
- All four raster formats, first/final chunks, exact 256 KiB boundary, 10 MiB maximum, invalid offsets, oversized totals, malformed base64, MIME spoofing, mismatched revision/offset/length: deterministic focused tests.
- Wrong lane/item/image combinations, arbitrary path/URL fields, artifact-redacted tools, unauthenticated/cross-origin requests: refuse without returning bytes or initiating filesystem/network reads.
- Removal, lane switch, content replacement, desktop release, browser eviction, partial transfer failure, and viewer-open eviction: no mixed bytes, stale DOM writes, memory leaks, or retry loops.
- Assert sealed text node identity and zero body mutations through image loading; image child alone changes.
- Run `npm run check`, relevant image/projection/row/web test files and filtered proxy/control Rust tests after implementation. Inspect production Harness Web with a generated raster fixture at wide/narrow viewports; verify decoded image dimensions, computed visibility, keyboard viewer, CSP, and lane switching. A headless browser can provide rendering proof when the user's authenticated tab is unavailable; it does not establish live desktop/Tauri IPC behavior.

## Open Questions

None. Approved on 2026-12-10: authenticated Harness Web sessions may read retained transcript raster images, superseding the previous deliberate exclusion.

## Out of Scope

Arbitrary filesystem/image-URL access, remote-path fetching, automatic reloading of desktop-released images, non-image file previews/downloads, image editing, executable SVG/HTML, changes to image delivery to the agent, or persistent browser image caches.

## Resources

- [URL.createObjectURL — MDN](https://developer.mozilla.org/en-US/docs/Web/API/URL/createObjectURL_static) — Blob URL ownership and explicit revocation.
- [Add context to chat — VS Code](https://code.visualstudio.com/docs/chat/copilot-chat-context) — image attachments and image preview/Mark Up UX.
- [Harness Web Desktop Transcript](./0412-harness-web-desktop-transcript.md), [Harness Web Images & File Attachments](./0415-harness-web-attachments.md), [ADR-0034](./adr/0034-harness-web-renders-the-desktop-transcript-rows.md), [ADR-0038](./adr/0038-harness-web-may-read-retained-transcript-images.md) — original exclusions and the approved retained-raster exception.
