// Spec 417 — visible transcript raster images. The desktop owns source bytes;
// this browser owns only bounded downloads and its own Blob URLs.
import type { WireImagePreview } from '../acp/control-transcript-items';
import { IMAGE_CHUNK_BYTES } from '../acp/control-transcript-images';
import type { ImageChunkReply } from '../acp/control-transcript-images';
import { decodeBase64, IMAGE_MAX_BYTES, LANE_IMAGE_BUDGET, sniffImageMime } from '../acp/harness-images';
import type { HarnessImage, HarnessTranscriptItem } from '../acp/harness-view-types';
import { op, OperationError } from './api';

interface Entry {
  readonly group: Group;
  readonly descriptor: WireImagePreview;
  readonly image: HarnessImage;
  status: 'idle' | 'loading' | 'done' | 'failed';
  readonly waiters: Array<(ok: boolean) => void>;
}

interface Group {
  readonly item: HarnessTranscriptItem;
  entries: Entry[];
  element: HTMLElement | null;
  visible: boolean;
}

export interface TranscriptImagesOptions {
  readonly lane: string;
  readonly root: HTMLElement | null;
  readonly changed: (item: HarnessTranscriptItem) => void;
  readonly pinned: () => string | null;
  readonly notice: (text: string) => void;
}

function sameDescriptor(a: WireImagePreview, b: WireImagePreview): boolean {
  return a.imageId === b.imageId && a.contentId === b.contentId && a.state === b.state
    && a.mimeType === b.mimeType && a.bytes === b.bytes && a.source === b.source;
}

/** Assemble exactly one revision; never allocate from an unchecked wire size. */
export async function downloadTranscriptImage(
  lane: string,
  itemId: string,
  image: WireImagePreview,
  current: () => boolean,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!Number.isSafeInteger(image.bytes) || image.bytes < 1 || image.bytes > IMAGE_MAX_BYTES
    || !image.contentId || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(image.mimeType ?? '')) {
    throw new Error('Invalid image descriptor');
  }
  const bytes = new Uint8Array(image.bytes);
  for (let offset = 0; offset < bytes.length; offset += IMAGE_CHUNK_BYTES) {
    if (!current()) return null;
    const reply: ImageChunkReply = await op<ImageChunkReply>('lane.image', {
      lane, itemId, imageId: image.imageId, contentId: image.contentId, offset,
    });
    if (!current()) return null;
    const length = Math.min(IMAGE_CHUNK_BYTES, bytes.length - offset);
    if (!reply || reply.imageId !== image.imageId || reply.contentId !== image.contentId
      || reply.mimeType !== image.mimeType || reply.totalBytes !== bytes.length || reply.offset !== offset
      || typeof reply.data !== 'string' || reply.data.length !== Math.ceil(length / 3) * 4
      || !/^[A-Za-z0-9+/]*={0,2}$/.test(reply.data)) {
      throw new Error('Invalid image chunk');
    }
    const chunk = decodeBase64(reply.data);
    if (!chunk || chunk.length !== length) throw new Error('Invalid image chunk length');
    bytes.set(chunk, offset);
  }
  if (sniffImageMime(bytes) !== image.mimeType) throw new Error('Invalid image format');
  return bytes;
}

export class TranscriptImages {
  private readonly groups = new Map<string, Group>();
  private readonly targets = new Map<Element, Group>();
  private readonly observer: IntersectionObserver;
  private readonly live = new Set<Entry>();
  private active = 0;
  private bytes = 0;
  private supported = true;

  constructor(private readonly options: TranscriptImagesOptions) {
    this.observer = new IntersectionObserver((changes) => {
      for (const change of changes) {
        const group = this.targets.get(change.target);
        if (group) group.visible = change.isIntersecting;
      }
      this.pump();
    }, { root: options.root });
  }

  /** Before row paint: install local image models, never desktop URLs/paths. */
  update(item: HarnessTranscriptItem, previews: readonly WireImagePreview[] = []): void {
    let group = this.groups.get(item.id);
    if (!group || group.item !== item) {
      if (group) this.remove(group);
      group = { item, entries: [], element: null, visible: false };
      this.groups.set(item.id, group);
    }
    const previous = group.entries;
    const next = (this.supported ? previews : []).map((descriptor, index): Entry => {
      const old = previous.find((entry) => sameDescriptor(entry.descriptor, descriptor));
      if (old) return old;
      const image: HarnessImage = {
        imageId: descriptor.imageId, itemId: item.id, contentId: descriptor.contentId,
        origin: descriptor.state === 'live' ? 'path' : 'bytes', path: null, discovery: 'explicit',
        state: descriptor.state === 'live' ? 'loading' : descriptor.state,
        mimeType: descriptor.mimeType, bytes: descriptor.bytes, source: descriptor.source,
        objectUrl: null, blob: null, label: `Image ${index + 1}`, key: descriptor.imageId, hintLabel: null,
      };
      return { group: group!, descriptor, image, status: descriptor.state === 'live' ? 'idle' : 'done', waiters: [] };
    });
    group.entries = next;
    for (const old of previous) if (!next.includes(old)) this.release(old);
    item.images = next.map((entry) => entry.image);
  }

