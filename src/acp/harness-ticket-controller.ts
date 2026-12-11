// Krypton — ACP Harness View: shared working ticket controller (specs 194, 238, 239).
//
// Extracted from acp-harness-view.ts (spec 275). Owns the harness's active
// local ticket, its worker binding, the `#ticket` picker dialog and the ticket
// dock. Reaches the view only through `HarnessTicketHost`.

import { nextCursor, prevCursor } from './components/list-picker';
import { TicketDock } from './components/ticket-dock';
import { TicketPicker } from './components/ticket-picker';
import { statusLabel } from './harness-lane-chrome';
import { errorText } from './harness-permission-scan';
import type {
  ActiveWorkTicket,
  ActiveTicketPointer,
  ActiveTicketSnapshot,
  HarnessLane,
  GithubTicketReference,
  LocalTicketDetail,
  LocalTicketSummary,
  LocalTicketStatus,
  TicketActionReply,
  TicketCommandReply,
  TicketListReply,
  TicketPickerRow,
  TicketSelectReply,
  TicketWorkerBinding,
} from './harness-view-types';
import type { StopReason } from './types';
import { TICKET_COMMAND_ARGS } from './hash-commands';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { openLoopback } from '../loopback-open';
import {
  PointerPersistGate,
  TICKET_DOCK_ACTIONS,
  controlError,
  type TicketDockAction,
  type TicketPickerAction,
  type TicketPickerTab,
  githubIssueRefRequiredMessage,
  ticketActionStates,
  ticketDockActionFromData,
  ticketPickerActionForKey,
  ticketPickerTabCounts,
  filterTicketPickerRows,
  orderTicketPickerRows,
  ticketWorkActionDisabledReason,
  ticketMarkdownPath,
  isSameTicketPicker,
} from './harness-ticket-helpers';
import type { HarnessTicketHost } from './harness-view-host';

function emitTicketChanged(
  host: { publishTicketChanged?(ticketId: string | null): void } | undefined,
  ticketId: string | null,
): void {
  host?.publishTicketChanged?.(ticketId);
}

export class HarnessTicketController {
  /** spec 238: the harness's shared project-local ticket (one per harness). */
  activeTicket: LocalTicketDetail | null = null;
  /** Legacy spec-194 snapshot kept only when migration cannot write yet. */
  legacyActiveTicket: ActiveWorkTicket | null = null;
  ticketWorker: TicketWorkerBinding | null = null;
  readonly activeTicketPersist = new PointerPersistGate();
  /** spec 194: open `#ticket` picker — its own modal dialog (not a composer
   *  popup); the filter is typed live into the dialog (the draft was consumed
   *  by #ticket). */
  ticketPicker: {
    rows: TicketPickerRow[];
    filter: string;
    index: number;
    tab: TicketPickerTab;
  } | null = null;
  private ticketProgressUnlisten: UnlistenFn | null = null;
  private ticketWorkerUnlisten: UnlistenFn | null = null;
  /** Spec 302 §7.5 — the `#ticket` dialog. Its root IS the overlay aside. */
  ticketPickerCmp!: TicketPicker;
  ticketDockEl!: HTMLElement;
  /** Spec 302 §5.7 — the dock's content. Its root IS `ticketDockEl`. */
  ticketDock!: TicketDock;
  /** Spec 342: issue actions whose turn is running, by lane id. Memory only,
   *  so a crash can never leave a button stuck on `running`. */
  private readonly runningActions = new Map<
    string,
    { ticketId: string; verb: TicketDockAction; laneName: string; token: object }
  >();
  /** Spec 342: lane a dock click is starting a verb in, until its turn begins. */
  private dockActionStartingLaneId: string | null = null;

