// Spec 410 — Harness Web state rules, kept pure so they are testable without a
// DOM. Since spec 412 the transcript itself lives in `desktop-transcript.ts`
// (the desktop row components); this module keeps the roster, composer and
// permission rules.

import { LANE_BUSY_STATUSES } from '../acp/lane-stream';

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

/** What the permission prompt shows from the transcript's permission row (`PermissionPayload`). */
export interface PermissionContext {
  readonly id: number;
  readonly toolName: string;
  readonly subject: string;
  readonly argsPreview: string;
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
