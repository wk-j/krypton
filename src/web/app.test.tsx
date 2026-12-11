// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { op, streamEvents } from './api';
import type { SseMessage } from './api';
import { HarnessWebApp } from './app';
import type { LaneRow } from './store';

vi.mock(import('./api'), async (original) => ({
  ...await original(),
  op: vi.fn(),
  streamEvents: vi.fn(),
}));
vi.mock('../loopback/kit/lib/krypton-theme', () => ({ applyKryptonThemePayload: vi.fn() }));

let root: Root;
let host: HTMLDivElement;
let onMessage: (message: SseMessage) => void;
let disconnect: () => void;
let lanes: LaneRow[];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  lanes = ['busy', 'idle'].map((status, index) => ({
    harnessId: 'harness', cwd: '/repo', laneId: `lane-${index}`, displayName: `OMP-${index + 1}`,
    backendId: 'omp', status, sessionId: null, modelName: null, queueDepth: 0,
    pendingPermissions: 0, permissionMode: 'default', active: index === 0, remote: false,
  }));
  vi.mocked(op).mockImplementation(async (operation) => {
    switch (operation) {
      case 'lane.list': return lanes;
      case 'lane.items': return { items: [], live: { user: null, assistant: null, thought: null }, truncated: false };
      case 'permission.list': return [];
      default: return null;
    }
  });
  vi.mocked(streamEvents).mockImplementation((listener, signal) => {
    onMessage = listener;
    listener({ event: 'ready', data: '{}' });
    return new Promise<void>((resolve) => {
      disconnect = resolve;
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function status(next: string): Promise<void> {
  lanes = lanes.map((lane, index) => index === 0 ? { ...lane, status: next } : lane);
  await act(async () => onMessage({
    event: 'harness',
    data: JSON.stringify({ harnessId: 'harness', lane: 'OMP-1', kind: 'status', payload: { next } }),
  }));
}

/** The composer's status readout; `--running` is the processing indicator. */
function readout(): HTMLElement | null {
  return host.querySelector<HTMLElement>('.acp-harness__composer .acp-harness__memory-chip');
}

function running(): boolean {
  return readout()?.classList.contains('acp-harness__memory-chip--running') ?? false;
}

describe('Harness Web console shape (spec 414)', () => {
  it('is one .acp-harness root in the Zen shape, with no loopback-kit class', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    const page = host.querySelector('.harness-web');
    expect(page?.className).toBe('acp-harness acp-harness--zen harness-web');
    expect(page?.querySelector(':scope > .acp-harness__body > .acp-harness__dashboard > .acp-harness__rail')).not.toBeNull();
    expect(page?.querySelector('.acp-harness__lane.acp-harness__lane--active.acp-harness__lane--busy > .acp-harness__lane-head')).not.toBeNull();
    expect(page?.querySelector('.acp-harness__lane--active > .acp-harness__lane-body[role="log"]')).not.toBeNull();
    expect(page?.querySelector(':scope > .acp-harness__command-center > .acp-harness__composer')).not.toBeNull();
    expect(host.querySelectorAll('.acp-harness__rail-entry')).toHaveLength(2);
    expect(host.innerHTML).not.toMatch(/class="[^"]*\blb-/);
  });

  it('marks the shown lane on the rail and prints its status the desktop way', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    const entries = Array.from(host.querySelectorAll<HTMLElement>('.acp-harness__rail-entry'));
    expect(entries.map((entry) => entry.className)).toEqual([
      'acp-harness__rail-entry acp-harness__rail-entry--busy acp-harness__rail-entry--active',
      'acp-harness__rail-entry acp-harness__rail-entry--idle',
    ]);
    await status('needs_permission');
    expect(host.querySelector('.acp-harness__lane-head .acp-harness__lane-status')?.textContent).toBe('action required');
  });
});

describe('Harness Web image keyboard activation', () => {
  it('lets a focused thumbnail open its viewer instead of moving focus into the composer', async () => {
    let intersect: IntersectionObserverCallback;
    const targets: Element[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { intersect = callback; }
      observe(element: Element): void { targets.push(element); }
      unobserve(): void {}
      disconnect(): void {}
    });
    const base = vi.mocked(op).getMockImplementation();
    vi.mocked(op).mockImplementation(async (operation, params) => {
      if (operation === 'lane.items') return {
        items: [{
          id: 'u-image', kind: 'user', text: '',
          imagePreviews: [{ imageId: 'i1', contentId: 'r1', state: 'live', mimeType: 'image/png', bytes: 8, source: 'user' }],
        }],
        live: { user: null, assistant: null, thought: null }, truncated: false,
      };
      if (operation === 'lane.image') return {
        imageId: 'i1', contentId: 'r1', mimeType: 'image/png', totalBytes: 8, offset: 0, data: btoa('\x89PNG\r\n\x1a\n'),
      };
      return base?.(operation, params);
    });
    await act(async () => root.render(<HarnessWebApp />));
    await act(async () => {
      intersect!(targets.map((target) => ({ target, isIntersecting: true } as IntersectionObserverEntry)), {} as IntersectionObserver);
    });
    const thumb = host.querySelector<HTMLElement>('.acp-harness__image-thumb')!;
    expect(thumb).not.toBeNull();
    thumb.focus();
    thumb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(document.querySelector<HTMLElement>('.acp-harness__image-viewer-overlay')?.hidden).toBe(false);
    expect(document.activeElement).not.toBe(host.querySelector('textarea'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    thumb.focus();
    thumb.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(document.querySelector<HTMLElement>('.acp-harness__image-viewer-overlay')?.hidden).toBe(false);
  });
});

describe('Harness Web processing indicator', () => {
  it('lights the readout before any chunk, but not while idle, waiting, or stopped', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    expect(running()).toBe(true);
    expect(readout()?.getAttribute('role')).toBe('status');

    for (const next of ['needs_permission', 'awaiting_peer', 'idle', 'stopped']) {
      await status(next);
      expect(running()).toBe(false);
    }
    await status('busy');
    expect(running()).toBe(true);
  });

  it('does not carry the busy indicator to an idle lane', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    await act(async () => {
      host.querySelector<HTMLElement>('.acp-harness__rail-entry[data-lane="OMP-2"]')?.click();
    });
    expect(host.querySelector('.acp-harness__lane-head .acp-harness__lane-name')?.textContent).toBe('OMP-2');
    expect(running()).toBe(false);
  });

  it('stops claiming to process when the event stream disconnects', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    expect(running()).toBe(true);
    await act(async () => disconnect());
    expect(running()).toBe(false);
    expect(host.textContent).toContain('Connection to Krypton lost');
  });
});

