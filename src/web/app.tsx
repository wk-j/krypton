// Spec 410 — Harness Web: lanes across every open Harness, the selected lane's
// live transcript, and a prompt box. Krypton's AcpHarnessView stays the only
// owner of lane state (ADR-0007); this page re-reads it through the proxy and
// follows the control event stream between reads. Spec 411 adds permission
// answers and lane controls; spec 412 draws the transcript with the desktop
// harness row components (`lane.items`, `app.theme`); spec 413 answers ask-user
// questions and form elicitations (`question.answer`). Spec 414 dresses the
// page in the desktop harness's own parts (`console.tsx`): one `.acp-harness`
// root in the Zen shape — lane rail, the lane's head strip and screen, the
// command-centre plate — with no loopback-kit styling.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, JSX } from 'react';

import { useKeymap, useLatest } from '../loopback/kit/hooks';
import type { KeyBinding } from '../loopback/kit/lib/keymap';

import { streamChangesRoster, streamNeedsSnapshot } from '../acp/lane-stream';
import type { LaneItemsReply } from '../acp/control-transcript-items';
import type { WorkingDiffStat } from '../window-footer-diff-stat';
import { applyKryptonThemePayload } from '../loopback/kit/lib/krypton-theme';
import type { GalleryThemePayload } from '../loopback/kit/lib/krypton-theme';
import { op, OperationError, parseStreamEvent, SessionEndedError, streamEvents } from './api';
import type { SseMessage } from './api';
import { attachmentsToSendParams, clipboardFiles, stageBrowserFiles } from './attachments';
import type { WebStagedAttachment } from './attachments';
import { Composer } from './composer';
import { asLaneStatus, KeyHintRun, laneStatusLabel, LaneHead, RailEntry, Readout, useSpinnerTicker } from './console';
import type { WebKeyHint } from './console';
import { useLaneControls } from './lane-controls';
import type { PickerKind, PickItem } from './lane-controls';
import { useNotice } from './notice';
import { PermissionDecision } from './permission';
import { QUESTION_DIGITS, QuestionDecision, QuestionPrompt, useQuestionCard } from './question';
import type { QuestionReply } from './question';
import type { QuestionPayload } from '../acp/ask-user-question';
import type { TicketDockAction } from '../acp/harness-ticket-helpers';
import type {
  ActiveTicketSnapshot,
  TicketActionReply,
  TicketCommandReply,
  TicketSelectReply,
} from '../acp/harness-view-types';
import { chunkTarget } from './desktop-transcript';
import type { FollowUpPick } from './desktop-transcript';
import { agentLinkOpenAction } from '../acp/harness-markdown';
import { canSend, coalesce, harnessIds, isBusy, pickLane } from './store';
import type { LaneRow, PendingPermission } from './store';
import { parseWebTicketCommand } from './ticket-commands';
import { WebTicketDock } from './ticket-dock';
import type { WebActiveTicket } from './ticket-dock';
import { WebTicketPicker } from './ticket-picker';
import type { TicketSelection } from './ticket-picker';
import { Transcript, TranscriptController } from './transcript';

type Link = 'connecting' | 'live' | 'reconnecting' | 'ended';

const RETRY_FIRST_MS = 1000;
/** Same cadence as Krypton's own status-bar readout (spec 220 `DIFF_STAT_POLL_MS`). */
const DIFF_STAT_POLL_MS = 4000;
const RETRY_MAX_MS = 5000;
/** Items read on open / gap / lane switch, and at each boundary (spec 412). */
const FULL_ITEMS = 120;
const TAIL_ITEMS = 30;

const LINK_LABEL: Record<Link, string> = {
  connecting: 'connecting',
  live: 'live',
  reconnecting: 'reconnecting',
  ended: 'session ended',
};

/** The link readout's lamp: lit green while live, amber while it (re)connects, fault once ended. */
const LINK_TONE = { connecting: 'warn', live: 'ok', reconnecting: 'warn', ended: 'fault' } as const;

/** Remembered per browser (this origin), like the session token. */
const SIDEBAR_KEY = 'harness-web.sidebar';
const TICKET_DOCK_KEY = 'harness-web.ticket-dock';

function sidebarStored(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== 'hidden';
  } catch {
    return true;
  }
}

function ticketDockStored(): boolean {
  try {
    return localStorage.getItem(TICKET_DOCK_KEY) !== 'hidden';
  } catch {
    return true;
  }
}

const HINTS: readonly WebKeyHint[] = [
  { keys: ['j', 'k'], label: 'lane', keySeparator: ' / ' },
  { keys: ['b'], label: 'lane rail' },
  { keys: ['t'], label: 'ticket' },
  { keys: ['i'], label: 'write' },
  { keys: ['u'], label: 'attach' },
  { keys: ['Enter'], label: 'send' },
  { keys: ['Esc'], label: 'leave box' },
  { keys: ['Ctrl+C'], label: 'cancel turn' },
  { keys: ['m', 'p'], label: 'model / mode', keySeparator: ' / ' },
  { keys: ['x'], label: 'lane actions' },
  { keys: ['f'], label: 'follow-ups' },
];

