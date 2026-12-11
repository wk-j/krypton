// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { HarnessTicketController } from './harness-ticket-controller';
import { HarnessDock } from './harness-dock';
import type { HarnessDockTab, PanelsCommand } from './harness-panel-visibility';
import type { TicketDockAction } from './harness-ticket-helpers';
import type { HarnessTicketHost } from './harness-view-host';
import type { HarnessLane, LocalTicketDetail, LocalTicketSummary } from './harness-view-types';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));

type ApplyPanels = Exclude<PanelsCommand, { kind: 'usage' }>;

const TICKET: LocalTicketDetail = {
  schemaVersion: 1,
  id: 'KR-331',
  title: 'Ticket panel',
  status: 'todo',
  createdAt: 0,
  updatedAt: 0,
  contextRevision: 1,
  relativePath: 'tickets/KR-331',
  resourceCount: 0,
  contextMarkdown: '',
  resources: [],
};

const LINKED: LocalTicketDetail = {
  ...TICKET,
  github: {
    issueKey: 'wk/krypton#342',
    issueUrl: 'https://github.com/wk/krypton/issues/342',
    repo: 'wk/krypton',
    number: 342,
    title: 'Ticket actions',
    state: 'open',
    fetchedAt: 0,
  },
};

function laneDouble(over: Partial<HarnessLane> = {}): HarnessLane {
  return { id: 'lane-1', displayName: 'codex-1', status: 'idle', client: {}, error: null, ...over } as HarnessLane;
}

interface VerbCall {
  lane: string;
  verb: string;
  args: string[];
}

interface CommandRun {
  lane: string;
  text: string;
  settled: boolean;
}

function ticketDouble(
  activeTicket: LocalTicketDetail | null,
  ticketHidden = false,
  options: { lane?: HarnessLane; runVerb?: () => Promise<void> } = {},
): {
  ctl: HarnessTicketController;
  dock: HarnessDock;
  root: HTMLElement;
  commands: ApplyPanels[];
  flashes: string[];
  verbs: VerbCall[];
  runs: CommandRun[];
  lane: HarnessLane;
} {
  const commands: ApplyPanels[] = [];
  const flashes: string[] = [];
  const verbs: VerbCall[] = [];
  const runs: CommandRun[] = [];
  const lane = options.lane ?? laneDouble();
  const root = document.createElement('div');
  let ctl: HarnessTicketController | null = null;
  const dock = new HarnessDock(root, () => '/repo', (tab) => {
    if (tab === 'ticket') ctl?.renderTicketDock();
  });
  const host = {
    element: root,
    harnessMemoryId: 'harness-1',
    isPanelHidden: (panel: string): boolean => panel === 'ticket' && ticketHidden,
    applyPanelsCommand: (command: ApplyPanels): void => { commands.push(command); },
    setDockTabAvailable: (tab: HarnessDockTab, available: boolean): void => dock.setAvailable(tab, available),
    dockTabShown: (tab: HarnessDockTab): boolean => dock.isShown(tab),
    flashChip: (text: string): void => { flashes.push(text); },
    activeLane: (): HarnessLane => lane,
    issueBinding: (): null => null,
    runGithubIssuePromptVerb: (target: HarnessLane, verb: string, args: string[]): Promise<void> => {
      verbs.push({ lane: target.displayName, verb, args });
      return options.runVerb?.() ?? Promise.resolve();
    },
    trackCommandRun: async (target: HarnessLane, text: string, work: () => Promise<void>): Promise<void> => {
      const run = { lane: target.displayName, text, settled: false };
      runs.push(run);
      try {
        await work();
      } finally {
        run.settled = true;
      }
    },
  } as unknown as HarnessTicketHost;
  ctl = new HarnessTicketController(host);
  ctl.mountDock();
  dock.setPane('ticket', ctl.ticketDockEl);
  ctl.activeTicket = activeTicket;
  ctl.renderTicketDock();
  return { ctl, dock, root, commands, flashes, verbs, runs, lane };
}

