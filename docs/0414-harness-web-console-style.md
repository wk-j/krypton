# Harness Web Console Style — Implementation Spec

> Status: Implemented
> Date: 2026-12-06
> Milestone: M-harness-web — Harness Web
> Extends: specs 410, 411, 412, 413 · Amends: ADR-0032 (by ADR-0036)

## Problem

Harness Web looks like a different product. Its transcript rows are the desktop harness rows (spec 412), but everything around them is the loopback kit in the Binance style (`DESIGN.binance.md`): a yellow-accent card layout, pill badges, kit buttons, a roster card list and banners. The user wants no Binance styling at all. Every part of the page should look like the desktop ACP harness (Krypton Console, `DESIGN.md`).

## Solution

Harness Web drops the loopback kit's visual components and `src/loopback/styles/base.css`, and dresses the page in the desktop harness's own parts and stylesheets. The page becomes one `.acp-harness` root in the Zen shape: a lane rail, the shown lane's head strip, the transcript screen, then the command-centre plate with the composer.

Two rules decide how each part is built:

1. **Mount the desktop component** (`DesktopPart`, a `display: contents` host) when its props come from control-API data alone and it needs no pointer input. These are `LaneSymbol` (the head LED, with its busy `Spinner`) and the composer prompt's `Spinner`, whose glyphs `tickAllSpinners()` drives. One-element parts (`Chip`, `EmptyState`) are copied instead, as rule 2.
2. **Otherwise React renders the desktop component's DOM** (same block, element and modifier classes) and imports that component's own sheet, so the desktop CSS styles it. This applies to parts whose props need the full desktop `HarnessLane` (rail, lane head, composer) and to parts that are keyboard-only on the desktop. In the second case the React copy makes the same element a `<button>`, so mouse use keeps working.

A test keeps the copies honest: every `acp-harness__*` class the web emits must be declared in a desktop sheet.

## Research

- **What is Binance today** (`src/web/`):
  - `main.tsx` imports `loopback/styles/base.css`: Binance tokens, `--sans`/`--mono`, layers `lb.*`.
  - `app.tsx`, `lane-controls.tsx`, `permission.tsx` and `question.tsx` use the kit's visual components: `Chip`, `Dot`, `Pill`, `Banner`/`useBanner`, `Button`, `EmptyState`, `KbdHints`, `RosterList` and `Switcher`. `web.css` lays them out in `@layer lb.surface`.
  - Logic-only kit modules carry no style and stay: `hooks.ts` (`useKeymap`, `useModal`), `lib/keymap.ts`, `island/` and `lib/krypton-theme.ts`. None of them imports a sheet.
- **Theme and tokens already arrive.** `app.theme` → `applyKryptonThemePayload` writes every `--krypton-*` and `--agent-*` token (except `--agent-font`) inline on `<html>`, plus the font tokens and `data-theme-scheme`. `materials.css` (already imported) supplies `--mat-*`. The `.acp-harness` root declares the backend logo colours and `--agent-accent/user/error` (`harness-shared.css:32-70`), so rail and head logos need that ancestor.
- **Desktop counterparts.** Each part's DOM and sheet was mapped from source:

  | Web part today | Desktop part | Props buildable from control data? |
  |---|---|---|
  | Roster (`RosterList`) | `LaneRail` + `RailEntry` (`lane-rail.css`, `rail-entry.css`) | No: `RailEntryProps.lane: HarnessLane`, `peerHint` needs the coordinator |
  | Status bar | `LaneHead` in `LaneShell` (`lane-head.css`, `lane-symbol.css`, `lane-shell.css`) | No: `HarnessLane`, MCP stats, metrics |
  | Composer (`<textarea>`) | `Composer` → `ComposerMeta` + `DraftLine` (`composer.css`, `composer-meta.css`) | No, and the desktop draft line is a fake field edited by view keys |
  | Permission card | Transcript `PermissionRow` + `DecisionComposer` (`PERM` readout and hint run) | `DecisionComposerProps { label, hint }`: yes, but its hints are not clickable |
  | Question card (spec 413) | Transcript `QuestionRow` (`question-row.css`) + `DecisionComposer('ask')` | The row is read-only on the web (spec 413) |
  | Key-hint footer (`KbdHints`) | `kbd.css` caps (`.krypton-key-hint`). The desktop has no hint footer, only `? help` in the composer chrome | — |
  | Toast (`Banner`) | `.krypton-toast` floating plate (`window.css:1332`, unlayered, inside the whole window sheet) | — |
  | Lane controls (`Switcher`) | `ModelPicker` (`model-picker.css`). The desktop has no permission-mode or lane-action picker | Keyboard-only, no click handlers |
  | Confirm dialog | `ReviewThreadDialog` panel (`acp-review-thread__panel`) + `ActionButton` keys | — |
  | Empty state | `EmptyState` block `acp-harness__empty` | Yes |
  | Pills, dots | Status lamp `.acp-harness__lane-status`, rail LED `.acp-harness__rail-dot`, readout LED on `__memory-chip` | — |

