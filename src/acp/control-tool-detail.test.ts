import { describe, expect, it } from 'vitest';

import { TOOL_DETAIL_TEXT_LIMIT, toolDetail, toolSummary } from './control-tool-detail';
import type { HarnessTranscriptItem, ToolPayload } from './harness-view-types';

function tool(overrides: Partial<ToolPayload> = {}): ToolPayload {
  return {
    glyph: '$',
    status: 'completed',
    kind: 'execute',
    subject: 'git status',
    command: 'git status',
    result: 'clean',
    exitCode: 0,
    sections: [],
    diffs: [],
    ...overrides,
  };
}

function item(payload?: ToolPayload, kind: HarnessTranscriptItem['kind'] = 'tool'): HarnessTranscriptItem {
  return { id: 'tool-1', kind, text: '', tool: payload };
}

describe('toolSummary', () => {
  it('summarises a tool row', () => {
    expect(toolSummary(item(tool()))).toEqual({ kind: 'execute', subject: 'git status', status: 'completed', exitCode: 0 });
  });

  it('is null for rows that are not tools', () => {
    expect(toolSummary(item(undefined))).toBeNull();
    expect(toolSummary(item(tool(), 'assistant'))).toBeNull();
  });
});

describe('toolDetail', () => {
  it('projects the payload and passes the artifact redaction through', () => {
    const redaction = { tail: 'a/b.html', size: 10, hash: 'abc', pending: false };
    const detail = toolDetail({ ...item(tool({ artifactRedaction: redaction, startedAt: 1, endedAt: 2 })) });
    expect(detail).toMatchObject({ id: 'tool-1', command: 'git status', result: 'clean', startedAt: 1, endedAt: 2, clipped: false });
    expect(detail?.artifact).toEqual(redaction);
  });

  it('keeps the tail of long output and the head of other text', () => {
    const long = `${'a'.repeat(TOOL_DETAIL_TEXT_LIMIT)}END`;
    const detail = toolDetail(item(tool({ result: long, command: `START${long}` })));
    expect(detail?.clipped).toBe(true);
    expect(detail?.result.endsWith('END')).toBe(true);
    expect(detail?.result.length).toBe(TOOL_DETAIL_TEXT_LIMIT);
    expect(detail?.command.startsWith('START')).toBe(true);
  });

  it('is null for a row without a tool payload', () => {
    expect(toolDetail(item(undefined))).toBeNull();
  });
});
