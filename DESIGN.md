---
name: Krypton Console
version: 2.5.1
description: Skeuomorphic instrument faceplate — brushed graphite (aluminium in the light scheme) with engraved labels, recessed display wells, flat keys and lit lamps, over a transparent desktop
appliesTo: "Every surface in the Tauri webview and the live-assist webview, plus Harness Web (src/web/, the harness in the OS browser; spec 414). Materials: src/styles/materials.css (--mat-*)."
colors:
  primary: "#ffb000"       # silk: engraved label fill, --mat-silk (light: #6e4700)
  lit: "#ffd880"           # lit legend (colour only, no glow), --mat-lit (light: #6e4700)
  plateTop: "rgba(46, 49, 56, 0.9)"
  plateBottom: "rgba(23, 25, 30, 0.9)"
  wellFill: "rgba(9, 10, 14, 0.78)"
  keyFace: "rgba(55, 58, 66, 0.95)"
  select: "rgba(255, 176, 0, 0.16)"
  foreground: "#b0c4d8"    # theme ink (krypton-dark), --krypton-fg
  accent: "#0cf"           # theme accent (krypton-dark): cursor, links, window LEDs, window focus ring
  screen: "rgba(6, 10, 18, 0.5)"   # --mat-screen = theme backdrop at [visual] opacity
  lampPass: "rgb(57, 255, 127)"    # --krypton-success-rgb
  lampFault: "rgb(255, 58, 92)"    # --krypton-danger-rgb
  lampWarn: "rgb(232, 197, 71)"    # --krypton-warning-rgb
  keyRunning: "#6dd0ff"
  keyDone: "#a8ffbf"
typography:
  label:
    fontFamily: "Mononoki, JetBrains Mono, ui-monospace, monospace"
    fontSize: "11px"                 # --krypton-chrome-font-size; uppercase, engraved
    fontWeight: 600
    letterSpacing: "0.13em"
  legend:
    fontFamily: "Mononoki, JetBrains Mono, ui-monospace, monospace"
    fontSize: "11px"                 # printed on a key
    letterSpacing: "0.09em"
  body:
    fontFamily: "Mononoki, JetBrains Mono, ui-monospace, monospace"
    fontSize: "13px"
    letterSpacing: "0em"
  readout:
    fontFamily: "Mononoki, JetBrains Mono, ui-monospace, monospace"
    fontSize: "11px"                 # tabular-nums, mandatory on every changing digit
rounded:
  part: "8px"        # windows, panels, wells, keys, lamp windows, readouts (--krypton-border-radius)
  tab: "6px"         # selector keys inside an 8px channel
  capsule: "999px"   # tags, counters, chips (never a status word); LEDs stay 50% circles
  flush: "0px"       # interior panes that meet an edge: the dock column, the harness composer
spacing:
  hairline: "1px"
  xs: "4px"
  sm: "8px"
  md: "14px"
  lg: "20px"
  xl: "28px"
motion:
  press: "a held key sinks 1px with an inset shadow (:active); no transition"
  layout: "WAAPI transform/opacity for window morph, workspace slide, entrance"
  ambient: "none in default chrome — lamps glow steadily; opt-in [fire] may also burn along the progress band, hanging from it down over the window's own terminal with embers falling below (spec 392)"
forbidden:
  - "backdrop-filter: blur()"
  - "fully opaque plate (max alpha 0.94; a narrow overlay adds a solid underlay)"
  - "infinite or decorative chrome animation: pulses, sweeps, shimmers, orbits, scanlines, vignettes; only the existing opt-in [fire] effect may animate the progress band and the terminal below it (spec 392)"
  - "glow on anything but a lamp, an LED lens or the terminal progress ring's arc: legends, labels and titles never glow (the one exception is the composer bloom's one-shot afterimage flash)"
  - "coloured outlines or frame glows on status labels, tags and badges; state colour belongs to their ink, tint and LED, never their border"
  - "box-shadow, text-shadow or gradient on a repeated row (transcript row, diff line, list row), except the compact label readouts defined in spec 383"
  - "a button taller than one line: a key's state badge sits beside its label or is dropped"
  - "left-edge accent rails for selection (ADR-0027)"
  - "L-shaped corner brackets or screw-head ornaments"
  - "a keyboard shortcut written as text (`[a] accept`, `esc close`) where a key cap can be drawn (the which-key legend chart prints its keys flat: nothing in it is pressable)"
  - "colouring model findings as pass/fail (ADR-0004)"
  - "declaring --mat-* anywhere but src/styles/materials.css"
  - "raster textures in faceplate materials; the brush is a CSS gradient (user-selected workspace images are content, spec 395)"
---

# Krypton Console

## Overview

Krypton is a keyboard-driven terminal emulator dressed as a piece of instrument hardware: every
window is a brushed faceplate with a display set into it, labels engraved into the metal, what a
surface *shows* behind recessed glass, what it *does* on keys you could press, and its state on lamps.
The desktop still shows through the screens and, faintly, through the plates.

The rule that keeps it readable: **material carries role, colour carries state.** Plate, well and key
say what a thing is (label, display, control). Harness transcript source labels also use distinct
ink to identify who produced a row; assessment and permission outcomes retain their own state ink.

Content stays flat. The terminal grid, prose, code, diffs, canvases and documents sit in wells as plain
text on the screen fill: texture there would cost legibility where the user reads most.

## Materials

Every part reads one set of `--mat-*` custom properties declared once, on the document root, in
`src/styles/materials.css`: graphite in `krypton.base`, brushed aluminium in `krypton.scheme` under
`html[data-theme-scheme='light']`. Component and view sheets read them and never declare them.

