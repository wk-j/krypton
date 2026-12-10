import { afterEach, describe, expect, it, vi } from 'vitest';

import { IMAGE_CHUNK_BYTES, laneImage } from './control-transcript-images';
import { IMAGE_MAX_BYTES, createLaneImageState, disposeImages, retainImage } from './harness-images';
import type { HarnessImage, HarnessImageMime, HarnessTranscriptItem } from './harness-view-types';

const FORMATS: readonly [HarnessImageMime, readonly number[]][] = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/gif', [0x47, 0x49, 0x46, 0x38]],
  ['image/webp', [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]],
];

function fixture(size = 16, format = FORMATS[0]) {
  const [mimeType, head] = format;
  const bytes = new Uint8Array(size).fill(77);
  bytes.set(head.slice(0, size));
  const image: HarnessImage = {
    imageId: 'image-1', itemId: 'row-1', origin: 'path', path: '/private/shot.png',
    discovery: 'explicit', state: 'live', mimeType, bytes: size,
    objectUrl: 'blob:desktop-only', blob: new Blob([bytes], { type: mimeType }),
    contentId: 'revision-1', label: 'private shot', source: 'agent', key: 'private-key', hintLabel: null,
  };
  const item: HarnessTranscriptItem = { id: 'row-1', kind: 'assistant', text: '', images: [image] };
  const params = { lane: 'lane-1', itemId: item.id, imageId: image.imageId, contentId: image.contentId!, offset: 0 };
  return { image, item, bytes, params };
}

function pauseRead(image: HarnessImage): () => void {
  const blob = image.blob!;
  const chunk = blob.slice(0, IMAGE_CHUNK_BYTES);
  let finish!: () => void;
  // Executor form: the project's ES2021 lib has no Promise.withResolvers.
  const pending = new Promise<ArrayBuffer>((resolve) => {
    finish = () => resolve(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer);
  });
  vi.spyOn(blob, 'slice').mockReturnValue(chunk);
  vi.spyOn(chunk, 'arrayBuffer').mockReturnValue(pending);
  return finish;
}

const redactedTool = () => ({
  glyph: '', status: 'completed', kind: 'write', subject: '', command: '', result: '', sections: [], diffs: [],
  artifactRedaction: { tail: 'artifact.html', size: 16, hash: 'hash', pending: false },
});

afterEach(() => vi.restoreAllMocks());

