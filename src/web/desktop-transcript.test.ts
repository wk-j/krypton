// @vitest-environment happy-dom
// Spec 412 — the desktop rows in Harness Web: snapshot, chunk append, tail
// merge and seal, without repainting rows the snapshot did not change.

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LaneItemsReply, WireItem } from '../acp/control-transcript-items';
import type { HarnessTranscriptItem } from '../acp/harness-view-types';
import { chunkTarget, DesktopTranscript, mergeItem } from './desktop-transcript';
import { op } from './api';

vi.mock('./api', async (original) => ({ ...await original<Record<string, unknown>>(), op: vi.fn() }));

const NO_LIVE = { user: null, assistant: null, thought: null };

function reply(items: WireItem[], live: Partial<LaneItemsReply['live']> = {}): LaneItemsReply {
  return { items, live: { ...NO_LIVE, ...live }, truncated: false };
}

let host: HTMLElement;
let view: DesktopTranscript;

function mount(): void {
  host = document.createElement('div');
  document.body.append(host);
  view = new DesktopTranscript(host, { lane: 'OMP-1', projectDir: '/repo' });
}

afterEach(() => {
  view?.dispose();
  host?.remove();
  vi.unstubAllGlobals();
  vi.mocked(op).mockReset();
});

describe('chunkTarget', () => {
  it('maps chunk kinds to the live row they extend', () => {
    expect(chunkTarget('message_chunk', { text: 'a' })).toEqual({ kind: 'assistant', text: 'a' });
    expect(chunkTarget('user_message_chunk', { text: 'b' })).toEqual({ kind: 'user', text: 'b' });
    expect(chunkTarget('thought_chunk', { text: 'c' })).toEqual({ kind: 'thought', text: 'c' });
  });

  it('ignores subagent chunks, empty text and other kinds', () => {
    expect(chunkTarget('message_chunk', { text: 'a', parentToolId: 't1' })).toBeNull();
    expect(chunkTarget('message_chunk', { text: '' })).toBeNull();
    expect(chunkTarget('tool_call', { text: 'x' })).toBeNull();
    expect(chunkTarget('message_chunk', null)).toBeNull();
  });
});

describe('mergeItem', () => {
  it('keeps unchanged fields by reference and local render caches', () => {
    const tool = { glyph: '', status: 'completed', kind: 'read', subject: 'a.ts', command: '', result: 'ok', sections: [], diffs: [] };
    const local: HarnessTranscriptItem = { id: 't', kind: 'tool', text: 'x', tool, markdownHtml: '<p>x</p>' };
    mergeItem(local, { id: 't', kind: 'tool', text: 'x', tool: JSON.parse(JSON.stringify(tool)) }, false);
    expect(local.tool).toBe(tool);
    expect(local.markdownHtml).toBe('<p>x</p>');
  });

  it('keeps a live row that is ahead of the snapshot, and drops fields the snapshot lost', () => {
    const local: HarnessTranscriptItem = { id: 'a', kind: 'assistant', text: 'hello world', status: 'x' };
    mergeItem(local, { id: 'a', kind: 'assistant', text: 'hello' }, true);
    expect(local.text).toBe('hello world');
    expect(local.status).toBeUndefined();
    mergeItem(local, { id: 'a', kind: 'assistant', text: 'goodbye' }, true);
    expect(local.text).toBe('goodbye');
  });
});