- **Prior art in this repo.** The spec 381 gallery (`src/loopback/surfaces/harness/stage.ts`) and spec 412 already mount desktop rows in a browser: a `.acp-harness` stage, a margin/padding reset, a height override and a re-scoped `kbd` rule. This spec widens that stage to the whole page.
- **Global desktop sheets the web does not import** (`src/styles/index.css`): `base.css` (`krypton.reset`: universal reset, html/body font, `background: transparent`), `kbd.css`, `theme-scheme.css` (light-scheme ink, unlayered), `window.css`, `overlays.css` and `agent.css`.
- **Alternatives ruled out.**
  - *Synthesize a `HarnessLane` and mount `RailEntry`/`LaneHead`/`Composer` as they are.* `HarnessLane` has 114 fields. A partial object cast to it compiles against nothing and breaks silently when a component reads a new field.
  - *Restyle the kit components with Krypton tokens.* That gives a third look that copies neither the kit nor the desktop, and desktop sheet changes would never reach it.
  - *Import `window.css` for the toast.* It is unlayered and styles `.krypton-window`, footers and diff stats for the app window. The toast recipe is a few lines; the web authors it from the same tokens.

## Prior Art

| App | Implementation | Notes |
|-----|---------------|-------|
| VS Code for the Web (vscode.dev) | Runs the same workbench UI as the desktop editor in the browser; themes apply identically | One look across desktop and browser; the browser build drops features, not styling |
| code-server | Serves the desktop VS Code workbench to a browser over HTTP | Same CSS and DOM as desktop |
| Raycast / Slack / Discord web | Desktop shells reuse the web UI, not the reverse | Same idea from the other side: one UI layer |

**Krypton delta.** It matches the convention: the browser page reuses the desktop UI layer instead of a second design system. It differs in that the desktop parts are vanilla components bound to full lane state, so the web copies their markup for composite parts and mounts the real component only for leaves. It also keeps pointer input where the desktop is keyboard-only, because the browser page is used with the mouse.

## Affected Files

| File | Change |
|------|--------|
| `src/web/main.tsx` | Drop `loopback/styles/base.css`; import `src/styles/base.css`, `kbd.css`, `theme-scheme.css` and the desktop component sheets the copies use |
| `src/web/web.css` | Rewrite: page layout in its own `@layer harness-web` (declared after the `krypton.*` layers), opaque page canvas, button reset, toast plate, footer strip. No `lb.*` layer, no Binance tokens |
| `src/web/app.tsx` | Zen-shape root; rail, lane head, decision composer and footer as desktop markup; kit `Chip/Dot/Pill/Banner/Button/EmptyState/KbdHints/RosterList` removed |
| `src/web/console.tsx` (new) | React copies of desktop markup: `RailEntry`, `LaneHead` (with its head keys), `DecisionRow` (`DecisionComposer`), `KeyHintRun`, `SymbolIcon`, `Readout`; `DesktopPart` (mounts `LaneSymbol` / `Spinner`) and the spinner ticker |
| `src/web/composer.tsx` | Desktop composer markup around the real `<textarea>` |
| `src/web/permission.tsx` | Becomes the `PERM` decision composer (no separate card) |
| `src/web/question.tsx` | Desktop question-row markup; `ASK` decision composer below it |
| `src/web/lane-controls.tsx` | Pickers as model-picker markup with a filter well; confirm as the review-thread panel. `Switcher`/`Button` removed |
| `src/web/transcript.tsx`, `src/web/desktop-transcript.ts` | The scroll host is the lane's `.acp-harness__lane-body`; rows mount into a `display: contents` box in it instead of a private `.acp-harness` root |
| `src/web/diff-stat.tsx` | The figures only, in the window footer's ink; the rail meta line and the head readout carry the title |
| `src/web/store.ts`, `src/web/transcript.tsx`, `src/web/desktop-transcript.ts` | The permission-context lookup goes: only the old prompt read it |
| `src-tauri/src/bin/krypton-web.rs` | The boot placeholder (`Loading Harness Web…`) takes `acp-harness__empty` instead of the kit's `lb-boot` |
| `src/web/notice.ts` (new) | `useNotice()`: replaces the kit's `useBanner` (that module imports `banner.css`) |
| `src/web/console-markup.test.tsx` (new) | Every `acp-harness__*` / `acp-review-thread__*` class the web renders is declared in a desktop sheet; no `lb-` class is rendered |
| `src/web/*.test.tsx` | Selectors follow the new markup |
| `docs/adr/0036-harness-web-follows-krypton-console.md` (new) | Amends ADR-0032: styled per `DESIGN.md` with the desktop sheets, not the loopback kit |
| `DESIGN.md`, `DESIGN.binance.md` | Harness Web moves from the Binance scope to Krypton Console (Sibling aesthetics, `appliesTo`, relationship table) |
| `docs/0410-harness-web.md`, `docs/0411-harness-web-v2.md`, `docs/0412-harness-web-desktop-transcript.md`, `docs/0413-harness-web-questions.md`, `docs/adr/0032-…`, `docs/README.md`, `CLAUDE.md` | Point the styling statements at this spec and ADR-0036; index entries |

