import { describe, expect, it } from 'vitest';

import {
  MAX_WEB_ATTACHMENT_BYTES,
  MAX_WEB_FILES,
  MAX_WEB_IMAGES,
  attachmentsToSendParams,
  fileBadgeText,
  formatAttachmentBytes,
  sniffImageBytes,
  stageBrowserFiles,
} from './attachments';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

describe('sniffImageBytes', () => {
  it('recognizes PNG, JPEG, GIF, and WebP magic bytes and rejects SVG/text', () => {
    expect(sniffImageBytes(PNG_BYTES)).toBe('image/png');
    expect(sniffImageBytes(JPEG_BYTES)).toBe('image/jpeg');
    expect(sniffImageBytes(GIF_BYTES)).toBe('image/gif');
    expect(sniffImageBytes(WEBP_BYTES)).toBe('image/webp');
    expect(sniffImageBytes(new TextEncoder().encode('<svg/>'))).toBeNull();
    expect(sniffImageBytes(new TextEncoder().encode('hello'))).toBeNull();
  });
});

describe('stageBrowserFiles', () => {
  it('stages valid images as thumbnails and non-images (including SVG) as files', async () => {
    const png = new File([PNG_BYTES], 'shot.png', { type: 'image/jpeg' });
    const svg = new File(['<svg><script>alert(1)</script></svg>'], 'diagram.svg', { type: 'image/svg+xml' });
    const log = new File(['ERR line 1\n'], 'error.log', { type: 'text/plain' });

    const { next, warnings } = await stageBrowserFiles([], [png, svg, log]);
    expect(warnings).toEqual([]);
    expect(next).toHaveLength(3);
    expect(next[0]).toMatchObject({ kind: 'image', name: 'shot.png', mimeType: 'image/png', bytes: PNG_BYTES.length });
    expect(next[1]).toMatchObject({ kind: 'file', name: 'diagram.svg' });
    expect(next[2]).toMatchObject({ kind: 'file', name: 'error.log', mimeType: 'text/plain' });

    const wire = attachmentsToSendParams(next);
    expect(wire.images).toHaveLength(1);
    expect(wire.images?.[0]?.mimeType).toBe('image/png');
    expect(wire.files).toHaveLength(2);
    expect(wire.files?.map((f) => f.name)).toEqual(['diagram.svg', 'error.log']);
  });

  it('enforces image count, file count, and per-item byte caps', async () => {
    const fiveImages = Array.from({ length: MAX_WEB_IMAGES + 1 }, (_, i) => new File([PNG_BYTES], `i${i}.png`, { type: 'image/png' }));
    const imgRes = await stageBrowserFiles([], fiveImages);
    expect(imgRes.next).toHaveLength(MAX_WEB_IMAGES);
    expect(imgRes.warnings[0]).toContain(`Max ${MAX_WEB_IMAGES} images`);

    const fiveFiles = Array.from({ length: MAX_WEB_FILES + 1 }, (_, i) => new File(['ok'], `f${i}.txt`, { type: 'text/plain' }));
    const fileRes = await stageBrowserFiles([], fiveFiles);
    expect(fileRes.next).toHaveLength(MAX_WEB_FILES);
    expect(fileRes.warnings[0]).toContain(`Max ${MAX_WEB_FILES} files`);

    const huge = new File([new Uint8Array(MAX_WEB_ATTACHMENT_BYTES + 1)], 'huge.bin');
    const hugeRes = await stageBrowserFiles([], [huge]);
    expect(hugeRes.next).toHaveLength(0);
    expect(hugeRes.warnings[0]).toContain('too large');
  });

  it('formats sizes and file badges cleanly', () => {
    expect(formatAttachmentBytes(420)).toBe('420 B');
    expect(formatAttachmentBytes(2048)).toBe('2 KB');
    expect(formatAttachmentBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
    expect(fileBadgeText('error.log')).toBe('LOG');
    expect(fileBadgeText('archive.tar.gz')).toBe('GZ');
    expect(fileBadgeText('Makefile')).toBe('FILE');
  });
});