const actionButton = (ctl: HarnessTicketController, verb: TicketDockAction): HTMLButtonElement => {
  const button = ctl.ticketDockEl.querySelector<HTMLButtonElement>(`[data-ticket-dock-action="${verb}"]`);
  if (!button) throw new Error(`no ${verb} button`);
  return button;
};

describe('Ticket tab of the dock column (spec 337)', () => {
  it('is available only while a ticket is active and its flag is clear', () => {
    const shown = ticketDouble(TICKET);
    expect(shown.dock.isShown('ticket')).toBe(true);
    expect(shown.ctl.ticketDockEl.hidden).toBe(false);
    expect(shown.root.classList.contains('acp-harness--dock-active')).toBe(true);
    expect(shown.ctl.ticketDockEl.textContent).toContain('Ticket panel');

    const hidden = ticketDouble(TICKET, true);
    expect(hidden.dock.isShown('ticket')).toBe(false);
    expect(hidden.ctl.ticketDockEl.hidden).toBe(true);
    expect(hidden.root.classList.contains('acp-harness--dock-active')).toBe(false);

    const none = ticketDouble(null);
    expect(none.dock.isAvailable('ticket')).toBe(false);
  });

  it('does not paint while the Rails tab is the shown one', () => {
    const { ctl, dock } = ticketDouble(null);
    dock.setAvailable('rails', true);
    dock.select('rails');
    ctl.activeTicket = TICKET;
    ctl.renderTicketDock();

    expect(dock.isShown('rails')).toBe(true);
    expect(ctl.ticketDockEl.hidden).toBe(true);
    expect(ctl.ticketDockEl.textContent).not.toContain('Ticket panel');

    dock.select('ticket');
    expect(ctl.ticketDockEl.hidden).toBe(false);
    expect(ctl.ticketDockEl.textContent).toContain('Ticket panel');
  });
});

describe('Ticket Panel hide (spec 331)', () => {
  it('hides through the ticket panel flag from the dock button, Escape and #ticket panel', async () => {
    const { ctl, commands } = ticketDouble(TICKET);

    ctl.ticketDockEl.querySelector<HTMLButtonElement>('[data-ticket-dock-action="hide"]')?.click();
    ctl.ticketDockEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await ctl.runTicketCommand(['panel']);

    expect(commands).toEqual([
      { kind: 'panel', panel: 'ticket', action: 'hide' },
      { kind: 'panel', panel: 'ticket', action: 'hide' },
      { kind: 'panel', panel: 'ticket', action: 'toggle' },
    ]);
  });

  it('leaves the flag alone when #ticket panel runs without an active ticket', async () => {
    const { ctl, commands, flashes } = ticketDouble(null);

    await ctl.runTicketCommand(['panel']);

    expect(commands).toEqual([]);
    expect(flashes).toEqual(['no working ticket set']);
  });
});