## Design

### Page shape

```
div.acp-harness.acp-harness--zen.harness-web[.acp-harness--left-panel-hidden when `b` hides the rail]
  div.acp-harness__body > div.acp-harness__dashboard
    aside.acp-harness__rail                               ← RailEntry copies
    div.acp-harness__body-cell
      div.acp-harness__lane.acp-harness__lane--active.acp-harness__lane--{status}
        header.acp-harness__lane-head                     ← LaneHead copy
        div.acp-harness__lane-body                        ← transcript rows (spec 412)
  div.acp-harness__command-center
    div.acp-harness__msg-body.acp-harness__question       ← question card (only while one is pending)
    div.acp-harness__composer--permission                 ← PERM / ASK decision row (only while one is pending)
    div.acp-harness__composer                             ← status readout + draft line (always)
  footer.harness-web__foot                                ← plate strip: key-hint run + link lamp
  div.harness-web__toast                                  ← floating plate
  aside.acp-harness__model-picker / review-thread panel   ← overlays, absolute inside the root
```

- With no lane open, the body cell holds the `acp-harness__empty` block and the command centre is not rendered.
- The page canvas is opaque. A browser has no desktop behind the page, so `html` takes `rgb(var(--krypton-bg-rgb))`, the theme background without the alpha it carries for the desktop to show through. Surfaces then draw over it as over the desktop. The `krypton.reset` rule that sets `overflow: hidden` on html/body stays; the transcript scrolls inside the lane body as on the desktop.

### Parts

- **Rail entry** (copy of `RailEntry`): `button.acp-harness__rail-entry --{status} [--active]` holding:
  - `__rail-dot`;
  - `__rail-logo --{backend}` (`backendLogoId(lane.backendId)`; the symbol defs are installed by the transcript, `ensureHarnessSymbolDefs()`);
  - `__rail-head`: `__rail-name`, plus a `__rail-metric` for queue depth;
  - `__rail-meta`: the status word (`statusLabel`), `· project` (`· remote` when remote), and the diff figures at the far end, in the window footer's add / remove ink (`--krypton-ansi-2` / `--krypton-ansi-1`).

  `LaneRow` has no accent, so `--acp-lane-accent` is unset and the sheet's fallback applies. Click selects the lane and focuses its composer, as before; `j` / `k` move the selection and `Enter` focuses the composer. Lane-list order is unchanged. The rail is a little wider than the desktop's (`clamp(220px, 18vw, 300px)`), because each key also names its project.
- **Lane head** (copy of `LaneHead`):
  - `__lane-symbol --{status}`: the mounted `LaneSymbol` (its LED, or its `Spinner` while busy).
  - `__lane-name`: logo plus `displayName`.
  - `__lane-status`: `statusLabel()`; the status lamp comes from `lane-head.css`.
  - `__lane-chips`: capsules for model (`__lane-model`), permission mode (`__lane-mode`), queue (`__lane-run`, lit: work waiting on this lane), project and remote (both `__lane-effort`, a neutral capsule), plus the diff figures in a `__lane-metrics` readout window. The project capsule (`harness-web__lane-where`, `projectLabel(cwd)`, the full path as its title) shows only while the rail is hidden: the rail entry already names the project, and with the rail hidden the head is the page's only place for the working directory.
  - `__lane-actions`: plate keys `hide lanes|lanes b`, `model m`, `mode p` and `lane x` (legend, then cap, as `ActionButton` prints them). They use the lane-shell key class `acp-harness__review-thread-action`, so they are the desktop's head key, not a new style.

  The `waiting for an answer / permission` note becomes the head's `__lane-activity` text.
