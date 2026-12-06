// Spec 410 — the selected lane's transcript. Rows are keyed by the Live Assist
// block key, so React reuses each row's node across snapshots (no flicker, the
// text selection survives). Spec 411: agent replies render as markdown through
// the token → React walker (`markdown.tsx`), never as an HTML string; user rows
// stay plain text; tool steps expand into their full call (`tool-detail.tsx`).

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { JSX } from 'react';

import { Markdown } from './markdown';
import { kindLabel, TRANSCRIPT_TAIL } from './store';
import type { ActivityRow, DisplayRow, MessageRow } from './store';
import { ToolStep } from './tool-detail';

/** `e` flips every step group; `rev` changes on each press so equal values still apply. */
export interface ExpandSignal {
  readonly open: boolean;
  readonly rev: number;
}

export interface TranscriptProps {
  readonly lane: string;
  readonly rows: readonly DisplayRow[];
  readonly itemCount: number;
  readonly expand: ExpandSignal;
}

/** Rows whose text is agent-authored markdown. */
const MARKDOWN_KINDS = new Set(['assistant', 'thought']);

/** Pixels from the bottom that still count as "following the conversation". */
const STICK_SLACK = 48;

const Message = memo(function Message({ row, lane }: { row: MessageRow; lane: string }): JSX.Element {
  const tone = row.kind === 'provider_error' ? 'error' : row.kind;
  return (
    <article className={`harness-web__row harness-web__row--${tone.replace(/[^a-z0-9_-]/gi, '-')}`}>
      <span className="harness-web__label">{kindLabel(row.kind, lane)}</span>
      {MARKDOWN_KINDS.has(row.kind) ? (
        <div className="harness-web__body">
          <Markdown text={row.text} />
          {row.streaming ? <span className="harness-web__caret" aria-label="Streaming" /> : null}
        </div>
      ) : (
        <div className="harness-web__text">
          {row.text}
          {row.streaming ? <span className="harness-web__caret" aria-label="Streaming" /> : null}
        </div>
      )}
    </article>
  );
});

const Activity = memo(function Activity({ row, lane, expand }: { row: ActivityRow; lane: string; expand: ExpandSignal }): JSX.Element {
  const count = row.steps.length;
  const [open, setOpen] = useState(expand.open);
  useEffect(() => setOpen(expand.open), [expand]);
  return (
    <details className="harness-web__activity" open={open} onToggle={(event): void => setOpen(event.currentTarget.open)}>
      <summary>{`${count} ${count === 1 ? 'step' : 'steps'}`}</summary>
      <div className="harness-web__steps">
        {row.steps.map((step) => <ToolStep key={step.key} lane={lane} step={step} />)}
      </div>
    </details>
  );
});

export function Transcript({ lane, rows, itemCount, expand }: TranscriptProps): JSX.Element {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const shownLane = useRef(lane);

  // `stick` still holds the position from before these rows arrived (onScroll
  // keeps it): only a reader who was already at the bottom, or who just
  // switched lanes, is carried down to the new text.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (shownLane.current !== lane) {
      shownLane.current = lane;
      stick.current = true;
    }
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [lane, rows]);

  return (
    <div
      ref={scroller}
      className="harness-web__transcript"
      role="log"
      aria-label={`${lane} transcript`}
      onScroll={(): void => {
        const el = scroller.current;
        if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_SLACK;
      }}
    >
      {itemCount >= TRANSCRIPT_TAIL ? (
        <p className="harness-web__more">{`Showing the last ${TRANSCRIPT_TAIL} items — older history is in Krypton.`}</p>
      ) : null}
      {rows.length === 0 ? <p className="harness-web__more">No messages yet.</p> : null}
      {rows.map((row) =>
        row.type === 'message' ? <Message key={row.key} row={row} lane={lane} /> : <Activity key={row.key} row={row} lane={lane} expand={expand} />,
      )}
    </div>
  );
}
