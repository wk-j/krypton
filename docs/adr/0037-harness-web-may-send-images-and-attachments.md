# Harness Web may send images and file attachments

> Status: accepted
> Date: 2026-12-10
> Amends: ADR-0033
> Extended by [ADR-0038](./0038-harness-web-may-read-retained-transcript-images.md): authenticated previews for already-retained transcript images.

## Context

ADR-0032 and ADR-0033 kept `lane.send` text-only for `control_api` callers (spec 372 accepted images only from the in-process `prompt_dialog`), and both `krypton-web` and `control.rs` inherited Axum's 2 MiB request body cap. Users could not paste screenshots, drop logs, or attach documents from Harness Web without switching back to Krypton. Spec 415 adds image and file attachment staging to the Harness Web composer.

## Decision

1. **`lane.send` accepts validated `images` and `files` over `/control/v1/operations`.** `WEB_OPERATIONS` adds no new operation name; only the `/api/op` (proxy) and `/control/v1/operations` (control server) POST routes raise `DefaultBodyLimit` to 32 MiB.
2. **Rust materializes before emitting.** `control.rs` validates counts (max 4 images, max 4 files), sizes (5 MiB each, 24 MiB total), and image magic bytes (`sniff_image_magic`: PNG/JPEG/GIF/WebP only), sanitizes filenames to a single safe basename, rejects any caller-supplied `path`, writes bytes into private `0700`/`0600` directories under `/tmp/krypton-prompt-{images,attachments}/`, and replaces the base64 payloads with lightweight descriptors before `app.emit("acp-control-request", ...)`.
3. **No bytes in `lane.items`.** Desktop image objects and local image paths remain excluded. `UserRow` receives path-free, byte-free `attachments` summaries (`kind`, `name`, `mimeType`, `bytes`); ADR-0038 subsequently adds `imagePreviews` descriptors and a separate bounded read operation.

**What a leaked session can now do.** In addition to sending text prompts and approving tools (ADR-0033), a leaked session can write up to 24 MiB per request into `/tmp/krypton-prompt-{images,attachments}/` and feed image or file content to an active local lane. It cannot choose destination paths, read arbitrary local files (caller `path` is refused, and `read_staged_attachment_text` canonicalizes strictly inside `/tmp/krypton-prompt-attachments/`), or attach files to a remote Harness.

**Why that is acceptable.** The origin, Host, Origin, bearer, and CSP boundaries from ADR-0032/0033/0034 are unchanged. Image magic bytes are verified in both the browser (so SVG/HTML never renders inside `<img src>` in the staging strip) and Rust (so spoofed images are rejected before touching disk). The user driving the browser tab is the same local user who can drop files into Krypton's desktop composer.

## Considered Options

- **Pass raw base64 through `app.emit("acp-control-request", ...)`.** Rejected: pushing up to ~27 MiB through `WKWebView::evaluateJavaScript` stalls the desktop UI.
- **Add a separate multipart `/api/upload` endpoint.** Rejected: introduces stateful upload IDs and orphan cleanup for a loopback-only feature whose payload fits inside one atomic `lane.send`.
- **Serve full transcript thumbnails via a new `/api/image` route.** Deferred here; ADR-0038 later adds bounded authenticated `lane.image` reads without a file endpoint.

## Consequences

- `lane.send` accepts additive optional `images` and `files` arrays over HTTP `control_api`; API stays 1.x.
- A new scoped Tauri command `read_staged_attachment_text` reads small UTF-8 files (≤ 256 KiB) strictly inside `/tmp/krypton-prompt-attachments/`.
- Small UTF-8 files travel to ACP agents as embedded `resource` blocks (when `supportsEmbeddedContext` is true and backend is not `fx`); binary and large files travel as `resource_link` blocks.

## Rails

Applies to: `src-tauri/src/bin/krypton-web.rs`, `src-tauri/src/control.rs`, `src-tauri/src/commands.rs`, `src/acp/acp-harness-view.ts`, `src/acp/control-transcript-items.ts`, `src/web/**`

- HTTP `control_api` callers may never supply a local filesystem `path` on `images` or `files`; `control.rs` rejects non-null `path` and materializes all attachments under `/tmp/krypton-prompt-{images,attachments}/` with `0700`/`0600` permissions.
- `AcpHarnessView` accepts `control_api` attachments only when already materialized under those exact temp prefixes (with no `..` segments and no inline `data`).
- `read_staged_attachment_text` canonicalizes both root and target path and never reads outside `/tmp/krypton-prompt-attachments/` or past 256 KiB.
- Attachment summaries in `lane.items` remain path-free and byte-free. ADR-0038 additionally permits path-free image descriptors and authenticated retained-image chunks; local image paths and desktop Blob URLs remain excluded.