const PERMISSION_HINTS: readonly WebKeyHint[] = [
  { keys: ['a'], label: 'accept' },
  { keys: ['r'], label: 'reject' },
  ...HINTS,
];

/** Spec 413: the card's keys while a question waits; `x` skips instead of lane actions. */
function questionHints(wire: QuestionPayload['wire']): readonly WebKeyHint[] {
  return [
    { keys: ['1–9'], label: 'pick' },
    { keys: ['↑', '↓'], label: 'move', keySeparator: ' / ' },
    { keys: ['Space'], label: 'toggle' },
    { keys: ['Enter'], label: 'choose' },
    { keys: ['z'], label: 'other' },
    { keys: ['x'], label: wire === 'elicitation' ? 'decline' : 'skip' },
    ...HINTS.filter((hint) => hint.keys[0] !== 'x'),
  ];
}

/** A resolve that lost a race with Krypton (answered there first) is not an error. */
const QUIET_RESOLVE_CODES = new Set(['permission_not_found', 'question_not_found', 'conflict']);
/** `a` / `r` stay inert this long after a prompt appears, so a key already on
 *  its way (the user was typing) cannot answer a request they have not read. */
const PERMISSION_ARM_MS = 400;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

export function HarnessWebApp(): JSX.Element {
  const [lanes, setLanes] = useState<readonly LaneRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const transcript = useMemo(() => new TranscriptController(), []);
  const [link, setLink] = useState<Link>('connecting');
  const [draft, setDraft] = useState('');
  const [stagedByLane, setStagedByLane] = useState<ReadonlyMap<string, readonly WebStagedAttachment[]>>(new Map());
  const [dragOver, setDragOver] = useState(false);
  const [sending, setSending] = useState(false);
  const [sidebar, setSidebar] = useState(sidebarStored);
  const [ticketDockShown, setTicketDockShown] = useState(ticketDockStored);
  const [activeTicket, setActiveTicket] = useState<WebActiveTicket | null>(null);
  const [ticketPickerOpen, setTicketPickerOpen] = useState(false);
  const [ticketActing, setTicketActing] = useState(false);
  const [permissions, setPermissions] = useState<readonly PendingPermission[]>([]);
  const [answering, setAnswering] = useState(false);
  const [diffStats, setDiffStats] = useState<ReadonlyMap<string, WorkingDiffStat | null>>(new Map());
  const { notice, show: notify } = useNotice();
  const composer = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const stagedByLaneRef = useRef(stagedByLane);
  stagedByLaneRef.current = stagedByLane;

  // Read by async work (coalesced refreshes, the stream handler) that must see
  // the newest value, not the one captured when it started.
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;
  const statusRef = useRef(new Map<string, string>());
  const harnessRef = useRef<readonly string[]>([]);

  const report = useCallback(
    (error: unknown): void => {
      if (error instanceof SessionEndedError) {
        setLink('ended');
        return;
      }
      const text = error instanceof OperationError ? `${error.code}: ${error.message}` : String(error);
      notify(text, 'error', 6000);
    },
    [notify],
  );
  const reportRef = useLatest(report);

  const refreshRoster = useMemo(
    () =>
      coalesce(async () => {
        const rows = await op<LaneRow[]>('lane.list');
        statusRef.current = new Map(rows.map((row) => [row.displayName, row.status]));
        harnessRef.current = harnessIds(rows);
        setLanes(rows);
        setLoaded(true);
        const liveNames = new Set(rows.map((row) => row.displayName));
        setStagedByLane((current) => {
          let changed = false;
          for (const key of current.keys()) {
            if (!liveNames.has(key)) {
              changed = true;
              break;
            }
          }
          if (!changed) return current;
          const pruned = new Map<string, readonly WebStagedAttachment[]>();
          for (const [key, value] of current) {
            if (liveNames.has(key)) pruned.set(key, value);
          }
          return pruned;
        });
        const next = pickLane(rows, selectedRef.current);
        selectedRef.current = next;
        setSelected(next);
      }),
    [],
  );

  // Spec 412: a full read rebuilds every row; a tail read at a boundary only
  // touches the newest rows (sealed rows stay static).
  const refreshTranscript = useMemo(
    () =>
      coalesce(async () => {
        const lane = selectedRef.current;
        if (lane === null) return;
        const reply = await op<LaneItemsReply>('lane.items', { lane, limit: FULL_ITEMS });
        if (selectedRef.current === lane) transcript.replace(reply);
      }),
    [transcript],
  );
  const refreshTail = useMemo(
    () =>
      coalesce(async () => {
        const lane = selectedRef.current;
        if (lane === null) return;
        const reply = await op<LaneItemsReply>('lane.items', { lane, limit: TAIL_ITEMS });
        if (selectedRef.current === lane) transcript.mergeTail(reply);
      }),
    [transcript],
  );

  // The desktop rows paint in the user's own theme; re-read when the tab returns.
  const refreshTheme = useMemo(
    () =>
      coalesce(async () => {
        applyKryptonThemePayload(await op<GalleryThemePayload>('app.theme'));
      }),
    [],
  );

  // One `harness.diff_stat` per open Harness; a Harness without a repo reads null.
  const refreshDiffStats = useMemo(
    () =>
      coalesce(async () => {
        const ids = harnessRef.current;
        const stats = await Promise.all(
          ids.map((harnessId) =>
            op<WorkingDiffStat | null>('harness.diff_stat', { harnessId }).catch((error: unknown) => {
              if (error instanceof SessionEndedError) throw error;
              return null;
            }),
          ),
        );
        setDiffStats(new Map(ids.map((id, index) => [id, stats[index]])));
      }),
    [],
  );

  const refreshPermissions = useMemo(
    () =>
      coalesce(async () => {
        const lane = selectedRef.current;
        if (lane === null) {
          setPermissions([]);
          return;
        }
        const list = await op<PendingPermission[]>('permission.list', { lane });
        if (selectedRef.current === lane) setPermissions(list);
      }),
    [],
  );

  // Spec 419: the selected lane's Harness owns one active working ticket.
  const refreshTicket = useMemo(
    () =>
      coalesce(async () => {
        const lane = selectedRef.current;
        if (lane === null) {
          setActiveTicket(null);
          return;
        }
        const reply = await op<ActiveTicketSnapshot | null>('ticket.active', { lane }).catch((error: unknown) => {
          if (error instanceof SessionEndedError) throw error;
          return null;
        });
        if (selectedRef.current === lane) setActiveTicket(reply?.ticket ?? null);
      }),
    [],
  );

  const onMessage = useCallback(
    (message: SseMessage): void => {
      const fail = (error: unknown): void => reportRef.current(error);
      if (message.event === 'ready' || message.event === 'gap') {
        if (message.event === 'ready') {
          setLink('live');
          refreshTheme().catch(fail);
        }
        refreshRoster()
          .then(() => Promise.all([refreshTranscript(), refreshPermissions(), refreshDiffStats(), refreshTicket()]))
          .catch(fail);
        return;
      }
      const event = parseStreamEvent(message);
      if (!event) return;
      if (event.kind === 'ticket_changed' || event.kind === 'issue_status') {
        refreshTicket().catch(fail);
      }
      if (event.kind === 'status' && event.lane) {
        const next = (event.payload as { next?: unknown } | null)?.next;
        if (typeof next === 'string') {
          const lane = event.lane;
          statusRef.current.set(lane, next);
          setLanes((rows) => rows.map((row) => (row.displayName === lane ? { ...row, status: next } : row)));
        }
        refreshRoster().catch(fail);
      } else if (streamChangesRoster(event.kind)) {
        refreshRoster().then(() => refreshDiffStats()).catch(fail);
      }
      // A finished turn is when the counts move (spec 220 refreshes on lane idle too).
      if (event.kind === 'stop') {
        refreshDiffStats().catch(fail);
        refreshTicket().catch(fail);
      }
      if (event.lane === null || event.lane !== selectedRef.current) return;
      const chunk = chunkTarget(event.kind, event.payload);
      if (chunk) {
        // A stream that started after the last snapshot has no row yet: read the tail.
        if (!transcript.appendChunk(chunk.kind, chunk.text)) refreshTail().catch(fail);
        return;
      }
      if (event.kind === 'stop') {
        refreshTail()
          .then(() => transcript.sealLive())
          .catch(fail);
      } else if (
        streamNeedsSnapshot(event.kind)
        || event.kind === 'tool_call'
        || event.kind === 'tool_call_update'
        || event.kind === 'follow_ups'
        || event.kind === 'question_request'
        || event.kind === 'question_resolved'
      ) {
        refreshTail().catch(fail);
      }
      if (event.kind === 'permission_request' || event.kind === 'permission_resolved' || event.kind === 'status') {
        refreshPermissions().catch(fail);
      }
    },
    [refreshDiffStats, refreshPermissions, refreshRoster, refreshTail, refreshTheme, refreshTicket, refreshTranscript, reportRef, transcript],
  );
  const onMessageRef = useLatest(onMessage);

  // First load, then a fresh transcript whenever the selected lane changes.
  useEffect(() => {
    refreshTheme().catch((error: unknown) => reportRef.current(error));
    refreshRoster()
      .then(() => refreshDiffStats())
      .catch((error: unknown) => reportRef.current(error));
  }, [refreshRoster, refreshDiffStats, refreshTheme, reportRef]);

  // A theme changed in Krypton while the tab was away shows when it returns.
  useEffect(() => {
    const sync = (): void => {
      if (document.visibilityState === 'visible') {
        refreshTheme().catch(() => undefined);
        refreshTicket().catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [refreshTheme, refreshTicket]);

  // Edits made outside a lane (a terminal, an editor) emit no event: poll while
  // the page is on screen, stop while it is hidden.
  useEffect(() => {
    let timer: number | null = null;
    const tick = (): void => {
      refreshDiffStats().catch(() => undefined);
    };
    const sync = (): void => {
      if (document.visibilityState === 'hidden') {
        if (timer !== null) window.clearInterval(timer);
        timer = null;
      } else if (timer === null) {
        tick();
        timer = window.setInterval(tick, DIFF_STAT_POLL_MS);
      }
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [refreshDiffStats]);

  useEffect(() => {
    transcript.clear();
    setPermissions([]);
    setActiveTicket(null);
    if (selected === null) return;
    refreshTranscript().catch((error: unknown) => reportRef.current(error));
    refreshPermissions().catch((error: unknown) => reportRef.current(error));
    refreshTicket().catch((error: unknown) => reportRef.current(error));
  }, [selected, refreshTranscript, refreshPermissions, refreshTicket, reportRef, transcript]);

  // The event stream, reconnecting with backoff until the session ends.
  useEffect(() => {
    const controller = new AbortController();
    void (async (): Promise<void> => {
      let delay = RETRY_FIRST_MS;
      while (!controller.signal.aborted) {
        try {
          await streamEvents((message) => {
            delay = RETRY_FIRST_MS;
            onMessageRef.current(message);
          }, controller.signal);
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof SessionEndedError) {
            setLink('ended');
            return;
          }
        }
        if (controller.signal.aborted) return;
        setLink('reconnecting');
        await sleep(delay, controller.signal);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
      }
    })();
    return () => controller.abort();
  }, [onMessageRef]);

  const controls = useLaneControls({
    refresh: () => {
      refreshRoster().catch(report);
    },
    report,
    notify: (text) => notify(text, 'ok', 3000),
  });

  const lane = lanes.find((row) => row.displayName === selected) ?? null;
  const status = lane?.status ?? '';
  const laneStatus = asLaneStatus(status);
  const busy = isBusy(status);
  const sendable = lane !== null && link !== 'ended' && canSend(status);
  const attachments = selected !== null ? (stagedByLane.get(selected) ?? []) : [];

  const attachFiles = useCallback(
    async (incoming: readonly File[]): Promise<void> => {
      if (incoming.length === 0 || !lane || !sendable) return;
      if (lane.remote) {
        notify('Local attachments are unavailable in a remote Harness', 'error', 5000);
        return;
      }
      const target = lane.displayName;
      const existing = stagedByLaneRef.current.get(target) ?? [];
      const { next, warnings } = await stageBrowserFiles(existing, incoming);
      setStagedByLane((current) => {
        const updated = new Map(current);
        if (next.length > 0) updated.set(target, next);
        else updated.delete(target);
        return updated;
      });
      if (warnings.length > 0) notify(warnings[0], 'error', 5000);
    },
    [lane, sendable, notify],
  );
  const attachFilesRef = useLatest(attachFiles);

  const removeAttachment = useCallback((id: string): void => {
    const target = selectedRef.current;
    if (target === null) return;
    setStagedByLane((current) => {
      const existing = current.get(target);
      if (!existing) return current;
      const remaining = existing.filter((item) => item.id !== id);
      const updated = new Map(current);
      if (remaining.length > 0) updated.set(target, remaining);
      else updated.delete(target);
      return updated;
    });
  }, []);

  const clearAttachments = useCallback((): void => {
    const target = selectedRef.current;
    if (target === null) return;
    setStagedByLane((current) => {
      if (!current.has(target)) return current;
      const updated = new Map(current);
      updated.delete(target);
      return updated;
    });
  }, []);

  const openAttachPicker = useCallback((): boolean => {
    if (!lane || !sendable || lane.remote) return false;
    fileInput.current?.click();
    return true;
  }, [lane, sendable]);

  // Allow pasting an image or file anywhere on the page (the composer textarea
  // handles its own `onPaste`, so ignore pastes already inside an input/textarea).
  useEffect(() => {
    const onWindowPaste = (event: ClipboardEvent): void => {
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) return;
      const files = clipboardFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      void attachFilesRef.current(files);
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [attachFilesRef]);

  const setTicketDockVisible = useCallback((visible: boolean): void => {
    setTicketDockShown(visible);
    try {
      localStorage.setItem(TICKET_DOCK_KEY, visible ? 'shown' : 'hidden');
    } catch {
      // Private mode: the choice lasts until reload.
    }
  }, []);

  const toggleTicketDock = useCallback((): void => {
    setTicketDockShown((shown) => {
      const next = !shown;
      try {
        localStorage.setItem(TICKET_DOCK_KEY, next ? 'shown' : 'hidden');
      } catch {
        // Private mode: the choice lasts until reload.
      }
      return next;
    });
  }, []);

  const openTicketPicker = useCallback((): boolean => {
    if (!lane || link === 'ended') return false;
    if (lane.remote) {
      notify('Tickets are unavailable in a remote Harness', 'error', 5000);
      return true;
    }
    setTicketPickerOpen(true);
    return true;
  }, [lane, link, notify]);

  const runTicketAction = useCallback(
    async (verb: TicketDockAction): Promise<void> => {
      const target = selectedRef.current;
      if (target === null || ticketActing) return;
      setTicketActing(true);
      try {
        await op<TicketActionReply>('ticket.action', { lane: target, verb });
        notify(`Started #${verb} in ${target}`, 'ok', 3000);
      } catch (error) {
        report(error);
      } finally {
        setTicketActing(false);
        refreshTicket().catch(() => undefined);
      }
    },
    [ticketActing, notify, report, refreshTicket],
  );

  const selectTicket = useCallback(
    async ({ row, action }: TicketSelection): Promise<void> => {
      const target = selectedRef.current;
      if (target === null || ticketActing) return;
      setTicketActing(true);
      setTicketPickerOpen(false);
      try {
        const params: Record<string, unknown> = { lane: target, action };
        if (row.kind === 'local' && row.ticketId) params.ticketId = row.ticketId;
        else if (row.url) params.issueUrl = row.url;
        const reply = await op<TicketSelectReply>('ticket.select', params);
        if (selectedRef.current === target) setActiveTicket(reply.snapshot.ticket);
        if (reply.snapshot.ticket) setTicketDockVisible(true);
        const ticketId = reply.snapshot.ticket?.id ?? row.title;
        notify(
          reply.started ? `Started #${action} in ${target}` : `ticket active → ${ticketId}`,
          'ok',
          3000,
        );
      } catch (error) {
        report(error);
      } finally {
        setTicketActing(false);
        refreshTicket().catch(() => undefined);
      }
    },
    [ticketActing, setTicketDockVisible, notify, report, refreshTicket],
  );

  const send = useCallback(async (): Promise<void> => {
    const target = selectedRef.current;
    const text = draft.trim();
    const staged = target !== null ? (stagedByLaneRef.current.get(target) ?? []) : [];
    if (target === null || (!text && staged.length === 0) || sending) return;
    const ticketCmd = parseWebTicketCommand(text);
    if (ticketCmd !== null) {
      if (staged.length > 0) {
        notify('Built-in #ticket commands do not accept attachments', 'error', 5000);
        return;
      }
      if (lane?.remote) {
        notify('Tickets are unavailable in a remote Harness', 'error', 5000);
        return;
      }
      if (ticketCmd.kind === 'open-picker') {
        setDraft('');
        setTicketPickerOpen(true);
        return;
      }
      if (ticketCmd.kind === 'toggle-dock') {
        setDraft('');
        if (!activeTicket) {
          notify('no working ticket set', 'info', 3000);
          return;
        }
        toggleTicketDock();
        return;
      }
      if (ticketCmd.kind === 'ticket-action') {
        setDraft('');
        await runTicketAction(ticketCmd.verb);
        return;
      }
      setSending(true);
      try {
        const reply = await op<TicketCommandReply>('ticket.command', {
          lane: target,
          args: ticketCmd.args,
        });
        setDraft('');
        if (selectedRef.current === target) setActiveTicket(reply.snapshot.ticket);
        if (reply.snapshot.ticket) setTicketDockVisible(true);
        notify(reply.message, 'ok', 4000);
      } catch (error) {
        report(error);
      } finally {
        setSending(false);
        refreshTicket().catch(() => undefined);
      }
      return;
    }
    setSending(true);
    try {
      const reply = await op<{ status: string; queueDepth?: number }>('lane.send', {
        lane: target,
        text,
        ...attachmentsToSendParams(staged),
      });
      setDraft('');
      if (staged.length > 0) {
        setStagedByLane((current) => {
          if (!current.has(target)) return current;
          const updated = new Map(current);
          updated.delete(target);
          return updated;
        });
      }
      if (reply.status === 'queued') notify(`Queued for ${target} (${reply.queueDepth ?? 1} waiting)`, 'info', 4000);
    } catch (error) {
      report(error);
    } finally {
      setSending(false);
    }
  }, [
    draft,
    sending,
    lane,
    activeTicket,
    toggleTicketDock,
    runTicketAction,
    setTicketDockVisible,
    refreshTicket,
    notify,
    report,
  ]);

  const cancel = useCallback((): boolean => {
    const target = selectedRef.current;
    if (target === null || !isBusy(statusRef.current.get(target) ?? '')) return false;
    op('lane.cancel', { lane: target })
      .then(() => notify(`Cancelled ${target}'s turn`, 'ok', 3000))
      .catch(report);
    return true;
  }, [notify, report]);

  // Spec 323 follow-ups on the web: a prompt is sent to the lane (or pasted into
  // the composer), a URL opens in a new tab, and a command, which this page
  // cannot run, is copied for a terminal.
  const followUp = ({ action, paste }: FollowUpPick): void => {
    const target = selectedRef.current;
    if (action.followUpKind === 'open') {
      if (agentLinkOpenAction(action.target) === 'external') window.open(action.target, '_blank', 'noopener,noreferrer');
      return;
    }
    if (action.followUpKind === 'run') {
      const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
      if (!clipboard) {
        notify(`Run it in a terminal: ${action.target}`, 'info', 8000);
        return;
      }
      clipboard
        .writeText(action.target)
        .then(() => notify(`Copied — run it in a terminal: ${action.target}`, 'ok', 5000))
        .catch(report);
      return;
    }
    if (paste) {
      setDraft(action.target);
      composer.current?.focus();
      return;
    }
    if (target === null) return;
    op<{ status: string; queueDepth?: number }>('lane.send', { lane: target, text: action.target })
      .then((reply) => {
        notify(
          reply.status === 'queued' ? `Queued for ${target} (${reply.queueDepth ?? 1} waiting)` : `Sent to ${target}: ${action.label}`,
          reply.status === 'queued' ? 'info' : 'ok',
          4000,
        );
      })
      .catch(report);
  };
  transcript.followUp = followUp;
  transcript.notify = (text, tone): void => notify(text, tone, 3000);

  const openFollowUps = (): boolean => {
    const actions = transcript.latestFollowUps();
    if (actions.length === 0) return false;
    const verb = { run: 'Copy command', open: 'Open', prompt: 'Send' } as const;
    controls.pick(
      actions.flatMap((action, index): PickItem[] => {
        const item: PickItem = {
          id: `follow-up-${index}`,
          title: `${verb[action.followUpKind]} · ${action.label}`,
          meta: action.target,
          run: () => followUp({ action, paste: false }),
        };
        if (action.followUpKind !== 'prompt') return [item];
        return [item, { ...item, id: `follow-up-${index}-paste`, title: `Paste into prompt · ${action.label}`, run: () => followUp({ action, paste: true }) }];
      }),
      'follow-ups · latest reply',
    );
    return true;
  };

  const pending = permissions[0] ?? null;
  const pendingId = pending?.requestId ?? null;

  // Spec 413: the head question comes from its transcript row (`lane.items`
  // projects it); the question events re-read the tail.
  const [question, setQuestion] = useState<QuestionPayload | null>(null);
  useEffect(() => {
    const read = (): void => {
      const next = transcript.pendingQuestion();
      setQuestion((current) => (
        current?.requestId === next?.requestId && current?.decision === next?.decision ? current : next
      ));
    };
    read();
    return transcript.subscribe(read);
  }, [transcript]);

  const answerQuestion = useCallback(
    (requestId: number, reply: QuestionReply): void => {
      const target = selectedRef.current;
      if (target === null) return;
      setAnswering(true);
      op('question.answer', { lane: target, requestId, reply })
        .catch((error: unknown) => {
          if (!(error instanceof OperationError && QUIET_RESOLVE_CODES.has(error.code))) report(error);
        })
        .finally(() => {
          setAnswering(false);
          refreshTail().catch(report);
        });
    },
    [report, refreshTail],
  );
  // A permission is answered first, as in Krypton.
  const card = useQuestionCard(pending ? null : question, answerQuestion);
  const cardKey = card ? `q${card.payload.requestId}` : null;

  // A new request takes the keyboard: `a` / `r` do not fire inside the composer,
  // so leaving focus there meant pressing Esc first. Focus moves out only when the
  // box is empty (a half-written prompt keeps it) and comes back once every
  // request is answered.
  const armedAt = useRef(0);
  const tookFocus = useRef(false);
  const decisionKey = pendingId !== null ? `p${pendingId}` : cardKey;
  useEffect(() => {
    if (decisionKey === null) {
      if (tookFocus.current) {
        tookFocus.current = false;
        const input = composer.current;
        if (input && !input.disabled && document.activeElement === document.body) input.focus();
      }
      return;
    }
    armedAt.current = performance.now() + PERMISSION_ARM_MS;
    const input = composer.current;
    if (input && document.activeElement === input && input.value.trim() === '') {
      input.blur();
      tookFocus.current = true;
    }
  }, [decisionKey]);
  const permissionArmed = (): boolean => pending !== null && performance.now() >= armedAt.current;
  const questionArmed = (): boolean =>
    card !== null && !answering && !card.state.otherFocused && performance.now() >= armedAt.current;

  const answer = useCallback(
    (action: 'accept' | 'reject'): boolean => {
      const target = selectedRef.current;
      const request = permissions[0];
      if (target === null || !request || answering) return false;
      setAnswering(true);
      op('permission.resolve', { lane: target, requestId: request.requestId, action })
        .catch((error: unknown) => {
          if (!(error instanceof OperationError && QUIET_RESOLVE_CODES.has(error.code))) report(error);
        })
        .finally(() => {
          setAnswering(false);
          refreshPermissions().catch(report);
        });
      return true;
    },
    [permissions, answering, report, refreshPermissions],
  );

  const openPicker = (kind: PickerKind): boolean => {
    if (!lane || link === 'ended') return false;
    controls.open(kind, lane);
    return true;
  };

  const toggleSidebar = (): void => {
    setSidebar((shown) => {
      try {
        localStorage.setItem(SIDEBAR_KEY, shown ? 'hidden' : 'shown');
      } catch {
        // Private mode: the choice lasts until reload.
      }
      return !shown;
    });
  };

  // The rail's keys (the kit roster's, before spec 414): j / k move the
  // selection, Enter takes the keyboard to the composer. Registered first, so
  // the question card's arrows and Enter (newer) win while a question waits.
  const moveLane = (delta: number): void => {
    const n = lanes.length;
    if (n === 0) return;
    const index = lanes.findIndex((row) => row.displayName === selectedRef.current);
    const next = index < 0 ? (delta > 0 ? 0 : n - 1) : Math.min(n - 1, Math.max(0, index + delta));
    setSelected(lanes[next].displayName);
  };
  const focusComposer = (): boolean => {
    const input = composer.current;
    if (!input || input.disabled) return false;
    input.focus();
    return true;
  };
  const openLane = (row: LaneRow): void => {
    setSelected(row.displayName);
    // A click on the shown lane, or one whose composer is already mounted.
    window.requestAnimationFrame(() => focusComposer());
  };

  const bindings: KeyBinding[] = [
    { key: ['j', 'ArrowDown'], label: 'Next lane', run: () => moveLane(1) },
    { key: ['k', 'ArrowUp'], label: 'Previous lane', run: () => moveLane(-1) },
    {
      key: 'Enter', label: 'Write to the selected lane',
      run: (event) => event.target instanceof Element && event.target.closest('[data-image-id]') ? false : focusComposer(),
    },
    { key: 'i', label: 'Write a prompt', run: () => focusComposer() },
    { key: 'u', label: 'Attach images or files', when: () => lane !== null && sendable && !lane.remote, run: openAttachPicker },
    {
      key: ['c', 'C'],
      mod: true,
      inInput: true,
      label: 'Cancel the selected lane’s turn',
      display: 'Ctrl+C',
      // Ctrl only: Cmd+C must stay copy.
      run: (event) => (event.ctrlKey && !event.metaKey ? cancel() : false),
    },
    { key: 'a', label: 'Accept the oldest permission', when: permissionArmed, run: () => answer('accept') },
    { key: 'r', label: 'Reject the oldest permission', when: permissionArmed, run: () => answer('reject') },
    { key: 'm', label: 'Change the lane’s model', when: () => lane !== null, run: () => openPicker('model') },
    { key: 'p', label: 'Change the permission mode', when: () => lane !== null, run: () => openPicker('mode') },
    { key: 'x', label: 'Lane actions (restart, close)', when: () => lane !== null && card === null, run: () => openPicker('actions') },
    { key: QUESTION_DIGITS, label: 'Pick an answer', when: questionArmed, run: (event) => card?.press(event.key) },
    {
      key: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Enter', 'z'],
      label: 'Move, toggle, choose, or type another answer',
      when: questionArmed,
      run: (event) => (event.key === 'Enter' || event.key === ' ') && event.target instanceof Element
        && event.target.closest('[data-image-id]') ? false : card?.press(event.key),
    },
    { key: 'x', label: 'Skip the question', when: questionArmed, run: () => card?.skip() },
    { key: 'b', label: 'Show / hide the lane rail', when: () => lane !== null, run: toggleSidebar },
    { key: 't', label: 'Pick or manage working ticket', when: () => lane !== null && !lane.remote, run: openTicketPicker },
    { key: 'T', label: 'Show / hide the ticket dock', when: () => activeTicket !== null, run: toggleTicketDock },
    { key: 'f', label: 'Follow-ups from the latest reply', when: () => lane !== null, run: openFollowUps },
  ];
  useKeymap(bindings);

  // Bring the selected lane's key into view when the selection moves.
  useEffect(() => {
    if (selected === null) return;
    const key = document.querySelector<HTMLElement>(`.acp-harness__rail-entry[data-lane="${CSS.escape(selected)}"]`);
    key?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  // A stale status after the stream drops must not keep a spinner turning.
  useSpinnerTicker(link === 'live' && lanes.some((row) => row.status === 'busy'));

  const railShown = sidebar || lane === null;
  const dockVisible = lane !== null && activeTicket !== null && ticketDockShown;
  const activity = status === 'needs_permission' ? (pending ? 'waiting for permission' : card ? 'waiting for an answer' : '') : '';
  const footHints = pending ? PERMISSION_HINTS : card ? questionHints(card.payload.wire) : HINTS;
  const linkNotice = link === 'ended'
    ? 'Session ended — reopen with Leader W in Krypton.'
    : link === 'reconnecting'
      ? 'Connection to Krypton lost — retrying. If Krypton restarted, reopen with Leader W.'
      : null;

  const hasDraggedFiles = (event: DragEvent<HTMLElement>): boolean =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');
  const onDragEnter = (event: DragEvent<HTMLElement>): void => {
    if (!hasDraggedFiles(event) || !lane || !sendable || lane.remote) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragOver(true);
  };
  const onDragOver = (event: DragEvent<HTMLElement>): void => {
    if (!hasDraggedFiles(event) || !lane || !sendable || lane.remote) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (event: DragEvent<HTMLElement>): void => {
    if (!dragOver) return;
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  };
  const onDrop = (event: DragEvent<HTMLElement>): void => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) void attachFiles(files);
  };

  const rootClass = [
    'acp-harness',
    'acp-harness--zen',
    railShown ? null : 'acp-harness--left-panel-hidden',
    dockVisible ? 'acp-harness--dock-active' : null,
    dragOver ? 'acp-harness--drag-over' : null,
    'harness-web',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={rootClass}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="acp-harness__body">
        <div className="acp-harness__dashboard">
          {/* With no lane open the rail is the only content, so it always shows.
              j / k still switch lanes while it is hidden. */}
          <aside className="acp-harness__rail" aria-label="Lanes">
            {lanes.map((row) => (
              <RailEntry
                key={row.displayName}
                lane={row}
                active={row.displayName === selected}
                stat={diffStats.get(row.harnessId)}
                onClick={openLane}
              />
            ))}
            {lanes.length === 0 ? <div className="acp-harness__empty">{loaded ? 'No lanes' : 'Loading lanes…'}</div> : null}
          </aside>
          <div className="acp-harness__body-cell">
            {lane === null ? (
              <div className="acp-harness__empty harness-web__empty">
                <p>{loaded ? 'No ACP Harness lane is open in Krypton.' : 'Loading lanes…'}</p>
                {loaded ? <p>Open a Harness in Krypton with Leader Y.</p> : null}
              </div>
            ) : (
              <div className={`acp-harness__lane acp-harness__lane--active acp-harness__lane--${laneStatus}`}>
                <LaneHead
                  lane={lane}
                  stat={diffStats.get(lane.harnessId)}
                  activity={activity}
                  railShown={sidebar}
                  hasTicket={activeTicket !== null}
                  ticketDockShown={ticketDockShown}
                  keysOff={link === 'ended'}
                  onToggleRail={toggleSidebar}
                  onTickets={(): void => void openTicketPicker()}
                  onToggleTicketDock={toggleTicketDock}
                  onModel={(): void => void openPicker('model')}
                  onMode={(): void => void openPicker('mode')}
                  onActions={(): void => void openPicker('actions')}
                />
                <Transcript lane={lane.displayName} projectDir={lane.cwd} controller={transcript} />
              </div>
            )}
          </div>
        </div>
        <WebTicketDock
          ticket={activeTicket}
          shown={dockVisible}
          laneName={lane?.displayName ?? null}
          laneStatus={lane?.status ?? null}
          laneRemote={lane?.remote ?? false}
          keysOff={link === 'ended'}
          acting={ticketActing}
          onHide={(): void => setTicketDockVisible(false)}
          onAction={(verb): void => void runTicketAction(verb)}
        />
      </div>

      {lane !== null ? (
        <div className="acp-harness__command-center">
          {/* The decision row sits above the composer instead of replacing it,
              as the desktop does: a half-written prompt keeps its box and its
              focus, so its next key never answers a request (spec 411). */}
          {pending ? (
            <PermissionDecision
              pending={pending}
              waiting={permissions.length - 1}
              answering={answering}
              onAnswer={(action): void => void answer(action)}
            />
          ) : card ? (
            <>
              <QuestionPrompt card={card} answering={answering} />
              <QuestionDecision card={card} answering={answering} />
            </>
          ) : null}
          <Composer
            lane={lane.displayName}
            status={status}
            queueDepth={lane.queueDepth}
            draft={draft}
            disabled={!sendable}
            disabledReason={link === 'ended' ? 'Session ended' : `${lane.displayName} is ${laneStatusLabel(status)}`}
            sending={sending}
            busy={busy}
            running={status === 'busy' && link === 'live'}
            inputRef={composer}
            attachments={attachments}
            attachDisabled={lane.remote}
            fileInputRef={fileInput}
            onDraft={setDraft}
            onSend={(): void => void send()}
            onCancel={(): void => void cancel()}
            onAttachFiles={(files): void => void attachFiles(files)}
            onOpenAttachPicker={(): void => void openAttachPicker()}
            onRemoveAttachment={removeAttachment}
            onClearAttachments={clearAttachments}
          />
        </div>
      ) : null}

      <footer className={lane === null ? 'harness-web__foot harness-web__foot--seam' : 'harness-web__foot'}>
        <span className="harness-web__foot-hints">
          <KeyHintRun hints={footHints} />
        </span>
        <Readout tone={LINK_TONE[link]}>{LINK_LABEL[link]}</Readout>
      </footer>

      {/* Transient notices float over the top-right corner. */}
      <div className="harness-web__toast" aria-live="polite">
        {linkNotice ? <div className={`harness-web__notice harness-web__notice--${link === 'ended' ? 'error' : 'info'}`}>{linkNotice}</div> : null}
        {notice ? <div className={`harness-web__notice harness-web__notice--${notice.tone}`}>{notice.text}</div> : null}
      </div>
      {controls.element}
      <WebTicketPicker
        open={ticketPickerOpen}
        lane={lane}
        laneCount={lanes.length}
        busy={ticketActing}
        onClose={(): void => setTicketPickerOpen(false)}
        onSelect={(selection): void => void selectTicket(selection)}
        onError={report}
      />
    </div>
  );
}