describe('Harness Web permission prompt focus', () => {
  let pending: { requestId: number; tool: string; options: unknown[] }[];
  let now: number;

  beforeEach(() => {
    pending = [];
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const base = vi.mocked(op).getMockImplementation();
    vi.mocked(op).mockImplementation(async (operation, params) => {
      if (operation === 'permission.list') return pending;
      if (operation === 'permission.resolve') {
        pending = [];
        return { resolved: true };
      }
      return base?.(operation, params);
    });
  });

  async function arrive(): Promise<void> {
    pending = [{ requestId: 7, tool: 'Bash', options: [] }];
    await act(async () => onMessage({
      event: 'harness',
      data: JSON.stringify({ harnessId: 'harness', lane: 'OMP-1', kind: 'permission_request', payload: {} }),
    }));
  }

  function press(key: string): void {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }

  function resolves(): number {
    return vi.mocked(op).mock.calls.filter(([operation]) => operation === 'permission.resolve').length;
  }

  it('takes focus from an empty composer so `a` answers without Esc, then gives it back', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    const input = host.querySelector<HTMLTextAreaElement>('textarea.acp-harness__input');
    input?.focus();
    expect(document.activeElement).toBe(input);

    await arrive();
    expect(host.querySelector('.acp-harness__composer--permission .acp-harness__composer-meta')?.textContent).toBe('perm');
    expect(document.activeElement).not.toBe(input);

    await act(async () => press('a'));
    expect(resolves()).toBe(0); // still inside the arming delay

    now += 500;
    await act(async () => press('a'));
    expect(resolves()).toBe(1);
    expect(vi.mocked(op)).toHaveBeenCalledWith('permission.resolve', { lane: 'OMP-1', requestId: 7, action: 'accept' });
    expect(host.querySelector('[aria-label="Permission request"]')).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('leaves a half-written prompt alone', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    const input = host.querySelector<HTMLTextAreaElement>('textarea.acp-harness__input');
    input?.focus();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(input, 'draft');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await arrive();
    expect(document.activeElement).toBe(input);
    now += 500;
    await act(async () => press('a'));
    expect(resolves()).toBe(0);
  });
});

