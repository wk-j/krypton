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

describe('Harness Web processing indicator', () => {
  it('shows processing before any chunk, but not while idle, waiting, or stopped', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    expect(host.querySelector('.harness-web__processing')?.textContent).toBe('Processing…');
    expect(host.querySelector('.harness-web__processing')?.getAttribute('role')).toBe('status');

    for (const next of ['needs_permission', 'awaiting_peer', 'idle', 'stopped']) {
      await status(next);
      expect(host.querySelector('.harness-web__processing')).toBeNull();
    }
    await status('busy');
    expect(host.querySelector('.harness-web__processing')?.textContent).toBe('Processing…');
  });

  it('does not carry the busy indicator to an idle lane', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    await act(async () => {
      const option = host.querySelectorAll<HTMLElement>('[role="option"]')[1];
      option.click();
    });
    expect(host.querySelector('.harness-web__status-name')?.textContent).toBe('OMP-2');
    expect(host.querySelector('.harness-web__processing')).toBeNull();
  });

  it('stops claiming to process when the event stream disconnects', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    expect(host.querySelector('.harness-web__processing')).not.toBeNull();
    await act(async () => disconnect());
    expect(host.querySelector('.harness-web__processing')).toBeNull();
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
    const input = host.querySelector<HTMLTextAreaElement>('.harness-web__input');
    input?.focus();
    expect(document.activeElement).toBe(input);

    await arrive();
    expect(host.querySelector('.harness-web__permission')).not.toBeNull();
    expect(document.activeElement).not.toBe(input);

    await act(async () => press('a'));
    expect(resolves()).toBe(0); // still inside the arming delay

    now += 500;
    await act(async () => press('a'));
    expect(resolves()).toBe(1);
    expect(vi.mocked(op)).toHaveBeenCalledWith('permission.resolve', { lane: 'OMP-1', requestId: 7, action: 'accept' });
    expect(host.querySelector('.harness-web__permission')).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('leaves a half-written prompt alone', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    const input = host.querySelector<HTMLTextAreaElement>('.harness-web__input');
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

describe('Harness Web sidebar toggle', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
    });
  });

  function roster(): HTMLElement | null {
    return host.querySelector<HTMLElement>('.harness-web__roster');
  }

  it('hides and shows the lane sidebar from the button and `b`, and remembers it', async () => {
    await act(async () => root.render(<HarnessWebApp />));
    expect(roster()?.hidden).toBe(false);

    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('.harness-web__status button'))
      .find((el) => el.textContent?.includes('Hide lanes'));
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => button?.click());
    expect(roster()?.hidden).toBe(true);
    expect(host.querySelector('.harness-web__layout--wide')).not.toBeNull();
    expect(localStorage.getItem('harness-web.sidebar')).toBe('hidden');

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true }));
    });
    expect(roster()?.hidden).toBe(false);
    expect(localStorage.getItem('harness-web.sidebar')).toBe('shown');
  });

  it('starts hidden when the browser remembers it hidden', async () => {
    localStorage.setItem('harness-web.sidebar', 'hidden');
    await act(async () => root.render(<HarnessWebApp />));
    expect(roster()?.hidden).toBe(true);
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
    expect(document.querySelector<HTMLElement>('.lb-switcher')?.hidden ?? true).toBe(true);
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
});
