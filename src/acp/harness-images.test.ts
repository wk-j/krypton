import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  IMAGE_MAX_BYTES,
  LANE_IMAGE_BUDGET,
  createBytesImage,
  createLaneImageState,
  createPathImage,
  disposeAllImages,
  disposeImages,
  findImagePaths,
  makePathImageLive,
  resolveImagePath,
  retainImage,
  scanValueForImagePaths,
} from './harness-images';
import type { HarnessImage } from './harness-view-types';

const PNG_BASE64 = btoa('\x89PNG\r\n\x1a\nrest-of-file');

afterEach(() => vi.restoreAllMocks());

describe('findImagePaths', () => {
  it('finds download destinations and redirects in shell commands', () => {
    const cmd = 'curl -sL -H "Authorization: token $(gh auth token)" https://github.com/user-attachments/assets/abc -o /tmp/issue-42.png && gh x >~/Desktop/b.jpg';
    expect(findImagePaths(cmd).paths).toEqual(['/tmp/issue-42.png', '~/Desktop/b.jpg']);
  });

  it('reads key=value flags and quoted paths with spaces', () => {
    expect(findImagePaths(`magick in.png --output=/tmp/out.webp "/tmp/my shot.png"`).paths)
      .toEqual(['/tmp/out.webp', '/tmp/my shot.png']);
  });

  it('keeps prose apostrophes literal and trims sentence punctuation', () => {
    const prose = "Here's the screenshot (saved to `/tmp/issue-42.png`). It's also in docs/img/a.gif.";
    expect(findImagePaths(prose).paths).toEqual(['/tmp/issue-42.png', 'docs/img/a.gif']);
  });

  it('ignores bare names, URLs, globs, variables, and markdown image syntax', () => {
    const text = 'shot.png https://x.dev/a.png /tmp/*.png $HOME/a.png ![alt](/tmp/inline.png) [l](/tmp/link.png)';
    expect(findImagePaths(text).paths).toEqual([]);
  });

  it('caps results and reports the overflow', () => {
    const text = Array.from({ length: 11 }, (_, i) => `/tmp/f${i}.png`).join(' ');
    const scan = findImagePaths(text);
    expect(scan.paths).toHaveLength(8);
    expect(scan.overflow).toBe(3);
  });
});

describe('scanValueForImagePaths', () => {
  it('accepts a whole string value as one path even with spaces, and walks nested values', () => {
    const rawInput = { file_path: '/Users/me/Desktop/Screen Shot 1.png', nested: [{ command: 'cp a /tmp/b.png' }] };
    expect(scanValueForImagePaths(rawInput).paths).toEqual(['/Users/me/Desktop/Screen Shot 1.png', '/tmp/b.png']);
  });
});

describe('resolveImagePath', () => {
  it('normalizes file URIs, keeps ~/ for Rust, and joins relative paths to the project', () => {
    expect(resolveImagePath('file:///tmp/a%20b.png', null)).toBe('/tmp/a b.png');
    expect(resolveImagePath('~/x.png', '/repo')).toBe('~/x.png');
    expect(resolveImagePath('./docs/../img/a.png', '/repo')).toBe('/repo/img/a.png');
    expect(resolveImagePath('img/a.png', null)).toBeNull();
    expect(resolveImagePath('/tmp/a.txt', null)).toBeNull();
  });
});

