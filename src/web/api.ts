// Spec 410 — Harness Web transport. Every call goes to the krypton-web proxy on
// this page's own origin: allowlisted control operations at `/api/op`, and the
// proxied control SSE stream at `/api/events`. The stream is read with fetch()
// rather than EventSource so the session token rides an Authorization header and
// never appears in a URL.

import type { LiveAssistStreamEvent } from '../acp/live-assist-types';

/** Where the session landing stores the proxy's session token (this origin only). */
export const SESSION_KEY = 'krypton.web.session';

/** The proxy refused the session: Krypton restarted or the proxy was replaced. */
export class SessionEndedError extends Error {
  constructor() {
    super('session ended');
    this.name = 'SessionEndedError';
  }
}

/** A control-API error reply (`{ error: { code, message, retryable } }`). */
export class OperationError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.name = 'OperationError';
    this.code = code;
    this.retryable = retryable;
  }
}

interface ControlReply<T> {
  result?: T;
  error?: { code: string; message: string; retryable: boolean };
}

/** `/session/<token>` → the token; anything else → null. */
export function sessionFromPath(pathname: string): string | null {
  const match = /^\/session\/([0-9a-f]{16,128})$/.exec(pathname);
  return match ? match[1] : null;
}

export function storeSession(token: string): void {
  localStorage.setItem(SESSION_KEY, token);
}

function storedSession(): string | null {
  try {
    return localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

/**
 * Send with the stored session. On `401` the stored value is read again once: a
 * newer landing (Krypton reopened the page) may have stored a fresh session.
 */
async function withSession(send: (token: string) => Promise<Response>): Promise<Response> {
  const first = storedSession();
  if (!first) throw new SessionEndedError();
  const response = await send(first);
  if (response.status !== 401) return response;
  const second = storedSession();
  if (!second || second === first) throw new SessionEndedError();
  const retried = await send(second);
  if (retried.status === 401) throw new SessionEndedError();
  return retried;
}

/** Run one allowlisted control operation through the proxy. */
export async function op<T>(operation: string, params: Record<string, unknown> = {}): Promise<T> {
  const body = JSON.stringify({ operationId: crypto.randomUUID(), operation, params });
  const response = await withSession((token) =>
    fetch('/api/op', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body,
    }),
  );
  let reply: ControlReply<T>;
  try {
    reply = (await response.json()) as ControlReply<T>;
  } catch {
    if (response.status === 413) {
      throw new OperationError('payload_too_large', 'Attachments exceed the 32 MB request limit', false);
    }
    throw new OperationError('bad_reply', `HTTP ${response.status} without a control reply`, true);
  }
  if (reply.error) throw new OperationError(reply.error.code, reply.error.message, reply.error.retryable);
  if (!response.ok) throw new OperationError('http_error', `HTTP ${response.status}`, true);
  return reply.result as T;
}

export interface SseMessage {
  readonly event: string;
  readonly data: string;
}

/**
 * Split the complete SSE messages off `buffer` (a message ends at a blank line)
 * and return the unfinished remainder. Comment lines (the `:ka` heartbeat) are
 * dropped; a message without `data` is ignored, as EventSource does.
 */
export function parseSse(buffer: string): { messages: SseMessage[]; rest: string } {
  const parts = buffer.replace(/\r\n/g, '\n').split('\n\n');
  const rest = parts.pop() ?? '';
  const messages: SseMessage[] = [];
  for (const block of parts) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length > 0) messages.push({ event, data: data.join('\n') });
  }
  return { messages, rest };
}

/** A harness event message → its envelope; `ready`/`gap` and junk → null. */
export function parseStreamEvent(message: SseMessage): LiveAssistStreamEvent | null {
  if (message.event === 'ready' || message.event === 'gap') return null;
  try {
    const value = JSON.parse(message.data) as Partial<LiveAssistStreamEvent> | null;
    if (!value || typeof value.kind !== 'string' || typeof value.harnessId !== 'string') return null;
    return {
      harnessId: value.harnessId,
      lane: typeof value.lane === 'string' ? value.lane : null,
      kind: value.kind,
      seq: typeof value.seq === 'number' ? value.seq : 0,
      payload: value.payload,
    };
  } catch {
    return null;
  }
}

/**
 * Read the proxied event stream until it ends (resolves) or fails (throws).
 * `onMessage` sees every message, including `ready` and `gap`.
 */
export async function streamEvents(onMessage: (message: SseMessage) => void, signal: AbortSignal): Promise<void> {
  const response = await withSession((token) =>
    fetch('/api/events', {
      cache: 'no-store',
      headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
      signal,
    }),
  );
  if (!response.ok || !response.body) {
    throw new OperationError('stream_failed', `event stream answered HTTP ${response.status}`, true);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const parsed = parseSse(buffer);
    buffer = parsed.rest;
    for (const message of parsed.messages) onMessage(message);
  }
}