describe('laneImage', () => {
  it.each(FORMATS)('serves retained %s bytes without exposing desktop metadata', async (mimeType, head) => {
    const { item, image, bytes, params } = fixture(16, [mimeType, head]);
    const reply = await laneImage(() => [item], params);
    expect(reply).toEqual({
      imageId: image.imageId, contentId: image.contentId, mimeType,
      totalBytes: bytes.length, offset: 0, data: Buffer.from(bytes).toString('base64'),
    });
  });

  it('returns bounded first and short final chunks from the existing Blob', async () => {
    const { item, image, bytes, params } = fixture(IMAGE_CHUNK_BYTES + 5);
    const slice = vi.spyOn(image.blob!, 'slice');
    const first = await laneImage(() => [item], params);
    expect(Buffer.from(first.data, 'base64')).toEqual(Buffer.from(bytes.subarray(0, IMAGE_CHUNK_BYTES)));
    expect(slice).toHaveBeenLastCalledWith(0, IMAGE_CHUNK_BYTES);
    const final = await laneImage(() => [item], { ...params, offset: IMAGE_CHUNK_BYTES });
    expect(final.offset).toBe(IMAGE_CHUNK_BYTES);
    expect(final.totalBytes).toBe(bytes.length);
    expect(Buffer.from(final.data, 'base64')).toEqual(Buffer.from(bytes.subarray(IMAGE_CHUNK_BYTES)));
  });

  it('returns exactly one full chunk at an exact boundary and rejects an EOF offset', async () => {
    const { item, params } = fixture(IMAGE_CHUNK_BYTES * 2);
    const reply = await laneImage(() => [item], { ...params, offset: IMAGE_CHUNK_BYTES });
    expect(Buffer.from(reply.data, 'base64')).toHaveLength(IMAGE_CHUNK_BYTES);
    await expect(laneImage(() => [item], { ...params, offset: IMAGE_CHUNK_BYTES * 2 }))
      .rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('accepts the 10 MiB limit without reading the whole image', async () => {
    const { item, image, params } = fixture(IMAGE_MAX_BYTES);
    const fullRead = vi.spyOn(image.blob!, 'arrayBuffer');
    const reply = await laneImage(() => [item], { ...params, offset: IMAGE_MAX_BYTES - 1 });
    expect(reply.totalBytes).toBe(IMAGE_MAX_BYTES);
    expect(Buffer.from(reply.data, 'base64')).toEqual(Buffer.from([77]));
    expect(fullRead).not.toHaveBeenCalled();
  });

  it.each([0, IMAGE_MAX_BYTES + 1])('refuses unavailable image size %s', async (size) => {
    const { item, image, params } = fixture(size);
    const slice = vi.spyOn(image.blob!, 'slice');
    await expect(laneImage(() => [item], params)).rejects.toMatchObject({ code: 'not_found' });
    expect(slice).not.toHaveBeenCalled();
  });

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '0', null, undefined])(
    'rejects invalid offset %s before reading bytes', async (offset) => {
      const { item, image, params } = fixture();
      const slice = vi.spyOn(image.blob!, 'slice');
      await expect(laneImage(() => [item], { ...params, offset })).rejects.toMatchObject({ code: 'invalid_request' });
      expect(slice).not.toHaveBeenCalled();
    },
  );

  it.each(['lane', 'itemId', 'imageId', 'contentId'])('requires a nonempty %s', async (key) => {
    const { item, image, params } = fixture();
    const slice = vi.spyOn(image.blob!, 'slice');
    for (const value of ['', undefined, null, 1]) {
      await expect(laneImage(() => [item], { ...params, [key]: value }))
        .rejects.toMatchObject({ code: 'invalid_request' });
    }
    expect(slice).not.toHaveBeenCalled();
  });

  it.each(['path', 'url', 'chunkSize', 'data', 'unexpected'])('rejects caller-controlled %s', async (key) => {
    const { item, image, params } = fixture();
    const slice = vi.spyOn(image.blob!, 'slice');
    await expect(laneImage(() => [item], { ...params, [key]: '/private/other.png' }))
      .rejects.toMatchObject({ code: 'invalid_request' });
    expect(slice).not.toHaveBeenCalled();
  });

  it('refuses another item, another image, and a mismatched image owner', async () => {
    const { item, image, params } = fixture();
    await expect(laneImage(() => [item], { ...params, itemId: 'other-row' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(laneImage(() => [item], { ...params, imageId: 'other-image' })).rejects.toMatchObject({ code: 'not_found' });
    image.itemId = 'other-row';
    await expect(laneImage(() => [item], params)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('only searches the resolved lane, not another lane retaining the requested image', async () => {
    const requested = fixture();
    const other = fixture();
    other.item.id = 'other-row';
    const lanes: Record<string, readonly HarnessTranscriptItem[]> = {
      'lane-1': [requested.item], 'lane-2': [other.item],
    };
    const params = { ...requested.params, lane: 'lane-2' };
    await expect(laneImage(() => lanes[params.lane], params)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('does not expose artifact-redacted tool images', async () => {
    const { item, image, params } = fixture();
    item.kind = 'tool';
    item.tool = redactedTool();
    const slice = vi.spyOn(image.blob!, 'slice');
    await expect(laneImage(() => [item], params)).rejects.toMatchObject({ code: 'not_found' });
    expect(slice).not.toHaveBeenCalled();
  });

  it.each(['loading', 'released', 'rejected', 'missing'] as const)('does not reload a %s path image', async (state) => {
    const { item, image, params } = fixture();
    image.state = state;
    const slice = vi.spyOn(image.blob!, 'slice');
    await expect(laneImage(() => [item], params)).rejects.toMatchObject({ code: 'not_found' });
    expect(slice).not.toHaveBeenCalled();
  });

  it('reports stale revisions as conflicts without reading bytes', async () => {
    const { item, image, params } = fixture();
    const slice = vi.spyOn(image.blob!, 'slice');
    await expect(laneImage(() => [item], { ...params, contentId: 'old-revision' }))
      .rejects.toMatchObject({ code: 'conflict' });
    expect(slice).not.toHaveBeenCalled();
  });

  it.each(['blob', 'contentId', 'mimeType'] as const)('refuses a live image without retained %s', async (key) => {
    const { item, image, params } = fixture();
    image[key] = null;
    await expect(laneImage(() => [item], params)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('laneImage asynchronous ownership', () => {
  it('does not return a chunk released during extraction', async () => {
    const { item, image, params } = fixture();
    const state = createLaneImageState();
    retainImage(state, image);
    const finish = pauseRead(image);
    const reply = laneImage(() => [item], params);
    disposeImages(state, [image]);
    finish();
    await expect(reply).rejects.toMatchObject({ code: 'not_found' });
  });

  it.each(['row', 'image', 'lane', 'owner', 'redaction'] as const)('refuses changed %s ownership during extraction', async (change) => {
    const { item, image, params } = fixture();
    let transcript: readonly HarnessTranscriptItem[] | null = [item];
    const finish = pauseRead(image);
    const reply = laneImage(() => transcript, params);
    if (change === 'row') transcript = [];
    if (change === 'image') item.images = [];
    if (change === 'lane') transcript = null;
    if (change === 'owner') image.itemId = 'other-row';
    if (change === 'redaction') item.tool = redactedTool();
    finish();
    await expect(reply).rejects.toMatchObject({ code: 'not_found' });
  });

  it.each(['revision', 'blob', 'image'] as const)('refuses replaced %s during extraction', async (change) => {
    const { item, image, params } = fixture();
    const finish = pauseRead(image);
    const reply = laneImage(() => [item], params);
    if (change === 'revision') image.contentId = 'revision-2';
    if (change === 'blob') image.blob = new Blob([new Uint8Array(image.bytes)]);
    if (change === 'image') item.images = [{ ...image }];
    finish();
    await expect(reply).rejects.toMatchObject({ code: 'conflict' });
  });
});
