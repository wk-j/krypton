# Docs Browser (Loopback Markdown Renderer) — Implementation Spec

> Status: Implemented (rev 4)
> Date: 2026-06-21

## Extended by spec 172 — inline feedback (removed by spec 418)

> Spec 418 (2026-12-10) removed this overlay and `POST /doc-feedback`. `/doc-state` live reload and the spec 174 artifact pill remain.

The `/doc` reader gained a **point-and-comment feedback overlay** (spec 172,
modelled on the artifact overlay of spec 149): the user anchors a passage by its
quoted text + heading trail, types a comment, and the page POSTs it to
`POST /doc-feedback?harness=<id>&path=<rel>` (tokenless, same addressing as the
read), which injects a system turn into the harness's **active** lane. A sibling
`GET /doc-state` returns the file's sha256 so the overlay can live-reload the page
when the lane edits the source — this **amends decision #9 (no polling) for `/doc`
only**; the `/docs` index stays poll-free. The overlay is injected client-side and
self-gates on `location.pathname === "/doc"`. ADR-0010 is amended (the surface is
no longer strictly read-only). See `docs/0172-docs-browser-inline-feedback.md`.

## Extended by spec 174 — artifact export

The `/doc` reader also has a compact **Generate artifact** action: click the
`artifact` pill or press `a` while not typing. The page POSTs to
`POST /doc-artifact?harness=<id>&path=<rel>` and the harness routes the request
to its active live lane, which creates a normal lane-authored HTML artifact with
`artifact_new`, edits the scaffold, and calls `artifact_register`. See
`docs/0174-docs-browser-artifact-export.md`.

## Reused by spec 223 — the daily-note index

`/journal` (spec 223) is an index of rendered daily notes that links **into this
surface's reader**: `/doc` has no allowlist — `validate_doc_path` checks only
"under the harness cwd, `.md`, regular file" — so a note under `.krypton/journal/`
renders there unchanged, live reload and feedback overlay included. Only the
`/docs` *index* excludes it, because `collect_doc_files` runs
`WalkBuilder::standard_filters(true)` and `.krypton/` is both dot-prefixed and
gitignored. That exclusion stays: relaxing it to reach the notes would also admit
`node_modules` and every other ignored markdown file. See
`docs/0223-developer-daily-note.md`.

## As-built (rev 4) — flat index, no hierarchy

The folder hierarchy was the navigation cost, not the aid: reaching one file in a
repo with 230+ markdown files meant expanding the sidebar tree, then drilling the
right pane folder by folder. At explicit user direction the index is now **one
flat, filterable list of every `.md` path** under the selected harness's `<cwd>`:

- **No sidebar at all.** `render_docs_page(title, content)` lost its `tree`
  argument and `artifact-docs.html` lost `nav.tree-pane` (plus the `ul.tree` /
  `li.tree-dir` styles and the sidebar scroll-restore script from rev 3). Both
  docs surfaces — index and reader — are single-pane. The analyses surface keeps
  its own tree in `artifact-analyses.html`; it is untouched.
- **Flat file model, newest first.** `DocsTreeNode`/`DocFile` (nested `BTreeMap` +
  leaf names) are replaced by a flat `Vec<DocEntry { rel, modified }>` from
  `collect_doc_files`, ordered **most-recently-modified first** (`Reverse(mtime)`,
  then case-insensitive path, then path — so the order is deterministic and files
  with an unreadable mtime sort last, not oldest). Chosen at explicit user
  direction over alphabetical: the index answers "what changed" while the filter
  box answers "find this file". Discovery (`WalkBuilder`, `.gitignore`-respecting,
  `*.md` only) is unchanged.
- **Every row is a full path**, split for reading only: `<span
  class="browser__dir">docs/adr/</span>0004-….md` (muted prefix + bright
  filename), mtime on the right, `/doc` in a new tab as before. `article.doc:has(#docs-list)`
  drops the 820px reading cap so long paths fit.
- **Filter instead of drill-down.** An autofocused `input#docs-filter` narrows the
  list client-side: whitespace-separated terms must ALL appear in the path
  (`adr peer` → `docs/adr/0004-…peering….md`), the count shows `N / M files`, and
  `p#docs-empty` covers no-match. The server never filters — it renders the whole
  list once, so #5 (scan on request, no cache) and #9 (no polling) still hold.