describe('DesktopTranscript', () => {
  it('renders a snapshot with the desktop rows in a display: contents box', () => {
    mount();
    view.replace(reply([
      { id: 'u1', kind: 'user', text: 'hi there' },
      { id: 'a1', kind: 'assistant', text: '**bold** reply' },
    ]));
    // Spec 414: the page is the `.acp-harness` root and the host sits in its lane
    // body, so the rows' own container adds no box of its own.
    expect(host.querySelector('.acp-harness')).toBeNull();
    expect(host.querySelectorAll('.harness-web__rows > *')).toHaveLength(2);
    expect(host.querySelector('strong')?.textContent).toBe('bold');
    expect(view.size).toBe(2);
  });

  it('appends chunks to the live row and seals it when the tail says it is done', () => {
    mount();
    view.replace(reply([{ id: 'a1', kind: 'assistant', text: 'Hel' }], { assistant: 'a1' }));
    const node = host.querySelector('.harness-web__rows > *');
    expect(node?.classList.contains('acp-harness__msg--streaming')).toBe(true);
    expect(view.appendChunk('assistant', 'lo')).toBe(true);
    expect(view.appendChunk('user', 'x')).toBe(false);
    // streaming-markdown holds the last character back until it knows it is not markup.
    expect(host.textContent).toContain('Hell');

    view.mergeTail(reply([{ id: 'a1', kind: 'assistant', text: 'Hello' }]));
    const sealed = host.querySelector('.harness-web__rows > *');
    expect(sealed).toBe(node);
    expect(sealed?.classList.contains('acp-harness__msg--streaming')).toBe(false);
    expect(host.textContent).toContain('Hello');
  });

  it('leaves rows before the tail untouched and adds new ones', () => {
    mount();
    view.replace(reply([
      { id: 'u1', kind: 'user', text: 'one' },
      { id: 'a1', kind: 'assistant', text: 'two' },
    ]));
    const first = host.querySelector('.harness-web__rows > *');
    const firstHtml = first?.innerHTML;
    view.mergeTail(reply([
      { id: 'a1', kind: 'assistant', text: 'two' },
      { id: 'u2', kind: 'user', text: 'three' },
    ]));
    const rows = host.querySelectorAll('.harness-web__rows > *');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe(first);
    expect(rows[0].innerHTML).toBe(firstHtml);
  });

  it('renders raw HTML in agent text inertly', () => {
    mount();
    view.replace(reply([{ id: 'a1', kind: 'assistant', text: 'x <img src="y.png" onerror="alert(1)"> <style>body{display:none}</style>' }]));
    expect(host.innerHTML).not.toMatch(/onerror|<style/i);
  });

  it('opens agent links in a new tab and never navigates the page', () => {
    mount();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    view.replace(reply([{ id: 'a1', kind: 'assistant', text: '[site](https://example.com) and [bad](javascript:alert(1))' }]));
    const [good, bad] = Array.from(host.querySelectorAll('a'));
    const first = new MouseEvent('click', { bubbles: true, cancelable: true });
    good.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
    const second = new MouseEvent('click', { bubbles: true, cancelable: true });
    bad.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it('draws follow-ups that arrive after the reply sealed, and reports clicks', () => {
    host = document.createElement('div');
    document.body.append(host);
    const picks: unknown[] = [];
    view = new DesktopTranscript(host, { lane: 'OMP-1', projectDir: '/repo', onFollowUp: (pick) => picks.push(pick) });
    view.replace(reply([{ id: 'a1', kind: 'assistant', text: 'done' }]));
    const node = host.querySelector('.harness-web__rows > *');
    expect(host.querySelector('.acp-harness__followups')).toBeNull();

    const followUps = [
      { followUpKind: 'prompt' as const, label: 'add test', target: 'Add a GreenMail test', hintLabel: null },
      { followUpKind: 'run' as const, label: 'build', target: 'npm run build', hintLabel: null },
    ];
    view.mergeTail(reply([{ id: 'a1', kind: 'assistant', text: 'done', followUps }]));
    expect(host.querySelector('.harness-web__rows > *')).toBe(node);
    expect(host.querySelector('.acp-harness__followups')?.textContent).toContain('Add a GreenMail test');
    expect(view.latestFollowUps()).toHaveLength(2);

    host.querySelector<HTMLElement>('[data-follow-up-index="0"]:not([data-follow-up-paste])')?.click();
    host.querySelector<HTMLElement>('[data-follow-up-paste]')?.click();
    expect(picks).toEqual([
      { action: followUps[0], paste: false },
      { action: followUps[0], paste: true },
    ]);
  });

  it('zooms an svg card in the viewer, closes it with Escape, and flips the card to Source', () => {
    mount();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>';
    view.replace(reply([{ id: 'a1', kind: 'assistant', text: '```svg\n' + svg + '\n```' }]));
    const zoom = host.querySelector<HTMLElement>('[data-svg-zoom]');
    expect(zoom).not.toBeNull();
    const overlay = document.querySelector<HTMLElement>('.acp-harness__image-viewer-overlay');
    expect(overlay?.hidden).toBe(true);

    zoom?.click();
    expect(overlay?.hidden).toBe(false);
    expect(overlay?.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(overlay?.hidden).toBe(true);

    host.querySelector<HTMLElement>('[data-svg-toggle]')?.click();
    expect(host.querySelector('.acp-harness__svg-card')?.textContent).toContain('<rect');
  });

  it.each(['', 'inspect this'])('loads an image prompt (%s), keeps sealed text static, and opens by keyboard', async (text) => {
    let callback: IntersectionObserverCallback;
    const targets: Element[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(next: IntersectionObserverCallback) { callback = next; }
      observe(target: Element): void { targets.push(target); }
      unobserve(): void {}
      disconnect(): void {}
    });
    vi.mocked(op).mockResolvedValue({
      imageId: 'i1', contentId: 'r1', mimeType: 'image/png', totalBytes: 8, offset: 0, data: btoa('\x89PNG\r\n\x1a\n'),
    });
    mount();
    const wire: WireItem = {
      id: 'u1', kind: 'user', text,
      attachments: [
        { kind: 'image', name: 'screenshot.png', mimeType: 'image/png', bytes: 8 },
        { kind: 'file', name: 'error.log', mimeType: 'text/plain', bytes: 12 },
      ],
      imagePreviews: [{ imageId: 'i1', contentId: 'r1', state: 'live', mimeType: 'image/png', bytes: 8, source: 'user' }],
    };
    view.replace(reply([wire]));
    const body = host.querySelector('.acp-harness__msg-body')!;
    const textNode = body.firstChild;
    const mutations = new MutationObserver(() => undefined);
    mutations.observe(body, { subtree: true, childList: true, characterData: true, attributes: true });
    callback!(targets.map((target) => ({ target, isIntersecting: true } as IntersectionObserverEntry)), {} as IntersectionObserver);
    await vi.waitFor(() => expect(host.querySelector('.acp-harness__image-thumb img')?.getAttribute('src')).toMatch(/^blob:/));
    expect(body.firstChild).toBe(textNode);
    expect(mutations.takeRecords()).toEqual([]);
    mutations.disconnect();
    expect(host.querySelector('.acp-harness__user-attachments')?.textContent).toContain('error.log');
    expect(host.querySelector('.acp-harness__user-attachments')?.textContent).not.toContain('screenshot.png');
    const thumb = host.querySelector<HTMLElement>('[data-image-id="i1"]')!;
    thumb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const overlay = document.querySelector<HTMLElement>('.acp-harness__image-viewer-overlay')!;
    expect(overlay.hidden).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(overlay.hidden).toBe(true);
    thumb.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(overlay.hidden).toBe(false);
    view.mergeTail(reply([{ id: 'u1', kind: 'user', text }]));
    expect(overlay.hidden).toBe(true);
  });

  it('offers the newest question row while it can still be answered', () => {
    mount();
    const question = {
      requestId: 3, questions: [{ question: 'Go?', options: [] }], questionIndex: 0, optionIndex: 0,
      selected: [[]], otherDraft: '', otherFocused: false, decision: 'pending' as const, wire: 'grok' as const,
    };
    view.replace(reply([{ id: 'q1', kind: 'question', text: 'Go?', question }]));
    expect(view.pendingQuestion()?.requestId).toBe(3);
    view.replace(reply([
      { id: 'q1', kind: 'question', text: 'Go?', question },
      { id: 'q2', kind: 'question', text: 'Go?', question: { ...question, requestId: 4, decision: 'skipped' as const } },
    ]));
    expect(view.pendingQuestion()).toBeNull();
    view.replace(reply([{ id: 'q1', kind: 'question', text: 'Go?', question: { ...question, decision: 'failed' as const } }]));
    expect(view.pendingQuestion()?.requestId).toBe(3);
  });
});