describe('Harness Web lane rail toggle', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
    });
  });

  /** The desktop hides the zen rail with the root's `--left-panel-hidden`. */
  function railHidden(): boolean {
    return host.querySelector('.harness-web')?.classList.contains('acp-harness--left-panel-hidden') ?? false;
  }

  it('hides and shows the lane rail from the head key and `b`, and remembers it', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    expect(railHidden()).toBe(false);

    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('.acp-harness__lane-actions button'))
      .find((el) => el.textContent?.includes('hide lanes'));
    expect(button?.className).toBe('acp-harness__review-thread-action');
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => button?.click());
    expect(railHidden()).toBe(true);
    expect(localStorage.getItem('harness-web.sidebar')).toBe('hidden');

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true }));
    });
    expect(railHidden()).toBe(false);
    expect(localStorage.getItem('harness-web.sidebar')).toBe('shown');
  });

  it('starts hidden when the browser remembers it hidden', async () => {
    localStorage.setItem('harness-web.sidebar', 'hidden');
    await act(async () => root.render(<HarnessWebApp />));
    expect(railHidden()).toBe(true);
  });

  it('names the project in the lane head only while the rail is hidden', async () => {
    lanes = lanes.map((lane) => ({ ...lane, cwd: '/Users/me/Source/krypton' }));
    const where = (): HTMLElement | null => host.querySelector<HTMLElement>('.acp-harness__lane-head .harness-web__lane-where');
    await act(async () => root.render(<HarnessWebApp />));
    expect(where()).toBeNull();

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true }));
    });
    expect(railHidden()).toBe(true);
    expect(where()?.textContent).toBe('Source / krypton');
    expect(where()?.title).toBe('/Users/me/Source/krypton');

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true }));
    });
    expect(where()).toBeNull();
  });

  it('moves the selection with j / k', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('.acp-harness__rail-entry--active')?.getAttribute('data-lane')).toBe('OMP-2');
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('.acp-harness__rail-entry--active')?.getAttribute('data-lane')).toBe('OMP-1');
  });
});