Gradient tokens are composed from colour-stop tokens on the root (`--mat-plate-hi/mid/lo` →
`--mat-plate`), so a theme's `[tokens]` table (spec 303) can recolour any material: it is applied
inline on `<html>`, beats the sheet, and the composed gradients re-resolve with its stops.

| Token | Role |
|---|---|
| `--mat-plate`, `--mat-brush` | The faceplate: top-lit graphite at 0.9 alpha under a faint (under 1%) vertical brush |
| `--mat-bevel-hi/lo` | The plate's lit inner edge and the dark seam where it meets what is next to it |
| `--mat-well`, `--mat-well-fill` | A recessed display: gradient for a standalone well, flat fill for a well cut into rows |
| `--mat-well-depth/wall/lip`, `--mat-well-shadow` | Inner top shadow, 1px wall, light lip under the bottom edge |
| `--mat-groove-lo/hi` | An etched line: dark cut plus the light edge below it |
| `--mat-key`, `--mat-key-hover`, `--mat-key-down` | Key faces: resting, hovered, held or latched |
| `--mat-key-edge`, `--mat-key-raise`, `--mat-key-sunk` | Key outline, rest stack (`none`: keys are flat), pressed stack |
| `--mat-engrave`, `--mat-print` | Text cut into the plate; legend printed on a key |
| `--mat-silk`, `--mat-lit`, `--mat-lit-glow` | Amber label fill; lit legend (colour only, no glow); `--mat-lit-glow` is kept for one effect only, the composer bloom's one-shot afterimage flash |
| `--mat-lens-off/on`, `--mat-lens-glow`, `--mat-glint` | Amber LED unlit / lit, its glow, the specular glint every lens starts from |
| `--mat-select` | The full-row selection tint |
| `--mat-scrim`, `--mat-cast` | The dimmer behind a modal plate; the one shadow a floating plate casts |
| `--mat-screen` | The display behind the bezel: the theme backdrop with `[visual] opacity` applied |

A custom property that references another resolves where it is declared, so a component cannot
re-tint a composed token by overriding one stop on its own element. A coloured lamp spells its own lens
from `--mat-glint` and its state colour (see Lamps).

## Parts

Every surface is assembled from these. The recipes are the contract; deviate only with a reason in a
comment.

- **Plate.** `background: var(--mat-brush), var(--mat-plate)`, a 1px `--mat-key-edge` border on
  free-standing panels, and `inset 0 1px 0 var(--mat-bevel-hi)` on its lit edge. A plate strip that
  meets the screen (titlebar, tab bar, footer, toolbar, status bar) takes a border on that one side
  only. A floating plate (overlay, dialog, toast, picker) adds `var(--mat-cast)` and nothing else
  outside it. Brush only on plates — never on a well, a screen or a repeated row.
- **Engraving.** Headings, section and column labels, the window title: `--mat-silk` (or an ink tier
  for secondary labels), uppercase, label typography, `text-shadow: var(--mat-engrave)`. Engraving
  sits on the plate, never inside a well.
- **Well.** `background: var(--mat-well); box-shadow: var(--mat-well-shadow); border-radius: 8px`,
  inset at least 8px from the plate edge on panels. A run of sibling rows forms one well without a
  wrapper: the first slice carries the top shadow and corners, the last the bottom wall and lip, the
  rows between are split by grooves (`border-bottom: 1px solid var(--mat-groove-lo)`). A well inside
  a row (an expanded detail, a tag) is a deeper recess. Inputs are wells; their caret is the theme
  cursor colour.
- **Screen.** The display a window or lane exists to show: `background: var(--mat-screen)` with the
  well's inset depth drawn inside the existing box, so the terminal cell grid never shrinks.
- **Key.** One line, `min-height` 28px (24px in dense rows), `border: 1px solid var(--mat-key-edge)`,
  `border-radius: 8px`, `background: var(--mat-key)` (one flat colour, no gradient),
  `box-shadow: var(--mat-key-raise)` (`none`: a key is flat at rest, no raise or highlight), ink legend
  with `text-shadow: var(--mat-print)`. Hover: `--mat-key-hover`. Held (`:active`) or latched
  (`aria-pressed="true"`, `--active`): `--mat-key-down` + `--mat-key-sunk`, legend `--mat-lit` with no
  glow. Running action: latched and backlit cyan (`#6dd0ff`); done: at rest and backlit green
  (`#a8ffbf`) — the key face is lit, the legend takes the colour without a glow. Every action
  state keeps the neutral `--mat-key-edge` border and material shadow; no state-coloured outline
  or inset frame glow, including running, done, disabled and hover. Keyboard focus remains distinct.
  Disabled: unpowered at 0.45 opacity, except a running key. A state badge sits
  after the label behind an etched divider; it is cut first, and a key under 128px drops it.
- **Key cap.** A keyboard shortcut drawn in text is a `<kbd>` built by `src/ui/kbd.ts`, styled by the
  one rule in `src/styles/kbd.css`: inline, `padding: 0 4px`, `border: 1px solid var(--mat-key-edge)`,
  `border-radius: 4px`, `background: var(--mat-key-down)`, `box-shadow: var(--mat-key-sunk)`, legend
  `--mat-lit` with `text-shadow: var(--mat-print)` at 0.92em, `line-height: 1.1` so a cap never grows
  its row. The action follows as printed legend in the host's ink (`a accept` reads as a cap, then
  `accept`); a cap and its legend never wrap apart. Legends print what is pressed: letters as typed
  (`a`, `A`), named keys as words (`Esc`, `Enter`, `Tab`), modifiers as macOS symbols inside the cap
  (`⌘Enter`, `⌃C`). A cap is never recoloured: a state colour goes on the legend. Text that cannot
  hold markup (tooltips, `aria-label`, input placeholders) keeps the same spelling as plain text.
  Shortcut caps stay recessed at rest, including hint labels, question hotkeys and Live Assist
  header shortcuts (spec 382). This is appearance only: no pressed semantics or 1px translation.
  Action-button faces retain their normal flat/held states.
