import { describe, expect, it } from 'vitest';

import { canSend, coalesce, harnessIds, pickLane } from './store';
import type { LaneRow } from './store';

function lane(displayName: string, status: string, active = false): LaneRow {
  return {
    harnessId: 'h1',
    cwd: '/repo',
    laneId: displayName,
    displayName,
    backendId: 'claude',
    status,
    sessionId: null,
    modelName: null,
    queueDepth: 0,
    pendingPermissions: 0,
    permissionMode: 'normal',
    active,
    remote: false,
  };
}

describe('pickLane', () => {
  const lanes = [lane('A', 'idle'), lane('B', 'busy'), lane('C', 'idle', true)];

  it('keeps a lane that is still listed', () => {
    expect(pickLane(lanes, 'C')).toBe('C');
  });

  it('falls back to a busy lane, then an active one, then the first', () => {
    expect(pickLane(lanes, 'gone')).toBe('B');
    expect(pickLane([lane('A', 'idle'), lane('C', 'idle', true)], null)).toBe('C');
    expect(pickLane([lane('A', 'idle')], null)).toBe('A');
    expect(pickLane([], 'A')).toBeNull();
  });
});

describe('canSend', () => {
  it('refuses lanes that cannot take a prompt', () => {
    expect(['idle', 'busy', 'needs_permission'].every(canSend)).toBe(true);
    expect(['starting', 'error', 'stopped'].some(canSend)).toBe(false);
  });
});

describe('coalesce', () => {
  it('runs once more after the in-flight run, however many calls arrived', async () => {
    let runs = 0;
    let release: () => void = () => {};
    const run = coalesce(async () => {
      runs += 1;
      if (runs === 1) await new Promise<void>((resolve) => { release = resolve; });
    });
    const first = run();
    void run();
    void run();
    release();
    await first;
    expect(runs).toBe(2);
    await run();
    expect(runs).toBe(3);
  });
});

describe('harnessIds', () => {
  it('lists each Harness once, in roster order', () => {
    const rows = [lane('A', 'idle'), { ...lane('B', 'idle'), harnessId: 'h2' }, lane('C', 'busy')];
    expect(harnessIds(rows)).toEqual(['h1', 'h2']);
  });
});
