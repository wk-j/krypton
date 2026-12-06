// Spec 412 — the selected lane's transcript, drawn by the desktop row
// components (`createTranscriptRow`) instead of React. Framework-free: React
// renders an empty `Island` host and this class owns everything under it.
//
// Krypton stays the only owner of item assembly (ADR-0031): the page reads
// allowlisted items with `lane.items` (ADR-0034) and follows the spec 208
// stream contract — a snapshot at boundaries, chunks appended to the live row
// between them, the row sealed once the snapshot says it is no longer live.
//
// Constraint 10 holds here too: a sealed row is touched only when a snapshot
// actually changed one of its fields (`mergeItem` keeps the local object and
// its render caches, and replaces a field only when its value differs), and
// `LiveComponent.seal()` is the only live→static transition.

import { createTranscriptRow } from '../acp/components/transcript/rows';
import type { RowProps, TranscriptRow } from '../acp/components/transcript-row';
import { disposeList, listComponent, reconcile } from '../ui/list';
import { agentLinkOpenAction } from '../acp/harness-markdown';
import { ensureHarnessSymbolDefs } from '../acp/harness-icons';
import { PROJECTED_FIELDS } from '../acp/control-transcript-items';
import type { LaneItemsReply, WireItem } from '../acp/control-transcript-items';
import type { HarnessTranscriptItem } from '../acp/harness-view-types';
import type { FollowUpAction } from '../acp/assist/types';

export type LiveIds = LaneItemsReply['live'];
type LiveKind = keyof LiveIds;

const NO_LIVE: LiveIds = { user: null, assistant: null, thought: null };

/** A control-stream chunk → the live row it extends, or null when it extends none. */
export function chunkTarget(kind: string, payload: unknown): { readonly kind: LiveKind; readonly text: string } | null {
  const target: LiveKind | null = kind === 'message_chunk'
    ? 'assistant'
    : kind === 'user_message_chunk'
      ? 'user'
      : kind === 'thought_chunk'
        ? 'thought'
        : null;
  if (!target || !payload || typeof payload !== 'object') return null;
  const record = payload as { text?: unknown; parentToolId?: unknown };
  // A subagent's chunk belongs to its tool card, which only a snapshot updates.
  if (record.parentToolId !== undefined) return null;
  return typeof record.text === 'string' && record.text ? { kind: target, text: record.text } : null;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Fold a snapshot item into the local one in place. Fields the snapshot did not
 * change keep their identity, so a row's dep tuple (some deps are compared by
 * reference) sees nothing new; the local render caches (`markdownHtml`,
 * `svgFences`, …) are never on the wire and survive. A live row that is ahead
 * of the snapshot (chunks that arrived after it was taken) keeps its text.
 */
export function mergeItem(local: HarnessTranscriptItem, snapshot: WireItem, live: boolean): Set<string> {
  const target = local as unknown as Record<string, unknown>;
  const source = snapshot as unknown as Record<string, unknown>;
  const changed = new Set<string>();
  for (const field of PROJECTED_FIELDS) {
    if (field === 'id') continue;
    if (field === 'text' && live && local.text.length > snapshot.text.length && local.text.startsWith(snapshot.text)) continue;
    const next = source[field];
    if (next === undefined) {
      if (field in target) {
        delete target[field];
        changed.add(field);
      }
    } else if (!same(target[field], next)) {
      target[field] = next;
      changed.add(field);
    }
  }
  return changed;
}

/** A follow-up button the reader pressed (spec 323): `paste` is the prompt's paste icon. */
export interface FollowUpPick {
  readonly action: FollowUpAction;
  readonly paste: boolean;
}

export interface DesktopTranscriptOptions {
  readonly projectDir: string | null;
  /** A follow-up button was pressed; the page decides what that does on the web. */
  readonly onFollowUp?: (pick: FollowUpPick) => void;
}

export class DesktopTranscript {
  private readonly root: HTMLElement;
  private readonly body: HTMLElement;
  private items: HarnessTranscriptItem[] = [];
  private live: LiveIds = NO_LIVE;
  private mounted = false;
  /** Ids already painted once; a row enters (isNew) only on its first paint after history. */
  private readonly seen = new Set<string>();
  private projectDir: string | null;
  private readonly onFollowUp: ((pick: FollowUpPick) => void) | null;

  constructor(host: HTMLElement, options: DesktopTranscriptOptions) {
    this.projectDir = options.projectDir;
    this.onFollowUp = options.onFollowUp ?? null;
    // Row icons (tool glyphs, follow-up glyphs, backend logos) are `<use href>`
    // into one document-level sprite of fixed SVG; the desktop installs it at boot.
    ensureHarnessSymbolDefs();
    this.root = document.createElement('div');
    this.root.className = 'acp-harness harness-web__desktop';
    this.body = document.createElement('div');
    this.body.className = 'acp-harness__lane-body';
    this.root.append(this.body);
    host.append(this.root);
    // Agent links: http/https/mailto open in a new tab, anything else stays inert,
    // so a click never navigates the page away from the lane.
    this.root.addEventListener('click', this.onClick);
  }

  get size(): number {
    return this.items.length;
  }

  /** A fresh snapshot (first load, gap, lane switch): every row is rebuilt. */
  replace(reply: LaneItemsReply): void {
    disposeList(this.body);
    this.seen.clear();
    this.items = reply.items.map((item) => ({ ...item }) as HarnessTranscriptItem);
    this.live = reply.live;
    this.mounted = false;
    this.render();
    this.mounted = true;
  }

