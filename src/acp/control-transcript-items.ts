// Spec 412 — `lane.items`: the lane's transcript items as Harness Web renders
// them with the desktop row components. The wire item is built FIELD BY FIELD
// from an explicit allowlist (ADR-0034): no cached HTML, desktop image objects,
// local image paths, GenUI, or view state. A field added to `HarnessTranscriptItem`
// fails type-checking below until it is projected or excluded on purpose.
// Pure: no Tauri, no DOM.

import { TOOL_DETAIL_TEXT_LIMIT } from './control-tool-detail';
import type { HarnessImage, HarnessTranscriptItem, ToolPayload } from './harness-view-types';

/** Per text field; the head is kept. */
export const ITEM_TEXT_LIMIT = 64 * 1024;
/** Whole reply, measured as JSON characters; the oldest items are dropped first. */
export const ITEMS_BYTE_BUDGET = 2 * 1024 * 1024;
export const ITEMS_DEFAULT_LIMIT = 120;
export const ITEMS_MAX_LIMIT = 300;

export const PROJECTED_FIELDS = [
  'id', 'kind', 'text', 'createdAt', 'status', 'steer', 'voice',
  'tool', 'toolStartedAt', 'toolEndedAt', 'permission', 'question',
  'fsActivity', 'fsReview', 'interLane', 'providerError', 'usage',
  'notice', 'systemCommand', 'telegramProvenance', 'replyingToLaneMail',
  'artifact', 'review', 'resources', 'resourceOverflow',
  'attachments',                                         // spec 415: path-free, byte-free user prompt summaries
  'followUps',                                           // spec 323 rail; the hint label is local state
] as const satisfies readonly (keyof HarnessTranscriptItem)[];

/** Never on the wire, and why (spec 412 Research). */
export const EXCLUDED_FIELDS = [
  'markdownSource', 'markdownHtml',                      // an HTML string; the web re-renders from `text`
  'streamPlainLength', 'streamingMarkdownWritten',       // stream counters
  'subagentExpanded', 'executionTarget', 'remoteCommandTarget', 'resourcesScanned', // view state
  'images', 'imageOverflow', 'pendingImagePaths',        // local paths and bytes
  'svgFences', 'uiFences',                               // rebuilt from text / compiled GenUI
  'annotations',                                         // desktop-only feature
] as const satisfies readonly (keyof HarnessTranscriptItem)[];

type Unlisted = Exclude<keyof HarnessTranscriptItem, (typeof PROJECTED_FIELDS)[number] | (typeof EXCLUDED_FIELDS)[number]>;
/** Compile-time rail: `Unlisted` must be `never`. */
const EVERY_FIELD_LISTED: [Unlisted] extends [never] ? true : Unlisted = true;
void EVERY_FIELD_LISTED;

export interface WireImagePreview {
  readonly imageId: string;
  readonly contentId: string | null;
  readonly state: HarnessImage['state'];
  readonly mimeType: HarnessImage['mimeType'];
  readonly bytes: number;
  readonly source: HarnessImage['source'];
}

export type WireItem = Pick<HarnessTranscriptItem, (typeof PROJECTED_FIELDS)[number]> & {
  imagePreviews?: readonly WireImagePreview[];
};

export interface LaneItemsReply {
  /** Oldest → newest. */
  readonly items: readonly WireItem[];
  /** `lane.current*Id` when the snapshot was taken: the rows that still take chunks. */
  readonly live: {
    readonly user: string | null;
    readonly assistant: string | null;
    readonly thought: string | null;
  };
  /** Older items were left out (by `limit` or the byte budget). */
  readonly truncated: boolean;
}

