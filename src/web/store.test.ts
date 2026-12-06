import { describe, expect, it } from 'vitest';

import type { LiveAssistTranscriptItem } from '../acp/live-assist-types';
import {
  appendChunk,
  applySnapshot,
  canSend,
  coalesce,
  displayRows,
  EMPTY_VIEW,
  harnessIds,
  permissionContext,
  pickLane,
  stepLabel,
  TRANSCRIPT_TAIL,
} from './store';
import type { LaneRow, StepRow, TranscriptView, WebTranscriptItem } from './store';

function item(id: string, kind: string, text = ''): LiveAssistTranscriptItem {
  return { id, kind, text, createdAt: null, status: null };
}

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

function texts(view: TranscriptView): string[] {
  return displayRows(view).map((row) => (row.type === 'message' ? `${row.kind}:${row.text}` : `activity:${row.steps.length}`));
}

describe('appendChunk', () => {
  it('starts a synthetic row after a different speaker', () => {
    const view = appendChunk({ items: [item('u1', 'user', 'hi')], live: [] }, 'message_chunk', 'Hel');
    expect(view.live).toEqual([{ kind: 'assistant', text: 'Hel', adoptedId: null }]);
    expect(texts(appendChunk(view, 'message_chunk', 'lo'))).toEqual(['user:hi', 'assistant:Hello']);
  });

  it('continues the snapshot tail when it is the same speaker', () => {
    const view = appendChunk({ items: [item('a1', 'assistant', 'Hel')], live: [] }, 'message_chunk', 'lo');
    expect(view.live).toEqual([{ kind: 'assistant', text: 'Hello', adoptedId: 'a1' }]);
    expect(texts(view)).toEqual(['assistant:Hello']);
  });

  it('marks only the row being written as streaming', () => {
    let view = appendChunk(EMPTY_VIEW, 'user_message_chunk', 'do it');
    view = appendChunk(view, 'message_chunk', 'ok');
    const rows = displayRows(view);
    expect(rows.map((row) => row.type === 'message' && row.streaming)).toEqual([false, true]);
  });

  it('ignores empty deltas', () => {
    expect(appendChunk(EMPTY_VIEW, 'message_chunk', '')).toBe(EMPTY_VIEW);
  });
});

describe('applySnapshot', () => {
  it('adopts the snapshot tail and never shows the text twice', () => {
    const streamed = appendChunk({ items: [item('u1', 'user', 'hi')], live: [] }, 'message_chunk', 'Hello wor');
    const snapshot = [item('u1', 'user', 'hi'), item('a1', 'assistant', 'Hello')];
    const view = applySnapshot(streamed, snapshot, true);
    expect(view.live).toEqual([{ kind: 'assistant', text: 'Hello wor', adoptedId: 'a1' }]);
    expect(texts(view)).toEqual(['user:hi', 'assistant:Hello wor']);
  });

  it('takes a longer snapshot over the adopted text', () => {
    const adopted: TranscriptView = { items: [item('a1', 'assistant', 'Hel')], live: [{ kind: 'assistant', text: 'Hello', adoptedId: 'a1' }] };
    const view = applySnapshot(adopted, [item('a1', 'assistant', 'Hello world')], true);
    expect(texts(view)).toEqual(['assistant:Hello world']);
  });

  it('drops the live row once the turn has stopped', () => {
    const streamed = appendChunk({ items: [item('u1', 'user', 'hi')], live: [] }, 'message_chunk', 'Hello');
    const view = applySnapshot(streamed, [item('u1', 'user', 'hi'), item('a1', 'assistant', 'Hello there')], false);
    expect(view.live).toEqual([]);
    expect(texts(view)).toEqual(['user:hi', 'assistant:Hello there']);
  });

  it('drops a synthetic row whose text a sealed message already holds', () => {
    const streamed = appendChunk({ items: [item('u1', 'user', 'hi')], live: [] }, 'message_chunk', 'Let me look');
    const snapshot = [item('u1', 'user', 'hi'), item('a1', 'assistant', 'Let me look'), item('t1', 'tool', 'read file')];
    const view = applySnapshot(streamed, snapshot, true);
    expect(view.live).toEqual([]);
    expect(texts(view)).toEqual(['user:hi', 'assistant:Let me look', 'activity:1']);
  });

  it('keeps a synthetic row the snapshot has not caught up with', () => {
    const streamed = appendChunk({ items: [item('u1', 'user', 'hi')], live: [] }, 'message_chunk', 'Thinking');
    const view = applySnapshot(streamed, [item('u1', 'user', 'hi'), item('t1', 'tool', 'grep')], true);
    expect(texts(view)).toEqual(['user:hi', 'activity:1', 'assistant:Thinking']);
  });

  it('keeps only the last TRANSCRIPT_TAIL items', () => {
    const many = Array.from({ length: TRANSCRIPT_TAIL + 5 }, (_, index) => item(`u${index}`, 'user', `m${index}`));
    const view = applySnapshot(EMPTY_VIEW, many, false);
    expect(view.items).toHaveLength(TRANSCRIPT_TAIL);
    expect(view.items[0].id).toBe('u5');
  });
});

describe('displayRows', () => {
  it('groups tool and thought items into one activity row', () => {
    const view: TranscriptView = {
      items: [item('u1', 'user', 'go'), item('t1', 'thought', 'hmm'), item('t2', 'tool', ''), item('a1', 'assistant', 'done')],
      live: [],
    };
    const rows = displayRows(view);
    expect(rows.map((row) => row.key)).toEqual(['m:u1', 'a:t1', 'm:a1']);
    const activity = rows[1];
    expect(activity.type === 'activity' && activity.steps.map((step) => step.text)).toEqual(['hmm', 'tool activity']);
  });
});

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

describe('spec 411 helpers', () => {
  it('carries tool summaries onto activity steps', () => {
    const tool: WebTranscriptItem = {
      ...item('t1', 'tool'),
      status: 'pending',
      tool: { kind: 'execute', subject: 'git status', status: 'completed', exitCode: 0 },
    };
    const [row] = displayRows({ items: [tool], live: [] });
    expect(row.type).toBe('activity');
    if (row.type !== 'activity') return;
    expect(row.steps[0]).toMatchObject({ id: 't1', status: 'completed', tool: { exitCode: 0 } });
    expect(stepLabel(row.steps[0])).toBe('execute · git status · exit 0');
  });

  it('labels a step without exit code by its status, and a non-tool step by its text', () => {
    const base: StepRow = { key: 'k', id: 'i', kind: 'tool', text: 'reading', status: null, tool: null };
    expect(stepLabel(base)).toBe('reading');
    expect(stepLabel({ ...base, tool: { kind: 'read', subject: 'a.ts', status: 'in_progress', exitCode: null } })).toBe(
      'read · a.ts · in_progress',
    );
  });

  it('finds the transcript context of a pending permission by request id', () => {
    const permission = { id: 7, toolName: 'Bash', subject: 'rm -rf build', argsPreview: '{}' };
    const items: WebTranscriptItem[] = [item('a', 'assistant', 'hi'), { ...item('p', 'permission'), permission }];
    expect(permissionContext(items, 7)).toEqual(permission);
    expect(permissionContext(items, 8)).toBeNull();
  });
});

describe('harnessIds', () => {
  it('lists each Harness once, in roster order', () => {
    const rows = [lane('A', 'idle'), { ...lane('B', 'idle'), harnessId: 'h2' }, lane('C', 'busy')];
    expect(harnessIds(rows)).toEqual(['h1', 'h2']);
  });
});