describe('Harness Web question prompt (spec 413)', () => {
  let now: number;
  let answered: boolean;
  const question = {
    requestId: 4, questionIndex: 0, optionIndex: 0, selected: [[]], otherDraft: '', otherFocused: false,
    decision: 'pending', wire: 'grok',
    questions: [{ question: 'Install Mailpit?', options: [{ label: 'All 3 steps', description: '' }, { label: 'Not yet', description: '' }] }],
  };

  beforeEach(() => {
    now = 1000;
    answered = false;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const base = vi.mocked(op).getMockImplementation();
    vi.mocked(op).mockImplementation(async (operation, params) => {
      if (operation === 'lane.items') {
        const decided = answered ? { ...question, decision: 'accepted', decisionLabel: 'Not yet' } : question;
        return { items: [{ id: 'q1', kind: 'question', text: 'Install Mailpit?', question: decided }], live: { user: null, assistant: null, thought: null }, truncated: false };
      }
      if (operation === 'question.answer') {
        answered = true;
        return { answered: true, requestId: 4, decision: 'accepted' };
      }
      return base?.(operation, params);
    });
  });

  function press(key: string): void {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }

  it('answers the head question with a digit once armed, then closes', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    expect(host.querySelector('.harness-web__question')?.textContent).toContain('Install Mailpit?');
    expect(host.querySelector('.harness-web__foot')?.textContent).toContain('skip');

    await act(async () => press('2'));
    expect(vi.mocked(op).mock.calls.some(([operation]) => operation === 'question.answer')).toBe(false);

    now += 500;
    await act(async () => press('2'));
    expect(vi.mocked(op)).toHaveBeenCalledWith('question.answer', {
      lane: 'OMP-1', requestId: 4, reply: { kind: 'accept', answers: [['Not yet']] },
    });
    expect(host.querySelector('.harness-web__question')).toBeNull();
  });

  it('turns `x` into skip while a question waits', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    now += 500;
    await act(async () => press('x'));
    expect(vi.mocked(op)).toHaveBeenCalledWith('question.answer', { lane: 'OMP-1', requestId: 4, reply: { kind: 'skip' } });
    expect(document.querySelector<HTMLElement>('.harness-web__picker')?.hidden).toBe(true);
  });

  it('re-reads the tail on the question events', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    const reads = (): number => vi.mocked(op).mock.calls.filter(([operation]) => operation === 'lane.items').length;
    const before = reads();
    await act(async () => onMessage({
      event: 'harness',
      data: JSON.stringify({ harnessId: 'harness', lane: 'OMP-1', kind: 'question_resolved', payload: { requestId: 4 } }),
    }));
    expect(reads()).toBe(before + 1);
  });

  it('stages images and files via file input and sends them with empty text (spec 415)', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const png = new File([pngBytes], 'shot.png', { type: 'image/png' });
    const log = new File(['ERR line\n'], 'error.log', { type: 'text/plain' });

    await act(async () => root.render(<HarnessWebApp />));
    const input = host.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    Object.defineProperty(input!, 'files', { value: [png, log], configurable: true });
    await act(async () => {
      input!.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const staging = host.querySelector<HTMLElement>('.acp-harness__staging');
    expect(staging?.hidden).toBe(false);
    expect(host.querySelectorAll('.acp-harness__staged-image')).toHaveLength(2);

    const textarea = host.querySelector<HTMLTextAreaElement>('textarea.acp-harness__input')!;
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(vi.mocked(op)).toHaveBeenCalledWith('lane.send', expect.objectContaining({
      lane: 'OMP-1',
      text: '',
      images: [expect.objectContaining({ name: 'shot.png', mimeType: 'image/png' })],
      files: [expect.objectContaining({ name: 'error.log', mimeType: 'text/plain' })],
    }));
    expect(host.querySelector<HTMLElement>('.acp-harness__staging')?.hidden).toBe(true);
  });

  it('mounts the Ticket Dock, opens Ticket Picker on `t`, and runs built-in #ticket commands (spec 419)', async () => {
    const activeSnap = {
      harnessId: 'harness',
      ticket: {
        id: 'KR-419',
        title: 'Web ticket UI',
        status: 'in_progress' as const,
        github: {
          issueKey: 'wk/krypton#419',
          issueUrl: 'https://github.com/wk/krypton/issues/419',
          repo: 'wk/krypton',
          number: 419,
          state: 'open',
        },
        worker: { laneDisplayName: 'OMP-2' },
        contextExcerpt: 'Bring desktop ticket UI to web',
        resourceCount: 0,
        resources: [],
        analysis: null,
        lastProgressSummary: null,
        actions: null,
      },
    };
    let currentTicket: typeof activeSnap.ticket | null = activeSnap.ticket;
    lanes[0] = { ...lanes[0], status: 'idle' };
    vi.mocked(op).mockImplementation(async (operation, params) => {
      switch (operation) {
        case 'lane.list': return lanes;
        case 'lane.items': return { items: [], live: { user: null, assistant: null, thought: null }, truncated: false };
        case 'permission.list': return [];
        case 'ticket.active': return { harnessId: 'harness', ticket: currentTicket };
        case 'ticket.list':
          return {
            harnessId: 'harness',
            source: params?.source ?? 'local',
            rows: params?.source === 'local'
              ? [{ kind: 'local', ticketId: 'KR-419', number: 419, title: 'Web ticket UI', labels: ['wk/krypton#419'], state: 'in_progress', url: 'https://github.com/wk/krypton/issues/419' }]
              : [],
          };
        case 'ticket.select':
          currentTicket = activeSnap.ticket;
          return { snapshot: { harnessId: 'harness', ticket: currentTicket }, action: 'set-ticket', started: false };
        case 'ticket.command':
          if (Array.isArray(params?.args) && params.args[0] === 'clear') {
            currentTicket = null;
            return { message: 'ticket cleared (KR-419); bundle kept on disk', snapshot: { harnessId: 'harness', ticket: null } };
          }
          return { message: 'ticket note added', snapshot: { harnessId: 'harness', ticket: currentTicket } };
        case 'ticket.action':
          return { started: true, verb: params?.verb, lane: 'OMP-1', ticketId: 'KR-419' };
        default: return null;
      }
    });

    await act(async () => root.render(<HarnessWebApp />));

    // Active ticket mounts the desktop dock and sets --dock-active on root.
    const page = host.querySelector('.harness-web')!;
    expect(page.classList.contains('acp-harness--dock-active')).toBe(true);
    expect(host.querySelector('.acp-ticket-dock__head h2')?.textContent).toBe('Web ticket UI');

    // `T` hides the dock; `T` shows it again.
    await act(async () => press('T'));
    expect(page.classList.contains('acp-harness--dock-active')).toBe(false);
    await act(async () => press('T'));
    expect(page.classList.contains('acp-harness--dock-active')).toBe(true);

    // `t` opens the Ticket Picker modal and Enter selects the ticket.
    await act(async () => press('t'));
    const overlay = host.querySelector<HTMLElement>('.acp-harness__ticket-overlay')!;
    expect(overlay.hidden).toBe(false);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(vi.mocked(op)).toHaveBeenCalledWith('ticket.select', {
      lane: 'OMP-1',
      ticketId: 'KR-419',
      action: 'set-ticket',
    });
    expect(overlay.hidden).toBe(true);

    // Built-in `#ticket clear` in composer runs `ticket.command`, not `lane.send`.
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea.acp-harness__input')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(textarea, '#ticket clear');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(vi.mocked(op)).toHaveBeenCalledWith('ticket.command', { lane: 'OMP-1', args: ['clear'] });
    expect(vi.mocked(op)).not.toHaveBeenCalledWith('lane.send', expect.anything());
    expect(page.classList.contains('acp-harness--dock-active')).toBe(false);
  });
});
