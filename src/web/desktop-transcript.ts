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
import { HarnessImageViewer } from '../acp/harness-image-viewer';
import { cachedMermaid } from '../acp/harness-mermaid-fence';
import { figureViewerSource, readMermaidTheme } from '../acp/harness-svg-fence';
import { keymap } from '../loopback/kit/lib/keymap';
import type { Disposer } from '../ui/component';
import type { LaneItemsReply, WireItem } from '../acp/control-transcript-items';
import type { HarnessTranscriptItem, SvgFenceEntry } from '../acp/harness-view-types';
import type { FollowUpAction } from '../acp/assist/types';
import { TranscriptImages } from './transcript-images';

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
  readonly lane: string;
  /** A follow-up button was pressed; the page decides what that does on the web. */
  readonly onFollowUp?: (pick: FollowUpPick) => void;
  /** A short confirmation or error (figure copied, mermaid failed). */
  readonly onNotice?: (text: string, tone: 'ok' | 'error') => void;
}

/** Every key the image viewer answers (`ImageViewer.handleKey`); while it is
 *  open the page's own bindings pause, as the desktop's viewer consumes every key. */
const VIEWER_KEYS: readonly string[] = [
  'Escape', '=', '+', '-', '_', '0', '1', 'h', 'j', 'k', 'l', 'H', 'J', 'K', 'L', 'o', 's', 'n', 'p',
];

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
  private readonly onNotice: ((text: string, tone: 'ok' | 'error') => void) | null;
  /** Spec 283/294: the figure viewer a card's preview (or its zoom hint) opens. */
  private readonly viewer: HarnessImageViewer;
  private readonly viewerKeys: Disposer[];
  private readonly images: TranscriptImages;

  constructor(host: HTMLElement, options: DesktopTranscriptOptions) {
    this.projectDir = options.projectDir;
    this.onFollowUp = options.onFollowUp ?? null;
    this.onNotice = options.onNotice ?? null;
    // Row icons (tool glyphs, follow-up glyphs, backend logos) are `<use href>`
    // into one document-level sprite of fixed SVG; the desktop installs it at boot.
    ensureHarnessSymbolDefs();
    // Spec 414: the page itself is the `.acp-harness` root and the host sits in
    // its lane body, so the rows' container is a `display: contents` box: the
    // rows lay out as the lane body's own children, as on the desktop.
    this.root = document.createElement('div');
    this.root.className = 'harness-web__rows';
    this.body = this.root;
    host.append(this.root);
    // Agent links: http/https/mailto open in a new tab, anything else stays inert,
    // so a click never navigates the page away from the lane.
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('keydown', this.onImageKey);
    // One viewer for generated figures and browser-owned raster previews.
    this.viewer = new HarnessImageViewer({
      laneImages: () => this.items.flatMap((item) => item.images ?? []),
      ensureLive: (image) => this.images.ensureLive(image).then((ok) => {
        if (!ok && this.viewer.currentImageId === image.imageId) this.viewer.close();
        return ok;
      }),
      openPath: () => undefined,
      hasSvgFence: (itemId, index) => this.findSvgFence(itemId, index) !== undefined,
      showSvgSource: (itemId, index) => {
        const entry = this.findSvgFence(itemId, index);
        if (entry && !entry.showSource) this.toggleSvgFence(itemId, entry);
      },
      onClose: () => undefined,
    });
    document.body.append(this.viewer.el);
    this.images = new TranscriptImages({
      lane: options.lane,
      root: host.closest<HTMLElement>('.acp-harness__lane-body'),
      changed: (item) => {
        this.rowFor(item.id)?.update(this.props(item));
        const current = this.items.flatMap((entry) => entry.images ?? []).find((image) => image.imageId === this.viewer.currentImageId);
        // A retry stays on its loading tile until ensureLive settles.
        if (!current || current.state !== 'released') this.viewer.refresh();
      },
      pinned: () => this.viewer.currentImageId,
      notice: (text) => this.onNotice?.(text, 'error'),
    });
    const page = keymap();
    this.viewerKeys = [
      page.addModal(() => this.viewer.isOpen),
      page.bind({
        key: VIEWER_KEYS,
        modal: true,
        when: () => this.viewer.isOpen,
        run: (event) => {
          this.viewer.handleKey(event);
        },
      }),
    ];
  }

  get size(): number {
    return this.items.length;
  }

  /** A fresh snapshot (first load, gap, lane switch): every row is rebuilt. */
  replace(reply: LaneItemsReply): void {
    this.viewer.close();
    this.images.clear();
    disposeList(this.body);
    this.seen.clear();
    this.items = reply.items.map((snapshot) => {
      const { imagePreviews, ...item } = snapshot;
      this.images.update(item, imagePreviews);
      return item;
    });
    this.live = reply.live;
    this.mounted = false;
    this.render();
    this.mounted = true;
    this.viewer.refresh();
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
      const item = local ?? { id: snapshot.id, kind: snapshot.kind, text: snapshot.text };
      if (mergeItem(item, snapshot, liveIds.has(snapshot.id)).has('followUps')) followUpsMoved.push(item.id);
      this.images.update(item, snapshot.imagePreviews);
      return item;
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
    this.root.removeEventListener('keydown', this.onImageKey);
    this.images.dispose();
    for (const dispose of this.viewerKeys) dispose();
    this.viewer.dispose();
    this.viewer.el.remove();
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
    for (const item of this.items) {
      const row = this.rowFor(item.id);
      if (row) this.images.observe(item.id, row.el);
    }
    this.images.retain(this.items);
    this.viewer.refresh();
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

  private findSvgFence(itemId: string, index: number): SvgFenceEntry | undefined {
    return this.items.find((item) => item.id === itemId)?.svgFences?.find((fence) => fence.index === index);
  }

  /** Spec 283: the card's Source / Preview toggle. `showSource` is a row dep. */
  private toggleSvgFence(itemId: string, entry: SvgFenceEntry): void {
    const item = this.items.find((candidate) => candidate.id === itemId);
    if (!item?.svgFences?.includes(entry)) return;
    entry.showSource = !entry.showSource;
    this.rowFor(itemId)?.update(this.props(item));
  }

  /** Spec 283/294: zoom a figure in the viewer. A mermaid card still rendering
   *  flips to Source instead; a failed one says why. */
  private openSvgViewer(itemId: string, entry: SvgFenceEntry): void {
    const source = figureViewerSource(entry);
    if (!source) {
      const result = cachedMermaid(entry.source, readMermaidTheme());
      if (result && !result.ok) this.onNotice?.(`mermaid: ${result.error.split('\n')[0]}`, 'error');
      else this.toggleSvgFence(itemId, entry);
      return;
    }
    this.viewer.openSvg({ itemId, index: entry.index, label: `${entry.kind} ${entry.index + 1}`, ...source });
  }

  /** Spec 283: copy the fence as the agent wrote it (unthemed). */
  private async copySvgFence(entry: SvgFenceEntry): Promise<void> {
    try {
      await navigator.clipboard.writeText(entry.source);
      this.onNotice?.(`Copied ${entry.kind}`, 'ok');
    } catch {
      this.onNotice?.(`Could not copy ${entry.kind}`, 'error');
    }
  }

  private openImage(target: Element | null): boolean {
    const tile = target?.closest<HTMLElement>('[data-image-id]');
    if (!tile || !this.root.contains(tile)) return false;
    const itemId = tile.closest<HTMLElement>('[data-msg-id]')?.dataset.msgId;
    const image = this.items.find((item) => item.id === itemId)?.images?.find((entry) => entry.imageId === tile.dataset.imageId);
    if (!image) return false;
    if (image.state === 'live') this.viewer.open(image.imageId);
    else if (image.state === 'released' && image.origin === 'path') {
      void this.images.ensureLive(image).then((ok) => {
        if (ok && this.items.some((item) => item.images?.includes(image))) this.viewer.open(image.imageId);
      });
    }
    return true;
  }

  private readonly onImageKey = (event: KeyboardEvent): void => {
    if ((event.key === 'Enter' || event.key === ' ') && !event.metaKey && !event.ctrlKey && !event.altKey
      && this.openImage(event.target as Element | null)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  private readonly onClick = (event: MouseEvent): void => {
    if (this.openImage(event.target as Element | null)) {
      event.preventDefault();
      return;
    }
    // Spec 283: a figure card — the preview zooms; the toolbar flips Source / Preview and copies.
    const svgButton = (event.target as Element | null)?.closest?.<HTMLElement>('[data-svg-toggle], [data-svg-copy], [data-svg-zoom]');
    const svgMsg = svgButton?.closest<HTMLElement>('[data-msg-id]');
    if (svgButton && svgMsg?.dataset.msgId && this.root.contains(svgButton)) {
      event.preventDefault();
      const itemId = svgMsg.dataset.msgId;
      const entry = this.items.find((item) => item.id === itemId)?.svgFences
        ?.find((fence) => String(fence.index) === svgButton.dataset.svgIndex);
      if (!entry) return;
      if (svgButton.dataset.svgZoom !== undefined) this.openSvgViewer(itemId, entry);
      else if (svgButton.dataset.svgCopy !== undefined) void this.copySvgFence(entry);
      else this.toggleSvgFence(itemId, entry);
      return;
    }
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
