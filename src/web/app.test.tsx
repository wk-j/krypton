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
