// Spec 411 — what the control API tells a remote client about a tool call.
// `toolSummary` rides on every `lane.transcript` item (small, so snapshots stay
// cheap); `toolDetail` answers `lane.tool_detail`, fetched only when Harness Web
// expands a step. Pure: no Tauri, no DOM.

import type { HarnessTranscriptItem, ToolPayload } from './harness-view-types';

/** Text fields of a detail reply are cut to this many characters each. */
export const TOOL_DETAIL_TEXT_LIMIT = 32 * 1024;

export interface ToolSummary {
  readonly kind: string;
  readonly subject: string;
  readonly status: string;
  readonly exitCode: number | null;
}

export interface ToolDetail extends ToolSummary {
  readonly id: string;
  readonly command: string;
  readonly result: string;
  readonly sections: readonly { readonly label: string; readonly text: string }[];
  readonly diffs: readonly { readonly path: string; readonly oldText: string; readonly newText: string }[];
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly artifact: {
    readonly tail: string;
    readonly size: number | null;
    readonly hash: string | null;
    readonly pending: boolean;
  } | null;
  /** Some field was cut to `TOOL_DETAIL_TEXT_LIMIT`. */
  readonly clipped: boolean;
}

export function toolSummary(item: Pick<HarnessTranscriptItem, 'kind' | 'tool'>): ToolSummary | null {
  const tool = item.kind === 'tool' ? item.tool : undefined;
  if (!tool) return null;
  return {
    kind: tool.kind,
    subject: clipHead(tool.subject, 512).text,
    status: tool.status,
    exitCode: tool.exitCode ?? null,
  };
}

export function toolDetail(item: Pick<HarnessTranscriptItem, 'id' | 'kind' | 'tool' | 'toolStartedAt' | 'toolEndedAt'>): ToolDetail | null {
  const tool: ToolPayload | undefined = item.kind === 'tool' ? item.tool : undefined;
  if (!tool) return null;
  let clipped = false;
  const head = (value: string): string => {
    const cut = clipHead(value, TOOL_DETAIL_TEXT_LIMIT);
    clipped ||= cut.clipped;
    return cut.text;
  };
  const tail = (value: string): string => {
    const cut = clipTail(value, TOOL_DETAIL_TEXT_LIMIT);
    clipped ||= cut.clipped;
    return cut.text;
  };
  const summary = toolSummary(item) as ToolSummary;
  return {
    ...summary,
    id: item.id,
    command: head(tool.command),
    result: tail(tool.result),
    sections: tool.sections.map((section) => ({ label: section.label, text: head(section.text) })),
    // Retention already bounds diffs (harness-tool-retention.ts); keep them whole.
    diffs: tool.diffs.map((diff) => ({ path: diff.path, oldText: diff.oldText, newText: diff.newText })),
    startedAt: tool.startedAt ?? item.toolStartedAt ?? null,
    endedAt: tool.endedAt ?? item.toolEndedAt ?? null,
    artifact: tool.artifactRedaction ? { ...tool.artifactRedaction } : null,
    clipped,
  };
}

function clipHead(value: string, limit: number): { text: string; clipped: boolean } {
  return value.length <= limit ? { text: value, clipped: false } : { text: value.slice(0, limit), clipped: true };
}

function clipTail(value: string, limit: number): { text: string; clipped: boolean } {
  return value.length <= limit ? { text: value, clipped: false } : { text: value.slice(-limit), clipped: true };
}
