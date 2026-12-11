// Spec 414 — the desktop harness parts Harness Web is dressed in.
//
// Two rules (spec 414 §Solution):
//   1. A desktop component whose props come from control data alone and which
//      needs no pointer input is mounted as it is (`DesktopPart`): `LaneSymbol`
//      and the prompt `Spinner`, whose glyphs `tickAllSpinners()` drives.
//   2. Everything else is the desktop component's DOM, rendered here with the
//      same block / element / modifier classes, so the component's own sheet
//      (imported by the module that owns it, or by main.tsx) styles it. Where
//      the desktop part is keyboard-only, the copy makes the same element a
//      `<button>` so the page keeps working with a mouse.
// `console-markup.test.tsx` fails when a class here stops existing in a desktop sheet.

import { Fragment, useEffect, useLayoutEffect, useRef } from 'react';
import type { JSX, ReactNode } from 'react';

import type { Component } from '../ui/component';
import type { KeyHint } from '../ui/kbd';
import { LaneSymbol, statusLabel } from '../acp/components/lane-symbol';
import { tickAllSpinners } from '../acp/components/spinner';
import { BACKEND_LABELS, backendLogoId } from '../acp/harness-lane-identity';
import type { HarnessLaneStatus } from '../acp/types';
import { diffStatBadge } from '../window-footer-diff-stat';
import type { WorkingDiffStat } from '../window-footer-diff-stat';
import { DiffStat } from './diff-stat';
import { projectLabel } from './store';
import type { LaneRow } from './store';

/** The desktop view's spinner cadence (`SPINNER_INTERVAL_MS` in acp-harness-view.ts). */
const SPINNER_INTERVAL_MS = 80;

const LANE_STATUSES: readonly HarnessLaneStatus[] = ['starting', 'idle', 'busy', 'needs_permission', 'awaiting_peer', 'error', 'stopped'];

/** `lane.list` status → the desktop status vocabulary; anything unknown reads as idle. */
export function asLaneStatus(status: string): HarnessLaneStatus {
  return (LANE_STATUSES as readonly string[]).includes(status) ? (status as HarnessLaneStatus) : 'idle';
}

/** The word the desktop prints for a status (`action required`, `busy`, …). */
export function laneStatusLabel(status: string): string {
  return statusLabel(asLaneStatus(status));
}

/**
 * Advance every mounted spinner while `running`, at the desktop's cadence. JS
 * frames, never a CSS animation (CLAUDE.md constraint 10); stopped when idle.
 */
export function useSpinnerTicker(running: boolean): void {
  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(tickAllSpinners, SPINNER_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [running]);
}

export interface DesktopPartProps<P> {
  /** Called once, on mount. */
  create(): Component<P>;
  readonly props: P;
}

/**
 * Mount a desktop component and keep it updated. The host is a `display:
 * contents` span, so the component's node lays out as a child of this one's
 * parent, exactly where the desktop puts it.
 */
export function DesktopPart<P>({ create, props }: DesktopPartProps<P>): JSX.Element {
  const host = useRef<HTMLSpanElement>(null);
  const part = useRef<Component<P> | null>(null);
  const createRef = useRef(create);
  useLayoutEffect(() => {
    const node = host.current;
    const cmp = createRef.current();
    part.current = cmp;
    node?.append(cmp.el);
    return () => {
      part.current = null;
      cmp.dispose();
      node?.replaceChildren();
    };
  }, []);
  // Every render: the component's own deps decide whether anything repaints.
  useLayoutEffect(() => {
    part.current?.update(props);
  });
  return <span ref={host} className="harness-web__part" />;
}

/** A key hint, optionally pressable (the desktop's are legends only). */
export interface WebKeyHint extends KeyHint {
  run?(): void;
  readonly disabled?: boolean;
  readonly title?: string;
}

/** `keyHint()` from src/ui/kbd.ts as React: caps, then the legend. */
function HintNode({ hint }: { hint: WebKeyHint }): JSX.Element {
  if (hint.keys.length === 0) return <>{hint.label}</>;
  const separator = hint.keySeparator ?? ' ';
  const caps = hint.keys.map((key, index) => (
    <Fragment key={`${index}:${key}`}>
      {index > 0 && separator ? separator : null}
      <kbd>{key}</kbd>
    </Fragment>
  ));
  const legend = hint.label ? ` ${hint.label}` : '';
  const run = hint.run;
  if (run) {
    return (
      <button
        type="button"
        className="krypton-key-hint harness-web__hint"
        disabled={hint.disabled}
        title={hint.title}
        onClick={(): void => run()}
      >
        {caps}
        {legend}
      </button>
    );
  }
  return (
    <span className="krypton-key-hint" title={hint.title}>
      {caps}
      {legend}
    </span>
  );
}