  retain(items: readonly HarnessTranscriptItem[]): void {
    for (const group of this.groups.values()) {
      if (!items.includes(group.item)) this.remove(group);
    }
    this.pump();
  }

  observe(itemId: string, element: HTMLElement): void {
    const group = this.groups.get(itemId);
    if (!group || group.entries.length === 0 || group.element === element) return;
    if (group.element) {
      this.observer.unobserve(group.element);
      this.targets.delete(group.element);
    }
    group.element = element;
    this.targets.set(element, group);
    this.observer.observe(element);
  }

  ensureLive(image: HarnessImage): Promise<boolean> {
    const group = this.groups.get(image.itemId);
    const entry = group?.entries.find((candidate) => candidate.image === image);
    if (!entry || entry.descriptor.state !== 'live' || !this.supported) return Promise.resolve(false);
    if (image.state === 'live') return Promise.resolve(true);
    // Only an explicit activation retries failed/evicted previews.
    if (entry.status !== 'loading') entry.status = 'idle';
    group!.visible = true;
    // Executor form: the project's ES2021 lib does not expose Promise.withResolvers.
    const result = new Promise<boolean>((resolve) => entry.waiters.push(resolve));
    this.pump();
    return result;
  }

  clear(): void {
    for (const group of this.groups.values()) this.remove(group);
    this.observer.disconnect();
    this.targets.clear();
  }

  dispose(): void {
    this.clear();
  }

  private current(entry: Entry): boolean {
    return this.groups.get(entry.group.item.id) === entry.group && entry.group.entries.includes(entry);
  }

  private pump(): void {
    if (!this.supported) return;
    for (const group of this.groups.values()) {
      if (!group.visible) continue;
      for (const entry of group.entries) {
        if (this.active >= 2) return;
        if (entry.status !== 'idle') continue;
        entry.status = 'loading';
        this.active++;
        void this.load(entry).finally(() => { this.active--; this.pump(); });
      }
    }
  }

  private async load(entry: Entry): Promise<void> {
    let ok = false;
    try {
      const bytes = await downloadTranscriptImage(this.options.lane, entry.group.item.id, entry.descriptor, () => this.current(entry));
      if (!bytes || !this.current(entry)) return;
      const image = entry.image;
      image.blob = new Blob([bytes], { type: image.mimeType! });
      image.objectUrl = URL.createObjectURL(image.blob);
      image.state = 'live';
      this.bytes += image.bytes;
      this.live.add(entry);
      entry.status = 'done';
      this.evict();
      ok = image.state === 'live';
      this.options.changed(entry.group.item);
    } catch (error) {
      if (!this.current(entry)) return;
      entry.status = 'failed';
      if (error instanceof OperationError && ['unsupported_operation', 'forbidden_operation'].includes(error.code)) {
        this.supported = false;
        for (const group of this.groups.values()) {
          for (const image of group.entries) this.release(image);
          group.entries = [];
          group.item.images = [];
          this.options.changed(group.item);
        }
        this.options.notice('Update Krypton to view transcript images');
      } else {
        entry.image.state = error instanceof OperationError && ['not_found', 'conflict'].includes(error.code) ? 'missing' : 'released';
        this.options.changed(entry.group.item);
        this.options.notice('Image unavailable; activate its tile to retry if offered');
      }
    } finally {
      for (const resolve of entry.waiters.splice(0)) resolve(ok);
    }
  }

  private evict(): void {
    for (const entry of this.live) {
      if (this.bytes <= LANE_IMAGE_BUDGET) break;
      if (entry.image.imageId === this.options.pinned()) continue;
      this.release(entry);
      entry.image.state = 'released';
      entry.status = 'failed';
      this.options.changed(entry.group.item);
    }
  }

  private release(entry: Entry): void {
    if (this.live.delete(entry)) this.bytes -= entry.image.bytes;
    if (entry.image.objectUrl) URL.revokeObjectURL(entry.image.objectUrl);
    entry.image.objectUrl = null;
    entry.image.blob = null;
    for (const resolve of entry.waiters.splice(0)) resolve(false);
  }

  private remove(group: Group): void {
    this.groups.delete(group.item.id);
    if (group.element) {
      this.observer.unobserve(group.element);
      this.targets.delete(group.element);
    }
    for (const entry of group.entries) this.release(entry);
  }
}