function head(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

function tail(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(-limit);
}

function projectTool(tool: ToolPayload): ToolPayload {
  const out: ToolPayload = {
    glyph: tool.glyph,
    status: tool.status,
    kind: tool.kind,
    subject: head(tool.subject, TOOL_DETAIL_TEXT_LIMIT),
    command: head(tool.command, TOOL_DETAIL_TEXT_LIMIT),
    result: tail(tool.result, TOOL_DETAIL_TEXT_LIMIT),
    sections: tool.sections.map((section) => ({ label: section.label, text: head(section.text, TOOL_DETAIL_TEXT_LIMIT) })),
    // Retention already bounds diffs (harness-tool-retention.ts).
    diffs: tool.diffs.map((diff) => ({ path: diff.path, oldText: diff.oldText, newText: diff.newText })),
  };
  if (tool.exitCode !== undefined) out.exitCode = tool.exitCode;
  if (tool.startedAt !== undefined) out.startedAt = tool.startedAt;
  if (tool.endedAt !== undefined) out.endedAt = tool.endedAt;
  // Spec 133: an artifact write is already redacted to path + size + hash in the model.
  if (tool.artifactRedaction) out.artifactRedaction = { ...tool.artifactRedaction };
  if (tool.subagents) out.subagents = tool.subagents;
  if (tool.execution) out.execution = tool.execution;
  if (tool.jobs) out.jobs = tool.jobs;
  if (tool.guardianReview) out.guardianReview = tool.guardianReview;
  if (tool.remoteCommand) out.remoteCommand = tool.remoteCommand;
  return out;
}

/** One item → its wire shape. Never spreads the source item. */
export function projectItem(item: HarnessTranscriptItem): WireItem {
  const out: WireItem = { id: item.id, kind: item.kind, text: head(item.text, ITEM_TEXT_LIMIT) };
  if (item.createdAt !== undefined) out.createdAt = item.createdAt;
  if (item.status !== undefined) out.status = item.status;
  if (item.steer !== undefined) out.steer = item.steer;
  if (item.voice !== undefined) out.voice = item.voice;
  if (item.tool) out.tool = projectTool(item.tool);
  if (item.toolStartedAt !== undefined) out.toolStartedAt = item.toolStartedAt;
  if (item.toolEndedAt !== undefined) out.toolEndedAt = item.toolEndedAt;
  if (item.permission) out.permission = item.permission;
  if (item.question) out.question = item.question;
  if (item.fsActivity) out.fsActivity = item.fsActivity;
  if (item.fsReview) out.fsReview = item.fsReview;
  if (item.interLane) out.interLane = item.interLane;
  if (item.providerError) out.providerError = item.providerError;
  if (item.usage) out.usage = item.usage;
  if (item.notice) out.notice = item.notice;
  if (item.systemCommand) out.systemCommand = item.systemCommand;
  if (item.telegramProvenance) out.telegramProvenance = item.telegramProvenance;
  if (item.replyingToLaneMail) out.replyingToLaneMail = item.replyingToLaneMail;
  if (item.artifact) out.artifact = item.artifact;
  if (item.review) out.review = item.review;
  if (item.resources) out.resources = item.resources;
  if (item.resourceOverflow !== undefined) out.resourceOverflow = item.resourceOverflow;
  if (item.attachments && item.attachments.length > 0) {
    out.attachments = item.attachments.map((att) => ({
      kind: att.kind,
      name: head(att.name, 120),
      mimeType: head(att.mimeType, 120),
      bytes: att.bytes,
    }));
  }
  if (!item.tool?.artifactRedaction && item.images && item.images.length > 0) {
    out.imagePreviews = item.images.map((image): WireImagePreview => ({
      imageId: image.imageId,
      contentId: image.contentId,
      state: image.state,
      mimeType: image.mimeType,
      bytes: image.bytes,
      source: image.source,
    }));
  }
  if (item.followUps) {
    // The hint label belongs to the desktop's open-hint layer, never the wire.
    out.followUps = item.followUps.map((action) => ({
      followUpKind: action.followUpKind,
      label: action.label,
      target: action.target,
      hintLabel: null,
    }));
  }
  return out;
}

/** Clamp a caller's `limit` to 1–300 (default 120). */
export function itemsLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ITEMS_DEFAULT_LIMIT;
  return Math.min(ITEMS_MAX_LIMIT, Math.max(1, Math.floor(value)));
}

/** The newest `limit` items, projected, within `ITEMS_BYTE_BUDGET`. */
export function laneItems(
  transcript: readonly HarnessTranscriptItem[],
  live: LaneItemsReply['live'],
  limit: number,
): LaneItemsReply {
  const items: WireItem[] = [];
  let budget = ITEMS_BYTE_BUDGET;
  let truncated = transcript.length > limit;
  for (let index = transcript.length - 1; index >= 0 && items.length < limit; index--) {
    const wire = projectItem(transcript[index]);
    const size = JSON.stringify(wire).length;
    // Always keep the newest item, even when it alone is over budget.
    if (items.length > 0 && size > budget) {
      truncated = true;
      break;
    }
    budget -= size;
    items.push(wire);
  }
  items.reverse();
  return { items, live, truncated };
}
