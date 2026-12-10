// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WireImagePreview } from '../acp/control-transcript-items';
import { IMAGE_CHUNK_BYTES } from '../acp/control-transcript-images';
import { IMAGE_MAX_BYTES } from '../acp/harness-images';
import type { HarnessTranscriptItem } from '../acp/harness-view-types';
import { op, OperationError } from './api';
import type * as Api from './api';
import type * as HarnessImages from '../acp/harness-images';
import { downloadTranscriptImage, TranscriptImages } from './transcript-images';

vi.mock('./api', async (original) => ({ ...await original<typeof Api>(), op: vi.fn() }));
vi.mock('../acp/harness-images', async (original) => ({
  ...await original<typeof HarnessImages>(),
  LANE_IMAGE_BUDGET: 16, // Scale the same retention policy down to two small fixture images.
}));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const preview: WireImagePreview = { imageId: 'i1', contentId: 'r1', state: 'live', mimeType: 'image/png', bytes: PNG.length, source: 'user' };
const called = vi.mocked(op);
let observerCallback: IntersectionObserverCallback;
let observed: Element[];
let manager: TranscriptImages | undefined;

function serve(bytes: Uint8Array, over: Record<string, unknown> = {}): void {
  called.mockImplementation(async (_operation, params) => {
    const offset = params?.offset as number;
    const chunk = bytes.subarray(offset, offset + IMAGE_CHUNK_BYTES);
    const data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('base64');
    return { imageId: params?.imageId, contentId: params?.contentId, mimeType: 'image/png', totalBytes: bytes.length, offset, data, ...over };
  });
}

beforeEach(() => {
  called.mockReset();
  observed = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { observerCallback = callback; }
    observe(element: Element): void { observed.push(element); }
    unobserve(element: Element): void { observed = observed.filter((value) => value !== element); }
    disconnect(): void { observed = []; }
  });
});