- **Keyboard-first navigation** (the reader never uses the mouse): `↑`/`↓` move an
  `.is-selected` row (wrapping, `scrollIntoView({block:'nearest'})`), `Enter`
  opens it — `link.click()` inside the keydown carries user activation, so
  `target="_blank"` is not popup-blocked — `Escape` clears the filter, and any
  printable key (or `/`) refocuses the box after a stray click.
- **Harness switching moved into the content pane.** `nav.harness-bar` renders one
  pill per harness (id + file count, active pill filled) and is emitted **only
  when more than one harness has a working dir**; the active harness id, its
  `<cwd>` and the file count now live in the header title. `DocsQuery.dir` is
  gone — serde ignores unknown params, so rev-3 `&dir=` bookmarks still resolve to
  the flat list.

This supersedes rev-3's two-pane file browser and the parts of rev-1 #8 that
called for a folder tree; the list-is-a-flat-single-surface rule (no nested
panels, no left accent rail) is unchanged. Removed helpers: `render_folder_nav`,
`render_folder_listing`, `node_at`, `insert_docs_tree_path`, `build_docs_tree`.
New: `collect_doc_files`, `split_doc_rel`, `render_docs_harness_bar`,
`render_docs_list`. Locked by `collect_doc_files_is_flat_and_newest_first`
(flat + mtime-descending + no `&dir=` links); the filter/keyboard behaviour was verified in
a real browser against the rendered page (231 files → `harness live` → 2 matches,
arrow selection, `Enter` → the right `/doc` URL).

## As-built (rev 3)

Index `/docs` reworked from a single full-tree sidebar into a **Finder-style
two-pane file browser**, and per-file pages stripped to a clean reader — all at
explicit user direction:

- **Single-file reader has no sidebar** — `/doc` now renders content only (no
  tree pane); `render_docs_page` takes `tree: Option<&str>` and `handle_doc`
  passes `None`. Content is centred (`article.doc { margin-inline: auto }`).
- **Sidebar shows folders only** — `render_folder_nav` emits the directory
  hierarchy (no files); each folder is a link to `/docs?harness=&dir=<rel>` and
  the harness root is the group label link. The active folder gets `is-active`.
- **Files render as items on the right** — `render_folder_listing` lists the
  *selected* folder's immediate subfolders (navigate in-page) and `.md` files
  (open `/doc` in a new tab), with breadcrumbs and an `..` up entry. New query
  params `harness`/`dir` on `/docs` (`DocsQuery`); default = first harness, root.
- **Each file shows its modified date** — `DocFile` now carries the fs mtime
  (captured in `build_docs_tree`). The server renders a `<time data-ts=ms>` with
  a UTC `YYYY-MM-DD HH:MM` no-JS fallback (`format_doc_mtime` + `civil_from_days`,
  no chrono dependency); a tiny page script localises the label to the viewer's
  locale. Locked by `format_doc_mtime_renders_utc_label`.
- **UI centred on screen** — `.layout` gets `max-width: 1180px; margin: 0 auto`.
- **Sidebar scroll survives index navigation** — because each folder click is a
  full-page reload to a new URL (#9), the browser does not restore scroll
  (back/forward only), so the folder-nav sidebar snapped back to the top on every
  click and the reader lost their place in a deep tree. A tiny page script
  stashes the `nav.tree-pane` `scrollTop` in `sessionStorage` (keyed per harness)
  and restores it on load; the `.content-pane` still resets to the top (correct —
  it shows a different folder). Index-only (`location.pathname === "/docs"`); the
  single-file reader has no sidebar. Consistent with #9's "near-zero client JS".

This supersedes rev-1 decisions #8 (single left tree + right content pane) and #9
(file links live in the sidebar). Path validation / rendering (`/doc`,
`/doc-asset`) are unchanged. New helpers: `build_docs_tree`, `node_at`,
`render_folder_nav`, `render_folder_listing`; `docs_index_page` replaces
`render_docs_tree`; `render_docs_tree_node` removed.

## As-built (rev 2)

Two changes on top of rev 1, both at explicit user direction (security concern
waived):

- **Raw HTML now renders live** — `docs_options()` flips to `render.unsafe = true`
  + `render.escape = false`, so HTML embedded in a repo's `.md` (e.g. `<div>`,
  `<details>`, even `<script>`) renders/executes instead of showing as escaped
  text. Reverses the rev-1 sanitize-at-the-boundary stance and **ADR-0010**
  (amended). The rev-1 `render_markdown_doc_escapes_raw_html` test is replaced by
  `render_markdown_doc_renders_raw_html`. Path validation (the containment
  boundary) is unchanged; only content sanitization changed.
