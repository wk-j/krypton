// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WebTicketDock } from './ticket-dock';
import type { WebActiveTicket } from './ticket-dock';

const SAMPLE_TICKET: WebActiveTicket = {
  id: '2026-12-11-auth-timeout',
  title: 'Auth timeout on reconnect',
  status: 'in_progress',
  github: {
    issueKey: 'wk/krypton#419',
    issueUrl: 'https://github.com/wk/krypton/issues/419',
    repo: 'wk/krypton',
    number: 419,
    state: 'open',
  },
  worker: { laneDisplayName: 'OMP-1' },
  contextExcerpt: 'Reproduces after 30s idle',
  resourceCount: 2,
  resources: [
    { name: 'trace.log', sizeBytes: 2048 },
    { name: 'notes.md', sizeBytes: 512 },
  ],
  analysis: { markdownCount: 1, attachmentCount: 2 },
  lastProgressSummary: 'Narrowed to retry timer',
  actions: {
    'analyze-github-issue': { kind: 'done', badge: '✓ 14:20', detail: 'Analyze ran 2026-12-11 14:20 in OMP-1' },
    'fix-github-issue': { kind: 'running', badge: 'running · OMP-1', detail: 'Fix here running in OMP-1' },
    'handle-github-issue': { kind: 'idle' },
    'post-github-comment': { kind: 'idle' },
    'tag-github-issue': { kind: 'idle' },
    'attach-issue-artifact': { kind: 'idle' },
  },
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('WebTicketDock (spec 419)', () => {
  it('mounts the desktop TicketDock with ticket details and action states', async () => {
    const onHide = vi.fn();
    const onAction = vi.fn();
    await act(async () =>
      root.render(
        <WebTicketDock
          ticket={SAMPLE_TICKET}
          shown
          laneName="OMP-1"
          laneStatus="idle"
          laneRemote={false}
          keysOff={false}
          acting={false}
          onHide={onHide}
          onAction={onAction}
        />,
      ),
    );

    const dock = host.querySelector('.acp-harness__dock') as HTMLElement;
    expect(dock.hidden).toBe(false);
    expect(host.querySelector('.acp-ticket-dock__head h2')?.textContent).toBe('Auth timeout on reconnect');
    expect(host.querySelector('.acp-ticket-dock__pill')?.textContent).toBe('in_progress');
    expect(host.querySelector('.acp-ticket-dock__status-row code')?.textContent).toBe('2026-12-11-auth-timeout');
    expect(host.querySelector('.acp-ticket-dock__issue-link')?.textContent).toBe('#419');

    const analyze = host.querySelector<HTMLButtonElement>('[data-ticket-dock-action="analyze-github-issue"]')!;
    const fix = host.querySelector<HTMLButtonElement>('[data-ticket-dock-action="fix-github-issue"]')!;
    expect(analyze.classList.contains('acp-dock-action--done')).toBe(true);
    expect(analyze.textContent).toContain('✓ 14:20');
    expect(fix.classList.contains('acp-dock-action--running')).toBe(true);
    expect(fix.textContent).toContain('running · OMP-1');

    analyze.click();
    expect(onAction).toHaveBeenCalledWith('analyze-github-issue');

    const hideBtn = host.querySelector<HTMLButtonElement>('[data-ticket-dock-action="hide"]')!;
    hideBtn.click();
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('intercepts external GitHub links and opens them safely in a new tab', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    await act(async () =>
      root.render(
        <WebTicketDock
          ticket={SAMPLE_TICKET}
          shown
          laneName="OMP-1"
          laneStatus="idle"
          laneRemote={false}
          keysOff={false}
          acting={false}
          onHide={vi.fn()}
          onAction={vi.fn()}
        />,
      ),
    );
    const link = host.querySelector<HTMLAnchorElement>('a.acp-ticket-dock__issue-link')!;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(openSpy).toHaveBeenCalledWith('https://github.com/wk/krypton/issues/419', '_blank', 'noopener,noreferrer');
  });

  it('blocks non-http(s) issue links', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    await act(async () =>
      root.render(
        <WebTicketDock
          ticket={{
            ...SAMPLE_TICKET,
            github: { ...SAMPLE_TICKET.github!, issueUrl: 'javascript:alert(1)' },
          }}
          shown
          laneName="OMP-1"
          laneStatus="idle"
          laneRemote={false}
          keysOff={false}
          acting={false}
          onHide={vi.fn()}
          onAction={vi.fn()}
        />,
      ),
    );
    const link = host.querySelector<HTMLAnchorElement>('a.acp-ticket-dock__issue-link')!;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('hides on Escape inside the dock and disables actions when lane is busy', async () => {
    const onHide = vi.fn();
    const onAction = vi.fn();
    await act(async () =>
      root.render(
        <WebTicketDock
          ticket={SAMPLE_TICKET}
          shown
          laneName="OMP-1"
          laneStatus="busy"
          laneRemote={false}
          keysOff={false}
          acting={false}
          onHide={onHide}
          onAction={onAction}
        />,
      ),
    );
    const analyze = host.querySelector<HTMLButtonElement>('[data-ticket-dock-action="analyze-github-issue"]')!;
    expect(analyze.disabled).toBe(true);
    analyze.click();
    expect(onAction).not.toHaveBeenCalled();

    const aside = host.querySelector<HTMLElement>('.acp-harness__ticket-dock')!;
    aside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onHide).toHaveBeenCalledTimes(1);
  });
});
