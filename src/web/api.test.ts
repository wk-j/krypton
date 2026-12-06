import { describe, expect, it } from 'vitest';

import { parseSse, parseStreamEvent, sessionFromPath } from './api';

describe('parseSse', () => {
  it('splits complete messages and keeps the unfinished tail', () => {
    const { messages, rest } = parseSse('event: ready\ndata: {}\n\nevent: status\ndata: {"kind":"st');
    expect(messages).toEqual([{ event: 'ready', data: '{}' }]);
    expect(rest).toBe('event: status\ndata: {"kind":"st');
  });

  it('drops heartbeat comments and data-less blocks', () => {
    const { messages, rest } = parseSse(':ka\n\nevent: gap\n\nevent: gap\ndata: {"dropped":3}\n\n');
    expect(messages).toEqual([{ event: 'gap', data: '{"dropped":3}' }]);
    expect(rest).toBe('');
  });

  it('defaults the event name and joins multi-line data', () => {
    const { messages } = parseSse('data: a\ndata: b\n\n');
    expect(messages).toEqual([{ event: 'message', data: 'a\nb' }]);
  });

  it('accepts CRLF line endings', () => {
    const { messages } = parseSse('event: stop\r\ndata: {}\r\n\r\n');
    expect(messages).toEqual([{ event: 'stop', data: '{}' }]);
  });

  it('reassembles a message split across reads', () => {
    let buffer = '';
    const seen: string[] = [];
    for (const read of ['event: message_chunk\nda', 'ta: {"x":1}\n', '\n']) {
      buffer += read;
      const parsed = parseSse(buffer);
      buffer = parsed.rest;
      seen.push(...parsed.messages.map((message) => message.data));
    }
    expect(seen).toEqual(['{"x":1}']);
  });
});

describe('parseStreamEvent', () => {
  it('reads the control envelope', () => {
    const event = parseStreamEvent({
      event: 'message_chunk',
      data: JSON.stringify({ harnessId: 'h1', lane: 'Claude-1', kind: 'message_chunk', seq: 7, payload: { text: 'hi' } }),
    });
    expect(event).toEqual({ harnessId: 'h1', lane: 'Claude-1', kind: 'message_chunk', seq: 7, payload: { text: 'hi' } });
  });

  it('normalizes a harness-scoped event to lane null', () => {
    const event = parseStreamEvent({ event: 'harness_closed', data: '{"harnessId":"h1","kind":"harness_closed","seq":1,"payload":{}}' });
    expect(event?.lane).toBeNull();
  });

  it('ignores ready, gap and junk', () => {
    expect(parseStreamEvent({ event: 'ready', data: '{}' })).toBeNull();
    expect(parseStreamEvent({ event: 'gap', data: '{"dropped":1}' })).toBeNull();
    expect(parseStreamEvent({ event: 'status', data: 'not json' })).toBeNull();
    expect(parseStreamEvent({ event: 'status', data: '{"kind":"status"}' })).toBeNull();
  });
});

describe('sessionFromPath', () => {
  it('accepts only a hex token under /session/', () => {
    expect(sessionFromPath('/session/0123456789abcdef0123456789abcdef')).toBe('0123456789abcdef0123456789abcdef');
    expect(sessionFromPath('/session/short')).toBeNull();
    expect(sessionFromPath('/session/0123456789ABCDEF0123')).toBeNull();
    expect(sessionFromPath('/session/0123456789abcdef/extra')).toBeNull();
    expect(sessionFromPath('/')).toBeNull();
  });
});