describe('Ticket Panel issue actions (spec 342)', () => {
  it('runs the clicked verb in the active lane with the ticket issue URL', () => {
    const { ctl, verbs } = ticketDouble(LINKED);

    actionButton(ctl, 'post-github-comment').click();

    expect(verbs).toEqual([
      { lane: 'codex-1', verb: 'post-github-comment', args: ['https://github.com/wk/krypton/issues/342'] },
    ]);
  });

  it('shows the clicked verb as a command run on the lane until its work settles (spec 343)', async () => {
    let finish: () => void = () => undefined;
    const { ctl, runs } = ticketDouble(LINKED, false, {
      runVerb: () => new Promise<void>((resolve) => { finish = resolve; }),
    });

    actionButton(ctl, 'analyze-github-issue').click();
    expect(runs).toEqual([{ lane: 'codex-1', text: '#analyze-github-issue', settled: false }]);

    finish();
    await vi.waitFor(() => expect(runs[0].settled).toBe(true));
  });

  it('lets one dock action start per lane until its turn begins', () => {
    const { ctl, verbs, flashes, lane } = ticketDouble(LINKED, false, { runVerb: () => new Promise(() => {}) });

    actionButton(ctl, 'analyze-github-issue').click();
    actionButton(ctl, 'fix-github-issue').click();

    expect(verbs.map((call) => call.verb)).toEqual(['analyze-github-issue']);
    expect(flashes).toEqual(['Fix here: codex-1 is starting an action']);

    // The turn begins: the guard lifts and the button shows it running.
    ctl.beginAction(lane, 'analyze-github-issue');
    expect(actionButton(ctl, 'analyze-github-issue').textContent).toBe('Analyzerunning · codex-1');
  });

  it('records a finished turn and turns the button done without disabling it', async () => {
    const recorded: LocalTicketDetail = {
      ...LINKED,
      actions: { 'post-github-comment': { at: Date.now(), laneDisplayName: 'codex-1' } },
    };
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValueOnce(recorded);
    const { ctl, lane } = ticketDouble(LINKED);

    ctl.beginAction(lane, 'post-github-comment');
    expect(actionButton(ctl, 'post-github-comment').classList.contains('acp-dock-action--running')).toBe(true);
    ctl.onTurnEnd(lane, 'end_turn');
    await vi.waitFor(() => {
      expect(actionButton(ctl, 'post-github-comment').classList.contains('acp-dock-action--done')).toBe(true);
    });

    expect(invoke).toHaveBeenCalledWith('acp_record_ticket_action', {
      harnessId: 'harness-1',
      ticketId: 'KR-331',
      verb: 'post-github-comment',
      laneDisplayName: 'codex-1',
    });
    expect(actionButton(ctl, 'post-github-comment').disabled).toBe(false);
  });

  it('records nothing for a turn that did not finish, and clears running', () => {
    vi.mocked(invoke).mockReset();
    const { ctl, lane } = ticketDouble(LINKED);

    ctl.beginAction(lane, 'fix-github-issue');
    ctl.onTurnEnd(lane, 'cancelled');
    ctl.beginAction(lane, 'fix-github-issue');
    lane.error = 'prompt failed';
    ctl.onTurnEnd(lane, 'end_turn');

    expect(invoke).not.toHaveBeenCalled();
    expect(actionButton(ctl, 'fix-github-issue').className).toBe('acp-dock-action');
  });

  it('cancels only the entry its own token registered', () => {
    const { ctl, lane } = ticketDouble(LINKED);

    const first = ctl.beginAction(lane, 'analyze-github-issue');
    const second = ctl.beginAction(lane, 'fix-github-issue');
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    ctl.cancelAction(lane, {});
    expect(actionButton(ctl, 'analyze-github-issue').textContent).toBe('Analyzerunning · codex-1');
    if (first) ctl.cancelAction(lane, first);
    expect(actionButton(ctl, 'analyze-github-issue').textContent).toBe('Analyze');
  });
});

