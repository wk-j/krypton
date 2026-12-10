import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, flush, press, render } from '../test-utils';
import type { Rendered } from '../test-utils';
import { FeedbackOverlay } from '.';

interface Call {
  url: string;
  init?: RequestInit;
}

describe('FeedbackOverlay', () => {
  let scope: HTMLElement;
  let overlay: Rendered | null;
  let calls: Call[];
  let hashes: string[];
  let stateStatus: number;
  let postStatus: number;
  const reload = vi.fn();

  beforeEach(() => {
    calls = [];
    hashes = ['h1'];
    stateStatus = 200;
    postStatus = 200;
    reload.mockClear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        if (url.startsWith('/doc-state')) {
          if (stateStatus !== 200) return new Response('', { status: stateStatus });
          const hash = hashes.length > 1 ? hashes.shift() : hashes[0];
          return new Response(JSON.stringify({ hash }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: postStatus === 200 ? 'accepted' : 'no-live-lane' }), {
          status: postStatus,
        });
      }),
    );
    scope = document.createElement('article');
    scope.innerHTML = '<h1>Guide</h1><p id="target">Run the installer first.</p>';
    document.body.append(scope);
    overlay = null;
  });

  afterEach(() => {
    overlay?.unmount();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    sessionStorage.clear();
  });

  const make = (pollMs = 60_000): Rendered =>
    render(<FeedbackOverlay harness="hm-1" path="docs/guide.md" pollMs={pollMs} reload={reload} />);
  const pill = (): string => document.querySelector('.lb-feedback__pill')?.textContent ?? '';
  const posts = (prefix: string): Call[] => calls.filter((call) => call.url.startsWith(prefix) && call.init?.method === 'POST');
  const stateLoads = (): number => calls.filter((call) => call.url.startsWith('/doc-state')).length;

  it('shows only the artifact pill: no comment picker, pins or composer (spec 418)', () => {
    overlay = make();
    expect(document.querySelectorAll('.lb-feedback__pill')).toHaveLength(1);
    expect(pill()).toContain('artifact');
    expect(document.querySelector('.lb-feedback__box, .lb-feedback__hi, textarea')).toBeNull();

    for (const key of ['c', 's', 'j', 'k']) press(key);
    const target = document.getElementById('target') as HTMLElement;
    const followed = vi.fn();
    target.addEventListener('click', followed);
    act(() => target.click());
    // A click on the page is the page's again: nothing intercepts it.
    expect(followed).toHaveBeenCalledOnce();
    expect(document.querySelector('.lb-feedback__box, .lb-feedback__hi, textarea')).toBeNull();
    expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('a requests an artifact with the doc title', async () => {
    overlay = make();
    press('a');
    await flush();
    expect(pill()).toContain('queued');
    const [post] = posts('/doc-artifact');
    expect(post.url).toBe('/doc-artifact?harness=hm-1&path=docs%2Fguide.md');
    const headers = new Headers(post.init?.headers);
    expect(headers.get('Content-Type')).toBe('application/json');
    const payload = JSON.parse(String(post.init?.body));
    expect(payload.batchId).toMatch(/^da-/);
    expect(payload.title).toBe('Docs artifact · guide.md');
  });

  it('keeps the batch id for a retry when no lane is live', async () => {
    postStatus = 409;
    overlay = make();
    press('a');
    await flush();
    expect(pill()).toContain('no active lane');
    const firstBatch = JSON.parse(String(posts('/doc-artifact')[0].init?.body)).batchId;
    press('a');
    await flush();
    expect(JSON.parse(String(posts('/doc-artifact')[1].init?.body)).batchId).toBe(firstBatch);
  });

  it('reloads as soon as /doc-state moves', async () => {
    // Fake only the poll's timers: the stubbed Response body still resolves.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      hashes = ['h1', 'h2'];
      // vi.waitFor advances fake time on every check, so a short cadence ticks.
      overlay = make(10);
      await act(async () => {
        await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops polling once /doc-state answers 404', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      stateStatus = 404;
      overlay = make(10);
      await act(async () => {
        await vi.waitFor(() => expect(stateLoads()).toBe(1));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(stateLoads()).toBe(1);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