describe('createBytesImage', () => {
  it('trusts magic bytes over the declared mime and refuses non-images', () => {
    const png = createBytesImage('row', 'agent', { data: PNG_BASE64, mimeType: 'image/jpeg' }, 0, null);
    expect(png.state).toBe('live');
    expect(png.mimeType).toBe('image/png');
    expect(png.contentId).toEqual(expect.any(String));
    expect(png.blob?.type).toBe('image/png');
    const svg = createBytesImage('row', 'agent', { data: btoa('<svg onload="x"/>'), mimeType: 'image/svg+xml' }, 1, null);
    expect(svg.state).toBe('rejected');
    expect(svg.objectUrl).toBeNull();
    expect(svg.blob).toBeNull();
    expect(svg.contentId).toBeNull();
    disposeImages(createLaneImageState(), [png]);
  });

  it.each([
    ['image/png', '\x89PNG\r\n\x1a\n'],
    ['image/jpeg', '\xff\xd8\xff\xe0'],
    ['image/gif', 'GIF89a'],
    ['image/webp', 'RIFF\x00\x00\x00\x00WEBP'],
  ])('retains the same validated %s Blob used for its URL', async (mimeType, binary) => {
    const createUrl = vi.spyOn(URL, 'createObjectURL');
    const image = createBytesImage('row', 'agent', { data: btoa(binary), mimeType }, 0, null);
    expect(createUrl).toHaveBeenCalledWith(image.blob);
    expect(image.mimeType).toBe(mimeType);
    expect(new Uint8Array(await image.blob!.arrayBuffer())).toEqual(
      Uint8Array.from(binary, (char) => char.charCodeAt(0)),
    );
    disposeImages(createLaneImageState(), [image]);
  });

  it.each([IMAGE_MAX_BYTES, IMAGE_MAX_BYTES + 1])('enforces the decoded 10 MiB boundary for %s bytes', (size) => {
    const bytes = new Uint8Array(size);
    bytes.set([0x89, 0x50, 0x4e, 0x47]);
    const image = createBytesImage('row', 'user', {
      data: Buffer.from(bytes.buffer).toString('base64'), mimeType: 'image/png',
    }, 0, null);
    expect(image.bytes).toBe(size);
    expect(image.state).toBe(size === IMAGE_MAX_BYTES ? 'live' : 'rejected');
    if (size === IMAGE_MAX_BYTES) {
      expect(image.blob?.size).toBe(IMAGE_MAX_BYTES);
      expect(image.contentId).toEqual(expect.any(String));
    } else {
      expect(image.blob).toBeNull();
      expect(image.contentId).toBeNull();
    }
    disposeImages(createLaneImageState(), [image]);
  });

  it('counts whitespace and base64 padding by decoded size', () => {
    const image = createBytesImage('row', 'user', { data: ` \n${PNG_BASE64}\n `, mimeType: 'image/png' }, 0, null);
    expect(image.bytes).toBe(atob(PNG_BASE64).length);
    expect(image.blob?.size).toBe(image.bytes);
    disposeImages(createLaneImageState(), [image]);
  });
});

describe('retainImage', () => {
  it('releases the oldest live images once the lane budget is exceeded', () => {
    const state = createLaneImageState();
    const make = (id: string, bytes: number): HarnessImage => ({
      ...createBytesImage(id, 'tool', { data: PNG_BASE64, mimeType: 'image/png' }, 0, null),
      bytes,
    });
    const first = make('a', LANE_IMAGE_BUDGET / 2);
    const second = make('b', LANE_IMAGE_BUDGET / 2);
    const third = make('c', 1024);
    expect(retainImage(state, first)).toEqual([]);
    expect(retainImage(state, second)).toEqual([]);
    expect(retainImage(state, third)).toEqual([first]);
    expect(first.state).toBe('released');
    expect(first.objectUrl).toBeNull();
    expect(first.blob).toBeNull();
    expect(first.contentId).toBeNull();
    expect(state.bytes).toBe(LANE_IMAGE_BUDGET / 2 + 1024);
    disposeImages(state, [second, third]);
    expect(state.bytes).toBe(0);
  });
});

describe('image content lifecycle', () => {
  it('mints a new revision and Blob whenever a path image becomes live', () => {
    const image = createPathImage('row', 'tool', '/tmp/shot.png', 'explicit');
    expect(image.blob).toBeNull();
    expect(image.contentId).toBeNull();
    const bytes = Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));
    const createUrl = vi.spyOn(URL, 'createObjectURL');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL');
    makePathImageLive(image, bytes, 'image/png');
    const first = { id: image.contentId, blob: image.blob, url: image.objectUrl };
    makePathImageLive(image, bytes, 'image/png');
    expect(image.contentId).not.toBe(first.id);
    expect(image.blob).not.toBe(first.blob);
    expect(createUrl).toHaveBeenLastCalledWith(image.blob);
    expect(revokeUrl).toHaveBeenCalledWith(first.url);
    disposeImages(createLaneImageState(), [image]);
    expect(image.state).toBe('released');
    expect(image.objectUrl).toBeNull();
    expect(image.blob).toBeNull();
    expect(image.contentId).toBeNull();
    makePathImageLive(image, bytes, 'image/png');
    expect(image.contentId).not.toBe(first.id);
    expect(image.contentId).toEqual(expect.any(String));
    disposeImages(createLaneImageState(), [image]);
  });

  it('clears all retained bytes and revisions when a lane is disposed', () => {
    const state = createLaneImageState();
    const image = createBytesImage('row', 'agent', { data: PNG_BASE64, mimeType: 'image/png' }, 0, null);
    retainImage(state, image);
    disposeAllImages(state);
    expect(image.state).toBe('released');
    expect(image.objectUrl).toBeNull();
    expect(image.blob).toBeNull();
    expect(image.contentId).toBeNull();
    expect(state.live).toEqual([]);
    expect(state.bytes).toBe(0);
  });
});