describe('#ticket picker order', () => {
  const summary = (id: string, title: string, issue?: number): LocalTicketSummary => ({
    ...TICKET,
    id,
    title,
    github: issue === undefined ? undefined : {
      ...LINKED.github!,
      issueKey: `wk/krypton#${issue}`,
      issueUrl: `https://github.com/wk/krypton/issues/${issue}`,
      number: issue,
    },
  });
  const issue = (number: number): object => ({
    number,
    title: `Issue ${number}`,
    labels: [],
    state: 'OPEN',
    url: `https://github.com/wk/krypton/issues/${number}`,
  });

  it('sorts GitHub issues in above local tickets without moving the cursor off its row', async () => {
    let answerGh: (raw: string) => void = () => undefined;
    const host = {
      element: document.createElement('div'),
      harnessMemoryId: 'harness-1',
      lanes: [],
      activeLane: (): null => null,
      flashChip: (): void => {},
      runWorkspaceCommand: (): Promise<string> => new Promise((resolve) => { answerGh = resolve; }),
      parseIssueRef: (url: string): { repo: string; number: number } | null => {
        const match = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/.exec(url);
        return match ? { repo: match[1], number: Number(match[2]) } : null;
      },
    } as unknown as HarnessTicketHost;
    const ctl = new HarnessTicketController(host);
    ctl.mountOverlay(document.createElement('div'));
    vi.mocked(invoke).mockReset();
    // Rust lists the most recently updated bundle first: the unlinked one.
    vi.mocked(invoke).mockResolvedValueOnce([summary('scratch', 'Scratch'), summary('local-34', 'Linked 34', 34)]);
    const titles = (): string[] => ctl.ticketPickerMatches().map((row) => row.title);

    const opening = ctl.openTicketPicker();
    await vi.waitFor(() => expect(ctl.ticketPicker).not.toBeNull());
    expect(titles()).toEqual(['Linked 34', 'Scratch']);

    // The user moves onto Scratch before `gh issue list` answers.
    ctl.ticketPicker!.index = 1;
    answerGh(JSON.stringify([issue(12), issue(34), issue(35)]));
    await opening;

    expect(titles()).toEqual(['Issue 35', 'Linked 34', 'Issue 12', 'Scratch']);
    expect(ctl.ticketPicker!.index).toBe(3);
    const selected = ctl.ticketPickerCmp.el.querySelector('.acp-ticket__row--selected .acp-ticket__title');
    expect(selected?.textContent).toBe('Scratch');
  });
});