/** `keyHintNodes()` as React: hints joined by ` · `. */
export function KeyHintRun({ hints, separator = ' · ' }: { hints: readonly WebKeyHint[]; separator?: string }): JSX.Element {
  return (
    <>
      {hints.map((hint, index) => (
        <Fragment key={`${index}:${hint.keys.join('+')}:${hint.label}`}>
          {index > 0 && separator ? separator : null}
          <HintNode hint={hint} />
        </Fragment>
      ))}
    </>
  );
}

/** The rail logo's backend modifier (`RailEntry.paintLogo`). */
function logoBlock(backendId: string): string {
  if (backendId === 'pi-acp') return 'pi';
  return BACKEND_LABELS[backendId] ? backendId : 'omp';
}

/** `harnessSymbolEl()` as React. */
export function SymbolIcon({ id }: { id: string }): JSX.Element {
  return (
    <svg className="acp-harness__icon" aria-hidden="true">
      <use href={`#${id}`} />
    </svg>
  );
}

export interface RailEntryProps {
  readonly lane: LaneRow;
  readonly active: boolean;
  readonly stat: WorkingDiffStat | null | undefined;
  onClick(lane: LaneRow): void;
}

/** `RailEntry` (rail-entry.css): a selector key with its LED, logo, name, metrics and meta line. */
export function RailEntry({ lane, active, stat, onClick }: RailEntryProps): JSX.Element {
  const status = asLaneStatus(lane.status);
  const badge = diffStatBadge(stat);
  const where = projectLabel(lane.cwd);
  const className = [
    'acp-harness__rail-entry',
    `acp-harness__rail-entry--${status}`,
    active ? 'acp-harness__rail-entry--active' : null,
  ].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={className}
      data-lane={lane.displayName}
      aria-current={active ? 'true' : undefined}
      title={`${statusLabel(status)} · ${where}`}
      onClick={(): void => onClick(lane)}
    >
      <span className="acp-harness__rail-dot" />
      <span className={`acp-harness__rail-logo acp-harness__rail-logo--${logoBlock(lane.backendId)}`} aria-hidden="true">
        <svg>
          <use href={`#${backendLogoId(lane.backendId)}`} />
        </svg>
      </span>
      <span className="acp-harness__rail-head">
        <span className="acp-harness__rail-name">{lane.displayName}</span>
        {lane.queueDepth > 0 ? (
          <span className="acp-harness__rail-metric" title={`${lane.queueDepth} prompt${lane.queueDepth === 1 ? '' : 's'} waiting`}>
            {`queue ${lane.queueDepth}`}
          </span>
        ) : null}
      </span>
      {/* The meta line: the status word (as the desktop prints it), the
          project, and the project's diff figures at the far end. */}
      <span className="acp-harness__rail-meta">
        <span className="acp-harness__rail-meta__hint">{statusLabel(status)}</span>
        <span className="harness-web__where">{`· ${lane.remote ? `${where} · remote` : where}`}</span>
        {badge ? (
          <span className="harness-web__rail-diff" title={badge.title}>
            <DiffStat stat={stat} />
          </span>
        ) : null}
      </span>
    </button>
  );
}

export interface LaneHeadProps {
  readonly lane: LaneRow;
  readonly stat: WorkingDiffStat | null | undefined;
  /** The head's activity text (what the lane waits on). */
  readonly activity: string;
  readonly railShown: boolean;
  /** Whether this lane's Harness has an active working ticket. */
  readonly hasTicket: boolean;
  /** Whether the Ticket Dock right panel is shown. */
  readonly ticketDockShown: boolean;
  /** The lane keys (model, mode, actions) are off: the session ended. */
  readonly keysOff: boolean;
  onToggleRail(): void;
  onTickets(): void;
  onToggleTicketDock(): void;
  onModel(): void;
  onMode(): void;
  onActions(): void;
}

/** A key on the head's plate strip (lane-shell.css): legend, then its cap. */
function HeadKey({ label, cap, title, disabled, expanded, onClick }: {
  label: string;
  cap: string;
  title: string;
  disabled?: boolean;
  expanded?: boolean;
  onClick(): void;
}): JSX.Element {
  return (
    <button
      type="button"
      className="acp-harness__review-thread-action"
      title={title}
      disabled={disabled}
      aria-expanded={expanded}
      onClick={(): void => onClick()}
    >
      {label} <kbd>{cap}</kbd>
    </button>
  );
}