  private readonly ticketDockClickHandler = (event: MouseEvent): void => {
    this.handleTicketDockClick(event);
  };
  /** spec 331: Escape inside the dock hides it, like its `›` button. */
  private readonly ticketDockKeyHandler = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    this.hideTicketDock();
    this.host.element.focus();
  };

  constructor(private readonly host: HarnessTicketHost) {}

  /**
   * Spec 301 §Layout / spec 337: the dock is placed by the view's `LayoutHost`
   * into the dock column (`HarnessDock`), which owns the element's `hidden` and
   * the reserved width. The element keeps its class, its aria label and its two
   * delegated listeners: those are the dock's keyboard contract, not its content.
   */
  mountDock(): void {
    this.ticketDockEl = document.createElement('aside');
    this.ticketDockEl.className = 'acp-harness__ticket-dock';
    // spec 337: `[` / `]` from the Rails tab moves focus here (never onto a hidden node).
    this.ticketDockEl.tabIndex = -1;
    this.ticketDockEl.hidden = true;
    this.ticketDockEl.setAttribute('aria-label', 'Active ticket');
    this.ticketDockEl.addEventListener('click', this.ticketDockClickHandler);
    this.ticketDockEl.addEventListener('keydown', this.ticketDockKeyHandler);
    this.ticketDock = new TicketDock(this.ticketDockEl);
  }

  /** spec 194: `#ticket` picker — its own modal dialog, not a composer popup. */
  mountOverlay(body: HTMLElement): void {
    this.ticketPickerCmp = new TicketPicker();
    body.appendChild(this.ticketPickerCmp.el);
  }

  async subscribe(): Promise<void> {
    this.ticketProgressUnlisten = await listen<{
      harnessId: string;
      ticketId: string;
      ticket: LocalTicketDetail;
    }>('acp-ticket-progress', (event) => {
      if (event.payload.harnessId !== this.host.harnessMemoryId) return;
      if (event.payload.ticketId !== this.activeTicket?.id) return;
      // spec 239: ticket_link stores a minimal snapshot; a changed issue key
      // means an agent-side link, so fetch the real title/state/labels via gh.
      const previousIssueKey = this.activeTicket.github?.issueKey;
      this.activeTicket = event.payload.ticket;
      this.renderTicketDock();
      emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      const github = event.payload.ticket.github;
      if (github && github.issueKey !== previousIssueKey) {
        void this.enrichActiveTicket(event.payload.ticketId, github);
      }
    });

    // spec 239: a worker tool call on an unassigned active ticket claims the
    // binding hook-server-side with the lane display name as a placeholder id.
    // Mirror it locally and reconcile the real lane id so lane-removal cleanup
    // (releaseLane) keeps matching.
    this.ticketWorkerUnlisten = await listen<{
      harnessId: string;
      ticketId: string;
      laneDisplayName: string;
    }>('acp-ticket-worker', (event) => {
      if (event.payload.harnessId !== this.host.harnessMemoryId) return;
      this.handleTicketWorkerClaim(event.payload);
    });
  }

  dispose(): void {
    this.ticketProgressUnlisten?.();
    this.ticketProgressUnlisten = null;
    this.ticketWorkerUnlisten?.();
    this.ticketWorkerUnlisten = null;
    this.ticketDockEl?.removeEventListener('click', this.ticketDockClickHandler);
    this.ticketDockEl?.removeEventListener('keydown', this.ticketDockKeyHandler);
    // The dock's root IS `ticketDockEl`; the view's `LayoutHost` only unmounts
    // it from the slot, so the component is disposed here with the controller.
    this.ticketDock?.dispose();
    this.ticketPickerCmp?.dispose();
  }

  private buildActiveTicketSnapshot(): ActiveTicketSnapshot {
    if (!this.host.harnessMemoryId) throw controlError('unknown_harness', 'harness is not ready');
    const ticket = this.activeTicket;
    if (!ticket) return { harnessId: this.host.harnessMemoryId, ticket: null };
    const running = new Map<TicketDockAction, string>();
    if (this.runningActions) {
      for (const entry of this.runningActions.values()) {
        if (entry.ticketId === ticket.id) running.set(entry.verb, entry.laneName);
      }
    }
    const actions = ticket.github
      ? ticketActionStates({
          ticket,
          binding: this.host.issueBinding?.(ticket.github.issueKey) ?? null,
          running,
          now: Date.now(),
        })
      : null;
    return {
      harnessId: this.host.harnessMemoryId,
      ticket: {
        id: ticket.id,
        title: ticket.title,
        status: ticket.status,
        github: ticket.github ? {
          issueKey: ticket.github.issueKey,
          issueUrl: ticket.github.issueUrl,
          ...(ticket.github.repo !== undefined ? { repo: ticket.github.repo } : {}),
          ...(ticket.github.number !== undefined ? { number: ticket.github.number } : {}),
          state: ticket.github.state,
        } : null,
        worker: this.ticketWorker?.ticketId === ticket.id
          ? { laneDisplayName: this.ticketWorker.laneDisplayName }
          : null,
        contextExcerpt: ticket.contextExcerpt ?? null,
        resourceCount: ticket.resourceCount,
        resources: ticket.resources.slice(0, 6).map((resource) => ({
          name: resource.name,
          sizeBytes: resource.sizeBytes,
        })),
        analysis: ticket.analysis ? {
          markdownCount: ticket.analysis.markdownCount,
          attachmentCount: ticket.analysis.attachmentCount,
        } : null,
        lastProgressSummary: ticket.lastProgressSummary ?? null,
        actions,
      },
    };
  }

  controlActiveTicket(params: Record<string, unknown>): ActiveTicketSnapshot {
    this.host.controlLane(params);
    return this.buildActiveTicketSnapshot();
  }

  /** spec 419: list local ticket bundles or GitHub issues for the web ticket picker. */
  async controlListTickets(params: Record<string, unknown>): Promise<TicketListReply> {
    this.host.controlLane(params);
    const harnessId = this.host.harnessMemoryId;
    if (!harnessId) throw controlError('unknown_harness', 'harness is not ready');
    const rawSource = params.source;
    if (rawSource !== undefined && rawSource !== 'local' && rawSource !== 'github') {
      throw controlError('invalid_request', 'source must be "local" or "github"');
    }
    const source: 'local' | 'github' = rawSource === 'github' ? 'github' : 'local';
    const local = await invoke<LocalTicketSummary[]>('acp_list_ticket_bundles', { harnessId });
    if (source === 'local') {
      const rows = orderTicketPickerRows(local.map((ticket): TicketPickerRow => ({
        kind: 'local',
        ticketId: ticket.id,
        number: ticket.github?.number,
        title: ticket.title,
        labels: ticket.github ? [ticket.github.issueKey] : [],
        state: ticket.status,
        updatedAt: new Date(ticket.updatedAt).toISOString(),
        url: ticket.github?.issueUrl,
      })));
      return { harnessId, source: 'local', rows };
    }
    try {
      const raw = await this.host.runWorkspaceCommand(
        'gh',
        ['issue', 'list', '--json', 'number,title,labels,state,updatedAt,url', '--limit', '50'],
      );
      const parsed = JSON.parse(raw) as {
        number: number;
        title?: string;
        labels?: { name: string }[];
        state?: string;
        updatedAt?: string;
        url?: string;
      }[];
      const linked = new Set(local.map((ticket) => ticket.github?.issueKey).filter(Boolean));
      const rows: TicketPickerRow[] = parsed
        .filter((r) => typeof r.number === 'number' && typeof r.url === 'string')
        .filter((r) => {
          const ref = this.host.parseIssueRef(r.url ?? '');
          return !ref || !linked.has(`${ref.repo}#${ref.number}`);
        })
        .map((r) => ({
          kind: 'github' as const,
          number: r.number,
          title: r.title?.trim() ?? `#${r.number}`,
          labels: (r.labels ?? []).map((l) => l.name),
          state: r.state?.toLowerCase() === 'closed' ? 'closed' : 'open',
          updatedAt: r.updatedAt,
          url: r.url as string,
        }));
      return { harnessId, source: 'github', rows: orderTicketPickerRows(rows) };
    } catch (e) {
      console.warn('[acp-harness] GitHub ticket list unavailable:', e);
      return {
        harnessId,
        source: 'github',
        rows: [{
          kind: 'unavailable',
          title: 'GitHub unavailable',
          labels: [],
          state: 'open',
        }],
      };
    }
  }

  /** spec 419: activate a local/GitHub ticket and optionally run a picker issue action in `lane`. */
  async controlSelectTicket(params: Record<string, unknown>): Promise<TicketSelectReply> {
    const lane = this.host.controlLane(params);
    const harnessId = this.host.harnessMemoryId;
    if (!harnessId) throw controlError('unknown_harness', 'harness is not ready');

    const rawAction = params.action ?? 'set-ticket';
    if (
      rawAction !== 'set-ticket'
      && rawAction !== 'analyze-github-issue'
      && rawAction !== 'post-github-comment'
      && rawAction !== 'fix-github-issue'
    ) {
      throw controlError('invalid_request', `unknown ticket picker action: ${String(rawAction)}`);
    }
    const action: TicketPickerAction = rawAction;

    const ticketId = typeof params.ticketId === 'string' && params.ticketId.trim() ? params.ticketId.trim() : null;
    const issueUrl = typeof params.issueUrl === 'string' && params.issueUrl.trim() ? params.issueUrl.trim() : null;
    if ((ticketId === null) === (issueUrl === null)) {
      throw controlError('invalid_request', 'provide exactly one of ticketId or issueUrl');
    }

    if (action !== 'set-ticket') {
      const reason = ticketWorkActionDisabledReason({
        displayName: lane.displayName,
        status: lane.status,
        hasClient: lane.client !== null,
      });
      if (reason) throw controlError('lane_busy', reason);
    }

    let ticket: LocalTicketDetail | null = null;
    if (ticketId !== null) {
      const loaded = await invoke<LocalTicketDetail | null>('acp_load_ticket_bundle', {
        harnessId,
        ticketId,
      });
      if (!loaded) throw controlError('not_found', `ticket ${ticketId} was not found`);
      if (action !== 'set-ticket' && !loaded.github) {
        throw controlError('invalid_request', githubIssueRefRequiredMessage(action, loaded));
      }
      await this.activateTicket(loaded);
      ticket = loaded;
    } else if (issueUrl !== null) {
      const ref = this.host.parseIssueRef(issueUrl);
      if (!ref) throw controlError('invalid_request', `invalid GitHub issue reference: ${issueUrl}`);
      ticket = await this.setActiveTicket(ref);
      if (!ticket) throw controlError('control_failed', 'could not activate selected ticket');
    }

    if (!ticket) throw controlError('control_failed', 'could not activate selected ticket');
    if (action === 'set-ticket') {
      return { snapshot: this.buildActiveTicketSnapshot(), action, started: false };
    }
    if (!ticket.github) {
      throw controlError('invalid_request', githubIssueRefRequiredMessage(action, ticket));
    }
    await this.runTicketDockActionOnLane(lane, action, ticket.github.issueUrl);
    return { snapshot: this.buildActiveTicketSnapshot(), action, started: true };
  }

  /** spec 419: run one of the six Ticket Dock issue actions in the target `lane`. */
  async controlRunTicketAction(params: Record<string, unknown>): Promise<TicketActionReply> {
    const lane = this.host.controlLane(params);
    const verb = ticketDockActionFromData(typeof params.verb === 'string' ? params.verb : undefined);
    if (!verb) throw controlError('invalid_request', `unknown ticket action: ${String(params.verb ?? '')}`);
    const ticket = this.activeTicket;
    if (!ticket?.github) {
      throw controlError('invalid_request', githubIssueRefRequiredMessage(verb, ticket));
    }
    const reason = ticketWorkActionDisabledReason({
      displayName: lane.displayName,
      status: lane.status,
      hasClient: lane.client !== null,
    });
    if (reason) throw controlError('lane_busy', reason);
    if (this.dockActionStartingLaneId === lane.id) {
      const label = TICKET_DOCK_ACTIONS.find((entry) => entry.verb === verb)?.label ?? verb;
      throw controlError('lane_busy', `${label}: ${lane.displayName} is starting an action`);
    }
    await this.runTicketDockActionOnLane(lane, verb, ticket.github.issueUrl);
    return { started: true, verb, lane: lane.displayName, ticketId: ticket.id };
  }

  /** spec 419: run the web-safe subset of built-in `#ticket` commands against `lane`. */
  async controlTicketCommand(params: Record<string, unknown>): Promise<TicketCommandReply> {
    const lane = this.host.controlLane(params);
    const harnessId = this.host.harnessMemoryId;
    if (!harnessId) throw controlError('unknown_harness', 'harness is not ready');
    if (!Array.isArray(params.args) || !params.args.every((item): item is string => typeof item === 'string')) {
      throw controlError('invalid_request', 'args must be an array of strings');
    }
    const args = params.args.map((part) => part.trim()).filter(Boolean);
    const sub = args[0];
    if (!sub) throw controlError('invalid_request', 'missing #ticket subcommand');
    if (sub === 'add' || sub === 'open' || sub === 'path') {
      throw controlError('unsupported_operation', `#ticket ${sub} is only available in Krypton desktop`);
    }
    if (sub === 'panel') {
      throw controlError('invalid_request', '#ticket panel is handled locally by the client');
    }
    if (sub === 'new') {
      const title = args.slice(1).join(' ').trim();
      if (!title) throw controlError('invalid_request', 'usage: #ticket new <title>');
      const ticket = await invoke<LocalTicketDetail>('acp_create_ticket_bundle', {
        harnessId,
        title,
        github: null,
      });
      await this.activateTicket(ticket);
      return { message: `ticket created → ${ticket.id}`, snapshot: this.buildActiveTicketSnapshot() };
    }
    if (sub === 'clear') {
      if (!this.activeTicket) throw controlError('invalid_request', 'no working ticket set');
      const id = this.activeTicket.id;
      await this.clearActiveTicket();
      return { message: `ticket cleared (${id}); bundle kept on disk`, snapshot: this.buildActiveTicketSnapshot() };
    }
    if (sub === 'refresh') {
      if (!this.activeTicket) throw controlError('invalid_request', 'no working ticket set');
      const id = this.activeTicket.id;
      const reloaded = await this.reloadActiveTicket(true);
      return {
        message: reloaded ? `ticket refreshed → ${id}` : `ticket ${id} was removed; active ticket cleared`,
        snapshot: this.buildActiveTicketSnapshot(),
      };
    }
    if (sub === 'note') {
      const markdown = args.slice(1).join(' ').trim();
      if (!this.activeTicket || !markdown) {
        throw controlError('invalid_request', 'usage: #ticket note <text> (with an active ticket)');
      }
      this.activeTicket = await invoke<LocalTicketDetail>('acp_append_ticket_note', {
        harnessId,
        ticketId: this.activeTicket.id,
        markdown,
      });
      this.host.invalidate('rightRail');
      emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      return { message: 'ticket note added', snapshot: this.buildActiveTicketSnapshot() };
    }
    if (sub === 'status') {
      const status = args[1] as LocalTicketStatus | undefined;
      if (!this.activeTicket) throw controlError('invalid_request', 'no working ticket set');
      if (!status || !['todo', 'in_progress', 'blocked', 'done'].includes(status)) {
        throw controlError('invalid_request', 'usage: #ticket status <todo | in_progress | blocked | done>');
      }
      const updated = await this.updateActiveTicketStatus(status);
      if (!updated) throw controlError('control_failed', 'ticket status update failed');
      return { message: `ticket status → ${status}`, snapshot: this.buildActiveTicketSnapshot() };
    }
    if (sub === 'work') {
      if (!this.activeTicket) throw controlError('invalid_request', 'no working ticket set');
      const reason = ticketWorkActionDisabledReason({
        displayName: lane.displayName,
        status: lane.status,
        hasClient: lane.client !== null,
      });
      if (reason) throw controlError('lane_busy', reason);
      const bound = await this.bindActiveTicket(lane);
      if (!bound) throw controlError('control_failed', 'ticket worker assignment failed');
      this.host.invalidate('rightRail');
      return { message: `ticket assigned → ${lane.displayName}`, snapshot: this.buildActiveTicketSnapshot() };
    }
    if (sub === 'unlink') {
      if (!this.activeTicket) throw controlError('invalid_request', 'no working ticket set');
      this.activeTicket = await invoke<LocalTicketDetail>('acp_update_ticket_github', {
        harnessId,
        ticketId: this.activeTicket.id,
        github: null,
      });
      this.host.invalidate('rightRail');
      emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      return { message: 'GitHub reference removed; local bundle kept', snapshot: this.buildActiveTicketSnapshot() };
    }
    if (sub === 'link') {
      const ref = this.host.parseIssueRef(args.slice(1).join(' '));
      if (!ref || !this.activeTicket) {
        throw controlError('invalid_request', 'usage: #ticket link <issue url | owner/repo#123>');
      }
      this.activeTicket = await invoke<LocalTicketDetail>('acp_update_ticket_github', {
        harnessId,
        ticketId: this.activeTicket.id,
        github: this.host.githubReference(ref, this.activeTicket.github),
      });
      void this.enrichActiveTicket(this.activeTicket.id, this.activeTicket.github!);
      this.host.invalidate('rightRail');
      emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      return { message: `ticket linked → ${ref.repo}#${ref.number}`, snapshot: this.buildActiveTicketSnapshot() };
    }
    const ref = this.host.parseIssueRef(args.join(' '));
    if (!ref) {
      throw controlError(
        'invalid_request',
        'usage: #ticket [new | note | status | work | link | unlink | refresh | clear | <issue url | owner/repo#123>]',
      );
    }
    const ticket = await this.setActiveTicket(ref);
    if (!ticket) throw controlError('control_failed', 'could not activate ticket');
    return { message: `ticket active → ${ticket.id}`, snapshot: this.buildActiveTicketSnapshot() };
  }

  async activateTicket(ticket: LocalTicketDetail): Promise<void> {
    const changed = this.activeTicket?.id !== ticket.id;
    this.activeTicket = ticket;
    await this.persistActiveTicketNow(ticket.id);
    if (changed) {
      this.ticketWorker = null;
      await this.setTicketWorker(null);
    }
    this.host.invalidate('rightRail');
    emitTicketChanged(this.host, this.activeTicket?.id ?? null);
  }

  async bindActiveTicket(lane: HarnessLane): Promise<boolean> {
    if (!this.activeTicket || !this.host.harnessMemoryId) return false;
    const binding: TicketWorkerBinding = {
      ticketId: this.activeTicket.id,
      laneId: lane.id,
      laneDisplayName: lane.displayName,
      assignedAt: Date.now(),
    };
    try {
      await invoke('acp_set_ticket_worker', {
        harnessId: this.host.harnessMemoryId,
        binding,
      });
      this.ticketWorker = binding;
      const updated = await this.updateActiveTicketStatus('in_progress');
      if (!updated) {
        this.ticketWorker = null;
        await this.setTicketWorker(null);
        return false;
      }
      return true;
    } catch (e) {
      this.host.flashChip(`ticket worker failed: ${errorText(e)}`);
      return false;
    }
  }

  async clearActiveTicket(): Promise<void> {
    if (!this.activeTicket) {
      this.host.flashChip('no working ticket set');
      return;
    }
    const id = this.activeTicket.id;
    this.activeTicket = null;
    this.ticketWorker = null;
    await this.setTicketWorker(null);
    const persisted = await this.persistActiveTicketNow(null);
    this.host.flashChip(persisted
      ? `ticket cleared (${id}); bundle kept on disk`
      : `ticket cleared for this session, but the saved pointer could not be updated`);
    this.host.invalidate('rightRail');
    emitTicketChanged(this.host, null);
  }

  /** The lane's session ended (removed, restarted, `#new`): drop its worker
   *  binding and, spec 342, any issue action it was running. */
  async releaseLane(laneId: string): Promise<void> {
    let changed = false;
    if (this.runningActions.delete(laneId)) {
      this.renderTicketDock();
      changed = true;
    }
    if (this.ticketWorker?.laneId === laneId) {
      this.ticketWorker = null;
      await this.setTicketWorker(null);
      changed = true;
    }
    if (changed) emitTicketChanged(this.host, this.activeTicket?.id ?? null);
  }

  /**
   * Spec 342: a verb on the active ticket's issue is about to start a turn in
   * `lane`. Returns the token `cancelAction` needs, or null when there is no
   * active ticket or the lane already runs one.
   */
  beginAction(lane: HarnessLane, verb: TicketDockAction): object | null {
    if (this.dockActionStartingLaneId === lane.id) this.dockActionStartingLaneId = null;
    const ticket = this.activeTicket;
    if (!ticket || this.runningActions.has(lane.id)) return null;
    const token = {};
    this.runningActions.set(lane.id, { ticketId: ticket.id, verb, laneName: lane.displayName, token });
    this.renderTicketDock();
    emitTicketChanged(this.host, this.activeTicket?.id ?? null);
    return token;
  }

  /** Spec 342: the turn never started. Only the entry `token` registered is removed. */
  cancelAction(lane: HarnessLane, token: object): void {
    if (this.runningActions.get(lane.id)?.token !== token) return;
    this.runningActions.delete(lane.id);
    this.renderTicketDock();
    emitTicketChanged(this.host, this.activeTicket?.id ?? null);
  }

  /**
   * Spec 342: called by `finishTurn` before the status change. Only a turn the
   * agent finished (`end_turn`, no lane error) is recorded; the entry goes
   * either way.
   */
  onTurnEnd(lane: HarnessLane, stopReason: StopReason): void {
    const entry = this.runningActions.get(lane.id);
    if (!entry) return;
    this.runningActions.delete(lane.id);
    this.renderTicketDock();
    emitTicketChanged(this.host, this.activeTicket?.id ?? null);
    if (stopReason !== 'end_turn' || lane.error) return;
    void this.recordAction(entry.ticketId, entry.verb, entry.laneName);
  }

  private async recordAction(ticketId: string, verb: TicketDockAction, laneName: string): Promise<void> {
    if (!this.host.harnessMemoryId) return;
    try {
      const detail = await invoke<LocalTicketDetail>('acp_record_ticket_action', {
        harnessId: this.host.harnessMemoryId,
        ticketId,
        verb,
        laneDisplayName: laneName,
      });
      if (this.activeTicket?.id !== ticketId) return;
      this.activeTicket = detail;
      this.renderTicketDock();
      emitTicketChanged(this.host, this.activeTicket?.id ?? null);
    } catch (e) {
      console.warn('[acp-harness] ticket action record failed; the run is not marked done:', e);
    }
  }

  private async runTicketDockActionOnLane(
    lane: HarnessLane,
    action: TicketDockAction,
    issueUrl: string,
  ): Promise<void> {
    this.dockActionStartingLaneId = lane.id;
    try {
      // Spec 343: the lane shows `#<verb>` as a run chip, as the typed verb does.
      await this.host.trackCommandRun(lane, `#${action}`, () =>
        this.host.runGithubIssuePromptVerb(lane, action, [issueUrl]));
    } finally {
      if (this.dockActionStartingLaneId === lane.id) this.dockActionStartingLaneId = null;
    }
  }

  /**
   * Spec 342: a Ticket Panel button. The same path as the `#` verb typed with
   * no reference, so a typed verb and a click share every check and the state.
   */
  async runTicketDockAction(action: TicketDockAction): Promise<void> {
    const ticket = this.activeTicket;
    if (!ticket?.github) {
      this.host.flashChip(githubIssueRefRequiredMessage(action, ticket));
      return;
    }
    const lane = this.host.activeLane();
    const reason = ticketWorkActionDisabledReason(lane
      ? { displayName: lane.displayName, status: lane.status, hasClient: lane.client !== null }
      : null);
    if (!lane || reason) {
      this.host.flashChip(reason ?? 'no active lane');
      return;
    }
    // Analyze/Fix await the worker binding before the lane flips to busy; a
    // second click in that window would otherwise be a silent no-op.
    if (this.dockActionStartingLaneId === lane.id) {
      const label = TICKET_DOCK_ACTIONS.find((entry) => entry.verb === action)?.label ?? action;
      this.host.flashChip(`${label}: ${lane.displayName} is starting an action`);
      return;
    }
    await this.runTicketDockActionOnLane(lane, action, ticket.github.issueUrl);
  }

  /** Refresh optional GitHub metadata without changing local context or status. */
  async enrichActiveTicket(ticketId: string, github: GithubTicketReference): Promise<void> {
    if (!this.host.harnessMemoryId) return;
    try {
      const raw = await this.host.runWorkspaceCommand(
        'gh',
        ['issue', 'view', String(github.number), '-R', github.repo, '--json', 'title,state,labels,updatedAt'],
      );
      const meta = JSON.parse(raw) as {
        title?: string;
        state?: string;
        labels?: { name: string }[];
        updatedAt?: string;
      };
      if (this.activeTicket?.id !== ticketId) return;
      const updated: GithubTicketReference = {
        ...github,
        title: meta.title?.trim() || github.title,
        state: meta.state?.toLowerCase() === 'closed' ? 'closed' : 'open',
        labels: (meta.labels ?? []).map((label) => label.name),
        sourceUpdatedAt: meta.updatedAt,
        fetchedAt: Date.now(),
      };
      const detail = await invoke<LocalTicketDetail>('acp_update_ticket_github', {
        harnessId: this.host.harnessMemoryId,
        ticketId,
        github: updated,
      });
      if (this.activeTicket?.id === ticketId) {
        this.activeTicket = detail;
        this.renderTicketDock();
        if (this.ticketPicker) this.renderTicketOverlayEl();
        emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      }
    } catch (e) {
      console.warn('[acp-harness] ticket GitHub refresh failed; local ticket remains usable:', e);
    }
  }

  handleTicketDockClick(event: MouseEvent): void {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('[data-ticket-dock-action]');
    if (!button || !this.ticketDockEl.contains(button) || button.disabled) return;
    const value = button.dataset.ticketDockAction;
    if (value === 'hide') {
      this.hideTicketDock();
      return;
    }
    const action = ticketDockActionFromData(value);
    if (action) void this.runTicketDockAction(action);
  }

  /** spec 331: the dock has no collapsed state — hiding is spec 320's `ticket` flag. */
  private hideTicketDock(): void {
    this.host.applyPanelsCommand({ kind: 'panel', panel: 'ticket', action: 'hide' });
  }



  /** Modal-dialog key handling while the ticket picker is open: Tab switches
   *  Open/Closed, printable keys build the filter, ↑↓/⌃n⌃p move, Enter selects,
   *  modified numbers run the selected ticket, and Esc dismisses. Unclaimed
   *  combos fall through so app-level shortcuts keep working. */
  handleTicketPickerKey(e: KeyboardEvent): boolean {
    const picker = this.ticketPicker;
    if (!picker) return false;
    const matches = this.ticketPickerMatches();
    if (e.key === 'Escape') {
      e.preventDefault();
      this.ticketPicker = null;
      this.renderTicketOverlayEl();
      return true;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.setTicketPickerTab(picker.tab === 'open' ? 'closed' : 'open');
      return true;
    }
    if (e.key === 'ArrowDown' || (e.ctrlKey && (e.key === 'n' || e.key === 'N'))) {
      e.preventDefault();
      picker.index = nextCursor(picker.index, matches.length);
      this.renderTicketOverlayEl();
      return true;
    }
    if (e.key === 'ArrowUp' || (e.ctrlKey && (e.key === 'p' || e.key === 'P'))) {
      e.preventDefault();
      picker.index = prevCursor(picker.index, matches.length);
      this.renderTicketOverlayEl();
      return true;
    }
    const action = ticketPickerActionForKey(e);
    if (action) {
      e.preventDefault();
      void this.runTicketPickerAction(action);
      return true;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      picker.filter = picker.filter.slice(0, -1);
      picker.index = 0;
      this.renderTicketOverlayEl();
      return true;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      picker.filter += e.key;
      picker.index = 0;
      this.renderTicketOverlayEl();
      return true;
    }
    return false;
  }

  /**
   * spec 239: a worker tool call on the unassigned active ticket claimed the
   * binding hook-server-side, with the lane display name standing in for the
   * lane id. Mirror the binding locally and reconcile the real lane id back to
   * the hook server so lane-removal cleanup (releaseLane) matches.
   */
  handleTicketWorkerClaim(env: { ticketId: string; laneDisplayName: string }): void {
    if (env.ticketId !== this.activeTicket?.id) return;
    const lane = this.host.lanes.find((l) => l.displayName === env.laneDisplayName);
    const binding: TicketWorkerBinding = {
      ticketId: env.ticketId,
      laneId: lane?.id ?? env.laneDisplayName,
      laneDisplayName: env.laneDisplayName,
      assignedAt: Date.now(),
    };
    this.ticketWorker = binding;
    if (lane) void this.setTicketWorker(binding);
    this.host.recordJournal(env.laneDisplayName, 'ticket', `claimed ${env.ticketId}`, {
      ticketId: env.ticketId,
    });
    this.renderTicketDock();
    emitTicketChanged(this.host, this.activeTicket?.id ?? null);
  }

  async openActiveTicketAnalysis(): Promise<void> {
    const ticket = this.activeTicket;
    if (!ticket?.github || !ticket.analysis || !this.host.harnessMemoryId) {
      this.host.flashChip('active ticket has no local analysis bundle');
      return;
    }
    const issue = `${ticket.github.repo}/${ticket.github.number}`;
    const path = `/analysis?harness=${encodeURIComponent(this.host.harnessMemoryId)}` +
      `&issue=${encodeURIComponent(issue)}`;
    try {
      this.host.flashChip(await openLoopback(path));
    } catch (e) {
      this.host.flashChip(`analysis open failed: ${errorText(e)}`);
    }
  }

  async openActiveTicketContext(): Promise<void> {
    const ticket = this.activeTicket;
    if (!ticket) return;
    const path = ticketMarkdownPath(this.host.projectDir, ticket.relativePath);
    if (this.host.openMarkdownViewCb) {
      try {
        await this.host.openMarkdownViewCb(path);
        this.host.flashChip(`opened ${ticket.relativePath}ticket.md`);
        return;
      } catch (e) {
        this.host.flashChip(`could not open ${path}: ${errorText(e)}`);
        return;
      }
    }
    if (this.host.openFileReferenceCb && await this.host.openFileReferenceCb(path)) {
      this.host.flashChip(`opened ${ticket.relativePath}ticket.md`);
      return;
    }
    this.host.flashChip(`could not open ${path}`);
  }

  /** Open local tickets immediately, then enrich the same picker with GitHub. */
  async openTicketPicker(): Promise<void> {
    if (!this.host.harnessMemoryId) {
      this.host.flashChip('ticket unavailable - no harness memory');
      return;
    }
    try {
      const local = await invoke<LocalTicketSummary[]>('acp_list_ticket_bundles', {
        harnessId: this.host.harnessMemoryId,
      });
      const rows = orderTicketPickerRows(local.map((ticket): TicketPickerRow => ({
        kind: 'local',
        ticketId: ticket.id,
        number: ticket.github?.number,
        title: ticket.title,
        labels: ticket.github ? [ticket.github.issueKey] : [],
        state: ticket.status,
        updatedAt: new Date(ticket.updatedAt).toISOString(),
        url: ticket.github?.issueUrl,
      })));
      const started = { rows, filter: '', index: 0, tab: 'open' as const };
      this.ticketPicker = started;
      this.renderTicketOverlayEl();

      try {
        const raw = await this.host.runWorkspaceCommand(
          'gh',
          ['issue', 'list', '--json', 'number,title,labels,state,updatedAt,url', '--limit', '50'],
        );
        const parsed = JSON.parse(raw) as {
          number: number;
          title?: string;
          labels?: { name: string }[];
          state?: string;
          updatedAt?: string;
          url?: string;
        }[];
        const linked = new Set(local.map((ticket) => ticket.github?.issueKey).filter(Boolean));
        const githubRows: TicketPickerRow[] = parsed
          .filter((r) => typeof r.number === 'number' && typeof r.url === 'string')
          .filter((r) => {
            const ref = this.host.parseIssueRef(r.url ?? '');
            return !ref || !linked.has(`${ref.repo}#${ref.number}`);
          })
          .map((r) => ({
            kind: 'github' as const,
            number: r.number,
            title: r.title?.trim() ?? `#${r.number}`,
            labels: (r.labels ?? []).map((l) => l.name),
            state: r.state?.toLowerCase() === 'closed' ? 'closed' : 'open',
            updatedAt: r.updatedAt,
            url: r.url as string,
          }));
        if (isSameTicketPicker(started, this.ticketPicker)) {
          // GitHub rows sort in above local ones, so the cursor follows the row
          // it was on rather than its index — Enter must not land on a row that
          // slid under it while `gh` was loading.
          const selected = this.ticketPickerMatches()[started.index];
          const seen = new Set(started.rows.map((row) => row.url ?? row.ticketId ?? row.title));
          for (const row of githubRows) {
            const key = row.url ?? row.title;
            if (seen.has(key)) continue;
            seen.add(key);
            started.rows.push(row);
          }
          started.rows = orderTicketPickerRows(started.rows);
          started.index = selected ? Math.max(0, this.ticketPickerMatches().indexOf(selected)) : 0;
          this.renderTicketOverlayEl();
        }
      } catch (e) {
        console.warn('[acp-harness] GitHub ticket enrichment unavailable:', e);
        if (isSameTicketPicker(started, this.ticketPicker)) {
          started.rows.push({
            kind: 'unavailable',
            title: 'GitHub unavailable',
            labels: [],
            state: 'open',
          });
          this.renderTicketOverlayEl();
        }
      }
    } catch (e) {
      this.host.flashChip(`ticket list failed: ${errorText(e)}`);
    }
  }

  async persistActiveTicketNow(ticketId: string | null): Promise<boolean> {
    if (!this.host.harnessMemoryId) return false;
    const generation = this.activeTicketPersist.begin();
    const ticket: ActiveTicketPointer | null = ticketId
      ? { schemaVersion: 2, ticketId, activatedAt: Date.now() }
      : null;
    try {
      await invoke('acp_save_active_ticket', {
        harnessId: this.host.harnessMemoryId,
        ticket,
      });
      if (!this.activeTicketPersist.isCurrent(generation)) {
        return this.persistActiveTicketNow(this.activeTicket?.id ?? null);
      }
      return true;
    } catch (e) {
      console.warn('[acp-harness] persistActiveTicket failed:', e);
      return false;
    }
  }

  /** Rehydrate a v2 pointer, or migrate the former GitHub snapshot in place. */
  async refreshActiveTicket(): Promise<void> {
    if (!this.host.harnessMemoryId) return;
    try {
      const stored = await invoke<ActiveTicketPointer | ActiveWorkTicket | null>('acp_load_active_ticket', {
        harnessId: this.host.harnessMemoryId,
      });
      if (stored && 'ticketId' in stored && typeof stored.ticketId === 'string') {
        const detail = await invoke<LocalTicketDetail | null>('acp_load_ticket_bundle', {
          harnessId: this.host.harnessMemoryId,
          ticketId: stored.ticketId,
        });
        if (detail) {
          await this.activateTicket(detail);
        } else {
          await this.persistActiveTicketNow(null);
          this.host.flashChip(`ticket ${stored.ticketId} no longer exists; active pointer cleared`);
        }
        return;
      }
      if (stored && 'issueKey' in stored && typeof stored.issueKey === 'string') {
        this.legacyActiveTicket = stored;
        const ref = this.host.parseIssueRef(stored.issueKey);
        if (ref) {
          const migrated = await this.setActiveTicket(ref);
          if (migrated && await this.persistActiveTicketNow(migrated.id)) {
            this.legacyActiveTicket = null;
          }
        }
      }
    } catch (e) {
      console.warn('[acp-harness] refreshActiveTicket failed; legacy snapshot retained for retry:', e);
    }
  }

  async reloadActiveTicket(refreshGithub = false): Promise<LocalTicketDetail | null> {
    if (!this.activeTicket || !this.host.harnessMemoryId) return null;
    const ticketId = this.activeTicket.id;
    try {
      const detail = await invoke<LocalTicketDetail | null>('acp_load_ticket_bundle', {
        harnessId: this.host.harnessMemoryId,
        ticketId,
      });
      if (!detail) {
        this.activeTicket = null;
        this.ticketWorker = null;
        await this.setTicketWorker(null);
        await this.persistActiveTicketNow(null);
        this.host.invalidate('rightRail');
        emitTicketChanged(this.host, null);
        this.host.flashChip(`ticket ${ticketId} was removed; active ticket cleared`);
        return null;
      }
      this.activeTicket = detail;
      // Ticket chrome only. A full dashboard remount here flashed the harness
      // when the worker lane went idle (setLaneStatus → this reload).
      this.renderTicketDock();
      if (this.ticketPicker) this.renderTicketOverlayEl();
      emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      if (refreshGithub && detail.github) void this.enrichActiveTicket(ticketId, detail.github);
      return detail;
    } catch (e) {
      this.host.flashChip(`ticket refresh failed: ${errorText(e)}`);
      return null;
    }
  }

  /**
   * Spec 337: the Ticket tab is available while a ticket is active and spec
   * 320 has not hidden it; the dock column decides whether it is the SHOWN
   * tab, and only a shown dock paints. Spec 342: the issue actions target the
   * active lane, and each shows whether it is running (in any lane) or ran.
   */
  renderTicketDock(): void {
    const ticket = this.activeTicket;
    this.host.setDockTabAvailable('ticket', ticket !== null && !this.host.isPanelHidden('ticket'));
    if (!ticket || !this.host.dockTabShown('ticket')) return;
    const lane = this.host.activeLane();
    const running = new Map<TicketDockAction, string>();
    for (const entry of this.runningActions.values()) {
      if (entry.ticketId === ticket.id) running.set(entry.verb, entry.laneName);
    }
    this.ticketDock.update({
      ticket,
      workerName: this.ticketWorker?.laneDisplayName ?? null,
      laneName: lane?.displayName ?? null,
      laneStatus: lane?.status ?? null,
      workDisabledReason: ticketWorkActionDisabledReason(lane
        ? { displayName: lane.displayName, status: lane.status, hasClient: lane.client !== null }
        : null),
      actions: ticket.github
        ? ticketActionStates({
            ticket,
            binding: this.host.issueBinding(ticket.github.issueKey),
            running,
            now: Date.now(),
          })
        : null,
    });
  }

  /** spec 194: `#ticket` picker — its own modal dialog (same overlay shell family
   *  as triage/review), keeping the palette keyboard grammar. The live filter
   *  renders as a dialog input line because the draft was consumed when #ticket
   *  opened the picker. */
  renderTicketOverlayEl(): void {
    const picker = this.ticketPicker;
    const lane = this.host.activeLane();
    this.ticketPickerCmp.update({
      open: picker !== null,
      rows: picker ? this.ticketPickerMatches() : [],
      counts: picker ? ticketPickerTabCounts(picker.rows) : { open: 0, closed: 0 },
      tab: picker?.tab ?? 'open',
      filter: picker?.filter ?? '',
      cursor: picker?.index ?? 0,
      laneName: lane?.displayName ?? null,
      laneStatus: lane?.status ?? null,
      laneCount: this.host.lanes.length,
      workDisabledReason: ticketWorkActionDisabledReason(
        lane
          ? { displayName: lane.displayName, status: lane.status, hasClient: lane.client !== null }
          : null,
      ),
      now: Date.now(),
      onSelectTab: (tab: TicketPickerTab): void => this.setTicketPickerTab(tab),
      onChooseRow: (index: number): void => {
        if (!this.ticketPicker) return;
        this.ticketPicker.index = index;
        this.renderTicketOverlayEl();
      },
      onAction: (action: TicketPickerAction): void => {
        void this.runTicketPickerAction(action);
      },
    });
  }

  /** spec 238: local-first `#ticket` command family. */
  async runTicketCommand(args: string[]): Promise<void> {
    const sub = args[0];
    if (!sub) {
      await this.openTicketPicker();
      return;
    }
    if (sub === 'new') {
      const title = args.slice(1).join(' ').trim();
      if (!title || !this.host.harnessMemoryId) {
        this.host.flashChip('usage: #ticket new <title>');
        return;
      }
      try {
        const ticket = await invoke<LocalTicketDetail>('acp_create_ticket_bundle', {
          harnessId: this.host.harnessMemoryId,
          title,
          github: null,
        });
        await this.activateTicket(ticket);
        this.host.flashChip(`ticket created → ${ticket.id}`);
      } catch (e) {
        this.host.flashChip(`ticket create failed: ${errorText(e)}`);
      }
      return;
    }
    if (sub === 'clear') {
      await this.clearActiveTicket();
      return;
    }
    if (sub === 'refresh') {
      if (!this.activeTicket) {
        const legacyRef = this.legacyActiveTicket
          ? this.host.parseIssueRef(this.legacyActiveTicket.issueKey)
          : null;
        if (legacyRef) {
          const migrated = await this.setActiveTicket(legacyRef);
          if (migrated && await this.persistActiveTicketNow(migrated.id)) {
            this.legacyActiveTicket = null;
          }
          return;
        }
        this.host.flashChip('no working ticket set - #ticket to pick one');
        return;
      }
      await this.reloadActiveTicket(true);
      return;
    }
    if (sub === 'note') {
      const markdown = args.slice(1).join(' ').trim();
      if (!this.activeTicket || !this.host.harnessMemoryId || !markdown) {
        this.host.flashChip('usage: #ticket note <text> (with an active ticket)');
        return;
      }
      try {
        this.activeTicket = await invoke<LocalTicketDetail>('acp_append_ticket_note', {
          harnessId: this.host.harnessMemoryId,
          ticketId: this.activeTicket.id,
          markdown,
        });
        this.host.flashChip('ticket note added');
        this.host.invalidate('rightRail');
        emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      } catch (e) {
        this.host.flashChip(`ticket note failed: ${errorText(e)}`);
      }
      return;
    }
    if (sub === 'add') {
      const sourcePath = args.slice(1).join(' ').trim();
      if (!this.activeTicket || !this.host.harnessMemoryId || !sourcePath) {
        this.host.flashChip('usage: #ticket add <path> (with an active ticket)');
        return;
      }
      try {
        this.activeTicket = await invoke<LocalTicketDetail>('acp_add_ticket_resource', {
          harnessId: this.host.harnessMemoryId,
          ticketId: this.activeTicket.id,
          sourcePath,
        });
        this.host.flashChip('ticket resource copied');
        this.host.invalidate('rightRail');
        emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      } catch (e) {
        this.host.flashChip(`ticket resource failed: ${errorText(e)}`);
      }
      return;
    }
    if (sub === 'status') {
      const status = args[1] as LocalTicketStatus | undefined;
      if (!status || !['todo', 'in_progress', 'blocked', 'done'].includes(status)) {
        this.host.flashChip('usage: #ticket status <todo | in_progress | blocked | done>');
        return;
      }
      await this.updateActiveTicketStatus(status);
      return;
    }
    if (sub === 'work') {
      const lane = this.host.activeLane();
      const reason = ticketWorkActionDisabledReason(lane
        ? { displayName: lane.displayName, status: lane.status, hasClient: lane.client !== null }
        : null);
      if (!this.activeTicket || !lane || reason) {
        this.host.flashChip(!this.activeTicket ? 'no working ticket set' : (reason ?? 'no active lane'));
        return;
      }
      if (await this.bindActiveTicket(lane)) {
        this.host.flashChip(`ticket assigned → ${lane.displayName}`);
        this.host.invalidate('rightRail');
      }
      return;
    }
    if (sub === 'panel') {
      if (!this.activeTicket) {
        this.host.flashChip('no working ticket set');
        return;
      }
      this.host.applyPanelsCommand({ kind: 'panel', panel: 'ticket', action: 'toggle' });
      return;
    }
    if (sub === 'open') {
      await this.openActiveTicketContext();
      return;
    }
    if (sub === 'path') {
      if (!this.activeTicket) {
        this.host.flashChip('no working ticket set');
        return;
      }
      try {
        await navigator.clipboard.writeText(this.activeTicket.relativePath);
        this.host.flashChip(`copied ${this.activeTicket.relativePath}`);
      } catch (e) {
        this.host.flashChip(`copy failed: ${errorText(e)}`);
      }
      return;
    }
    if (sub === 'unlink') {
      if (!this.activeTicket || !this.host.harnessMemoryId) {
        this.host.flashChip('no working ticket set');
        return;
      }
      try {
        this.activeTicket = await invoke<LocalTicketDetail>('acp_update_ticket_github', {
          harnessId: this.host.harnessMemoryId,
          ticketId: this.activeTicket.id,
          github: null,
        });
        this.host.flashChip('GitHub reference removed; local bundle kept');
        this.host.invalidate('rightRail');
        emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      } catch (e) {
        this.host.flashChip(`ticket unlink failed: ${errorText(e)}`);
      }
      return;
    }
    if (sub === 'link') {
      const ref = this.host.parseIssueRef(args.slice(1).join(' '));
      if (!ref || !this.activeTicket || !this.host.harnessMemoryId) {
        this.host.flashChip('usage: #ticket link <issue url | owner/repo#123>');
        return;
      }
      try {
        this.activeTicket = await invoke<LocalTicketDetail>('acp_update_ticket_github', {
          harnessId: this.host.harnessMemoryId,
          ticketId: this.activeTicket.id,
          github: this.host.githubReference(ref, this.activeTicket.github),
        });
        void this.enrichActiveTicket(this.activeTicket.id, this.activeTicket.github!);
        this.host.flashChip(`ticket linked → ${ref.repo}#${ref.number}`);
        this.host.invalidate('rightRail');
        emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      } catch (e) {
        this.host.flashChip(`ticket link failed: ${errorText(e)}`);
      }
      return;
    }
    const ref = this.host.parseIssueRef(args.join(' '));
    if (!ref) {
      this.host.flashChip(`usage: #ticket ${TICKET_COMMAND_ARGS}`);
      return;
    }
    await this.setActiveTicket(ref);
  }

  async runTicketPickerAction(action: TicketPickerAction): Promise<void> {
    const picker = this.ticketPicker;
    if (!picker) return;
    const matches = this.ticketPickerMatches();
    const row = matches[Math.max(0, Math.min(picker.index, matches.length - 1))];
    if (!row) {
      this.host.flashChip('select a ticket first');
      return;
    }
    if (row.kind === 'unavailable') {
      this.host.flashChip('GitHub unavailable');
      return;
    }
    let lane: HarnessLane | null = null;
    if (action !== 'set-ticket') {
      lane = this.host.activeLane();
      const disabledReason = ticketWorkActionDisabledReason(lane
        ? { displayName: lane.displayName, status: lane.status, hasClient: lane.client !== null }
        : null);
      if (disabledReason) {
        this.host.flashChip(disabledReason);
        this.renderTicketOverlayEl();
        return;
      }
    }

    // Close before starting work so click/key repeat cannot enqueue the same action twice.
    this.ticketPicker = null;
    this.renderTicketOverlayEl();
    let ticket: LocalTicketDetail | null = null;
    try {
      if (row.kind === 'local' && row.ticketId && this.host.harnessMemoryId) {
        ticket = await invoke<LocalTicketDetail | null>('acp_load_ticket_bundle', {
          harnessId: this.host.harnessMemoryId,
          ticketId: row.ticketId,
        });
        if (ticket) await this.activateTicket(ticket);
      } else if (row.url) {
        const ref = this.host.parseIssueRef(row.url);
        if (ref) ticket = await this.setActiveTicket(ref);
      }
    } catch (e) {
      this.host.flashChip(`ticket failed: ${errorText(e)}`);
      return;
    }
    if (!ticket) {
      this.host.flashChip('could not activate selected ticket');
      return;
    }
    if (action === 'set-ticket') return;
    if (!ticket.github) {
      this.host.flashChip('active ticket has no GitHub reference; use #ticket link <ref>');
      return;
    }
    if (lane) await this.host.runGithubIssuePromptVerb(lane, action, [ticket.github.issueUrl]);
  }

  /** Find or create the local bundle linked to a GitHub issue, then activate it. */
  async setActiveTicket(
    ref: { repo: string; number: number; url: string },
  ): Promise<LocalTicketDetail | null> {
    if (!this.host.harnessMemoryId) {
      this.host.flashChip('ticket unavailable - no harness memory');
      return null;
    }
    const issueKey = `${ref.repo}#${ref.number}`;
    try {
      const rows = await invoke<LocalTicketSummary[]>('acp_list_ticket_bundles', {
        harnessId: this.host.harnessMemoryId,
      });
      const existing = rows.find((row) => row.github?.issueKey === issueKey);
      const ticket = existing
        ? await invoke<LocalTicketDetail | null>('acp_load_ticket_bundle', {
            harnessId: this.host.harnessMemoryId,
            ticketId: existing.id,
          })
        : await invoke<LocalTicketDetail>('acp_create_ticket_bundle', {
            harnessId: this.host.harnessMemoryId,
            title: issueKey,
            github: this.host.githubReference(ref),
          });
      if (!ticket) throw new Error(`local ticket ${existing?.id ?? issueKey} was not found`);
      await this.activateTicket(ticket);
      this.host.flashChip(`ticket active → ${ticket.id}`);
      void this.enrichActiveTicket(ticket.id, this.host.githubReference(ref, ticket.github));
      return ticket;
    } catch (e) {
      this.host.flashChip(`ticket failed: ${errorText(e)}`);
      return null;
    }
  }

  setTicketPickerTab(tab: TicketPickerTab): void {
    const picker = this.ticketPicker;
    if (!picker || picker.tab === tab) return;
    picker.tab = tab;
    picker.index = 0;
    this.renderTicketOverlayEl();
  }

  async setTicketWorker(binding: TicketWorkerBinding | null): Promise<void> {
    if (!this.host.harnessMemoryId) return;
    try {
      await invoke('acp_set_ticket_worker', {
        harnessId: this.host.harnessMemoryId,
        binding,
      });
    } catch (e) {
      console.warn('[acp-harness] set ticket worker failed:', e);
    }
  }

  ticketPickerMatches(): TicketPickerRow[] {
    const picker = this.ticketPicker;
    if (!picker) return [];
    return filterTicketPickerRows(picker.rows, picker.filter, picker.tab);
  }

  async updateActiveTicketStatus(
    status: LocalTicketStatus,
    summary?: string,
  ): Promise<LocalTicketDetail | null> {
    if (!this.activeTicket || !this.host.harnessMemoryId) return null;
    try {
      const detail = await invoke<LocalTicketDetail>('acp_update_ticket_status', {
        harnessId: this.host.harnessMemoryId,
        ticketId: this.activeTicket.id,
        status,
        summary,
      });
      this.activeTicket = detail;
      this.host.invalidate('rightRail');
      emitTicketChanged(this.host, this.activeTicket?.id ?? null);
      return detail;
    } catch (e) {
      this.host.flashChip(`ticket status failed: ${errorText(e)}`);
      return null;
    }
  }
}