describe('spec 419 control API ticket operations', () => {
  function controlDouble(active: LocalTicketDetail | null = LINKED) {
    const idleLane = laneDouble({ id: 'lane-2', displayName: 'claude-2', status: 'idle' });
    const busyLane = laneDouble({ id: 'lane-1', displayName: 'codex-1', status: 'busy' });
    const published: Array<string | null> = [];
    const verbs: VerbCall[] = [];
    const host = {
      element: document.createElement('div'),
      harnessMemoryId: 'harness-1',
      lanes: [busyLane, idleLane],
      isPanelHidden: () => false,
      applyPanelsCommand: () => undefined,
      setDockTabAvailable: () => undefined,
      dockTabShown: () => true,
      flashChip: () => undefined,
      invalidate: () => undefined,
      activeLane: () => busyLane,
      controlLane: (params: Record<string, unknown>) => {
        const target = [busyLane, idleLane].find((l) => l.displayName === params.lane);
        if (!target) throw Object.assign(new Error('unknown lane'), { code: 'unknown_lane', retryable: false });
        return target;
      },
      parseIssueRef: (input: string) => {
        const m = /^(?:https:\/\/github\.com\/)?([^/\s]+\/[^/\s#]+)(?:\/issues\/|#)(\d+)$/.exec(input.trim());
        return m ? { repo: m[1], number: Number(m[2]), url: `https://github.com/${m[1]}/issues/${m[2]}` } : null;
      },
      githubReference: (ref: { repo: string; number: number; url: string }) => ({
        issueKey: `${ref.repo}#${ref.number}`,
        issueUrl: ref.url,
        repo: ref.repo,
        number: ref.number,
        title: `${ref.repo}#${ref.number}`,
        state: 'open' as const,
        fetchedAt: 0,
      }),
      runWorkspaceCommand: vi.fn(async () => '[]'),
      recordJournal: () => undefined,
      issueBinding: () => null,
      runGithubIssuePromptVerb: async (target: HarnessLane, verb: string, args: string[]) => {
        verbs.push({ lane: target.displayName, verb, args });
      },
      trackCommandRun: async (_target: HarnessLane, _text: string, work: () => Promise<void>) => {
        await work();
      },
      publishTicketChanged: (ticketId: string | null) => {
        published.push(ticketId);
      },
    } as unknown as HarnessTicketHost;
    const ctl = new HarnessTicketController(host);
    ctl.mountDock();
    ctl.activeTicket = active;
    return { ctl, host, idleLane, busyLane, published, verbs };
  }

  it('includes github repo, number, and pre-computed action states in ticket.active', () => {
    const { ctl, idleLane } = controlDouble(LINKED);
    ctl.beginAction(idleLane, 'analyze-github-issue');
    const snap = ctl.controlActiveTicket({ lane: 'claude-2' });
    expect(snap.ticket?.github).toMatchObject({
      issueKey: 'wk/krypton#342',
      repo: 'wk/krypton',
      number: 342,
      state: 'open',
    });
    expect(snap.ticket?.actions?.['analyze-github-issue']).toMatchObject({
      kind: 'running',
      badge: 'running · claude-2',
    });
    expect(JSON.stringify(snap)).not.toMatch(/relativePath|contextMarkdown|fetchedAt/);
  });

  it('runs ticket.action against params.lane rather than desktop activeLane()', async () => {
    const { ctl, verbs } = controlDouble(LINKED);
    // Desktop activeLane is busy codex-1, but web targets idle claude-2.
    const reply = await ctl.controlRunTicketAction({ lane: 'claude-2', verb: 'analyze-github-issue' });
    expect(reply).toEqual({
      started: true,
      verb: 'analyze-github-issue',
      lane: 'claude-2',
      ticketId: 'KR-331',
    });
    expect(verbs).toEqual([
      { lane: 'claude-2', verb: 'analyze-github-issue', args: ['https://github.com/wk/krypton/issues/342'] },
    ]);
    await expect(ctl.controlRunTicketAction({ lane: 'codex-1', verb: 'analyze-github-issue' }))
      .rejects.toMatchObject({ code: 'lane_busy' });
  });

  it('lists local and GitHub tickets via ticket.list', async () => {
    const { ctl, host } = controlDouble(LINKED);
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue([TICKET]);
    const localReply = await ctl.controlListTickets({ lane: 'claude-2', source: 'local' });
    expect(localReply.source).toBe('local');
    expect(localReply.rows).toHaveLength(1);

    vi.mocked(host.runWorkspaceCommand).mockResolvedValueOnce(JSON.stringify([
      { number: 99, title: 'GH Issue 99', labels: [{ name: 'bug' }], state: 'OPEN', url: 'https://github.com/wk/krypton/issues/99' },
    ]));
    const ghReply = await ctl.controlListTickets({ lane: 'claude-2', source: 'github' });
    expect(ghReply.source).toBe('github');
    expect(ghReply.rows[0]).toMatchObject({ kind: 'github', number: 99, title: 'GH Issue 99' });
  });

  it('runs web-safe #ticket commands and rejects desktop-only add/open/path', async () => {
    const { ctl, published } = controlDouble(null);
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'acp_create_ticket_bundle') return TICKET;
      if (cmd === 'acp_append_ticket_note') return { ...TICKET, contextExcerpt: 'New note' };
      if (cmd === 'acp_update_ticket_status') return { ...TICKET, status: 'blocked' };
      return null;
    });

    const created = await ctl.controlTicketCommand({ lane: 'claude-2', args: ['new', 'Ticket', 'panel'] });
    expect(created.message).toBe('ticket created → KR-331');
    expect(created.snapshot.ticket?.id).toBe('KR-331');
    expect(published).toContain('KR-331');

    const noted = await ctl.controlTicketCommand({ lane: 'claude-2', args: ['note', 'New', 'note'] });
    expect(noted.message).toBe('ticket note added');
    expect(noted.snapshot.ticket?.contextExcerpt).toBe('New note');

    const cleared = await ctl.controlTicketCommand({ lane: 'claude-2', args: ['clear'] });
    expect(cleared.snapshot.ticket).toBeNull();
    expect(published[published.length - 1]).toBeNull();

    for (const blocked of [['add', '/etc/passwd'], ['open'], ['path']]) {
      await expect(ctl.controlTicketCommand({ lane: 'claude-2', args: blocked }))
        .rejects.toMatchObject({ code: 'unsupported_operation' });
    }
  });
});
