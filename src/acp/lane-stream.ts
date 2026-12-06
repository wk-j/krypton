// Spec 410 — the client contract for following one lane over the control
// stream (spec 175): which events need an authoritative re-snapshot, which carry
// streamed text, and how a streamed row merges with the next snapshot.
//
// Moved out of the Live Assist modules (spec 208), which import Tauri, so the
// browser-served Harness Web page can share the exact rules. Framework-free and
// free of `@tauri-apps/api`: keep it that way, the web bundle imports it.

import type { LiveAssistStreamEvent, LiveAssistTranscriptItem } from './live-assist-types';

/** Lane statuses during which a turn is in progress (cancel applies). */
export const LANE_BUSY_STATUSES: ReadonlySet<string> = new Set(['busy', 'needs_permission', 'awaiting_peer']);

const COMPACT_ACTIVITY_KINDS = new Set(['thought', 'tool', 'fs_activity', 'fs_write_review']);
/** How far back a snapshot is searched for text the incremental stream already
 *  rendered. Bounded so a full-tail snapshot never costs 120 substring scans. */
const STREAM_COVERAGE_SCAN = 8;

export type LiveAssistTranscriptBlock =
  | { kind: 'message'; item: LiveAssistTranscriptItem }
  | { kind: 'activity'; id: string; items: LiveAssistTranscriptItem[] };

/** What a snapshot should do with the row the incremental stream is writing to. */
export type LiveAssistStreamDisposition = 'adopt' | 'drop' | 'keep';

/** Streamed chunk kinds map onto the transcript kinds a snapshot reports. */
export function displayKind(kind: string): string {
  if (kind === 'user_message_chunk') return 'user';
  if (kind === 'message_chunk') return 'assistant';
  return kind;
}

export function groupLiveAssistTranscript(
  items: LiveAssistTranscriptItem[],
): LiveAssistTranscriptBlock[] {
  const blocks: LiveAssistTranscriptBlock[] = [];
  let activity: Extract<LiveAssistTranscriptBlock, { kind: 'activity' }> | null = null;

  for (const item of items) {
    if (COMPACT_ACTIVITY_KINDS.has(item.kind)) {
      if (!activity) {
        activity = { kind: 'activity', id: item.id, items: [] };
        blocks.push(activity);
      }
      activity.items.push(item);
      continue;
    }

    activity = null;
    blocks.push({ kind: 'message', item });
  }

  return blocks;
}

/** Stable identity for reconciliation. Message and activity ids share a
 *  namespace (an activity is keyed by its first item), so they are prefixed. */
export function liveAssistBlockKey(block: LiveAssistTranscriptBlock): string {
  return block.kind === 'message' ? `m:${block.item.id}` : `a:${block.id}`;
}

/**
 * Decide what a snapshot does with the row the incremental stream is writing to.
 *
 * - `adopt` — the snapshot's trailing row is the same speaker, so streaming
 *   continues into that row (one node, no duplicate and no truncation).
 * - `drop` — the streamed text already appears in the snapshot tail (the turn
 *   sealed it, e.g. a tool call interrupted the message) or the turn is over.
 * - `keep` — the snapshot has not caught up; leave the synthetic row trailing.
 */
export function liveAssistStreamDisposition(
  blocks: LiveAssistTranscriptBlock[],
  streamKind: string,
  streamText: string,
  busy: boolean,
): LiveAssistStreamDisposition {
  const tail = blocks[blocks.length - 1];
  if (busy && tail?.kind === 'message' && displayKind(tail.item.kind) === streamKind) {
    return 'adopt';
  }
  if (!streamText) return 'drop';
  const scanFrom = Math.max(0, blocks.length - STREAM_COVERAGE_SCAN);
  for (let index = blocks.length - 1; index >= scanFrom; index -= 1) {
    const block = blocks[index];
    if (block.kind !== 'message') continue;
    if (displayKind(block.item.kind) !== streamKind) continue;
    if (block.item.text.includes(streamText)) return 'drop';
  }
  return busy ? 'keep' : 'drop';
}

/**
 * Text an adopted row should show.
 *
 * From a synthetic row the accumulated stream belongs to this very message, so
 * the longer side wins: the popup may hold only the suffix streamed since it
 * opened, or may be ahead of a snapshot taken mid-chunk.
 *
 * From an already-adopted row the snapshot has just revealed a message boundary
 * the popup could not see (the harness sealed one message and started another),
 * so the accumulated text spans two messages and only the snapshot is
 * trustworthy — otherwise the sealed row would keep the next message's opening.
 */
export function liveAssistAdoptedText(
  fromSynthetic: boolean,
  streamedText: string,
  snapshotText: string,
): string {
  return fromSynthetic && streamedText.length > snapshotText.length ? streamedText : snapshotText;
}

export function streamText(event: LiveAssistStreamEvent): string | null {
  if (event.kind !== 'message_chunk' && event.kind !== 'user_message_chunk') return null;
  if (!event.payload || typeof event.payload !== 'object') return null;
  const text = (event.payload as { text?: unknown }).text;
  return typeof text === 'string' ? text : null;
}

export function streamNeedsSnapshot(kind: string): boolean {
  return kind === 'stop'
    || kind === 'error'
    || kind === 'status'
    || kind === 'permission_request'
    || kind === 'permission_resolved'
    || kind === 'lane_opened'
    || kind === 'lane_closed'
    || kind === 'lane_session_changed'
    || kind === 'harness_closed';
}

export function streamChangesRoster(kind: string): boolean {
  return kind === 'lane_opened' || kind === 'lane_closed' || kind === 'harness_closed';
}
