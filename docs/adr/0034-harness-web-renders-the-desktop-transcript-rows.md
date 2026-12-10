# Harness Web renders the desktop transcript rows

> Status: accepted
> Date: 2026-12-06
> Amends: ADR-0033
> Amended by [ADR-0038](./0038-harness-web-may-read-retained-transcript-images.md): retained raster bytes may be read through bounded authenticated operations; desktop image objects and local image paths remain excluded.

## Context

ADR-0033 let Harness Web render markdown, but only as React elements built from
`marked` tokens. No HTML string from agent text may reach the DOM on that origin.
Spec 412 replaces the web's own transcript with the desktop row components
(`createTranscriptRow`). Those rows render sealed markdown as a `marked` HTML string
assigned to `innerHTML`. Research for spec 412 found that this string is not
sanitised today: `marked@17` passes raw HTML and `javascript:` hrefs through, and the
desktop webview runs with `"csp": null`.

## Decision

1. **Phase 0.** Every harness path that turns `marked` output into DOM goes
   through `markdownToSafeHtml()` (`src/acp/harness-markdown.ts`):
   - The paths are the sealed paint, the seal-time table fallback and peek thought.
   - The function applies an element and attribute allowlist, and routes every
     `href`/`src` through `sanitizeHref`/`sanitizeSrc`.
   - This fixes the desktop as well as the web.
2. **The rows may run on the web origin.** The ADR-0033 rail "no HTML string from
   agent text" is replaced, for the desktop rows only, by: "the HTML string is
   `markdownToSafeHtml` output, or is built by a row from text nodes".
   - `src/web/` itself still never uses `dangerouslySetInnerHTML`.
3. **Two read-only operations join `WEB_OPERATIONS`:**
   - **`lane.items`:** transcript items through an explicit field allowlist. There
     are no desktop image objects, no local image paths, no cached HTML and no GenUI. Artifact writes
     stay redacted.
   - **`app.theme`:** the resolved theme and font.

**What a leaked session gains.** Nothing it could act with. `lane.items` shows
the tool output that `lane.tool_detail` already exposed, now for the whole visible
window instead of one call at a time. `app.theme` is colours and a font name.

**Defence in depth on the web origin.** The CSP retains the original boundaries, with ADR-0038's image-only Blob exception:
- `script-src 'self'` stops inline handlers and `javascript:` URLs, even if the
  sanitiser misses something.
- `img-src 'self' data: blob:` blocks remote images, so there are no tracking pixels; ADR-0038 adds `blob:` for browser-owned raster previews only.
- `object-src`, `base-uri` and `form-action` are all `'none'`.

## Considered Options

- **Keep the React renderer (ADR-0033 as is).** Rejected: the user wants the web
  to look like the desktop. Two renderers drift with every new row kind.
- **DOMPurify.** Not chosen. It would be a new dependency, and its safety would
  depend on its configuration, as ADR-0033 noted. A small allowlist over a known,
  small marked/hljs tag set is easier to test exhaustively.
- **Sanitise only on the web.** Rejected: the desktop has the larger blast radius
  (Tauri IPC, no CSP). Phase 0 has to protect both surfaces.

## Consequences

- The cached `item.markdownHtml` is always sanitised. Raw HTML that an agent
  writes into a reply renders as text on both surfaces, where before it rendered
  as live markup on the desktop.
- `src/web/markdown.tsx` and `src/web/tool-detail.tsx` go away. The web stops
  calling `lane.transcript` and `lane.tool_detail`. Both stay allowed for
  compatibility.
- Any new marked or highlight.js output element must be added to the allowlist
  on purpose, or it renders as text.

## Rails

Applies to: `src/acp/harness-markdown.ts`, `src/acp/components/**`,
`src/acp/control-transcript-items.ts`, `src-tauri/src/bin/krypton-web.rs`, `src/web/**`

- No harness code assigns `marked` output to `innerHTML` except through
  `markdownToSafeHtml()`. A test greps for `md.parse(` under `src/acp/` outside
  `harness-markdown.ts`.
- `projectItem()` builds the wire item field by field and never spreads the
  source item. A test fails when `HarnessTranscriptItem` gains a field that is
  neither projected nor listed as excluded.
- Web rows mount with `resolveLocalImages: false`. Local image paths and desktop Blob URLs never cross the image transport. ADR-0038 permits path-free descriptors and bounded retained-raster chunks.
- ADR-0033's other rails stand: link allowlist, confirmations, and the excluded
  operations.
