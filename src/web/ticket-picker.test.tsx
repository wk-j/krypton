// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { op } from './api';
import type { LaneRow } from './store';
import { WebTicketPicker } from './ticket-picker';

vi.mock(import('./api'), async (original) => ({
  ...await original(),
  op: vi.fn(),
}));

const LANE: LaneRow = {
  harnessId: 'h-1',
  cwd: '/repo',
  laneId: 'lane-1',
  displayName: 'OMP-1',
  backendId: 'omp',
  status: 'idle',
  sessionId: null,
  modelName: null,
  queueDepth: 0,
  pendingPermissions: 0,
  permissionMode: 'default',
  active: true,
  remote: false,
};

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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

describe('WebTicketPicker (spec 419)', () => {
  it('loads local tickets first, merges GitHub rows preserving selection, and supports tabs/actions', async () => {
    let resolveGithub!: (value: unknown) => void;
    vi.mocked(op).mockImplementation(async (operation, params) => {
      if (operation === 'ticket.list' && params?.source === 'local') {
        return {
          harnessId: 'h-1',
          source: 'local',
          rows: [
            {
              kind: 'local',
              ticketId: '2026-12-11-local-only',
              title: 'Local note',
              labels: [],
              state: 'todo',
              updatedAt: new Date().toISOString(),
            },
            {
              kind: 'local',
              ticketId: '2026-12-10-done-task',
              title: 'Finished task',
              labels: [],
              state: 'done',
              updatedAt: new Date().toISOString(),
            },
          ],
        };
      }
      if (operation === 'ticket.list' && params?.source === 'github') {
        return new Promise((resolve) => {
          resolveGithub = resolve;
        });
      }
      return null;
    });

    const onSelect = vi.fn();
    const onClose = vi.fn();
    await act(async () =>
      root.render(
        <WebTicketPicker
          open
          lane={LANE}
          laneCount={2}
          onClose={onClose}
          onSelect={onSelect}
          onError={vi.fn()}
        />,
      ),
    );

    // Local row is visible immediately while GitHub is still pending.
    expect(host.querySelectorAll('.acp-ticket__row')).toHaveLength(1);
    expect(host.querySelector('.acp-ticket__row--selected')?.textContent).toContain('Local note');

    // GitHub issue sorts ahead of unlinked local tickets, but cursor stays on 'Local note'.
    await act(async () => {
      resolveGithub({
        harnessId: 'h-1',
        source: 'github',
        rows: [
          {
            kind: 'github',
            number: 419,
            title: 'Web ticket UI',
            labels: ['enhancement'],
            state: 'open',
            updatedAt: new Date().toISOString(),
            url: 'https://github.com/wk/krypton/issues/419',
          },
        ],
      });
      await Promise.resolve();
    });

    const rows = host.querySelectorAll<HTMLButtonElement>('.acp-ticket__row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Web ticket UI');
    expect(rows[1].classList.contains('acp-ticket__row--selected')).toBe(true);
    expect(rows[1].textContent).toContain('Local note');

    // Move up to the GitHub issue and trigger Analyze via click.
    await act(async () => rows[0].click());
    const analyze = host.querySelector<HTMLButtonElement>('[data-ticket-action="analyze-github-issue"]')!;
    expect(analyze.disabled).toBe(false);
    await act(async () => analyze.click());
    expect(onSelect).toHaveBeenCalledWith({
      row: expect.objectContaining({ kind: 'github', number: 419 }),
      action: 'analyze-github-issue',
    });

    // Switch to Closed tab via click.
    const closedTab = host.querySelector<HTMLButtonElement>('[data-tab-id="closed"]')!;
    await act(async () => closedTab.click());
    expect(host.querySelectorAll('.acp-ticket__row')).toHaveLength(1);
    expect(host.querySelector('.acp-ticket__row')?.textContent).toContain('Finished task');

    // Escape closes picker.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('disables GitHub work actions when the lane is busy', async () => {
    vi.mocked(op).mockImplementation(async (_op, params) => ({
      harnessId: 'h-1',
      source: params?.source ?? 'local',
      rows: params?.source === 'local'
        ? [{
            kind: 'local',
            ticketId: 'KR-1',
            number: 1,
            title: 'Linked ticket',
            labels: ['wk/krypton#1'],
            state: 'todo',
            url: 'https://github.com/wk/krypton/issues/1',
          }]
        : [],
    }));
    await act(async () =>
      root.render(
        <WebTicketPicker
          open
          lane={{ ...LANE, status: 'busy' }}
          laneCount={1}
          onClose={vi.fn()}
          onSelect={vi.fn()}
          onError={vi.fn()}
        />,
      ),
    );
    expect(host.querySelector<HTMLButtonElement>('[data-ticket-action="set-ticket"]')!.disabled).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('[data-ticket-action="analyze-github-issue"]')!.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[data-ticket-action="fix-github-issue"]')!.disabled).toBe(true);
  });
});
