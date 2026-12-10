# Harness Web may read retained transcript images

> Status: accepted
> Date: 2026-12-10
> Amends: ADR-0034; extends ADR-0037
> Spec: [Harness Web Transcript Images](../0417-harness-web-transcript-images.md)

## Context

Image prompts reach the agent, but Harness Web previously showed only attachment chips. The no-image-byte rail in ADR-0034 deliberately excluded the desktop's image objects and local paths. The user approved inspecting retained raster images in the browser without adding arbitrary filesystem access.

## Decision

1. `lane.items` may include explicit `imagePreviews` descriptors: image ID, content revision, state, MIME, byte count, and source. No desktop Blob URL, path, dedupe key, or raw rejection text is projected. Artifact-redacted tool images remain excluded.
2. `lane.image {lane, itemId, imageId, contentId, offset}` joins the read-only control and web allowlists. Each reply carries at most 256 KiB raw bytes as base64 from the existing retained Blob, at most 10 MiB per image. The owning frontend checks lane/item/image membership, live state, and revision before and after asynchronous byte extraction. Unknown parameters, including paths and URLs, are refused.
3. The operation never reads a file, resolves a path, reloads desktop-released bytes, or fetches an external URL. Keeping the existing Blob reference avoids another full-image read/decode and permits bounded IPC replies.
4. Browser previews load only for visible rows, with at most two images in flight. The browser validates every chunk and final raster magic bytes, owns its Blob URLs, limits retained preview bytes to 64 MiB, and releases them on eviction, replacement, lane switch, or disposal. Late replies cannot update another lane or revision.
5. Only `img-src` gains `blob:`. Script, connect, font, Host, Origin, bearer, no-store, link, and markdown sanitization boundaries remain unchanged. Local markdown image resolution stays disabled. Shared image children and the viewer update without repainting sealed transcript text.

## Threat Model

A leaked authenticated web session can now read user, agent, and tool raster images already retained in any addressed lane, in addition to the text and controls it already had. It cannot select a local path, read an arbitrary file, retrieve released image contents, access artifact-redacted image bytes, or load remote tracking images. This additional image disclosure capability is intentional and approved, not equivalent to the former text-only read surface.

## Alternatives

- Keep composer previews only: loses images on reload and misses desktop-originated prompts.
- Embed images in snapshots: duplicates bytes on every tail refresh and consumes the transcript budget.
- Add a general image/file route: exposes a larger filesystem boundary than retained content requires.
- Return a whole image in one operation: produces multi-megabyte IPC strings. Bounded chunks trade extra requests for a fixed per-reply allocation.

## Consequences

Image-only prompts show inspectable thumbnails instead of just an `IMG` chip. File attachment chips and SVG/mermaid figure behavior remain unchanged. Released desktop images remain unavailable until the desktop itself retains them again; browser-evicted previews can retry explicitly. Older servers retain attachment chips and report that an update is required.

## Rails

- No path, URL, desktop image object, or unbounded chunk-size input on `lane.image`.
- No image bytes in `lane.items`; descriptor construction stays field-by-field.
- Validate current ownership/revision again after async reads; revoke bytes before lane teardown awaits.
- Never mix chunks across revisions or apply a completed download after row/lane disposal.
- Never widen `script-src`, `connect-src`, or font sources for image previews.
- Thumbnail state changes update child components, not sealed row body DOM.