- **Spinner ticker.** While any lane is busy and the event stream is live, the page runs `setInterval(tickAllSpinners, 80)`, the desktop view's `SPINNER_INTERVAL_MS`. It stops otherwise and on unmount. It is JS-ticked, not an infinite CSS animation (constraint 10).
- **Composer** (copy of `Composer` → `ComposerMeta` + `DraftLine`):
  - `__composer-chrome` > `__composer-meta`, holding a `__memory-chip` readout: the lane status, `--running` with its lit LED while the lane is busy and the stream is live (the old "Processing…" rule), and `queue N`; and, when the box is off, why.
  - `__composer-tools` > `__help-hint`: key-hint runs `Ctrl+C cancel` (pressable while busy) and `Enter send|queue`.
  - `__input-line` (the well) > `__lane-tag` (lane name), `__prompt` (a mounted `Spinner`: spinning while running, its first frame otherwise, as `DraftLine` does) and the real `<textarea class="acp-harness__input">`.

  The textarea keeps IME, paste, selection and today's sizing (48px minimum, 40vh maximum, vertical resize). Its native caret takes `caret-color: var(--mat-lit)` and `caret-shape: underscore`, the underline of the desktop `Caret`; the Other and filter inputs take the same two. `caret-shape` is honoured by Chromium 144+ only, and Safari and Firefox keep their native bar: a drawn overlay caret was turned down as too much machinery for a cosmetic match. The separate "Processing…" row goes away: busy is the readout lamp and the prompt spinner, as on the desktop.
- **Permission** (desktop `DecisionComposer`):
  - `div.acp-harness__composer.acp-harness__composer--permission` > `__permission-row`;
  - `__composer-meta`: the `PERM` readout with its amber LED;
  - `__permission-options`: the page's keys as a run, `a accept · r reject` (the desktop's `A` / `R` "all" do not exist here), each a `<button>`, plus `+N waiting`.

  The tool, subject and argument preview are no longer repeated: the pending `PermissionRow` in the transcript shows them, as on the desktop. The row sits above the composer instead of replacing it (see Implementation notes).
- **Question** (spec 413 prompt in desktop markup): `div.acp-harness__msg-body.acp-harness__question[data-decision=pending]` holding:
  - `__question-row` (subject, `__question-pos` `1/3`) and `__question-detail`;
  - `__question-options` of `__question-option [--focus] [--on]` buttons with `__question-key` caps, `__question-label` and `__question-desc`;
  - the `z` Other row, whose label slot is the real `<input>` styled as the draft-line well.

  Below it, the `ASK` decision row prints `questionActionsHint()`; the hints that are one action (`Enter`, `x`, `z`) are buttons. While the Other field is open the desktop run has no skip legend (`x` would type), so the row adds `Esc x skip`, pressable: spec 413 keeps skip one press away, and Esc then `x` is the same sequence on this page. State, keys and submission are spec 413's, unchanged.
- **Key-hint footer.** A plate strip that continues the command-centre plate: flat `--mat-plate-lo`, no seam. This is DESIGN.md's rule for a footer under a view whose bottom edge is a plate. It holds the current hint set as `.krypton-key-hint` caps (`kbd.css`) and, at the right, the link state as a readout with a lamp: success = live, warning = connecting/reconnecting, danger = ended.
- **Toast.** A floating plate per DESIGN.md Parts: `--mat-brush, --mat-plate`, 1px `--mat-key-edge`, bevel, `--mat-cast`. Its lens is amber for news, green for done and the fault colour for an error; text in theme ink; it sits top-right. `useNotice()` keeps each call's tone and duration as today (3–8s). The session-ended and reconnecting notices persist while that state lasts.
- **Pickers** (copy of `ModelPicker`). The model, permission-mode and lane-action lists all use `aside.acp-harness__model-picker` over `--mat-scrim`:
  - engraved `__model-head`: `// model · <lane>` (or `permission mode`, `lane`, `follow-ups`) and its key legends;
  - a filter `<input>` in a well (DESIGN.md overlay recipe), which keeps spec 411's type-to-filter;
  - `__model-list` of `__model-row [--active]` rows (`__model-name` with the `__model-current` tick, `__model-desc`); rows click.

  The keys are the old switcher's: the filter holds focus, so `↑` / `↓`, `Enter` and `Esc`.