- **Selector keys.** Tabs: a recessed channel (a well with 3px padding) of 6px keys, each with a 6px
  LED before its legend. The shown tab is latched down with its LED lit; a count is a small readout
  window on the key.
- **Lamps.** An LED is a 6px circle (8px for the window's own LED in the titlebar):
  - unlit: `background: var(--mat-lens-off); box-shadow: inset 0 1px 1px rgba(0,0,0,.6), 0 1px 0 rgba(255,255,255,.08)`;
  - lit amber: `background: var(--mat-lens-on); box-shadow: var(--mat-lens-glow)`;
  - lit colour `--x-rgb`: `background: radial-gradient(circle at 35% 30%, var(--mat-glint) 0 12%,
    rgb(var(--x-rgb)) 45%, rgba(var(--x-rgb), .55) 100%); box-shadow: 0 0 4px rgba(var(--x-rgb), .9),
    0 0 10px rgba(var(--x-rgb), .4)`.

  A status word — a lane's `NEEDS PERMISSION` or `ERROR`, a check's `PASS`, a ticket's status, a
  save or run state, a controller's health, the titlebar program status `CLAUDE-CODE · DONE` — is a
  lamp window, never a capsule. Lit: the LED and its legend behind lit glass — an `inline-flex` row,
  the 7px lit LED 6px before an 11px/700 legend at `0.04em` (uppercase for a state word) in the
  state ink, `padding: 2px 8px 2px 6px; border: 1px solid transparent;
  border-radius: 8px; background: linear-gradient(180deg, rgba(var(--x-rgb), .2),
  rgba(var(--x-rgb), .06)); box-shadow: none`. The transparent border preserves geometry;
  there is no visible outline, bevel or halo around the label. Only its LED glows.
  An amber lamp window takes the amber lens and the `--mat-lit` legend (the footer's mode, a held
  orchestrator seat, work in progress). Unlit: the dark LED and the legend in ink, with no glass,
  border or padding. A healthy link that only needs to stay visible (the titlebar SSH badge) keeps a
  well-fill window at 8px with its LED lit; glass is for a state that asks to be seen. A status lamp
  sits inside its window, before the legend, never beside it, and replaces a status glyph rather
  than standing next to one.

  A capsule is for a tag, a counter or a chip that is not a status word. Lit, it is glass:
  `border: 1px solid transparent; border-radius: 999px; background: radial-gradient(ellipse
  at 50% 0%, rgba(var(--x-rgb), .3), rgba(var(--x-rgb), .07) 75%); box-shadow: none`,
  legend in the state ink, with no coloured outline or frame glow. Unlit, it is a
  `--mat-well-fill` capsule in ink.
- **Chips.** Verdicts and kinds outside the transcript are embossed labels on a key face, tinted by
  their colour, with the status LED first on the key face, 5px before the legend. Transcript labels
  (permission and question decision, execution state, provider-error meta, notice action) stay flat ink:
  no key face, capsule, border, or shadow; an existing LED sits before the legend. The readouts
  below are the narrow exceptions. Rails run-history verdicts remain flat ink with their existing glyph
  and state colour: no background, border, padding or shadow.
- **Readouts.** A small well holding a tabular-nums figure, with its label engraved beside or under it.
  The workspace footer's Git branch is a neutral-ink well readout, not a green success label:
  `--mat-well` + `--mat-well-shadow`, 8px radius, 2px × 6px padding, chrome-size type with the
  ref's original case. Its dirty dot stays warning amber. In detail density, an 8px gap replaces the
  separator before this well so no groove is painted inside it; the footer remains 28px tall.
  Tool names, code-cell languages and Guardian outcomes (spec 383) use the composer's BYPASS readout recipe: `--mat-well` +
  `--mat-well-shadow`, 8px radius, 1px × 7px padding, 6px LED gap, body-size × 0.72,
  uppercase at 0.08em tracking, and no border or text-shadow. This includes generic tool kinds,
  filesystem verbs, permission tool tags, embedded Agent tool names and code-cell language labels. Existing identity ink
  and LED meanings stay; the material belongs only to the small name label, never its row,
  subject or output. A permission decision keeps its own LED rather than duplicating it.
- **Scrim.** Behind a modal plate: `background: var(--mat-scrim)`. Never blur.

## Surfaces

- **Terminal window.** A bezel around a screen. The titlebar (36px), tab bar and footer are plate
  strips; the body is the screen. The window has a 1px `--mat-key-edge` border, the bevel on its top
  edge and one `--mat-cast`. Focused: the titlebar LED lit in the window accent, the title in
  `--mat-lit` with no glow (the title clips, so a bloom would read as a box), and a 1px window-accent
  ring at 0.55 alpha (`box-shadow: 0 0 0 1px`), no glow. The shown tab's title is lit the same way.
  Unfocused: LED unlit, title engraved ink. When the shown tab is one view whose bottom edge is a
  plate (the harness command centre, a content view's status readout), the footer continues that
  plate: no seam, no bevel, flat `--mat-plate-lo`, which is where the view's plate ends.
- **Window accent** (`--krypton-window-accent`, lane accents, manual pick, signal states) colours the
  window's LEDs — titlebar and its tabs — and the window focus ring. Labels stay silk. Footer lane
  marks carry no LED: the initials alone name the lanes.
- **Overlays and dialogs** (palette, which-key, hints, quick overview, dashboards, inline AI,
  toasts, harness pickers and dialogs; the prompt dialog is the paper sheet below): one floating
  plate over `--mat-scrim`; modal plates are centred in the active terminal window; engraved
  head; input well; the result list is one well with grooves and a full-row `--mat-select` tint;
  actions are keys; the key-hint foot prints each key as a key cap and its action as legend. Hint
  labels are key caps. Which-key is a legend chart, not a keypad: nothing in it is pressable, so its
  keys are flat keyboard labels printed on the plate — at the label's size (`--krypton-font-size`)
  in `--krypton-ink-2` over the label's `--krypton-ink-3`, 700 where the font has a bold face,
  left-aligned in their track, with no border, fill, shadow or text-shadow; an effect colour goes on
  that ink.
- **Prompt dialog sheet** (spec 373) — the one paper surface in the app. The whole Smart Prompt
  Dialog is a typewriter sheet floating over `--mat-scrim` (cream paper edge to edge, ink in the
  configured `[font] family`, margin rule, steel rail and a carriage with three LEDs riding under the
  caret line, a one-shot typebar strike and ink afterimage per key, lamplight across the whole sheet
  under the dark scheme). It is the document being written (ADR-0030), and the dialog is that
  document: the target chip and the foot are print on the paper, ruled with a thin ink line instead
  of a groove. The rail and carriage always show whole: they sit above the lamplight, the carriage
  above everything on the dialog, and at a margin it overhangs the sheet's edge instead of being cut.
  Key caps and the target lamp stay faceplate parts and sit above the lamplight; in the
  dark scheme the head and foot print is dark where the lamp lights it and pale where the sheet is in
  the dark. It moves only when the caret moves; no ambient motion.
- **Workspace backgrounds (spec 395).** A user-content layer beneath the transparent workspace, not a material: static colours, fixed gradients or imported images may be opaque. The Backgrounds manager remains a plate with flat library rows, image/colour swatches, a screen preview and selector keys. Follow the approved composition: a narrow Library sidebar on the left; a broad Preview on the right, with Appearance and then one compact Event Rules section below it. Do not replace this hierarchy with an equal-column dashboard or Base/Needs permission editing modes. Library selection always edits the normal-background preview; the single Needs permission row owns its target picker, On/Off control and Save rule key. Apply, Return to base and Restore Desktop sit along the bottom, aligned with the editor. All manager text inherits configured font family/size. Library/details scroll independently; narrow panes stack the sidebar above the same preview/control hierarchy, and short panes may also scroll the outer view rather than clip controls. The broad preview has pane-bounded height, not a viewport-aspect constraint that makes it tiny. Image fit/position controls are source-specific; other sources explain where to edit colour. Hex and percentage inputs reserve content space independently of the global border-box reset, including native number steppers. The preview's sample window uses current screen/material tokens; it is not a screenshot or a second terminal. Content dimming/opacity never reaches windows, fire, music or chrome.
- **Quick Terminal.** A plate drawer around a screen.
- **Harness.** The lane body is a screen (the window's screen shows through; a lane adds the well's
  inset depth, not a second fill). The lane head is a plate strip with the name engraved and status as
  a lamp; the zen rail is a plate column of selector keys with LEDs; in Zen the rail, the shown
  lane's head strip and the composer plate are one plate around the lane's screen, with no seam where
  plate meets plate (the screen draws its own edges); the composer is a flush plate with
  the draft line in a well; transcript rows are flat text on the screen under engraved labels; tool
  rows have a recessed tool-name readout with the status LED inside and a flat subject; their output
  well stays aligned with the label (plain output has no label; meaningful labels such as `stderr` are engraved);
  consecutive TOOL, GUARD, AGENT, plain USER, or successful FS rows show their source label once,
  then a continuous etched groove (1px dark cut + 1px light lip from `--mat-groove-lo/hi`, at 65% opacity), starting below the first label and spanning each later row's label gutter;
  a different source or an action row starts a new label, and every action remains visible;
  resolved permission and question rows carry their LED before a flat decision label; a decision
  composer's `PERM` / `ASK` label is a readout like the composer's mode readout, at the same 0.72em,
  its amber LED lit; permission and question options print their keys as key caps;
  floating lane cards are small plates. The right dock column is a flush plate of wells, keys and lamps,
  and it is one plate with the shown lane's head strip beside it: no seam, bevel or cast shadow where
  they meet; the screen draws its own right edge.
- **Content views.** The file browser and the markdown reader are one plate: the path and the status
  are readout wells engraved into it; the list is a well and the preview a screen well, set side by
  side 8px apart. Other views' toolbars, status bars, breadcrumbs and sidebars are plates, readouts
  and wells. Markdown prose, diff tables, file previews, request/response bodies, the Excalidraw
  canvas, the native webview and review-board documents stay flat.

## Colour and state

- Plate labels and lit legends use `--mat-silk` / `--mat-lit`: amber hardware ink. Harness transcript
  source labels use a small identity palette: `USER` uses `--agent-user`; `AGENT`, `PERM`, and `ASK`
  keep amber; `TOOL`, `SH`, `FS`, and `WRITE` use `--agent-blue`; `GUARD` uses `--agent-magenta`;
  `THOUGHT`, system, memory, restart, and lane mail use secondary ink. A live thought retains its
  amber live legend. Provider faults retain warning ink. Source colour does not encode a verdict.
- Body text uses the theme ink: `--krypton-fg` with its alpha ladder in the dark scheme, the
  `--krypton-ink-2/3/4` tiers in the light scheme (spec 321). Never dim text with `opacity`.
- The theme accent keeps four jobs: the terminal cursor, links, window LEDs and the window focus
  ring. Controls focus with a `--mat-lit` outline (see Focus).
- Lamps take `--krypton-success-rgb` (pass), `--krypton-danger-rgb` (fault),
  `--krypton-warning-rgb` (warning). Actions are cyan running, green done; those are not verdicts.
- Model findings stay neutral evidence (ADR-0004): severities, tags and clean/findings verdicts use
  ink and amber only. Colour appears only for a fault or something the human must act on (ADR-0017).
- Selection is a full-row `--mat-select` tint inside its well, never an edge rail (ADR-0027).
- All colours flow through tokens: `--krypton-*` (theme, written inline on `<html>` by `theme.ts`),
  `--mat-*` (materials), `--agent-*` (the shared surface palette `theme.ts` emits), or a
  component-local `--x-rgb` state variable set from one of those.

## Typography

Monospace everywhere. Labels are uppercase engraving (11px, 600, `0.13em`); key legends 11px at
`0.09em` (which-key's flat key labels, which have no cap, take their row label's size); tab titles keep their natural case (a path or a command). Body is mixed case at normal
spacing. Every digit that changes — timers, counts, gauges, sizes, percentages — uses
`font-variant-numeric: tabular-nums`, and sits in a readout when it is a figure on its own.

The Backgrounds manager (spec 395) uses the configured `--krypton-font-size` (`[font] size`)
for its body, headings, labels, selector legends, readouts and preview sample, rather than fixed
small chrome sizes. Its text controls inherit that size; directional anchor glyphs keep the
nine-position selector compact without shrinking its text or losing accessible position names.

## Geometry

8px on every rectangular part: windows, panels, wells, keys, readouts, toasts. 6px only for selector
keys inside an 8px channel. Capsules are `999px` (tags, counters, chips); a status word is an 8px lamp
window. LEDs and status discs are circles. 0px only on an
interior pane flush with an edge (the dock column, the harness composer). Titlebar and tab heights
come from the theme (36px built in, so the selector keys are 26px and the titlebar keys 24px). Below
`320 × 120` a window collapses to its titlebar plate; below 200px wide it closes.

```
┌─ plate ─────────────────────────────────────────────────────┐
│ ● TITLE (engraved / lit when focused)        [key] [key] NN │  ← titlebar strip, LED in window accent
│ ╭ channel ─────────────────────────────╮                    │  ← tab bar: selector keys (2+ tabs)
│ │ [● 01 tab] [● 02 active↓] [● 03 tab] │                    │
├─────────────────────────────────────────────────────────────┤
│▓ screen well (inset depth, --mat-screen, flat terminal grid) │
│                                                             │
├─────────────────────────────────────────────────────────────┤
│ [readout] [readout]                         footer strip    │
└─────────────────────────────────────────────────────────────┘
```

## Focus

Keyboard-first: every focusable element shows `:focus-visible`. Windows: lit LED, lit title,
1px accent ring. Controls: `outline: 1px solid var(--mat-lit); outline-offset: 2px`, solid, no glow.
The active row of a list is the full-row `--mat-select` tint (plus its outline when it has focus).
A panel that holds the keyboard (the dock's Rails, Ticket and Assistants panes) draws no border or
outline around itself. A list panel says it holds the keys through its selected row instead: while
focus is inside, that row's text is lit `--mat-lit`; state colours (pills, outcomes, chips) and
backend logos keep their own. Off focus the row keeps only the `--mat-select` tint.

## Form controls

Buttons are keys; the single confirming action of a dialog is a key with a lit legend. Text inputs
and textareas are wells. Checkboxes are a 12px key that latches down with its LED lit. Selects open as
palette-style overlays, never native menus. Disabled controls keep their geometry and drop to 0.45.

## Scrollbars

8px, WebKit pseudo-elements only. The track is transparent (the well shows through); the thumb is
`rgba(var(--krypton-fg-rgb), .18)` with the 8px radius, `.32` on hover. No buttons.

## Gauges and progress

A gauge is a 4px well track with a flat fill in `--mat-silk` or the state colour and a 1px inset top
highlight; no glow, no sweep. Its label is engraved above it, its value a readout at the right end.
Indeterminate work shows a steady lit lamp and a label saying what is running.

Terminal progress (OSC 9;4) draws in the header band, the centre ring or both (`[visual]
progress_display`, default band). The header band is then a gauge by the rule above: its track drops
to an unlit tint of the state colour (the window accent, warning when paused, fault on error) and a
flat fill grows from the left to the percentage, with the 1px inset top highlight and no glow. Busy
work lights the whole band steadily at half strength. Completion is one lamp flash, then a fade back
to the idle tint.

The terminal progress ring (OSC 9;4, centred behind the terminal text) is the one glowing gauge. Its
arc is lit in the state colour with a soft halo of its own colour, over an unlit ring of that colour
at the same width: no well, so no dark edge. Its percentage readout and label never glow, and it has
no sweep and no orbit.

## States

- **Disabled** — unpowered: 0.45 opacity, geometry kept, `cursor: not-allowed`.
- **Loading** — a one-line label and a steady lamp. Spinner glyphs and ticking counters may change
  content; nothing pulses.
- **Empty** — an engraved headline and a body line, centred in the well.

## Links and inline code

Links use the theme link colour, underlined with a 2px offset; no glow. Inline code sits in a small
`--mat-well-fill` chip with a 1px groove border.

## Motion

- **None ambient in default chrome.** No pulse, breathing, sweep, shimmer, orbit, scanline, radar
  ping or vignette. Live state is a steady lit lamp. The opt-in `[fire]` exception below does not
  permit other decorative chrome animation.
- **Blinks** — only text carets, the terminal cursor and the selection-mode cursor; they stop under
  `prefers-reduced-motion`. A JS spinner glyph and ticking counters stay: they change content, not
  light.
- **Kept** — WAAPI layout transitions on transform and opacity (window morph, workspace slide,
  entrance and exit), the 1px key press, one-shot event flashes up to 600ms drawn as a lamp flash,
  the 220ms transcript row enter.
- **Workspace permission backdrop (spec 395)** — the one opt-in Needs permission rule may make a one-shot 280ms ease-out opacity crossfade between saved base and target content; it reverses when the last ACP permission clears. No ambient animation or additional event rules. Reduced motion and hidden documents settle instantly; Restore Desktop is immediate. Local Try it animates only the preview.
- **Reduced motion** — entrances capped at 120ms; caret blinks stop; hover and focus changes are
  instant.
- **Config effects** keep their own behaviour: `[shader]`, cursor trail, `[fire]`, the `[music]`
  circuit trace, perspective tilt. The existing opt-in `[fire] on` effect hangs from the existing
  progress band's top edge down over each burning window's own terminal (spec 392), a third as
  tall as the workspace fire, its embers falling below the flames, over the gauge fill and the
  terminal's first lines; the titlebar's text, tab strip, status and controls stay clear. The
  flames are only as wide as the band (its existing margins), fading over its last 24px at each
  end, never the full titlebar length. A canvas in `.krypton-window__chrome` sits on the band's top
  edge as the chrome's top layer; while it exists the chrome stops clipping so the part below the
  chrome shows, and while it shows the window is lifted over its sibling windows so the part
  reaching past a short window's bottom paints over the window below (overlays, the Quick Terminal
  and the footer stay on top). Each titlebar uses its own window's configured burn state; the workspace fire stays
  beneath all windows, fades across 72px at each screen edge and uses the aggregate priority.
  No new trigger or config key; OSC 9;4 progress
  alone never ignites fire. Keys and readouts keep their materials, hit testing and drag behaviour;
  chrome height is unchanged. Under reduced motion, fire is static and redraws only on state,
  look or size changes.
- **Header progress band** — the separate 6px display well keeps its full height and flat accent
  tint at rest; the spec 188 oscilloscope remains removed. OSC 9;4 drives its gauge fill and
  existing completion/fade/dismiss behaviour (spec 390). Fire uses the band's lower edge as its
  source without replacing or subdividing the full-height progress fill; `progress_display = "ring"`
  hides only that fill, not fire.

## Elevation and z-index

| Layer | z-index | What lives there |
|---|---|---|
| base | 0 | Workspace surface |
| window | 100 | Terminal windows (unfocused) |
| windowFocused | 110 | The focused window |
| paneOverlay | 200 | Overlays drawn on a pane |
| overlay | 1000 | Quick Terminal, command palette, which-key |
| modal | 2000 | Confirmation dialogs, blocking forms |
| toast | 3000 | Transient notifications |
| hint | 4000 | Leader-key hints, hint-mode labels, debug overlays |

## Transparency hierarchy

1. **Document roots and workspace** — always transparent; the desktop shows through by default. An optional independent background-content layer sits beneath the workspace (spec 395); choosing Desktop removes its paint.
2. **Screen** — `--mat-screen`: the theme backdrop at `[visual] opacity` (default 0.5; light themes
   floor at 0.94).
3. **Plates** — 0.9 (dark) / 0.94 (light), whatever `[visual] opacity` says, so chrome stays legible.
4. **Floating plates** — the same plate over `--mat-scrim`.

No faceplate is fully opaque; user-selected workspace background content is not a faceplate. A narrow overlay that must hide what is under it adds a solid underlay
(`--agent-surface-solid`) beneath the plate.

## Performance

- Brush and stacked bevels only on plate strips and panels.
- A repeated row (transcript row, diff line, tool output line, file row, palette result) gets no
  box-shadow, text-shadow or gradient: at most one groove border and the selection tint.
- One `--mat-cast` per floating plate; no outer glows on windows.
- Budget: keypress-to-render under 16ms, layout animation at 60 FPS, idle CPU under 1%.

## Accessibility

- **Contrast.** Dark: `--mat-silk` on the plate is 9.0:1 over a black wallpaper and 6.4:1 over white;
  `--krypton-fg` 9.2:1 / 6.5:1. Light: `#6e4700` on the 0.94 aluminium plate is 5.2:1 / 6.1:1.
- **Real edges.** Every key keeps its 1px border, so it reads as a control without its shadows.
- **Focus** is mandatory and keyboard-only (`:focus-visible`).
- **Reduced motion** — see Motion.

## Theming

A theme TOML at `~/.config/krypton/themes/<name>.toml` may set the `colors` palette, the `ansi` table,
the backdrop and selection alphas, the accent, and the Quick Terminal screen fill. Panels, palettes
and key caps take no theme colours: they are material. Its `[tokens]` table may recolour any
`--mat-*` colour stop or shadow (values pass the spec 303 allowlist; gradients are composed in
`materials.css`). A theme may not change geometry, motion, typography or focus: those are the
identity, not the palette.

## Platform constraints

- **`backdrop-filter: blur()` is banned.** It freezes the transparent WKWebView on macOS. Depth comes
  from alpha, gradients and shadows.
- **No CSS frameworks, no UI libraries.** Vanilla CSS, BEM naming, `krypton.*` cascade layers
  (`src/styles/layers.css`).
- **No images for materials.** Brush, bevels, wells and lenses are CSS gradients and shadows.

## Sibling aesthetics

Every surface in the app webview follows this file, and so does **Harness Web** (`src/web/`): it is
the harness seen from the OS browser, so it is dressed in the desktop harness's own parts and sheets
on an opaque theme-background canvas, never in loopback-kit styling (spec 414, ADR-0036). The only
sibling is **`DESIGN.binance.md`**: the loopback app opened in the OS browser (`src/loopback/`), a
separate document with its own tokens. Its GenUI preview stage imports `materials.css`, so catalog
components render as they do in the app.

A new sibling needs a reason that is not taste: a separate document, or a surface that is not Krypton
chrome. It gets its own `DESIGN.<name>.md` with this frontmatter shape and a single root scoping
selector, and nothing in it bleeds out of that selector.

## Changelog

- **2.5.1** — Harness Web (`src/web/`) moves from `DESIGN.binance.md` to this file: one
  `.acp-harness` root in the Zen shape built from the desktop harness parts and sheets, over an
  opaque theme-background canvas (spec 414, ADR-0036).
- **2.5.0** — Keys are flat: `--mat-key` and `--mat-key-hover` are one solid colour instead of a
  top-lit gradient, and `--mat-key-raise` is `none` in both schemes, so a button reads as a control
  by its 1px edge alone. Held and latched keys, key caps and the 1px press are unchanged.
- **2.4.7** — Restore the approved Backgrounds sidebar / broad-preview hierarchy, Appearance and compact rule below it, and bottom actions aligned with the editor. Remove competing editing modes; the rule owns its target picker and save action. Preserve configured type, real-pane scrolling and full input contents (spec 395).
- **2.4.6** — Backgrounds fits its actual pane: height-bounded preview, four/two/one-column responsive editor, separate commit/shortcut strips, short-pane scroll fallback, and content-sized hex/percentage fields with native stepper allowance. Configured text size is unchanged (spec 395).
- **2.4.5** — Backgrounds uses configured standard-size text throughout its manager, with equal-width Library/Preview and Appearance/Event Rules rows, a full-width aspect-correct preview, bounded library scrolling and accessible directional anchor keys (spec 395).
- **2.4.4** — User-selected static workspace backgrounds are content beneath the transparent shell, never raster faceplate materials. One opt-in ACP Needs permission rule permits a one-shot 280ms crossfade, instant for reduced motion/hidden documents; no ambient or additional event animation (spec 395).
- **2.4.3** — Titlebar fire hangs down instead of rising: it starts at the progress band's top
  edge and burns down over the window's own terminal, embers falling below the flames; the
  titlebar itself stays clear (spec 392).
- **2.4.2** — Titlebar fire is a third as tall as the workspace fire (40px built in, times
  `[fire] height`): the flames stay over the titlebar and only their embers drift past the top of
  the window (spec 392).
- **2.4.1** — The existing opt-in `[fire]` config effect burns along the progress band, as wide as
  the band, and rises from its lower edge through the titlebar and past the top of the window,
  over text, tabs, controls and the unchanged 6px progress fill (spec 392), independently per
  window; a window whose fire shows is lifted over sibling windows. Workspace fire stays unchanged. This is a narrow motion exception, static under reduced motion, not permission
  for arbitrary chrome animation.
- **2.4.0** — The header band is the terminal progress gauge (spec 390): an unlit track and a flat
  fill in the state colour from the left, busy as a steady half-lit band, no glow. The centre ring
  becomes optional (`[visual] progress_display`).
- **2.3.9** — Tool names use the BYPASS readout well, with compact type and existing identity/status
  ink. The named exception applies only to operation/name labels; rows, subjects, outputs, source
  gutters and decision labels stay flat.
- **2.3.8** — Shortcut caps use the pressed material at rest: recessed face and inset shadow,
  including custom hint labels, question hotkeys, Live Assist shortcuts and Harness gallery previews.
  Geometry, ink, bindings and action-button states are unchanged.
- **2.3.7** — Which-key keys become flat keyboard labels printed on the plate instead of raised
  key caps: the popup is a legend chart and nothing in it is pressable. Without a cap they take the
  row label's size and keep the brighter ink. Hint labels stay key caps.
- **2.3.6** — Workspace Git branch becomes a recessed, neutral-ink readout on the footer plate.
  Original ref case and amber dirty marker remain; compact/detail layout and the 28px rail stay fixed.
- **2.3.5** — Transcript source connectors use the faceplate's neutral etched groove: a dark cut
  beside a light lip, at 65% opacity. Source identity stays in label ink; no glow, gradient or shadow.
- **2.3.4** — Adjacent transcript rows from the same passive source share one visible source label.
  The connector runs from beneath the first label through later gutters; each row stays independently navigable.
- **2.3.3** — Harness transcript source labels use a small identity palette: user cyan, agent and
  action prompts amber, machine work blue, Guardian magenta, and system provenance secondary ink.
  Their typography and flat row treatment stay shared; outcomes keep separate state ink.
- **2.3.2** — Status labels and lit tags lose their coloured outline and wrapper shadow.
  Transparent borders retain their dimensions; text colour, background tint and the LED remain,
  with glow confined to the LED. Applies across Rails, harness badges and content-view status
  labels; controls, panels and focus rings keep their own borders.
  Action keys likewise keep their neutral border and material shadow in every state; cyan/green
  belong to their face and legend, not a coloured outline or inset frame glow.
  Rails run-history verdicts drop their embossed key face entirely and become flat-ink labels;
  their glyphs, state colours and typography stay unchanged.
- **2.3.1** — The prompt dialog is one sheet of paper edge to edge (spec 373 amendment B): the
  faceplate frame around the slip is gone, the target chip and key-hint foot are print on the paper,
  and the dark scheme's lamplight falls across the whole sheet. Key caps and the target lamp stay
  faceplate parts.
- **2.3.0** — A status word is a lamp window like a Rails check's `PASS`, never a capsule: its LED
  inside before the legend, 8px corners, linear glass with an inner shade, an 11px/700 legend at
  `0.04em`; unlit, a dark LED and the legend in ink with no glass. Moved from capsules: the titlebar
  program status (`CLAUDE-CODE · DONE`) and the SSH badge (8px; glass only when it faults), the
  lane head's status (`NEEDS PERMISSION`, `AWAITING PEER`, `ERROR`, `STOPPED`), the peek, thought and
  grammar card status, the Assistants inventory's state chips (their status glyphs give way to the
  LED), the ticket status, the footer's mode, the orchestrator seat, the Telegram controller health,
  the Pencil save state, the Hurl run lamp, the inline AI `AI FIX` lamp and the Agent view's armed
  auto-approval. Capsules stay for tags, counters and chips.
- **2.2.0** — A system row raised by a harness subsystem is a notice (spec 371): the source is the
  row label (`triage`, `xenon`, `review`, `usage`, `event`), the action a flat-ink legend with an
  amber or fault LED before it when the human should look, then the subject. The bracket tag no
  longer prints in the body.
- **2.1.0** — Every keyboard shortcut drawn in text is a key cap (spec 369): a `<kbd>` from
  `src/ui/kbd.ts` with one shared rule, followed by its action as legend. Bracket notation
  (`[a] accept`) and plain-text hint lines (`j/k move · esc cancel`) are gone; the key-hint foot
  prints caps. The fs write-review and agent-view accept/reject actions drop their key face and read
  like the permission row. The per-surface `kbd` rules are gone.
- **2.0.3** — Every transcript label is flat ink. The tool kind, the permission and question
  decision, and the provider-error chips no longer sit on a key face, and an execution card's state
  is no longer a capsule. Their status LED stays before the legend. Pressable keys and hint caps are
  unchanged.
- **2.0.2** — The terminal progress ring glows: its arc is lit with a soft halo in the state colour
  over a dim ring of the same colour and width. The dark well track under it is gone, and with it the
  black edge on both sides of the arc. The readout and label stay unlit.
- **2.0.1** — A status LED that belongs to a chip or readout sits inside it, before the legend: the
  tool kind chip, the permission and question decision chips and the decision composer's `PERM` /
  `ASK` label, which is now a chrome-size readout instead of a full-size lit capsule. The tool output
  well aligns with the chip. The right dock column and the shown
  lane's head strip are one plate: the seam and cast shadow between them are gone. Footer lane marks
  drop their LED. No legend, label or title glows anywhere any more: `--mat-lit-glow` left every latched
  key, selector tab, live row label, focused title and readout, and the cyan / green / fault / outcome
  text glows went with it; it stays only on the composer bloom's afterimage flash. The dock's Rails,
  Ticket and Assistants panes lose the amber outline they drew while holding the keyboard; in Rails
  and Assistants the selected row's text lights amber while the pane holds the keys.
- **2.0.0** — Krypton Console replaces Krypton Dark as the base identity (spec 366). The dock's
  faceplate becomes every surface's: `--mat-*` tokens at the root in `src/styles/materials.css`
  (the dock-local `--dock-*` set is gone), plate / engraving / well / screen / key / lamp parts,
  steady lamps instead of ambient motion, no neon glow outside lamps. `DESIGN.console.md`,
  `DESIGN.amber.md` and `DESIGN.nasa.md` are absorbed and deleted. Light silk darkens from `#8a5a00`
  to `#6e4700` and light plates rise to 0.94 alpha for 4.5:1 labels.
- **1.2.8** — The ACP harness right dock column moves to the sibling `DESIGN.console.md` faceplate.
- **1.2.7** — ACP harness Zen rail: body, tab and composer read as one sheet (spec 325 rev 2).
- **1.2.6** — ACP harness Zen rail: the active lane is a tab merged into the lane body (spec 325).
- **1.2.5** — ACP harness docked ticket panel is a flush 0px interior pane.
- **1.2.4** — ACP harness host window uses the 8px token again; only the composer stays 0px.
- **1.2.3** — NASA Vault containers use the 8px token.
- **1.2.2** — Default container radius is 8px (`--krypton-border-radius`).
- **1.2.1** — L-shaped corner brackets are forbidden on every surface.
- **1.2.0** — Default container radius is 4px.
- **1.1.0** — Focus, form, scrollbar, cursor, z-index, overlay, gauge, accessibility specs.
- **1.0.0** — Initial Krypton Dark spec.