afterEach(() => {
  manager?.dispose();
  manager = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('downloadTranscriptImage', () => {
  it.each([
    ['image/png', PNG],
    ['image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, 0])],
    ['image/gif', new TextEncoder().encode('GIF89a')],
    ['image/webp', new TextEncoder().encode('RIFF1234WEBP')],
  ] as const)('sniffs %s before allowing a preview', async (mimeType, bytes) => {
    serve(bytes, { mimeType });
    expect(await downloadTranscriptImage('OMP-1', 'u1', { ...preview, bytes: bytes.length, mimeType }, () => true)).toEqual(bytes);
    expect(called).toHaveBeenCalledWith('lane.image', { lane: 'OMP-1', itemId: 'u1', imageId: 'i1', contentId: 'r1', offset: 0 });
  });

  it.each([IMAGE_CHUNK_BYTES, IMAGE_CHUNK_BYTES + 3, IMAGE_MAX_BYTES])('assembles exactly %i bytes without overlapping chunks', async (length) => {
    const bytes = new Uint8Array(length);
    bytes.set(PNG);
    bytes[bytes.length - 1] = 17;
    serve(bytes);
    const downloaded = await downloadTranscriptImage('OMP-1', 'u1', { ...preview, bytes: length }, () => true);
    expect(downloaded?.byteLength).toBe(length);
    expect(Buffer.from(downloaded!.buffer).equals(Buffer.from(bytes.buffer))).toBe(true);
    expect(called.mock.calls.map(([, params]) => params?.offset)).toEqual(Array.from({ length: Math.ceil(length / IMAGE_CHUNK_BYTES) }, (_, index) => index * IMAGE_CHUNK_BYTES));
  });

  it.each([0, -1, 1.5, IMAGE_MAX_BYTES + 1, Infinity])('refuses an invalid total %s before requesting bytes', async (bytes) => {
    await expect(downloadTranscriptImage('OMP-1', 'u1', { ...preview, bytes }, () => true)).rejects.toThrow('descriptor');
    expect(called).not.toHaveBeenCalled();
  });

  it.each([
    { imageId: 'other' }, { contentId: 'other' }, { offset: 1 }, { totalBytes: PNG.length + 1 },
    { mimeType: 'image/jpeg' }, { data: '!!!!!!!!!!!!' }, { data: btoa('short') },
  ])('rejects a malformed or mismatched chunk %j', async (over) => {
    serve(PNG, over);
    await expect(downloadTranscriptImage('OMP-1', 'u1', preview, () => true)).rejects.toThrow('chunk');
  });

  it('rejects content whose magic bytes disagree with its MIME', async () => {
    serve(new TextEncoder().encode('<script>'));
    await expect(downloadTranscriptImage('OMP-1', 'u1', preview, () => true)).rejects.toThrow('format');
  });

  it('stops after an in-flight response when its row or revision is gone', async () => {
    let current = true;
    called.mockImplementation(async () => { current = false; return null; });
    expect(await downloadTranscriptImage('OMP-1', 'u1', preview, () => current)).toBeNull();
    expect(called).toHaveBeenCalledTimes(1);
  });
});

describe('TranscriptImages lifecycle', () => {
  it('loads only intersecting rows, limits concurrency to two, and does not retry failures on scroll', async () => {
    let finish: (() => void) | undefined;
    // Executor form: project lib is ES2021.
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    called.mockImplementation(async () => { await gate; throw new Error('offline'); });
    manager = new TranscriptImages({ lane: 'OMP-1', root: null, changed: vi.fn(), pinned: () => null, notice: vi.fn() });
    for (let index = 0; index < 3; index++) {
      const item: HarnessTranscriptItem = { id: `u${index}`, kind: 'user', text: '' };
      manager.update(item, [{ ...preview, imageId: `i${index}` }]);
      manager.observe(item.id, document.createElement('div'));
    }
    expect(called).not.toHaveBeenCalled();
    observerCallback(observed.map((target) => ({ target, isIntersecting: true } as IntersectionObserverEntry)), {} as IntersectionObserver);
    expect(called).toHaveBeenCalledTimes(2);
    finish!();
    await vi.waitFor(() => expect(called).toHaveBeenCalledTimes(3));
    observerCallback(observed.map((target) => ({ target, isIntersecting: true } as IntersectionObserverEntry)), {} as IntersectionObserver);
    expect(called).toHaveBeenCalledTimes(3);
  });

  it('ignores bytes after row removal and releases URLs on disposal', async () => {
    const changed = vi.fn();
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    manager = new TranscriptImages({ lane: 'OMP-1', root: null, changed, pinned: () => null, notice: vi.fn() });
    const item: HarnessTranscriptItem = { id: 'u1', kind: 'user', text: '' };
    manager.update(item, [preview]);
    serve(PNG);
    expect(await manager.ensureLive(item.images![0])).toBe(true);
    const url = item.images![0].objectUrl;
    expect(url).toMatch(/^blob:/);
    manager.retain([]);
    expect(revoke).toHaveBeenCalledWith(url);
    expect(item.images![0].blob).toBeNull();
    expect(await manager.ensureLive(item.images![0])).toBe(false);
  });

  it('does not attach an old revision after replacement or lane disposal', async () => {
    let finish: ((value: unknown) => void) | undefined;
    // Executor form: project lib is ES2021.
    called.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const changed = vi.fn();
    manager = new TranscriptImages({ lane: 'OMP-1', root: null, changed, pinned: () => null, notice: vi.fn() });
    const item: HarnessTranscriptItem = { id: 'u1', kind: 'user', text: '' };
    manager.update(item, [preview]);
    const pending = manager.ensureLive(item.images![0]);
    manager.update(item, [{ ...preview, contentId: 'r2' }]);
    finish!(null);
    expect(await pending).toBe(false);
    manager.dispose();
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
    expect(item.images![0].objectUrl).toBeNull();
  });

  it('keeps chips on older servers instead of repeatedly calling an unsupported operation', async () => {
    called.mockRejectedValue(new OperationError('unsupported_operation', 'old server', false));
    const item: HarnessTranscriptItem = { id: 'u1', kind: 'user', text: '' };
    const notice = vi.fn();
    manager = new TranscriptImages({ lane: 'OMP-1', root: null, changed: vi.fn(), pinned: () => null, notice });
    manager.update(item, [preview]);
    expect(await manager.ensureLive(item.images![0])).toBe(false);
    expect(item.images).toEqual([]);
    manager.update(item, [preview]);
    expect(item.images).toEqual([]);
    expect(called).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledWith('Update Krypton to view transcript images');
  });

  it('retries a transient failure only on activation', async () => {
    const item: HarnessTranscriptItem = { id: 'u1', kind: 'user', text: '' };
    manager = new TranscriptImages({ lane: 'OMP-1', root: null, changed: vi.fn(), pinned: () => null, notice: vi.fn() });
    manager.update(item, [preview]);
    called.mockRejectedValueOnce(new Error('offline'));
    expect(await manager.ensureLive(item.images![0])).toBe(false);
    expect(item.images![0].state).toBe('released');
    serve(PNG);
    expect(await manager.ensureLive(item.images![0])).toBe(true);
    expect(item.images![0].state).toBe('live');
  });

  it('evicts the oldest unpinned preview, keeps the viewer image, and reloads only on activation', async () => {
    serve(PNG);
    const item: HarnessTranscriptItem = { id: 'u1', kind: 'user', text: '' };
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    manager = new TranscriptImages({ lane: 'OMP-1', root: null, changed: vi.fn(), pinned: () => 'i1', notice: vi.fn() });
    manager.update(item, [preview]);
    const first = item.images![0];
    expect(await manager.ensureLive(first)).toBe(true);
    manager.update(item, [preview, { ...preview, imageId: 'i2' }]);
    const second = item.images![1];
    expect(await manager.ensureLive(second)).toBe(true);
    const evictedUrl = second.objectUrl;
    manager.update(item, [preview, { ...preview, imageId: 'i2' }, { ...preview, imageId: 'i3' }]);
    const third = item.images![2];
    expect(await manager.ensureLive(third)).toBe(true);
    expect(first.state).toBe('live');
    expect(second.state).toBe('released');
    expect(revoke).toHaveBeenCalledWith(evictedUrl);
    expect(await manager.ensureLive(second)).toBe(true);
    expect(first.state).toBe('live');
    expect(third.state).toBe('released');
  });
});