  /**
   * A tail snapshot at a boundary. Rows before the tail are never touched.
   * Rows the snapshot no longer calls live are sealed first, with the text
   * they streamed, then take the authoritative fields.
   */
  mergeTail(reply: LaneItemsReply): void {
    if (reply.items.length === 0) {
      this.sealGone(reply.live);
      this.live = reply.live;
      this.render();
      return;
    }
    this.sealGone(reply.live);
    const firstId = reply.items[0].id;
    const start = this.items.findIndex((item) => item.id === firstId);
    if (start < 0) {
      // The tail does not overlap what is shown (a long gap): take it whole.
      this.replace(reply);
      return;
    }
    const byId = new Map(this.items.slice(start).map((item) => [item.id, item]));
    const liveIds = new Set(Object.values(reply.live).filter((id): id is string => id !== null));
    const followUpsMoved: string[] = [];
    const tail = reply.items.map((snapshot): HarnessTranscriptItem => {
      const local = byId.get(snapshot.id);
      if (!local) return { ...snapshot } as HarnessTranscriptItem;
      if (mergeItem(local, snapshot, liveIds.has(snapshot.id)).has('followUps')) followUpsMoved.push(local.id);
      return local;
    });
    // Items inside the tail window that the snapshot dropped (a missed steer) go.
    this.items = [...this.items.slice(0, start), ...tail];
    this.live = reply.live;
    this.render();
    // Follow-ups arrive after the reply sealed and are not row deps: the row's
    // rail is synced alone, as the desktop's `patchFollowUps` does.
    for (const id of followUpsMoved) {
      const row = this.rowFor(id) as (TranscriptRow & { syncFollowUps?: () => void }) | null;
      row?.syncFollowUps?.();
    }
  }

  /** The newest reply's follow-ups (the `f` picker), newest first among replies that have any. */
  latestFollowUps(): readonly FollowUpAction[] {
    for (let index = this.items.length - 1; index >= 0; index--) {
      const actions = this.items[index].followUps;
      if (actions && actions.length > 0) return actions;
    }
    return [];
  }

  /** Append a streamed chunk to its live row. False when no live row is mounted for it. */
  appendChunk(kind: LiveKind, text: string): boolean {
    const id = this.live[kind];
    if (id === null) return false;
    const item = this.items.find((entry) => entry.id === id);
    if (!item) return false;
    item.text += text;
    this.rowFor(id)?.update(this.props(item));
    return true;
  }

  /** The transcript's permission row for a pending request (spec 411 prompt context). */
  permission(requestId: number): HarnessTranscriptItem['permission'] | null {
    for (let index = this.items.length - 1; index >= 0; index--) {
      const permission = this.items[index].permission;
      if (permission && permission.id === requestId) return permission;
    }
    return null;
  }

  /** Spec 413: the newest question row while it can still be answered
   *  (`pending`, or `failed` and re-queued as the head), else null. Only the
   *  head question ever has a row, so the newest is the one to answer. */
  pendingQuestion(): HarnessTranscriptItem['question'] | null {
    for (let index = this.items.length - 1; index >= 0; index--) {
      const question = this.items[index].question;
      if (!question) continue;
      return question.decision === 'pending' || question.decision === 'failed' ? question : null;
    }
    return null;
  }

  /** The turn is over: seal whatever is still live. */
  sealLive(): void {
    this.sealGone(NO_LIVE);
    this.live = NO_LIVE;
  }

  setProjectDir(projectDir: string | null): void {
    this.projectDir = projectDir;
  }

  dispose(): void {
    this.root.removeEventListener('click', this.onClick);
    disposeList(this.body);
    this.root.remove();
    this.items = [];
    this.seen.clear();
  }

  private sealGone(next: LiveIds): void {
    for (const kind of Object.keys(this.live) as LiveKind[]) {
      const id = this.live[kind];
      if (id === null || id === next.user || id === next.assistant || id === next.thought) continue;
      const item = this.items.find((entry) => entry.id === id);
      const row = this.rowFor(id);
      if (item && row) row.seal({ ...this.props(item), streaming: false });
    }
  }

  private render(): void {
    reconcile(this.body, this.items, {
      key: (item) => item.id,
      create: (item) => {
        const props = this.props(item);
        const row = createTranscriptRow(props);
        row.update(props);
        this.seen.add(item.id);
        return row;
      },
      update: (row, item) => row.update(this.props(item)),
    });
  }

  private props(item: HarnessTranscriptItem): RowProps {
    return {
      item,
      // History arrives still; only rows that appear after the first paint enter.
      isNew: this.mounted && !this.seen.has(item.id),
      streaming: item.id === this.live.assistant || item.id === this.live.thought || item.id === this.live.user,
      lane: null,
      projectDir: this.projectDir,
      resolveLocalImages: false,
    };
  }

  private rowFor(id: string): TranscriptRow | null {
    return (listComponent(this.body, id) as TranscriptRow | undefined) ?? null;
  }

  private readonly onClick = (event: MouseEvent): void => {
    const button = (event.target as Element | null)?.closest?.<HTMLElement>('[data-follow-up-index]');
    if (button && this.root.contains(button)) {
      event.preventDefault();
      const id = button.closest<HTMLElement>('[data-msg-id]')?.dataset.msgId;
      const item = id ? this.items.find((entry) => entry.id === id) : undefined;
      const action = item?.followUps?.[Number(button.dataset.followUpIndex)];
      if (action) this.onFollowUp?.({ action, paste: button.dataset.followUpPaste !== undefined });
      return;
    }
    const anchor = (event.target as Element | null)?.closest?.('a[href]');
    if (!anchor || !this.root.contains(anchor)) return;
    event.preventDefault();
    const href = anchor.getAttribute('href') ?? '';
    if (agentLinkOpenAction(href) === 'external') window.open(href, '_blank', 'noopener,noreferrer');
  };
}
