// Spec 410 / 412 — the selected lane's transcript. Since spec 412 the rows are
// the desktop harness row components, mounted by `DesktopTranscript` into an
// `Island` React never reaches into. React keeps only the scroll host, the
// "following the conversation" stickiness and the empty / truncated notes.
// Since spec 414 the scroll host is the desktop lane body itself
// (`.acp-harness__lane-body`), and the island and the rows' container are
// `display: contents`, so the rows lay out as its children as on the desktop.

import { useLayoutEffect, useRef, useState } from 'react';
import type { JSX } from 'react';

import { Island } from '../loopback/kit/island';

import type { LaneItemsReply } from '../acp/control-transcript-items';
import { DesktopTranscript } from './desktop-transcript';
import type { FollowUpPick, LiveIds } from './desktop-transcript';
import type { FollowUpAction } from '../acp/assist/types';
import type { QuestionPayload } from '../acp/ask-user-question';

/** Pixels from the bottom that still count as "following the conversation". */
const STICK_SLACK = 48;

/**
 * The page's handle on the mounted transcript. It outlives the `Island`: a
 * snapshot that lands before the island mounts (or while it remounts for a new
 * lane) is held and applied on attach.
 */
export class TranscriptController {
  private view: DesktopTranscript | null = null;
  private pending: LaneItemsReply | null = null;
  private listener: (() => void) | null = null;
  private readonly subscribers = new Set<() => void>();
  truncated = false;
  /** What a follow-up button does on this page (set by the app). */
  followUp: ((pick: FollowUpPick) => void) | null = null;
  /** How the page shows a short notice from the rows (figure copied, mermaid failed). */
  notify: ((text: string, tone: 'ok' | 'error') => void) | null = null;

  /** The newest reply's follow-ups, for the keyboard picker. */
  latestFollowUps(): readonly FollowUpAction[] {
    return this.view?.latestFollowUps() ?? [];
  }

  attach(view: DesktopTranscript): void {
    this.view = view;
    if (this.pending) {
      view.replace(this.pending);
      this.pending = null;
    }
    this.changed();
  }

  detach(view: DesktopTranscript): void {
    if (this.view === view) this.view = null;
  }

  get size(): number {
    return this.view?.size ?? 0;
  }

  /** Drop what is shown (lane switch) until the next snapshot. */
  clear(): void {
    this.pending = null;
    this.truncated = false;
    this.view?.replace({ items: [], live: { user: null, assistant: null, thought: null }, truncated: false });
    this.changed();
  }

  replace(reply: LaneItemsReply): void {
    this.truncated = reply.truncated;
    if (this.view) this.view.replace(reply);
    else this.pending = reply;
    this.changed();
  }

  mergeTail(reply: LaneItemsReply): void {
    // Not mounted yet: the full read the mount waits for already covers it.
    if (!this.view) return;
    this.view.mergeTail(reply);
    this.changed();
  }

  /** False when the chunk has no live row yet: the caller takes a snapshot. */
  appendChunk(kind: keyof LiveIds, text: string): boolean {
    const applied = this.view?.appendChunk(kind, text) ?? false;
    if (applied) this.changed();
    return applied;
  }

  sealLive(): void {
    this.view?.sealLive();
  }

  setProjectDir(projectDir: string | null): void {
    this.view?.setProjectDir(projectDir);
  }

  /** Spec 413: the head question the prompt answers, read from the shown rows. */
  pendingQuestion(): QuestionPayload | null {
    return this.view?.pendingQuestion() ?? null;
  }

  /** The scroll host's own hook (one at a time). */
  onChange(listener: (() => void) | null): void {
    this.listener = listener;
  }

  /** Anyone else who reads the shown rows (the question prompt). */
  subscribe(listener: () => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  private changed(): void {
    this.listener?.();
    for (const listener of this.subscribers) listener();
  }
}

export interface TranscriptProps {
  readonly lane: string;
  readonly projectDir: string | null;
  readonly controller: TranscriptController;
}

export function Transcript({ lane, projectDir, controller }: TranscriptProps): JSX.Element {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [size, setSize] = useState(0);
  const [truncated, setTruncated] = useState(false);

  useLayoutEffect(() => {
    stick.current = true;
    controller.onChange(() => {
      setSize(controller.size);
      setTruncated(controller.truncated);
      // `stick` still holds the position from before this change (onScroll keeps
      // it): only a reader already at the bottom is carried down to new text.
      const el = scroller.current;
      if (el && stick.current) el.scrollTop = el.scrollHeight;
    });
    return () => controller.onChange(null);
  }, [controller, lane]);

  useLayoutEffect(() => controller.setProjectDir(projectDir), [controller, projectDir]);

  // Island remounts only when `deps` change (a lane switch); projectDir is
  // pushed with setProjectDir above.
  const mount = (host: HTMLDivElement): (() => void) => {
    const view = new DesktopTranscript(host, {
      lane,
      projectDir,
      onFollowUp: (pick) => controller.followUp?.(pick),
      onNotice: (text, tone) => controller.notify?.(text, tone),
    });
    controller.attach(view);
    return () => {
      controller.detach(view);
      view.dispose();
    };
  };

  return (
    <div
      ref={scroller}
      className="acp-harness__lane-body"
      role="log"
      aria-label={`${lane} transcript`}
      onScroll={(): void => {
        const el = scroller.current;
        if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_SLACK;
      }}
    >
      {truncated ? <p className="acp-harness__transcript-empty harness-web__older">Older history is in Krypton</p> : null}
      {size === 0 ? <p className="acp-harness__transcript-empty">No messages yet</p> : null}
      <Island className="harness-web__stage" mount={mount} deps={[controller, lane]} />
    </div>
  );
}
