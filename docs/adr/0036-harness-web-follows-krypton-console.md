# Harness Web follows Krypton Console, not the loopback kit

> Status: accepted
> Date: 2026-12-06
> Amends: ADR-0032

## Context

ADR-0032 built Harness Web from the loopback kit and styled it per
`DESIGN.binance.md`, the identity of the loopback pages opened in the OS
browser. Spec 412 then put the desktop harness rows into its transcript. The
page ended up with two looks: desktop rows inside a Binance frame (yellow-accent
cards, pills, kit buttons, banners). The user asked for no Binance styling at
all: every part of the page must look like the desktop ACP harness.

Harness Web is not a loopback page. It runs on its own origin (ADR-0032), it
drives lanes, and it is the harness seen from a browser. The reason
`DESIGN.binance.md` gives for its boundary — a self-contained, web-conventional
system for pages that are not Krypton chrome — does not hold for it.

## Decision

Harness Web follows `DESIGN.md` (Krypton Console) and is dressed in the desktop
harness's own parts and sheets (spec 414):

- The page is one `.acp-harness` root in the Zen shape: lane rail, the shown
  lane's head strip and screen, the command-centre plate.
- A desktop component whose props come from control data alone and which needs
  no pointer input is mounted as it is (`LaneSymbol`, `Spinner`). Every other
  part is the desktop component's DOM, rendered by React with the same classes,
  so the component's own sheet styles it. Keyboard-only desktop parts become
  `<button>`s, because the page is used with a mouse.
- `src/web/` imports no loopback-kit component or sheet. Only the kit's
  logic-only modules stay (`hooks`, `lib/*`, `island`).
- `src/web/console-markup.test.tsx` fails when the page renders a desktop class
  no desktop sheet declares, or when a kit class or sheet comes back.

## Considered Options

- **Restyle the kit components with Krypton tokens.** Rejected: a third look
  that matches neither, and desktop sheet changes would never reach it.
- **Mount `RailEntry`, `LaneHead` and `Composer` as they are.** Rejected: their
  props need the full desktop `HarnessLane` (114 fields). A partial object cast
  to it breaks silently when a component reads a new field.
- **Keep Binance.** Rejected by the user.

## Consequences

- Desktop harness sheet changes now reach the web page. A rename shows up as a
  failing markup test rather than a silently unstyled element.
- `DESIGN.binance.md` no longer covers Harness Web; `DESIGN.md` names it as the
  one browser page that follows Krypton Console.
- The page copies some desktop markup (rail entry, lane head, composer, decision
  row, question row, model picker, dialog plate). Those copies must follow the
  desktop when its markup changes.
- Security is unchanged: same origin, proxy, allowlist and rendering rules as
  ADR-0032 to ADR-0035.

## Rails

Applies to: `src/web/**`, `DESIGN.md`, `DESIGN.binance.md`

- No `src/loopback/kit/*` component and no `src/loopback/styles/*` sheet in
  `src/web/`. Logic-only kit modules (`hooks`, `lib/*`, `island`) are allowed.
- A desktop part is either mounted as it is or copied with its exact classes.
  Never restyle a desktop class from `web.css`; adjust page layout only.
- No colour, font or material token is declared in `web.css` except
  `--agent-font`; everything reads the desktop tokens.
