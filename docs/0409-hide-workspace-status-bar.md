# Hide Workspace Status Bar — Implementation Spec

> Status: Implemented
> Date: 2026-12-02
> Milestone: M8 — Polish

## Problem

There is no working way to hide the workspace status bar (`WorkspaceFooter`, spec 121). The palette command **Toggle Workspace Footer** calls `setVisible(false)`, which sets `hidden` on the root, but the unlayered `.krypton-workspace-footer { display: flex }` overrides the user-agent `[hidden] { display: none }` rule, so the bar stays on screen. Even if it disappeared, every layout reserves a fixed 28px (`Compositor.FOOTER_HEIGHT`) under it and would leave an empty strip. The command has no key and there is no config option.

## Solution

Make hiding real, give it a key, and let `krypton.toml` choose the startup state:

1. A `[hidden]` rule on the footer root so `setVisible(false)` removes it.
2. The compositor reserves the footer height only while the bar is visible; toggling re-tiles and refits windows (PTYs resize).
3. `Leader Shift+B` toggles the bar (the palette command shows the key).
4. `[workspaces] status_bar = true|false` sets visibility at startup. Reload Config applies it only when the value changes; the runtime toggle is not persisted. This matches the existing `[keyboard_overlay] enabled` + `Leader Shift+K` precedent (spec 271).

## Research

- **Verified bug.** In a browser, an element with the footer's root rule and `hidden` set computes `display: flex` and a 28px height. The same sheet already documents this trap for segments (`.krypton-workspace-footer__segment[hidden]`, spec 350) but never added the rule for the root.
- **Hidden state is half-wired already.** `main.ts` forwards `onVisibleChange` to `Compositor.setWorkspaceFooterVisible()`, which moves the keyboard overlay (`--no-footer`, spec 271) and the workspace fire floor (spec 391) to the screen edge. Only window layout ignores it.
- **The reservation is a constant.** `Compositor.FOOTER_HEIGHT = 28` appears in 15 layout sites (Focus, Grid, Stage, Scroll, Wheel, maximize, restored maximize, stage resize/move). The pure helpers (`resolveFocusLayout`, `defaultStageFrame`, `computeStageLayout`, `computeWheelFrame`, `usableViewport`) already take the height as a parameter, so only the call sites change.
- **Stage frame** is stored normalized against usable height, so it scales when the reserve changes; no reset needed.
- **Quick Terminal** sizes from the full viewport and is unaffected.
- **Free key.** All letters and their Shift forms are reserved global leader keys, but `b` (File Manager) has no Shift branch today, so `Shift+B` falls through to File Manager. Giving it its own action frees nothing else. Mnemonic: status **B**ar.
- **Alternative ruled out:** a third `Leader ?` state (compact → detail → hidden). It changes a key users already know, and a hidden bar has no density to show.
- **Alternative ruled out:** persisting the runtime toggle. Krypton never rewrites `krypton.toml` except `[theme] name`, and spec 271 deliberately keeps runtime toggles session-only.

## Prior Art

| App | Implementation | Notes |
|-----|---------------|-------|
| VS Code | `workbench.statusBar.visible` setting (Settings UI checkbox or `settings.json`) | Persisted; extensions add key toggles |
| tmux | `set-option status off`; `bind-key b set-option status` with no value toggles it | Config decides startup, binding toggles at runtime; no default key |
| Zellij | `default_layout "compact"` for a one-line bar; `ToggleBars` / `zellij action hide-bars` hides bars at runtime | Startup via layout, runtime via action |

**Krypton delta** — matches tmux: config sets startup visibility, one key toggles at runtime, nothing is written back. Differs by shipping a default key (keyboard-first constraint) and by reclaiming the space for windows rather than leaving a blank row.

## Affected Files

| File | Change |
|------|--------|
| `src/styles/workspace-footer.css` | `.krypton-workspace-footer[hidden] { display: none; }` |
| `src/compositor.ts` | `footerReserve` getter; the 15 `FOOTER_HEIGHT` reservations read it; `setWorkspaceFooterVisible()` re-tiles |
| `src/workspace-footer.ts` | `applyConfig(statusBar)` |
| `src/main.ts` | Apply `[workspaces] status_bar` at startup (before session restore) and in the reload callback |
| `src/input-router.ts` | Compositor `b`: Shift → `workspaceFooter.toggleVisible()`, return to Normal |
| `src/command-palette.ts` | `workspace.footer.toggle-visible` gets `keybinding: 'Leader Shift+B'` |
| `src/which-key.ts` | Apps group: `{ key: 'B', label: 'Status Bar' }` |
| `src/config.ts` / `src-tauri/src/config.rs` | `WorkspacesConfig.status_bar` (default `true`) |
| `src/workspace-footer-visibility.test.ts` | `applyConfig` startup/reload semantics; `toggleVisible` fires callbacks |
| `docs/0006-configuration.md`, `docs/0004-architecture.md`, `docs/README.md` | Config key, footer entry, spec index |

