// Spec 417 — authenticated, bounded reads of already-retained transcript images.
// Never resolves a path, reloads an image, or fetches a URL.

import { IMAGE_MAX_BYTES } from './harness-images';
import { controlError } from './harness-ticket-helpers';
import type { HarnessImageMime, HarnessTranscriptItem } from './harness-view-types';

export const IMAGE_CHUNK_BYTES = 256 * 1024;

export interface ImageChunkReply {
  readonly imageId: string;
  readonly contentId: string;
  readonly mimeType: HarnessImageMime;
  readonly totalBytes: number;
  readonly offset: number;
  readonly data: string;
}

const PARAM_FIELDS = ['lane', 'itemId', 'imageId', 'contentId', 'offset'];

/** The accessor must return null when the resolved lane is no longer current. */
export async function laneImage(
  getTranscript: () => readonly HarnessTranscriptItem[] | null,
  params: Record<string, unknown>,
): Promise<ImageChunkReply> {
  if (Object.keys(params).some((key) => !PARAM_FIELDS.includes(key))) {
    throw controlError('invalid_request', 'unexpected image parameter');
  }
  for (const key of ['lane', 'itemId', 'imageId', 'contentId']) {
    if (typeof params[key] !== 'string' || params[key].length === 0) {
      throw controlError('invalid_request', `${key} must be a non-empty string`);
    }
  }
  const { itemId, imageId, contentId } = params as Record<'itemId' | 'imageId' | 'contentId', string>;
  const offset = params.offset;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw controlError('invalid_request', 'offset must be a non-negative integer');
  }

  const current = () => {
    const item = getTranscript()?.find((entry) => entry.id === itemId);
    const image = !item?.tool?.artifactRedaction
      ? item?.images?.find((entry) => entry.imageId === imageId && entry.itemId === itemId)
      : undefined;
    if (!image || image.state !== 'live' || !image.blob || !image.contentId || !image.mimeType ||
      image.blob.size < 1 || image.blob.size > IMAGE_MAX_BYTES || image.bytes !== image.blob.size) {
      throw controlError('not_found', 'image content is unavailable');
    }
    if (image.contentId !== contentId) {
      throw controlError('conflict', 'image content has changed');
    }
    return { image, blob: image.blob, mimeType: image.mimeType };
  };

  const retained = current();
  const { blob, mimeType } = retained;
  if (offset >= blob.size) throw controlError('invalid_request', 'offset is outside the image');
  const bytes = new Uint8Array(await blob.slice(offset, offset + IMAGE_CHUNK_BYTES).arrayBuffer());
  const latest = current();
  if (latest.image !== retained.image || latest.blob !== blob) {
    throw controlError('conflict', 'image content has changed');
  }

  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return { imageId, contentId, mimeType, totalBytes: blob.size, offset, data: btoa(binary) };
}
