import { describe, expect, it } from 'vitest';

import {
  COMPACTION_MIN_USED,
  POLICY_REFRESH_TURNS,
  backendListsMcpTools,
  hashPolicy,
  isCompactionDrop,
  planPolicyDelivery,
  renderToolIndex,
  renderToolNameLine,
  type PolicyDelivery,
} from './lane-context';

/** Run `turns` consecutive turns with an unchanged policy; returns which turns sent it (1-based). */
function sendTurns(turns: number, hash = hashPolicy('policy')): number[] {
  let state: PolicyDelivery | null = null;
  const sent: number[] = [];
  for (let turn = 1; turn <= turns; turn++) {
    const plan = planPolicyDelivery(state, hash);
    if (plan.send) sent.push(turn);
    state = plan.next;
  }
  return sent;
}

describe('planPolicyDelivery', () => {
  it('sends on turn 1, stays header-only through turn 20, refreshes on turn 21', () => {
    expect(POLICY_REFRESH_TURNS).toBe(20);
    expect(sendTurns(41)).toEqual([1, 21, 41]);
  });

  it('resends immediately when the policy text changes, and restarts the refresh count', () => {
    const a = hashPolicy('roster: A');
    const b = hashPolicy('roster: A, B');
    let state = planPolicyDelivery(null, a).next;
    state = planPolicyDelivery(state, a).next;
    const changed = planPolicyDelivery(state, b);
    expect(changed.send).toBe(true);
    expect(changed.next).toEqual({ hash: b, turnsSince: 0, stale: false });
  });

  it('resends a stale policy even when its text is unchanged', () => {
    const h = hashPolicy('policy');
    const sent = planPolicyDelivery(null, h).next;
    expect(planPolicyDelivery(sent, h).send).toBe(false);
    expect(planPolicyDelivery({ ...sent, stale: true }, h).send).toBe(true);
  });
});

describe('backendListsMcpTools (spec 332)', () => {
  it('holds only for backends whose system prompt lists every MCP tool', () => {
    expect(backendListsMcpTools('omp')).toBe(true);
    for (const backend of ['claude', 'codex', 'pi-acp', 'cursor']) {
      expect(backendListsMcpTools(backend)).toBe(false);
    }
  });
});

describe('isCompactionDrop', () => {
  it('flags a fall of at least 40% from a substantial context', () => {
    expect(isCompactionDrop(100_000, 60_000)).toBe(true);
    expect(isCompactionDrop(100_000, 61_000)).toBe(false);
  });

  it('ignores small contexts, growth, and missing readings', () => {
    expect(isCompactionDrop(COMPACTION_MIN_USED - 1, 0)).toBe(false);
    expect(isCompactionDrop(50_000, 80_000)).toBe(false);
    expect(isCompactionDrop(null, 1_000)).toBe(false);
    expect(isCompactionDrop(100_000, null)).toBe(false);
  });
});

describe('tool advertising follows the tool gates', () => {
  it('names only the tools a solo lane can call and omits removed timeline/lesson tools', () => {
    const gates = { peers: false };
    const names = renderToolNameLine(gates);
    expect(names).toContain('attention_flag');
    expect(names.split(': ').pop()?.replace(/\.$/, '').split(', ')).toEqual([
      'attention_flag', 'attention_resolve', 'artifact_new',
    ]);
    expect(names).not.toContain('peer_send');
    expect(names).not.toContain('timeline_');
    expect(names).not.toContain('lesson_');
    expect(renderToolIndex(gates)).not.toContain('review_outcome');
    expect(renderToolIndex(gates)).not.toContain('timeline_');
    expect(renderToolIndex(gates)).not.toContain('lesson_');
  });

  it('advertises peers without retired review reporting tools', () => {
    const gates = { peers: true };
    expect(renderToolNameLine(gates)).toContain('peer_send, peer_list');
    for (const tool of ['mark_review_priority', 'review_outcome', 'review_new', 'review_register', 'review_cancel']) {
      expect(renderToolNameLine(gates)).not.toContain(tool);
      expect(renderToolIndex(gates)).not.toContain(tool);
    }
  });
});