## Design

### Data Structures

```rust
pub struct WorkspacesConfig { /* … */ pub status_bar: bool } // Default: true
```

```ts
export interface WorkspacesConfig { /* … */ status_bar?: boolean }
```

### API

- `WorkspaceFooter.applyConfig(statusBar: boolean): void` — first call sets visibility; later calls act only when the value differs from the last configured value, so a runtime toggle survives unrelated reloads.
- `Compositor.footerReserve: number` (private getter) — `FOOTER_HEIGHT` when visible, else `0`.
- `Compositor.setWorkspaceFooterVisible(visible)` (existing) — also re-tiles when windows exist: if a window is maximized, re-apply its full-workspace bounds and refit it; otherwise snapshot → `relayout()` → `fitAll()` → `animateRelayout()`.

### Data Flow

```
1. Cmd+P, Shift+B → InputRouter case 'b' (shiftKey) → workspaceFooter.toggleVisible(); toNormal()
2. setVisible(false) → root.hidden = true → [hidden] rule → display: none
3. onVisibleChange → compositor.setWorkspaceFooterVisible(false)
4. reserve = 0 → keyboard overlay + fire floor drop to the edge → windows re-tile into the
   freed 28px → fitAll() resizes each PTY
```

Startup: `main.ts` calls `workspaceFooter.applyConfig(config.workspaces.status_bar ?? true)` right after constructing the footer and before forwarding `isVisible` to the compositor, so the first layout already uses the right reserve. Reload: the `onConfigReload` callback calls the same method.

### Keybindings

| Key | Context | Action |
|-----|---------|--------|
| `Shift+B` | Compositor mode | Show/hide the workspace status bar, return to Normal |
| "Toggle Workspace Footer" | Command Palette | Same |

### Configuration

```toml
[workspaces]
status_bar = true   # show the workspace status bar at startup; Leader Shift+B toggles at runtime (not persisted)
```

## Edge Cases

- **Exceptions go with the bar.** Attention, program-status counts, Rails and backend-link faults appear only in the bar (spec 350). Hidden means hidden; titlebar status lamps and `Leader !` (Next Needing You) still work. The bar keeps its subscriptions while hidden, so showing it again is current.
- **Music playing:** the mini-player segment hides with the bar; music keys and the dashboard (`Leader Shift+M`) still work.
- **`Leader ?` while hidden:** changes density for the next show; does not show the bar.
- **Reload with an unchanged value:** visibility left as the user toggled it.
- **Maximized / Wheel maximized:** the window grows or shrinks by 28px.
- **Toast** keeps `bottom: 40px`; with the bar hidden it sits 40px above the screen edge.
- **Pencil** binds `?` locally; `B` is a reserved global key, so no local view can shadow it.

## Implementation Notes

- `Compositor.keyboardOverlayFooterVisible` was renamed `workspaceFooterVisible`, since it now drives layout too. `setWorkspaceFooterVisible()` returns early when the value is unchanged, so the startup call with a shown footer does no re-tile.
- `src/workspace-footer-visibility.test.ts` also loads `workspace-footer.css` and checks the root computes `display: none` once `hidden` is set; it fails without the new rule.

## Out of Scope

- Persisting the runtime toggle across restarts.
- Auto-hide, reveal on hover, or reveal while in Compositor mode.
- Per-workspace or per-segment visibility.
- The per-window footer (`.krypton-window__footer`).

## Resources

- [VS Code: Customizing the bottom status bar](https://kindacode.com/article/vs-code-customizing-the-bottom-status-bar) — `workbench.statusBar.visible` setting
- [The Tao of tmux: Status bar](https://leanpub.com/read/the-tao-of-tmux/status-bar) — `set-option status` toggle binding
- [tmux toggle the status line](https://uni-koeln.de/~pbogusze/posts/tmux_toggle_the_status_line.html) — `set status off`
- [Zellij FAQ](https://zellij.dev/documentation/faq) — `ToggleBars` / `hide-bars` runtime action
- [Zellij options](https://zellij.dev/documentation/options.html) — `default_layout "compact"`