- **Confirm.** The review-thread dialog plate (`acp-review-thread__panel`): an engraved `Confirm` head, the question, then two keys, `<action> Enter` first (the sheet backlights the first) and `Cancel Esc`. Esc never confirms (ADR-0033).
- **Sheets and layers.**
  - `web.css` declares `@layer harness-web;` (after `layers.css`, which main.tsx imports first). Being last, it outranks the `krypton.*` layers for the few page-level adjustments (rail width, textarea, footer, toast, narrow layout) and stays below unlayered rules.
  - The UA chrome of `button` / `input` / `textarea` is stripped in `krypton.reset`, the lowest layer, so every component rule still wins; buttons inherit their row's `text-transform`.
  - It declares no colour, font or material token of its own except `--agent-font: var(--krypton-font-family, …)`, because `agent.css` is not loaded.
  - The earlier stage-scoped `kbd` and reset copies are deleted: the real `kbd.css` and `base.css` now apply.

### Keybindings

Unchanged from specs 410, 411 and 413. Only their legends move into desktop key caps.

## Edge Cases

- **Theme not loaded yet:** `base.css` and `materials.css` fallbacks paint the default dark console until `app.theme` resolves. There is no Binance flash because the Binance sheet is gone.
- **Light scheme:** `data-theme-scheme='light'` (set by `applyKryptonThemePayload`) switches `materials.css` and `theme-scheme.css`, the same as the desktop.
- **Unknown backend id:** `backendLogoId` returns its `default` logo (`krypton-logo-omp`), as on the desktop.
- **Narrow window (≤ 760px):** as before, the rail stacks above the lane at 30vh, and hiding it with `b` gives the lane the full height. The head strip clips like the desktop's, so here its chips give way (they clip) and its keys stay whole.
- **Desktop sheet renamed a class:** `console-markup.test.tsx` fails, naming the class.
- **Loopback `lb.reset` rules** (`[hidden]`, `svg { max-width }`) no longer exist. `[hidden] { display: none !important }` moves into `@layer harness-web`, so hidden overlays stay hidden whatever a component sets.

## Open Questions

None. Defaults taken, which the reviewer may overrule:
1. Pointer input stays on every key, chip action, picker row and question option. This holds even where the desktop part is keyboard-only.
2. The key-hint footer stays, as a plate strip. The desktop shows hints in `? help` instead, but the browser page has no help overlay.
3. The permission prompt stops repeating tool, subject and arguments. The transcript row shows them, as on the desktop.

## Implementation notes

Where the build differs from the approved draft, and why:

1. **The decision row sits above the composer instead of replacing it.** Replacing it unmounts the textarea, so someone half-way through a prompt loses focus when a permission arrives and their next `a` would accept it. Spec 411 keeps a half-written prompt's box and focus; that safety wins over matching the desktop here.
2. **Only `LaneSymbol` and `Spinner` are mounted.** `Chip` and `EmptyState` are one element each; a mount would add a host box around it, so they are copied like the composite parts.
3. **The permission run is `a accept · r reject`.** The draft copied the desktop's `A all` / `R all` and `Esc lanes`, which this page does not answer.
4. **Rail layout.** The diff figures moved from the head line to the end of the meta line, and the rail is wider than the desktop's, so the lane name is not cut to a few letters.
5. **Opaque canvas from `--krypton-bg-rgb`.** `--krypton-bg` may carry an alpha meant for the desktop showing through; over a browser's white canvas it read grey.
6. **`Esc x skip` while the Other field is open** (see Question).
7. **The boot placeholder** in `krypton-web.rs` dropped the kit's `lb-boot` class.

Checked in a real browser (Chromium, `browse`) against the real `HarnessWebApp` bundle with stubbed control replies and the running app's own `app.theme` payload: busy, permission, question, picker, confirm, toast and narrow states; every text element in the user's `[font] family`; no `lb-` class on the page.

## Out of Scope

- What the transcript rows show and which row hints are hidden (spec 412).
- New features or keys; any change to the control API, the proxy allowlist or the event stream.
- The loopback app's own pages, which stay Binance (`DESIGN.binance.md`).
- A help overlay (`?`) for the web.

## Resources

- [Visual Studio Code for the Web](https://code.visualstudio.com/docs/setup/vscode-web) — the browser build runs the same workbench UI as desktop; prior art for one UI layer across desktop and browser.
- [coder/code-server](https://github.com/coder/code-server) — serves the desktop VS Code workbench to a browser; same DOM and CSS as desktop.
- `DESIGN.md` (Parts, Surfaces → Harness, Overlays and dialogs), `DESIGN.binance.md`, spec 381 gallery stage — internal sources for every recipe above.
