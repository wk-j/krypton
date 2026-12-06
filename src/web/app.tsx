// Spec 410 — Harness Web: lanes across every open Harness, the selected lane's
// live transcript, and a prompt box. Krypton's AcpHarnessView stays the only
// owner of lane state (ADR-0007); this page re-reads it through the proxy and
// follows the control event stream between reads. Spec 411 adds permission
// answers and lane controls; spec 412 draws the transcript with the desktop
// harness row components (`lane.items`, `app.theme`).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';

import { Chip, Dot, Pill, statusTone } from '../loopback/kit/badge';
import type { DotState } from '../loopback/kit/badge';
import { Banner, useBanner } from '../loopback/kit/banner';
import { Button } from '../loopback/kit/button';
import { EmptyState } from '../loopback/kit/empty-state';
import { useKeymap, useLatest } from '../loopback/kit/hooks';
import { KbdHints } from '../loopback/kit/kbd-hints';
import { RosterList } from '../loopback/kit/roster';
import type { KeyBinding } from '../loopback/kit/lib/keymap';

import { streamChangesRoster, streamNeedsSnapshot } from '../acp/lane-stream';
import type { LaneItemsReply } from '../acp/control-transcript-items';
import type { WorkingDiffStat } from '../window-footer-diff-stat';
import { applyKryptonThemePayload } from '../loopback/kit/lib/krypton-theme';
import type { GalleryThemePayload } from '../loopback/kit/lib/krypton-theme';
import { op, OperationError, parseStreamEvent, SessionEndedError, streamEvents } from './api';
import type { SseMessage } from './api';
import { Composer } from './composer';
import { DiffStat } from './diff-stat';
import { useLaneControls } from './lane-controls';
import type { PickerKind } from './lane-controls';
import { PermissionPrompt } from './permission';
import { chunkTarget } from './desktop-transcript';
import { canSend, coalesce, harnessIds, isBusy, pickLane, projectLabel } from './store';
import type { LaneRow, PendingPermission, PermissionContext } from './store';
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

const LINK_TONE = { connecting: 'accent', live: 'add', reconnecting: 'accent', ended: 'del' } as const;

const HINTS: readonly (readonly [string, string])[] = [
  ['j / k', 'lane'],
  ['i', 'write'],
  ['Enter', 'send'],
  ['Esc', 'leave box'],
  ['Ctrl+C', 'cancel turn'],
  ['m / p', 'model / mode'],
  ['x', 'lane actions'],
];

const PERMISSION_HINTS: readonly (readonly [string, string])[] = [
  ['a', 'accept'],
  ['r', 'reject'],
  ...HINTS,
];

/** A resolve that lost a race with Krypton (answered there first) is not an error. */
const QUIET_RESOLVE_CODES = new Set(['permission_not_found', 'conflict']);

