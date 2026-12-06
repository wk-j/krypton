// Spec 410 — Harness Web state rules, kept pure so they are testable without a
// DOM. The transcript follows the Live Assist contract (spec 208): snapshots at
// authoritative boundaries, streamed chunks in between, merged by the shared
// `lane-stream.ts` rules so the same text never shows twice.

import {
  displayKind,
  groupLiveAssistTranscript,
  LANE_BUSY_STATUSES,
  liveAssistAdoptedText,
  liveAssistBlockKey,
  liveAssistStreamDisposition,
} from '../acp/lane-stream';
import type { ToolSummary } from '../acp/control-tool-detail';
import type { LiveAssistTranscriptItem } from '../acp/live-assist-types';

/** How many transcript items the page keeps; older history stays in Krypton. */
export const TRANSCRIPT_TAIL = 200;

/** One `lane.list` row (`controlLaneList` in `acp-harness-view.ts`). */
export interface LaneRow {
  readonly harnessId: string;
  readonly cwd: string | null;
  readonly laneId: string;
  readonly displayName: string;
  readonly backendId: string;
  readonly status: string;
  readonly sessionId: string | null;
  readonly modelName: string | null;
  readonly queueDepth: number;
  readonly pendingPermissions: number;
  readonly permissionMode: string;
  readonly active: boolean;
  readonly remote: boolean;
}

/** The `permission` field `lane.transcript` carries on a permission row (`PermissionPayload`). */
export interface PermissionContext {
  readonly id: number;
  readonly toolName: string;
  readonly subject: string;
  readonly argsPreview: string;
}

/** A `lane.transcript` item with the fields spec 411 reads beyond Live Assist's. */
export interface WebTranscriptItem extends LiveAssistTranscriptItem {
  readonly tool?: ToolSummary | null;
  readonly permission?: PermissionContext | null;
}

/** One `permission.list` row; only the first (oldest) can be answered. */
export interface PendingPermission {
  readonly requestId: number;
  readonly tool: string;
  readonly options: readonly unknown[];
}

/** `lane.models` reply. */
export interface LaneModels {
  readonly currentModelId: string | null;
  readonly models: readonly { readonly modelId: string; readonly name: string; readonly description: string | null }[];
}

export const PERMISSION_MODES: readonly { readonly mode: string; readonly title: string; readonly meta: string }[] = [
  { mode: 'normal', title: 'normal', meta: 'ask before tools that need permission' },
  { mode: 'acceptEdits', title: 'acceptEdits', meta: 'accept file edits, ask for the rest' },
  { mode: 'bypass', title: 'bypass', meta: 'run every tool without asking' },
];

/** The transcript's view of a pending request: tool name, subject and argument preview. */
export function permissionContext(
  items: readonly WebTranscriptItem[],
  requestId: number,
): PermissionContext | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const permission = items[index].permission;
    if (permission && permission.id === requestId) return permission;
  }
  return null;
}

/**
 * Text the stream delivered ahead of the snapshot. The last row is the one being
 * written; earlier rows are frozen until the next snapshot supersedes them.
 * `adoptedId` names the snapshot item the row continues (null = synthetic row
 * trailing the snapshot).
 */
export interface LiveRow {
  readonly kind: string;
  readonly text: string;
  readonly adoptedId: string | null;
}

export interface TranscriptView {
  readonly items: readonly WebTranscriptItem[];
  readonly live: readonly LiveRow[];
}

export const EMPTY_VIEW: TranscriptView = { items: [], live: [] };

export function isBusy(status: string): boolean {
  return LANE_BUSY_STATUSES.has(status);
}

/** The composer is off while the lane cannot take a prompt. */
export function canSend(status: string): boolean {
  return status !== 'starting' && status !== 'error' && status !== 'stopped';
}

/** Keep `current` while it is still listed; else the first busy lane, else an active one. */
export function pickLane(lanes: readonly LaneRow[], current: string | null): string | null {
  if (current !== null && lanes.some((lane) => lane.displayName === current)) return current;
  const pick = lanes.find((lane) => isBusy(lane.status)) ?? lanes.find((lane) => lane.active) ?? lanes[0];
  return pick?.displayName ?? null;
}

/** Append a streamed `message_chunk` / `user_message_chunk` delta. */
export function appendChunk(view: TranscriptView, chunkKind: string, text: string): TranscriptView {
  if (!text) return view;
  const kind = displayKind(chunkKind);
  const active = view.live[view.live.length - 1];
  if (active && active.kind === kind) {
    return { ...view, live: [...view.live.slice(0, -1), { ...active, text: active.text + text }] };
  }
  // A new stream continues the snapshot's trailing message when it is the same
  // speaker (Live Assist's `ensureStreamRow`); otherwise it trails as its own row.
  const last = view.items[view.items.length - 1];
  if (!active && last && displayKind(last.kind) === kind) {
    return { ...view, live: [{ kind, text: last.text + text, adoptedId: last.id }] };
  }
  return { ...view, live: [...view.live, { kind, text, adoptedId: null }] };
}