/**
 * `LaneHead` (lane-head.css) inside its `LaneShell` box: LED, name, status lamp,
 * chips, activity, then the shell's action cell holding the page's lane keys.
 */
export function LaneHead(props: LaneHeadProps): JSX.Element {
  const { lane, stat, activity, railShown, keysOff } = props;
  const status = asLaneStatus(lane.status);
  const badge = diffStatBadge(stat);
  return (
    <header className="acp-harness__lane-head">
      <DesktopPart create={(): LaneSymbol => new LaneSymbol()} props={{ status }} />
      <span className="acp-harness__lane-name">
        <SymbolIcon id={backendLogoId(lane.backendId)} />
        {lane.displayName}
      </span>
      <span className="acp-harness__lane-status">{statusLabel(status)}</span>
      <span className="acp-harness__lane-chips">
        <span className="acp-harness__lane-model" title="Model">{lane.modelName ?? 'model'}</span>
        <span className="acp-harness__lane-mode" title="Permission mode">{lane.permissionMode}</span>
        {lane.queueDepth > 0 ? (
          <span className="acp-harness__lane-run" title="Prompts waiting">{`queue ${lane.queueDepth}`}</span>
        ) : null}
        {/* The rail names each lane's project; with the rail hidden the head
            names it instead, so the working directory never leaves the page. */}
        {railShown ? null : (
          <span className="acp-harness__lane-effort harness-web__lane-where" title={lane.cwd ?? 'No project'}>
            {projectLabel(lane.cwd)}
          </span>
        )}
        {/* Neutral capsule: remote is a fact, not a warning. */}
        {lane.remote ? <span className="acp-harness__lane-effort">remote</span> : null}
        {badge ? (
          <span className="acp-harness__lane-metrics" title={badge.title}>
            <DiffStat stat={stat} />
          </span>
        ) : null}
      </span>
      <span className="acp-harness__lane-activity">{activity}</span>
      <span className="acp-harness__lane-actions">
        <HeadKey
          label={railShown ? 'hide lanes' : 'lanes'}
          cap="b"
          title={railShown ? 'Hide the lane rail' : 'Show the lane rail'}
          expanded={railShown}
          onClick={props.onToggleRail}
        />
        <HeadKey
          label="ticket"
          cap="t"
          title={lane.remote ? 'Tickets are unavailable in a remote Harness' : 'Pick or manage working ticket'}
          disabled={keysOff || lane.remote}
          onClick={props.onTickets}
        />
        {props.hasTicket ? (
          <HeadKey
            label="dock"
            cap="T"
            title={props.ticketDockShown ? 'Hide the ticket panel' : 'Show the ticket panel'}
            expanded={props.ticketDockShown}
            onClick={props.onToggleTicketDock}
          />
        ) : null}
        <HeadKey label="model" cap="m" title="Change model" disabled={keysOff} onClick={props.onModel} />
        <HeadKey label="mode" cap="p" title="Change permission mode" disabled={keysOff} onClick={props.onMode} />
        <HeadKey label="lane" cap="x" title="Restart or close" disabled={keysOff} onClick={props.onActions} />
      </span>
    </header>
  );
}

export interface DecisionRowProps {
  /** `perm` / `ask`. */
  readonly label: string;
  readonly hints: readonly WebKeyHint[];
  /** Printed after the run (`+2 waiting`). */
  readonly note?: string;
  /** Accessible name of the row. */
  readonly name: string;
  readonly title?: string;
}

/** `DecisionComposer`: the composer while a decision owns the keyboard. */
export function DecisionRow({ label, hints, note, name, title }: DecisionRowProps): JSX.Element {
  return (
    <div className="acp-harness__composer acp-harness__composer--permission" role="group" aria-label={name} title={title}>
      <div className="acp-harness__permission-row">
        <div className="acp-harness__composer-meta">{label}</div>
        <div className="acp-harness__permission-options">
          <KeyHintRun hints={hints} />
          {note ? ` · ${note}` : null}
        </div>
      </div>
    </div>
  );
}

/** A readout window with a lamp (DESIGN.md "Readouts", "Lamps"); tone picks the lamp. */
export function Readout({ tone, children, title }: {
  tone: 'ok' | 'warn' | 'fault';
  children: ReactNode;
  title?: string;
}): JSX.Element {
  return (
    <span className={`harness-web__readout harness-web__readout--${tone}`} role="status" title={title}>
      {children}
    </span>
  );
}