function laneDot(status: string): DotState {
  const tone = statusTone(status);
  return tone === 'muted' ? 'idle' : tone;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function LaneItem({ lane, stat }: { lane: LaneRow; stat: WorkingDiffStat | null | undefined }): JSX.Element {
  return (
    <div className="harness-web__lane">
      <div className="harness-web__lane-head">
        <Dot state={laneDot(lane.status)} title={lane.status} />
        <span className="harness-web__lane-name">{lane.displayName}</span>
        {lane.queueDepth > 0 ? <Chip text={`queue ${lane.queueDepth}`} title="Prompts waiting" /> : null}
        {lane.remote ? <Chip text="remote" muted /> : null}
      </div>
      <span className="harness-web__lane-sub">
        <span className="harness-web__lane-where">{`${lane.status} · ${projectLabel(lane.cwd)}`}</span>
        <DiffStat stat={stat} />
      </span>
    </div>
  );
}

export function HarnessWebApp(): JSX.Element {
  const [lanes, setLanes] = useState<readonly LaneRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const transcript = useMemo(() => new TranscriptController(), []);
  const [link, setLink] = useState<Link>('connecting');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [permissions, setPermissions] = useState<readonly PendingPermission[]>([]);
  const [answering, setAnswering] = useState(false);
  const [context, setContext] = useState<PermissionContext | null>(null);
  const [diffStats, setDiffStats] = useState<ReadonlyMap<string, WorkingDiffStat | null>>(new Map());
  const banner = useBanner();
  const composer = useRef<HTMLTextAreaElement>(null);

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
      banner.show(text, 'error', 6000);
    },
    [banner],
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

  const onMessage = useCallback(
    (message: SseMessage): void => {
      const fail = (error: unknown): void => reportRef.current(error);
      if (message.event === 'ready' || message.event === 'gap') {
        if (message.event === 'ready') {
          setLink('live');
          refreshTheme().catch(fail);
        }
        refreshRoster()
          .then(() => Promise.all([refreshTranscript(), refreshPermissions(), refreshDiffStats()]))
          .catch(fail);
        return;
      }
      const event = parseStreamEvent(message);
      if (!event) return;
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
      if (event.kind === 'stop') refreshDiffStats().catch(fail);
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
      } else if (streamNeedsSnapshot(event.kind) || event.kind === 'tool_call' || event.kind === 'tool_call_update') {
        refreshTail().catch(fail);
      }
      if (event.kind === 'permission_request' || event.kind === 'permission_resolved' || event.kind === 'status') {
        refreshPermissions().catch(fail);
      }
    },
    [refreshDiffStats, refreshPermissions, refreshRoster, refreshTail, refreshTheme, refreshTranscript, reportRef, transcript],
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
      if (document.visibilityState === 'visible') refreshTheme().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [refreshTheme]);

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
    if (selected === null) return;
    refreshTranscript().catch((error: unknown) => reportRef.current(error));
    refreshPermissions().catch((error: unknown) => reportRef.current(error));
  }, [selected, refreshTranscript, refreshPermissions, reportRef, transcript]);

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
    notify: (text) => banner.show(text, 'ok', 3000),
  });

  const lane = lanes.find((row) => row.displayName === selected) ?? null;
  const status = lane?.status ?? '';
  const busy = isBusy(status);
  const sendable = lane !== null && link !== 'ended' && canSend(status);

  const send = useCallback(async (): Promise<void> => {
    const target = selectedRef.current;
    const text = draft.trim();
    if (target === null || !text || sending) return;
    setSending(true);
    try {
      const reply = await op<{ status: string; queueDepth?: number }>('lane.send', { lane: target, text });
      setDraft('');
      if (reply.status === 'queued') banner.show(`Queued for ${target} (${reply.queueDepth ?? 1} waiting)`, 'info', 4000);
    } catch (error) {
      report(error);
    } finally {
      setSending(false);
    }
  }, [draft, sending, banner, report]);

  const cancel = useCallback((): boolean => {
    const target = selectedRef.current;
    if (target === null || !isBusy(statusRef.current.get(target) ?? '')) return false;
    op('lane.cancel', { lane: target })
      .then(() => banner.show(`Cancelled ${target}'s turn`, 'ok', 3000))
      .catch(report);
    return true;
  }, [banner, report]);

  const pending = permissions[0] ?? null;
  const pendingId = pending?.requestId ?? null;

  // The prompt's tool/subject/args come from the transcript's permission row,
  // which may land after `permission.list` does.
  useEffect(() => {
    if (pendingId === null) {
      setContext(null);
      return undefined;
    }
    const read = (): void => {
      const next = transcript.permission(pendingId);
      setContext((current) => (current?.id === next?.id && current?.argsPreview === next?.argsPreview ? current : next));
    };
    read();
    return transcript.subscribe(read);
  }, [pendingId, transcript]);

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

  const bindings: KeyBinding[] = [
    {
      key: 'i',
      label: 'Write a prompt',
      run: () => {
        if (!composer.current || composer.current.disabled) return false;
        composer.current.focus();
        return true;
      },
    },
    {
      key: ['c', 'C'],
      mod: true,
      inInput: true,
      label: 'Cancel the selected lane’s turn',
      display: 'Ctrl+C',
      // Ctrl only: Cmd+C must stay copy.
      run: (event) => (event.ctrlKey && !event.metaKey ? cancel() : false),
    },
    { key: 'a', label: 'Accept the oldest permission', when: () => pending !== null, run: () => answer('accept') },
    { key: 'r', label: 'Reject the oldest permission', when: () => pending !== null, run: () => answer('reject') },
    { key: 'm', label: 'Change the lane’s model', when: () => lane !== null, run: () => openPicker('model') },
    { key: 'p', label: 'Change the permission mode', when: () => lane !== null, run: () => openPicker('mode') },
    { key: 'x', label: 'Lane actions (restart, close)', when: () => lane !== null, run: () => openPicker('actions') },
  ];
  useKeymap(bindings);

  return (
    <div className="harness-web">
      {/* No title bar: the transcript gets the height. Transient notices float
          over the top-right corner; the link state sits in the key-hint line. */}
      <div className="harness-web__toast">
        <Banner {...banner.props} />
      </div>

      {link === 'ended' ? (
        <Banner text="Session ended — reopen with Leader W in Krypton." tone="error" />
      ) : link === 'reconnecting' ? (
        <Banner text="Connection to Krypton lost — retrying. If Krypton restarted, reopen with Leader W." tone="info" />
      ) : null}

      <div className="harness-web__layout">
        <nav className="harness-web__roster" aria-label="Lanes">
          <RosterList<LaneRow>
            label="Lanes"
            items={lanes}
            selected={selected}
            itemKey={(row) => row.displayName}
            deps={(row) => [row.status, row.queueDepth, row.remote, row.cwd, diffStats.get(row.harnessId)]}
            render={(row) => <LaneItem lane={row} stat={diffStats.get(row.harnessId)} />}
            onSelect={(row) => setSelected(row.displayName)}
            onOpen={() => composer.current?.focus()}
            empty={loaded ? 'No lanes' : 'Loading lanes…'}
          />
        </nav>

        <main className="harness-web__main">
          {lane === null ? (
            <EmptyState
              text={loaded ? 'No ACP Harness lane is open in Krypton.' : 'Loading lanes…'}
            >
              {loaded ? <p className="harness-web__more">Open a Harness in Krypton with Leader Y.</p> : null}
            </EmptyState>
          ) : (
            <>
              <div className="harness-web__status">
                <span className="harness-web__status-name">{lane.displayName}</span>
                <Pill label={status} tone={statusTone(status)} />
                <DiffStat stat={diffStats.get(lane.harnessId)} />
                <Button
                  label={lane.modelName ?? 'model'}
                  variant="ghost"
                  kbd="m"
                  title="Change model"
                  onClick={(): void => void openPicker('model')}
                />
                <Button
                  label={`permissions: ${lane.permissionMode}`}
                  variant="ghost"
                  kbd="p"
                  title="Change permission mode"
                  onClick={(): void => void openPicker('mode')}
                />
                <Button label="lane" variant="ghost" kbd="x" title="Restart or close" onClick={(): void => void openPicker('actions')} />
                {lane.queueDepth > 0 ? <span>{`queue ${lane.queueDepth}`}</span> : null}
                {status === 'needs_permission' ? (
                  <span className="harness-web__attention">waiting for permission</span>
                ) : null}
              </div>
              <Transcript lane={lane.displayName} projectDir={lane.cwd} controller={transcript} />
              {pending ? (
                <PermissionPrompt
                  pending={pending}
                  context={context}
                  waiting={permissions.length - 1}
                  answering={answering}
                  onAnswer={(action): void => void answer(action)}
                />
              ) : null}
              {status === 'busy' && link === 'live' ? (
                <div className="harness-web__processing" role="status">
                  <Dot state="add" />
                  <span>Processing…</span>
                </div>
              ) : null}
              <Composer
                lane={lane.displayName}
                draft={draft}
                disabled={!sendable}
                disabledReason={link === 'ended' ? 'Session ended' : `${lane.displayName} is ${status}`}
                sending={sending}
                busy={busy}
                inputRef={composer}
                onDraft={setDraft}
                onSend={(): void => void send()}
                onCancel={(): void => void cancel()}
              />
            </>
          )}
        </main>
      </div>

      <div className="harness-web__foot">
        <KbdHints entries={pending ? PERMISSION_HINTS : HINTS} />
        <Pill label={LINK_LABEL[link]} tone={LINK_TONE[link]} />
      </div>
      {controls.element}
    </div>
  );
}
