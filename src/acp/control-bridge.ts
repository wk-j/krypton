import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import {
  harnessEntry,
  listHarnessEntries,
  resolveDisplayName,
} from './harness-directory';
import type { ControlCaller } from './control-types';
import type { Compositor } from '../compositor';

interface ControlEvent {
  requestId: string;
  operationId: string;
  operation: string;
  params: Record<string, unknown>;
  caller: ControlCaller;
}

interface ControlReply {
  result?: unknown;
  error?: { code: string; message: string; retryable: boolean };
}

const completed = new Map<string, ControlReply>();
const COMPLETED_CAP = 256;
let compositor: Compositor | null = null;

export async function startAcpControlBridge(owner: Compositor): Promise<void> {
  compositor = owner;
  await listen<ControlEvent>('acp-control-request', (event) => {
    void handleAndReply(event.payload);
  });
}

async function handleAndReply(event: ControlEvent): Promise<void> {
  const cached = completed.get(event.operationId);
  if (cached) {
    await reply(event.requestId, cached);
    return;
  }
  let response: ControlReply;
  try {
    response = { result: await route(event.operation, event.params ?? {}, event.caller) };
  } catch (error) {
    response = normalizeError(error);
  }
  completed.set(event.operationId, response);
  if (completed.size > COMPLETED_CAP) {
    const oldest = completed.keys().next().value;
    if (oldest) completed.delete(oldest);
  }
  await reply(event.requestId, response);
}

// Exported for tests. The browser-facing operation router: resolves the target
// harness and forwards (or fans out) the typed control op.
export async function route(
  operation: string,
  params: Record<string, unknown>,
  caller?: ControlCaller,
): Promise<unknown> {
  if (operation === 'live_assist.bootstrap') {
    if (caller?.source !== 'live_assist') {
      throw controlError('unsupported_operation', 'live_assist.bootstrap is internal');
    }
    const lastLane = typeof params.lastLane === 'string' ? params.lastLane : null;
    const rows: Array<Record<string, unknown>> = [];
    let focusedLane: string | null = null;
    for (const entry of listHarnessEntries()) {
      if (!entry.control) continue;
      const result = await entry.control('lane.list', {}, caller);
      if (!Array.isArray(result)) continue;
      const liveRows = result.filter((row): row is Record<string, unknown> => (
        !!row && typeof row === 'object' && (row as Record<string, unknown>).status !== 'stopped'
      ));
      rows.push(...liveRows);
      if (entry.isFocused?.()) {
        const active = liveRows.find((row) => row.active === true);
        if (typeof active?.displayName === 'string') focusedLane = active.displayName;
      }
    }
    const retained = lastLane && rows.some((row) => row.displayName === lastLane) ? lastLane : null;
    const first = rows.find((row) => typeof row.displayName === 'string')?.displayName;
    return {
      lanes: rows,
      suggestedLane: retained ?? focusedLane ?? (typeof first === 'string' ? first : null),
    };
  }
  if (operation === 'harness.create') {
    if (!compositor) throw controlError('control_failed', 'compositor is unavailable');
    const cwd = typeof params.cwd === 'string' ? params.cwd : null;
    await compositor.openAcpHarnessView(cwd);
    return { created: true, cwd };
  }
  if (operation === 'harness.list') {
    return listHarnessEntries().map((entry) => ({
      harnessId: entry.harnessId,
      cwd: entry.cwd,
      lanes: entry.listLanes(),
    }));
  }
  // spec 412: the resolved theme + font, the same payload as the component
  // gallery's theme.json, so Harness Web paints the desktop rows in the user's
  // colours. Read-only; nothing but colours and a font leaves the config.
  if (operation === 'app.theme') {
    const [theme, config] = await Promise.all([
      invoke<unknown>('get_theme'),
      invoke<{ font: unknown }>('get_config'),
    ]);
    return { theme, font: config.font };
  }
  if (operation === 'peer.list') {
    return listHarnessEntries().flatMap((entry) => entry.listLanes());
  }
  // spec 178: the extension popup has no harness picker, so lane.list must work
  // regardless of how many harnesses are open. Lane displayNames are globally
  // unique (same model peer.list uses), so fan out across every harness and
  // concatenate — each lane row already carries its own harnessId + displayName.
  if (operation === 'lane.list') {
    const out: unknown[] = [];
    for (const entry of listHarnessEntries()) {
      if (!entry.control) continue;
      const rows = await entry.control(operation, params, caller);
      if (Array.isArray(rows)) out.push(...rows);
    }
    return out;
  }
  // spec 178: github issue-fixing reads are addressed by issueKey, not by lane —
  // the binding may live in any open harness. Fan out across harnesses.
  if (operation === 'github.list-issues') {
    const out: unknown[] = [];
    for (const entry of listHarnessEntries()) {
      if (!entry.control) continue;
      const rows = await entry.control(operation, params, caller);
      if (Array.isArray(rows)) out.push(...rows);
    }
    return out;
  }
  if (operation === 'github.issue-status') {
    for (const entry of listHarnessEntries()) {
      if (!entry.control) continue;
      const snap = await entry.control(operation, params, caller);
      if (snap && typeof snap === 'object' && (snap as { bound?: boolean }).bound) return snap;
    }
    return { bound: false };
  }
  if (operation === 'github.unlink-issue') {
    for (const entry of listHarnessEntries()) {
      if (!entry.control) continue;
      const res = await entry.control(operation, params, caller);
      if (res && typeof res === 'object' && (res as { ok?: boolean }).ok) return res;
    }
    return { ok: false };
  }
  // spec 178: github.dispatch-issue carries its target as `targetLane` (a globally
  // unique lane displayName) or the `__new__` sentinel — never `lane`/`harnessId`,
  // since the extension popup has no harness picker. Resolve the owning harness
  // from the displayName so a dispatch lands on the right harness when several are
  // open. `__new__`/absent falls through to the sole-harness rule below (errors if
  // ambiguous), consistent with spec 176. This is the dispatch analogue of #8's
  // `lane.list requires harnessId`.
  if (operation === 'github.dispatch-issue') {
    const targetLane = typeof params.targetLane === 'string' ? params.targetLane : null;
    if (targetLane && targetLane !== '__new__') {
      const resolved = resolveDisplayName(targetLane);
      if (!resolved) throw controlError('unknown_lane', `unknown lane: ${targetLane}`);
      const entry = harnessEntry(resolved.harnessId);
      if (!entry) throw controlError('harness_closed', `harness closed: ${resolved.harnessId}`);
      if (!entry.control) {
        throw controlError('unsupported_operation', `${operation} is not supported by this harness`);
      }
      return entry.control(operation, params, caller);
    }
  }

  const target = targetHarness(operation, params);
  if (!target.control) throw controlError('unsupported_operation', `${operation} is not supported by this harness`);
  return target.control(operation, params, caller);
}