/** Take an authoritative `lane.transcript` snapshot and settle the live row against it. */
export function applySnapshot(
  view: TranscriptView,
  items: readonly WebTranscriptItem[],
  busy: boolean,
): TranscriptView {
  const tail = items.slice(-TRANSCRIPT_TAIL);
  const active = view.live[view.live.length - 1];
  if (!active) return { items: tail, live: [] };
  const blocks = groupLiveAssistTranscript([...tail]);
  const disposition = liveAssistStreamDisposition(blocks, active.kind, active.text, busy);
  if (disposition === 'drop') return { items: tail, live: [] };
  if (disposition === 'keep') {
    const stillListed = active.adoptedId === null || tail.some((item) => item.id === active.adoptedId);
    return { items: tail, live: [stillListed ? active : { ...active, adoptedId: null }] };
  }
  const last = blocks[blocks.length - 1];
  if (last?.kind !== 'message') return { items: tail, live: [] };
  const item = last.item;
  const text = active.adoptedId === item.id
    ? longer(active.text, item.text)
    : liveAssistAdoptedText(active.adoptedId === null, active.text, item.text);
  return { items: tail, live: [{ kind: active.kind, text, adoptedId: item.id }] };
}

export interface MessageRow {
  readonly type: 'message';
  readonly key: string;
  readonly kind: string;
  readonly text: string;
  readonly streaming: boolean;
}

export interface StepRow {
  readonly key: string;
  /** The transcript item id (`lane.tool_detail` takes it). */
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  readonly status: string | null;
  readonly tool: ToolSummary | null;
}

export interface ActivityRow {
  readonly type: 'activity';
  readonly key: string;
  readonly steps: readonly StepRow[];
}

export type DisplayRow = MessageRow | ActivityRow;

/** What the transcript draws: snapshot blocks with live text merged in, then synthetic rows. */
export function displayRows(view: TranscriptView): DisplayRow[] {
  const streamed = new Map<string, string>();
  for (const row of view.live) if (row.adoptedId !== null) streamed.set(row.adoptedId, row.text);
  const activeIndex = view.live.length - 1;
  const writingId = view.live[activeIndex]?.adoptedId ?? null;

  const rows: DisplayRow[] = groupLiveAssistTranscript([...view.items]).map((block): DisplayRow => {
    if (block.kind === 'activity') {
      return {
        type: 'activity',
        key: liveAssistBlockKey(block),
        steps: block.items.map((item): StepRow => {
          const tool = (item as WebTranscriptItem).tool ?? null;
          return {
            key: `m:${item.id}`,
            id: item.id,
            kind: item.kind,
            text: item.text || fallbackText(item.kind, item.status),
            status: tool?.status ?? item.status,
            tool,
          };
        }),
      };
    }
    const { item } = block;
    const kind = displayKind(item.kind);
    const text = longer(streamed.get(item.id) ?? '', item.text);
    return {
      type: 'message',
      key: liveAssistBlockKey(block),
      kind,
      text: text || fallbackText(kind, item.status),
      streaming: item.id === writingId,
    };
  });

  view.live.forEach((row, index) => {
    if (row.adoptedId !== null) return;
    rows.push({ type: 'message', key: `live:${index}`, kind: row.kind, text: row.text, streaming: index === activeIndex });
  });
  return rows;
}

/** Row label: the lane's name for its own replies, a short word for everything else. */
export function kindLabel(kind: string, laneName: string): string {
  switch (kind) {
    case 'user':
      return 'you';
    case 'assistant':
      return laneName;
    case 'thought':
      return 'thought';
    case 'tool':
      return 'tool';
    case 'error':
    case 'provider_error':
      return 'error';
    case 'system':
      return 'system';
    case 'inter_lane':
      return 'lane mail';
    default:
      return kind.replaceAll('_', ' ');
  }
}

/** A step's one-line summary: `execute · git status · exit 0`, else its text. */
export function stepLabel(step: StepRow): string {
  const tool = step.tool;
  if (!tool) return step.text;
  const outcome = tool.exitCode !== null ? `exit ${tool.exitCode}` : tool.status;
  return [tool.kind, tool.subject, outcome].filter(Boolean).join(' · ');
}

/** The distinct Harnesses behind the roster, in roster order (`harness.diff_stat` is per Harness). */
export function harnessIds(lanes: readonly LaneRow[]): string[] {
  return [...new Set(lanes.map((lane) => lane.harnessId))];
}

/** `~/a/b/c` → `b / c`: enough to tell projects apart in a narrow column. */
export function projectLabel(cwd: string | null): string {
  if (!cwd) return 'no project';
  const parts = cwd.split('/').filter(Boolean);
  return parts.slice(-2).join(' / ') || cwd;
}

/**
 * Run `task` now, or — when called while it runs — exactly once more after it
 * finishes. Bursts of events then cost at most one request in flight plus one
 * trailing request. The returned promise settles with the run that covers the call.
 */
export function coalesce(task: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async (): Promise<void> => {
      try {
        do {
          again = false;
          await task();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  };
}

function longer(a: string, b: string): string {
  return a.length > b.length ? a : b;
}

function fallbackText(kind: string, status: string | null): string {
  if (kind === 'tool') return status ? `tool ${status}` : 'tool activity';
  return status ?? kind.replaceAll('_', ' ');
}
