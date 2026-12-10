import { describe, expect, it } from 'vitest';

import {
  EXCLUDED_FIELDS,
  ITEM_TEXT_LIMIT,
  ITEMS_BYTE_BUDGET,
  PROJECTED_FIELDS,
  itemsLimit,
  laneItems,
  projectItem,
} from './control-transcript-items';
import { TOOL_DETAIL_TEXT_LIMIT } from './control-tool-detail';
import type { HarnessImage, HarnessTranscriptItem } from './harness-view-types';

const LIVE = { user: null, assistant: null, thought: null };

function assistant(id: string, text = 'hi'): HarnessTranscriptItem {
  return { id, kind: 'assistant', text };
}

function image(over: Partial<HarnessImage> = {}): HarnessImage {
  return {
    imageId: 'image-1', itemId: 'a1', origin: 'path', path: '/Users/me/secret.png',
    discovery: 'explicit', state: 'live', mimeType: 'image/png', bytes: 4,
    blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
    contentId: 'revision-1', objectUrl: 'blob:private-url', label: 'secret.png',
    source: 'agent', key: 'private-key', rejectReason: '/private/rejected', hintLabel: 'fa',
    ...over,
  };
}

describe('projectItem', () => {
  it('drops every excluded field and keeps only allowlisted keys', () => {
    const item: HarnessTranscriptItem = {
      id: 'a1',
      kind: 'assistant',
      text: 'hello',
      createdAt: 1,
      markdownHtml: '<img src=x onerror=alert(1)>',
      markdownSource: 'hello',
      streamingMarkdownWritten: 3,
      images: [image()],
      pendingImagePaths: [{ path: '/tmp/x.png' } as never],
      uiFences: [] as never,
      annotations: [] as never,
      subagentExpanded: ['x'],
    };
    const wire = projectItem(item) as Record<string, unknown>;
    expect(wire).toEqual({
      id: 'a1', kind: 'assistant', text: 'hello', createdAt: 1,
      imagePreviews: [{
        imageId: 'image-1', contentId: 'revision-1', state: 'live', mimeType: 'image/png', bytes: 4, source: 'agent',
      }],
    });
    for (const key of Object.keys(wire)) expect([...PROJECTED_FIELDS, 'imagePreviews']).toContain(key);
    for (const key of EXCLUDED_FIELDS) expect(wire).not.toHaveProperty(key);
  });

  it.each(['loading', 'live', 'released', 'rejected', 'missing'] as const)('projects only safe metadata for %s images', (state) => {
    const wire = projectItem({
      id: 'a1', kind: 'assistant', text: '',
      images: [image({ state, contentId: state === 'live' ? 'revision-1' : null })],
    });
    expect(wire.imagePreviews).toEqual([{
      imageId: 'image-1', contentId: state === 'live' ? 'revision-1' : null,
      state, mimeType: 'image/png', bytes: 4, source: 'agent',
    }]);
    const json = JSON.stringify(wire);
    for (const privateValue of ['/Users/me', 'secret.png', 'blob:private-url', 'private-key', '/private/rejected']) {
      expect(json).not.toContain(privateValue);
    }
  });

  it('omits image descriptors from artifact-redacted tool rows', () => {
    const wire = projectItem({
      id: 'a1', kind: 'tool', text: '', images: [image({ source: 'tool' })],
      tool: {
        glyph: '', status: 'completed', kind: 'write', subject: '', command: '', result: '', sections: [], diffs: [],
        artifactRedaction: { tail: 'artifact.html', size: 4, hash: 'hash', pending: false },
      },
    });
    expect(wire).not.toHaveProperty('imagePreviews');
    expect(wire).not.toHaveProperty('images');
  });

  it('clips long text and tool output', () => {
    const big = 'x'.repeat(ITEM_TEXT_LIMIT + 10);
    const out = 'y'.repeat(TOOL_DETAIL_TEXT_LIMIT + 10) + 'END';
    const wire = projectItem({
      id: 't1',
      kind: 'tool',
      text: big,
      tool: {
        glyph: '', status: 'completed', kind: 'execute', subject: 'ls', command: 'ls',
        result: out, sections: [{ label: 'out', text: out }], diffs: [],
      },
    });
    expect(wire.text).toHaveLength(ITEM_TEXT_LIMIT);
    expect(wire.tool?.result.endsWith('END')).toBe(true);
    expect(wire.tool?.result).toHaveLength(TOOL_DETAIL_TEXT_LIMIT);
    expect(wire.tool?.sections[0].text).toHaveLength(TOOL_DETAIL_TEXT_LIMIT);
  });
});