- **File links open in a new tab** — tree file `<a>`s carry
  `target="_blank" rel="noopener"`, so clicking a doc opens a fresh standalone
  tab instead of replacing the current one.
> Milestone: ACP Harness — observability
> Builds on: `docs/0168-harness-lane-monitor.md` (the loopback dashboard pattern), `docs/0170-artifact-gallery-endpoint.md` (the harness-grouped read-only sibling page), `docs/0137-markdown-viewer-search-hints-images.md` (the in-app Vault Viewer this mirrors externally)
> Decision record: `docs/adr/0010-docs-browser-serves-repo-markdown-over-tokenless-loopback.md`
> Glossary: **Docs browser** in `CONTEXT.md`

## As-built (rev 1)

Built `#polly`-style: design grilled into this spec + ADR-0010, then two cross-reviewed slices — backend (Codex-1: `hook_server.rs` + `Cargo.toml`) and page+wiring (Cursor-1: `artifact-docs.html` + `compositor.ts`/`command-palette.ts`/`acp-harness-view.ts`). Cross-review found 2 blockers + 5 warnings, all resolved. Deltas from the plan above:

- **comrak `default-features = false`** — we only call `parse_document` + `format_html` with runtime GFM `Options` (table/tasklist/strikethrough/autolink are options, not cargo features), so the default feature set (syntect → onig/onig_sys C lib, clap, xdg) is dropped. Confirmed via `Cargo.lock` (only comrak + 6 light pure-Rust crates added).
- **Raw HTML is escaped, not omitted** — `render.unsafe_ = false` **and** `render.escape = true`, so a `.md` containing `<script>` renders as visible `&lt;script&gt;` text rather than comrak's default "raw HTML omitted" comment. Locked by the `render_markdown_doc_escapes_raw_html` unit test.
- **YAML front matter renders as a readable metadata card** — `extension.front_matter_delimiter = Some("---")` captures a leading `---`…`---` block as a `FrontMatter` node (so it is no longer mis-parsed into a stray `<hr>` + setext heading, which is what an undelimited front matter produced). `format_html` emits nothing for that node; `render_markdown_doc` instead extracts its raw text (`extract_front_matter`) and prepends a flat key/value card (`render_front_matter` → `<dl class="frontmatter">`, styled in `artifact-docs.html`) ahead of the body. Flat `key: value` scalars become `<dt>/<dd>` pairs; delimiter-less or non-scalar lines fall back to a full-width row so nothing is dropped. Locked by the `render_markdown_doc_renders_front_matter_as_card` unit test.
- **TITLE filled by a global bare-token replace** (`<!--DOCS_TITLE-->`), so both the `<title>` and the header subtitle are substituted; the page's head explanatory comment must therefore contain **no literal placeholder tokens** (it references them by bare name).
- **`/doc` query path normalized** (`normalize_relative_link`) before validation/render/active-match, so `docs/./guide.md` resolves to `docs/guide.md` for the tree `is-active` highlight and link rewriting.
- **`WalkBuilder.standard_filters(true)`** is set explicitly (defensive against the `ignore` crate's default changing).
- Endpoints landed exactly as specced: `GET /docs`, `GET /doc`, `GET /doc-asset`, sharing an `html_response` header helper with `/dashboard` + `/gallery`.
- Not yet exercised end-to-end in a live browser (verified by `cargo clippy`/`cargo test` + `tsc`); a manual smoke test in the OS browser is the remaining check.

## Summary

The **Docs browser** is a read-only loopback web surface — a sibling of the
artifact gallery and lane-monitor dashboard — that renders the markdown files
**already present in a harness's working directory** (`<cwd>`) in the OS browser.
It is a *renderer*, not a store: it owns no files and generates nothing; it
reflects whatever markdown is committed/present under `<cwd>`. It is the
browser-facing counterpart to the in-app Vault Viewer, and the natural reader
for a repo's `docs/`, ADRs, README, and [[Code wiki]].

## Decisions (resolved during grilling)

1. **Source = active harness's `<cwd>`** — the same directory the harness view
   operates on (`HarnessArtifactStore.project_dir`, already known to the backend).
2. **File discovery = recursive under `<cwd>`, respecting `.gitignore`, `.git/`
   excluded** (crate `ignore`, ripgrep-style). Only `*.md` files. This auto-drops
   `node_modules/`, `target/`, build output without a hardcoded denylist.
3. **Addressing = repo-relative path, no token.** Consistent with the token-free
   `/telemetry` and `/gallery`. Safety is strict path validation, not a
   capability token (see ADR-0010). Keeps per-file URLs bookmarkable.
4. **Rendering = server-side comrak (GFM), raw HTML escaped** (`unsafe_ = false`).
   No client-side markdown library — keeps the standalone page dependency-free,
   sanitizes once at the boundary.
5. **Scope = all harnesses, grouped** (like `/gallery`), but the filesystem is
   **scanned on request only** — no periodic tick, no background cache. (The
   one deviation noted: full-page mode means no polling at all; see #9.)
6. **Intra-doc links + images:**
   - relative `.md` links are **rewritten** at render time to
     `/doc?harness=<id>&path=<resolved-rel>` so clicking navigates within the
     browser; `http(s)://` links and non-`.md` links pass through untouched.
   - images are served by a sibling **`/doc-asset`** endpoint (whitelisted
     extensions: `.png .jpg .jpeg .gif .svg .webp`) under the same path
     validation. Not inlined as data URIs.
7. **Wiring** mirrors the gallery exactly: command palette `docs.open`
   ("Open Docs Browser") → `compositor.openDocs()`; harness composer command
   `#docs`. **No keybinding** (`Leader Shift+L` is taken by the dashboard).
8. **Name + layout:** "Docs browser". Listing is a **file tree** (folder
   hierarchy under `<cwd>`), not a flat card grid — a left tree + right content
   pane. Rendered as a **flat single surface** (no nested container / panel-in-
   panel, no left-bar accent rail — per standing UI feedback); separation by
   background tint / typography only.
9. **Page architecture = full standalone HTML page per file.**
   `/doc?harness=<id>&path=<rel>` returns a complete page (scaffold + tree
   sidebar + comrak-rendered content). Links are plain `<a href>` → full page
   reload; the tree is rebuilt server-side each request (the scan-on-request from
   #5). Near-zero client JS. **No polling / auto-refresh** — reload or click to
   rescan.

## Endpoints (axum, `hook_server.rs`)

| Route | Returns |
|-------|---------|
| `GET /docs` | Standalone HTML index. **Rev 4:** a flat, filterable list of every `.md` path under one harness's `<cwd>` (`?harness=<id>`, default = first), plus a harness pill row when more than one has a working dir. Served with the same headers as `/dashboard` / `/gallery` (`text/html`, `nosniff`, `no-referrer`, `no-store`). |
| `GET /doc?harness=<id>&path=<rel>` | Standalone HTML page: the one file at `<rel>` under that harness's `<cwd>`, comrak-rendered, relative `.md` links rewritten (no sidebar since rev 3; raw HTML renders live since rev 2). 404 if not found / not `.md`; 400 if path validation fails. |
| `GET /doc-asset?harness=<id>&path=<rel>` | Raw image bytes for a whitelisted image extension under `<cwd>`, with the correct `Content-Type`. Same path validation as `/doc`. |

`harness=<id>` disambiguates which harness's `<cwd>` a relative path resolves
against (two harnesses may share a relative path but different roots).

### Path validation (the security boundary — ADR-0010)

For every `/doc` and `/doc-asset` request, mirroring `validate_artifact_file`:

- resolve `<rel>` against the harness's canonical `<cwd>`;
- canonicalize the result and assert it is still under canonical `<cwd>`
  (component-level containment, not string prefix);
- reject any symlink component that escapes `<cwd>`;
- `/doc`: basename must end in `.md`; `/doc-asset`: extension must be in the
  image whitelist;
- reject non-regular files.

This validation is the containment guarantee and must carry unit tests for the
traversal / symlink-escape / wrong-extension cases.

## Page (`src/acp/artifact-docs.html`)

Reuses the dashboard/gallery Binance-dark shell (`:root` vars, brand bar, mono
fonts, light/auto toggle, `@media` responsive rules). Adds:

- ~~a **file-tree sidebar**~~ — removed in rev 4; the index is a flat filterable
  list (`div.docs-filter` + `ul.browser#docs-list`) and both surfaces are
  single-pane. Flat surface, no nested frame, no left accent rail;
- a **content pane** holding the comrak output, styled for headings / code
  blocks / tables / task lists. The reading body (`article.doc`) sets its own
  `font-size: 15px; line-height: 1.65` rather than inheriting the 14px chrome
  size, so prose reads comfortably while headings/code (sized in `em`) scale
  with it. No `border-left` color rails on blocks (scaffold strips them at
  runtime anyway).

Because each navigation is a full page load, the page needs almost no JS — only
the existing theme toggle and tree expand/collapse state (which may even be
pure CSS `<details>`).

## Backend support

- `HookServer::list_docs_tree()` — for each harness in the artifacts registry
  with a known `project_dir`, walk `<cwd>` via `ignore::WalkBuilder` collecting
  `*.md`, prune empty directories, return a harness-grouped tree. Scan-on-request.
- `HookServer::render_doc(harness, rel) -> Result<String, _>` — validate path,
  read file, render with comrak (GFM extensions on, `unsafe_ = false`), rewrite
  relative `.md` links to `/doc?...` hrefs while walking the AST.
- `comrak` added to `src-tauri/Cargo.toml`.

No new Tauri commands beyond reuse of `get_hook_server_port` + `open_url`.

## Relationship to neighbours (what this is NOT)

- **NOT the Vault Viewer** — that renders markdown *in-app* (`.krypton-vault`);
  the Docs browser is the *external-browser* counterpart.
- **NOT the Code wiki** — it *renders* a code wiki when `docs/wiki/` exists, but
  it serves all repo markdown, not only the wiki.
- **NOT the artifact gallery** — that lists lane-authored registered HTML under
  `.krypton/artifacts/`; the Docs browser reads pre-existing repo markdown the
  harness never created.
- **NOT a docs-site generator** — no build, no output; render-on-read only.

## Caveats / trade-offs (accepted)

- The loopback read-only surface now exposes **user repo markdown + referenced
  images** to any local process (ADR-0010). Containment rests entirely on path
  validation.
- A repo with thousands of tracked `.md` files makes a larger tree; `.gitignore`
  filtering keeps the common case small, and scan-on-request bounds the cost to
  page loads, not a background tick.
- No live reload: edits appear on the next navigation / reload, not instantly.

## Revision — spec 341 loopback app

`src/acp/artifact-docs.html` is deleted. `/docs`, `/journal` and `/doc` now return `AppPage::new("docs", <title>, Scheme::Auto)` with a Rust-rendered body (`render_docs_page` → `reader_split_body`): `div.lb-page.lb-page--wide.lb-docs[data-title]` wrapping `<article class="lb-prose">` (kit `PROSE_CLASS`; was `article.doc`) around the index or the comrak output. Comrak rendering, link rewriting, `validate_doc_path`, `/doc-asset`, `/doc-state`, `/doc-feedback` and `/doc-artifact` are unchanged, and raw HTML/JS in a doc still runs (it is part of the served document — ADR-0010 rev 2). The harness pills are kit tabs (`nav.lb-tabs > a.lb-tabs__tab[aria-selected]`); the list rows are `ul#docs-list.lb-docs__list > li.lb-docs__item[data-path] > a.lb-docs__link` (`lb-docs__icon`, `__name`, `__dir`, `__date`), and `#docs-filter` is an empty slot carrying `data-placeholder` / `data-unit`.

The page code is the Vite entry `src/loopback/entries/docs.ts` (surface `journal` on `/journal`, `docs` otherwise) mounting `DocsPage` (React since spec 361) from `src/loopback/surfaces/docs/` (`index.tsx`, `docs.css`, `docs.test.tsx`): the kit `SearchFilter` mounts into the slot (`/` focuses, `Esc` clears), every space-separated term must match the lowercased path, the count reads `N files` / `x / N files` (`days` on the journal), ↑/↓ move a wrapping selection, Enter opens the selection or the first match, and any printable key typed on the page goes to the filter through the `keymap()` fallback, which skips chords and the shell keys `` ` `` / `?`. The filter now works on `/journal` too (the old script returned early outside `/docs`). The box is no longer autofocused on load — type-to-filter gives the same result and leaves the shell keys live. Dates go through kit `localizeTimes` (locale date + time; the old index showed the date only). The `/doc` overlays (specs 172, 174) are the kit `FeedbackOverlay` (`src/loopback/kit/feedback-overlay/`), with the same keys, sessionStorage key, endpoints, payloads and live-reload deferral; its keys are `keymap()` bindings listed by `?`. The shell replaces the page's own header and shows the old subtitle via `useShell().setTitle()`. Visual normalisation: tokens only (`--fg #eaecef`), 10 px card radius on the overlay pills and composer.