function targetHarness(operation: string, params: Record<string, unknown>) {
  const laneName = typeof params.lane === 'string' ? params.lane : null;
  if (laneName) {
    const resolved = resolveDisplayName(laneName);
    if (!resolved) throw controlError('unknown_lane', `unknown lane: ${laneName}`);
    const entry = harnessEntry(resolved.harnessId);
    if (!entry) throw controlError('harness_closed', `harness closed: ${resolved.harnessId}`);
    return entry;
  }
  const harnessId = typeof params.harnessId === 'string' ? params.harnessId : null;
  if (harnessId) {
    const entry = harnessEntry(harnessId);
    if (!entry) throw controlError('unknown_harness', `unknown harness: ${harnessId}`);
    return entry;
  }
  const entries = listHarnessEntries();
  if (entries.length === 1) return entries[0];
  if (entries.length === 0) throw controlError('unknown_harness', 'no ACP harness is open');
  throw controlError('ambiguous_harness', `${operation} requires harnessId`);
}

async function reply(requestId: string, value: ControlReply): Promise<void> {
  try {
    await invoke('acp_control_reply', { requestId, reply: value });
  } catch (error) {
    console.warn('[acp-control] reply failed', error);
  }
}

function normalizeError(error: unknown): ControlReply {
  if (isControlError(error)) {
    return { error: { code: error.code, message: error.message, retryable: error.retryable } };
  }
  return {
    error: {
      code: 'control_failed',
      message: error instanceof Error ? error.message : String(error),
      retryable: false,
    },
  };
}

interface ControlBridgeError extends Error {
  code: string;
  retryable: boolean;
}

function controlError(code: string, message: string, retryable = false): ControlBridgeError {
  return Object.assign(new Error(message), { code, retryable });
}

function isControlError(value: unknown): value is ControlBridgeError {
  return value instanceof Error
    && typeof (value as Partial<ControlBridgeError>).code === 'string'
    && typeof (value as Partial<ControlBridgeError>).retryable === 'boolean';
}