describe('projectItem follow-ups', () => {
  it('carries spec 323 follow-ups without the local hint label', () => {
    const wire = projectItem({
      id: 'a1',
      kind: 'assistant',
      text: 'x',
      followUps: [{ followUpKind: 'open', label: 'PR', target: 'https://example.com', hintLabel: 'fa' }],
    });
    expect(wire.followUps).toEqual([{ followUpKind: 'open', label: 'PR', target: 'https://example.com', hintLabel: null }]);
  });

  it('carries spec 415 path-free attachment summaries on user rows', () => {
    const wire = projectItem({
      id: 'u1',
      kind: 'user',
      text: '',
      attachments: [
        { kind: 'image', name: 'shot.png', mimeType: 'image/png', bytes: 1024 },
        { kind: 'file', name: 'error.log', mimeType: 'text/plain', bytes: 256 },
      ],
    });
    expect(wire.attachments).toEqual([
      { kind: 'image', name: 'shot.png', mimeType: 'image/png', bytes: 1024 },
      { kind: 'file', name: 'error.log', mimeType: 'text/plain', bytes: 256 },
    ]);
  });
});

describe('laneItems', () => {
  it('returns the newest `limit` items oldest first and flags truncation', () => {
    const transcript = ['a', 'b', 'c', 'd'].map((id) => assistant(id));
    const reply = laneItems(transcript, { ...LIVE, assistant: 'd' }, 2);
    expect(reply.items.map((item) => item.id)).toEqual(['c', 'd']);
    expect(reply.truncated).toBe(true);
    expect(reply.live.assistant).toBe('d');
    expect(laneItems(transcript, LIVE, 10).truncated).toBe(false);
  });

  it('drops the oldest items past the byte budget but always keeps the newest', () => {
    const chunk = 'z'.repeat(ITEM_TEXT_LIMIT);
    const count = Math.ceil(ITEMS_BYTE_BUDGET / ITEM_TEXT_LIMIT) + 5;
    const transcript = Array.from({ length: count }, (_, index) => assistant(`m${index}`, chunk));
    const reply = laneItems(transcript, LIVE, 300);
    expect(reply.truncated).toBe(true);
    expect(reply.items.length).toBeLessThan(count);
    expect(reply.items[reply.items.length - 1]?.id).toBe(`m${count - 1}`);
    expect(JSON.stringify(reply.items).length).toBeLessThanOrEqual(ITEMS_BYTE_BUDGET + 1024);
  });

  it('counts image descriptor JSON toward the snapshot byte budget', () => {
    const count = Math.ceil(ITEMS_BYTE_BUDGET / ITEM_TEXT_LIMIT) + 5;
    const largeRevision = 'r'.repeat(ITEM_TEXT_LIMIT);
    const transcript = Array.from({ length: count }, (_, index) => ({
      ...assistant(`m${index}`),
      images: [image({ itemId: `m${index}`, contentId: largeRevision })],
    }));
    const reply = laneItems(transcript, LIVE, 300);
    expect(reply.truncated).toBe(true);
    expect(reply.items.length).toBeLessThan(count);
    expect(reply.items[reply.items.length - 1]?.imagePreviews?.[0].contentId).toBe(largeRevision);
    expect(JSON.stringify(reply.items).length).toBeLessThanOrEqual(ITEMS_BYTE_BUDGET + 1024);
  });
});

describe('itemsLimit', () => {
  it('clamps to 1–300 and defaults to 120', () => {
    expect(itemsLimit(undefined)).toBe(120);
    expect(itemsLimit('5')).toBe(120);
    expect(itemsLimit(0)).toBe(1);
    expect(itemsLimit(999)).toBe(300);
    expect(itemsLimit(30.7)).toBe(30);
  });
});
