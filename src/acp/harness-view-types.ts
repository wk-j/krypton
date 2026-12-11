// Krypton — ACP Harness View: shared state shapes.
//
// Extracted verbatim from acp-harness-view.ts (spec 204) so the render helpers
// and the view class can share one definition of lane / transcript state without
// the view file owning every type. Declarations only — no behavior lives here;
// the one non-type export is FILE_TOUCH_WINDOW_MS, the retention policy for the
// FileTouchRecord shape declared below (see its comment for why it lives here).

import type * as smd from 'streaming-markdown';

import type { LaneInit, PermissionRequest, ToolView } from './adapters/types';
import type {
  AskUserCardState,
  AskUserQuestion,
  QuestionPayload,
} from './ask-user-question';
import type { FollowUpAction } from './assist/types';
import type { AcpClient } from './client';
import type { ComputerApprovalRequest } from './computer-approval';
import type { QuestionTarget } from './elicitation';
import type { UiFenceEntry } from './genui/types';
import type { DockActionState } from './components/dock-action';
import type { TicketDockAction, TicketPickerAction } from './harness-ticket-helpers';
import type { HarnessNotice } from './harness-notice';
import type { TelemetryReviewLoop } from './harness-telemetry-schema';
import type {
  AcpAgentMode,
  AcpAvailableCommand,
  AcpSessionCapabilities,
  AcpSessionInfo,
  HarnessLaneStatus,
  HarnessMcpLaneStats,
  LaneEffort,
  MessageResourceGitState,
  ModelInfo,
  PermissionOption,
  PlanEntry,
  ProviderErrorPayload,
  TranscriptAnnotation,
  UsageInfo,
} from './types';
import type { CoordinatorDrainContext, InterLaneRowChannel, PendingPeerSummary } from './inter-lane';
import type { TelegramControlCaller } from './control-types';
import type { DebbyBuiltinRole } from './debby';
import type { SaltyRole } from './salty';
import type { AcpLaneMetrics } from '../types';
import type { CacheTokenTuple, UsageRollup } from './usage-log';
import type { PolicyDelivery } from './lane-context';

export type ComposerFocus = 'text' | 'transcript';
export type PendingExtraction = never;

/** A pending permission: the decoded request (spec 380) plus the view's bookkeeping. */
export interface HarnessPermission extends PermissionRequest {
  resolvedLabel?: string;
  auto?: boolean;
  transcriptItem?: HarnessTranscriptItem;
}

export interface HarnessAskUser extends QuestionTarget {
  questions: AskUserQuestion[];
  toolCallId?: string;
  card: AskUserCardState;
  transcriptItem?: HarnessTranscriptItem;
}

/** A deterministic, user-visible reference extracted from one assistant row. */
export interface MessageResource {
  /** Normalized identity used for dedupe and delegated click lookup. */
  key: string;
  kind: 'file' | 'url';
  /** Absolute file path or normalized external URI. */
  target: string;
  label: string;
  source: 'protocol' | 'markdown';
  line?: number;
  column?: number;
  mimeType?: string;
  size?: number;
  description?: string;
  /** Volatile Git state derived locally from the current working tree. */
  git?: MessageResourceGitState;
  /** Transient label assigned only while transcript open-hint mode is active. */
  hintLabel: string | null;
}

/** spec 283: one rendered figure fence card inside an assistant row —
 *  ```svg, or ```mermaid drawn to SVG (spec 294). */
export interface SvgFenceEntry {
  /** nth figure fence in the row body, document order; one sequence across kinds. */
  index: number;
  kind: 'svg' | 'mermaid';
  /** Transient label assigned only while transcript open-hint mode is active. */
  hintLabel: string | null;
  /** Card shows the source pane instead of the preview. */
  showSource: boolean;
  /** Original (unthemed) fence source — what Copy puts on the clipboard. */
  source: string;
}

export type { UiFenceEntry } from './genui/types';

/** Spec 387: point-in-time facts for harness-owned command output. */
export type SystemCommandPayload =
  | {
    readonly command: 'mcp';
    readonly endpoint: string | null;
    readonly warning: string | null;
    readonly lanes: readonly {
      readonly name: string;
      readonly initialized: number;
      readonly listed: number;
      readonly called: number;
      readonly lastSeenAt: number | null;
    }[];
  }
  | {
    readonly command: 'bg';
    readonly capturedAt: number;
    readonly tasks: readonly {
      readonly id: string;
      readonly state: string;
      readonly startedAt: number;
      readonly endedAt: number | null;
      readonly bytes: number | null;
      readonly command: string;
      readonly outputPath: string | null;
    }[];
  }
  | {
    readonly command: 'assist';
    readonly task: {
      readonly id: string;
      readonly mode: 'off' | 'manual' | 'auto';
      readonly summary: string;
      readonly pausedUntil: number | null;
    };
  };

export interface HarnessTranscriptItem {
  id: string;
  kind: 'system' | 'user' | 'assistant' | 'thought' | 'tool' | 'permission' | 'question' | 'restart' | 'memory' | 'shell' | 'fs_activity' | 'fs_write_review' | 'inter_lane' | 'provider_error' | 'artifact' | 'review';
  text: string;
  createdAt?: number;
  markdownSource?: string;
  markdownHtml?: string;
  // Spec 114 rev 4: append-only plain streaming. `streamPlainLength` is how
  // many characters of `text` are already in the body's single TextNode;
  // markdown is deferred until seal (no mid-stream plain↔HTML swap).
  // Spec 117 supersedes this for `kind === 'assistant'` — see streamingMarkdownWritten.
  streamPlainLength?: number;
  // Spec 117: chars of `item.text` already fed into the lane's streaming-markdown
  // parser. Transient; cleared by sealStreaming. Only used for assistant rows.
  streamingMarkdownWritten?: number;
  /** spec 282: subagent entry ids whose inline detail is open. */
  subagentExpanded?: string[];
  /** spec 315: stable keyboard target for the execution inspector. */
  executionTarget?: ExecutionOpenTarget;
  /** spec 386: distinct keyboard target for remote command details. */
  remoteCommandTarget?: RemoteCommandOpenTarget;
  /** spec 281: images rendered in this row's strip (bytes or local path). */
  images?: HarnessImage[];
  /** spec 281: path candidates beyond the per-row cap. */
  imageOverflow?: number;
  /** spec 281: tool path candidates held until the call reaches terminal status. */
  pendingImagePaths?: PendingImagePath[];
  /** spec 415: path-free, byte-free summary of images/files sent with a user prompt. */
  attachments?: PromptAttachmentSummary[];
  telegramProvenance?: TelegramControlCaller;
  /** spec 278: a user row sent into a running turn — 'pending' until the
   *  adapter takes it. A steer that misses is removed and re-queued. */
  steer?: 'pending' | 'injected';
  /** spec 280: a user row that came from the live voice session. */
  voice?: true;
  status?: string;
  tool?: ToolPayload;
  toolStartedAt?: number;
  toolEndedAt?: number;
  permission?: PermissionPayload;
  question?: QuestionPayload;
  fsActivity?: FsActivityPayload;
  fsReview?: FsWriteReviewPayload;
  interLane?: InterLanePayload;
  providerError?: ProviderErrorPayload;
  /** spec 250: structured payload for the visual #usage transcript summary.
   *  `text` remains the portable fallback for projections such as Live Assist. */
  usage?: UsageRollup;
  /** spec 371: the subsystem notice this `system` row draws (label, action
   *  legend, LED, subject). `text` remains portable; newer producers derive it
   *  with `noticeText()`, migrated legacy producers preserve their exact line. */
  notice?: HarnessNotice;
  /** Spec 387: structured command result; text is the portable fallback. */
  systemCommand?: SystemCommandPayload;
  /** spec 120: first assistant row after coordinator drain. */
  replyingToLaneMail?: LaneMailProvenance;
  /** spec 133: hintable HTML artifact card. */
  artifact?: ArtifactCardPayload;
  /** spec 211: hintable Review Board card. */
  review?: ReviewCardPayload;
  /** spec 206: structured references belonging to this assistant message. */
  resources?: MessageResource[];
  /** Number of otherwise-valid unique references hidden by the per-row cap. */
  resourceOverflow?: number;
  /** True after the sealed Markdown DOM has been scanned exactly once. */
  resourcesScanned?: boolean;
  /** spec 283: rendered ```svg fence cards, rebuilt by decorateSvgFences. */
  svgFences?: SvgFenceEntry[];
  /** spec 309: compiled, static ```krypton-ui cards. */
  uiFences?: UiFenceEntry[];
  /** spec 240: human notes pinned to spans in this assistant reply. */
  annotations?: TranscriptAnnotation[];
  /** spec 323: follow-up actions the assist sidecar picked from this reply. */
  followUps?: FollowUpAction[];
}

/** spec 133 — transcript card for a registered HTML artifact. */
export interface ArtifactCardPayload {
  id: string;
  title: string;
  laneLabel: string;
  /** Absolute file path opened via `open_url(file://…)`. */
  path: string;
  size: number | null;
  hash: string | null;
  /** false once the file is swept/cancelled — the card reports "unavailable". */
  available: boolean;
  /** Hint label assigned while unified transcript open mode is active, else null. */
  hintLabel: string | null;
}

/** spec 211 — transcript card for a registered Review Board. Unlike the artifact
 *  card there is no `available` flag: the bundle is a durable record, never
 *  swept, so the card stays openable even after the lane dies. */
export interface ReviewCardPayload {
  id: string;
  /** Bundle directory name — the durable id used to reopen the Board. */
  slug: string;
  /** Absolute bundle directory. */
  dir: string;
  title: string;
  laneLabel: string;
  blocks: number;
  steps: number;
  findings: number;
  decisions: number;
  /** Hint label assigned while unified transcript open mode is active, else null. */
  hintLabel: string | null;
}

export interface InterLanePayload {
  direction: 'in' | 'out';
  peerId: string;
  peerDisplayName: string;
  peerBackendId?: string;
  done: boolean;
  envelopeId?: string;
  channel?: InterLaneRowChannel;
}

export interface LaneMailProvenance {
  envelopeId: string;
  peerDisplayName: string;
  envelopeCount: number;
}

export interface FsWriteReviewPayload {
  requestId: number;
  path: string;
  oldText: string;
  newText: string;
  resolved?: 'accepted' | 'rejected';
}

export interface FsActivityPayload {
  method: 'read' | 'write';
  path: string;
  ok: boolean;
  error?: string;
}

export type HarnessToolFamily = 'memory' | 'peer' | 'attention' | 'review';
export type PermissionDecision = 'pending' | 'accepted' | 'rejected' | 'auto_allowed' | 'failed';

export interface PermissionPayload {
  id: number;
  toolName: string;
  toolFamily: HarnessToolFamily | 'agent' | 'shell' | 'file' | 'other';
  serverName: string | null;
  kind: string;
  subject: string;
  suffix?: string;
  argsPreview: string;
  options: Array<{ optionId: string; name: string; action: 'accept' | 'reject' | 'other' }>;
  decision: PermissionDecision;
  decisionLabel?: string;
  autoReason?: string;
}

export interface GuardianReviewPayload {
  readonly outcome: 'reviewing' | 'approved' | 'denied' | 'timed_out' | 'aborted' | 'failed' | 'unavailable';
  readonly action: string;
  readonly risk: string | null;
  readonly authorization: string | null;
  readonly rationale: string | null;
  readonly rationaleTruncated: boolean;
}

export interface ToolPayload {
  glyph: string;
  status: string;
  kind: string;
  subject: string;
  command: string;
  result: string;
  /** Structured / peeled shell exit. Null when the card is not a command dump. */
  exitCode?: number | null;
  sections: Array<{ label: string; text: string }>;
  diffs: Array<{ path: string; oldText: string; newText: string }>;
  startedAt?: number;
  endedAt?: number;
  /** spec 133: set when this tool wrote/edited a registered artifact path. The
   * diff/content is redacted to path + bytes + hash so HTML never enters the
   * transcript model under the write tool. */
  artifactRedaction?: { tail: string; size: number | null; hash: string | null; pending: boolean };
  /** spec 282: set when this tool spawned subagents; renders the subagent card. */
  subagents?: SubagentPayload;
  /** spec 315: bounded OMP code-cell snapshot, decoded before wire compaction. */
  execution?: ExecutionPayload;
  /** spec 370: OMP background-job snapshot (`wait`); renders the job list. */
  jobs?: JobsPayload;
  /** spec 378: Codex Guardian assessment, derived before generic output trim. */
  guardianReview?: GuardianReviewPayload;
  /** spec 386: recognized Connected Computer execution, decoded before trimming. */
  remoteCommand?: RemoteCommandPayload;
}

export interface ExecutionActivity {
  readonly op: string;
  readonly text: string;
  readonly detail: string;
}

export type ExecutionView =
  | { readonly kind: 'json'; readonly text: string; readonly json: string }
  | {
    readonly kind: 'table';
    readonly text: string;
    readonly columns: readonly { head: string; numeric?: boolean }[];
    readonly rows: readonly (readonly string[])[];
  };

export interface ExecutionPayload {
  readonly source: 'omp';
  readonly language: 'py' | 'js';
  readonly title: string;
  readonly code: string;
  readonly output: string | null;
  readonly observedLive: boolean;
  readonly cellStatus: 'pending' | 'running' | 'complete' | 'error' | null;
  readonly durationMs: number | null;
  readonly exitCode: number | null;
  readonly isError: boolean;
  readonly activity: readonly ExecutionActivity[];
  readonly views: readonly ExecutionView[];
  readonly detached: { readonly jobId: string; readonly state: string } | null;
  readonly truncated: readonly ('code' | 'output' | 'activity' | 'views')[];
}

export type ExecutionState = 'pending' | 'running' | 'complete' | 'error' | 'cancelled' | 'background';

export interface ExecutionOpenTarget {
  executionItemId: string;
  hintLabel: string | null;
}

export interface RemoteCommandPayload {
  readonly source: 'mcp' | 'cli';
  readonly computerId: string;
  /** The remote request after CLI argument transformations, not its local wrapper. */
  readonly command: string;
  /** Explicit request directory only; null means not reported. */
  readonly cwd: string | null;
  readonly result: null | {
    readonly exitCode: number | null;
    readonly outcome: 'completed' | 'unknown';
    readonly stdout: string;
    readonly stderr: string;
    readonly truncated: boolean;
  };
  readonly error: string | null;
  readonly outcomeUnknown: boolean;
  readonly displayTruncated: readonly ('computerId' | 'cwd' | 'command' | 'stdout' | 'stderr' | 'error')[];
}

export interface RemoteCommandOpenTarget {
  remoteCommandItemId: string;
  hintLabel: string | null;
}

export type SubagentStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

/** spec 282 — one spawned agent inside a subagent card. */
export interface SubagentEntry {
  /** Stable key within the card and the display name. */
  id: string;
  /** Agent type / role (OMP `agent`, Claude `subagent_type`). */
  agent: string;
  status: SubagentStatus;
  activity: string;
  /** ≤ 3, newest last. */
  recentTools: string[];
  toolCount: number | null;
  tokens: number | null;
  durationMs: number | null;
  task: string;
  output: string;
  /** Transient label assigned only while transcript open-hint mode is active. */
  hintLabel: string | null;
}

export interface SubagentPayload {
  source: 'omp' | 'claude' | 'codex';
  /** OMP background spawn still running after the task tool returned. */
  background: boolean;
  /** spec 370: the turn ended (or replay finished) with agents still live, so
   *  the card shows its last reported state, not a live one. Absent = false. */
  lastReported?: boolean;
  agents: SubagentEntry[];
  overflow: number;
}

export type JobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

/** spec 370 — one OMP background job in a `wait` snapshot. */
export interface JobLine {
  /** Job id, shown and used as the list key. */
  id: string;
  type: 'task' | 'bash' | 'eval';
  status: JobStatus;
  /** Shown only when it differs from `id`. */
  label: string;
  durationMs: number;
  exitCode: number | null;
}

export interface JobsPayload {
  /** ≤ 16. */
  jobs: JobLine[];
  overflow: number;
  interrupted: boolean;
}

export interface StagedImage {
  data: string;
  mimeType: string;
  path: string | null;
  /** Optional display name (set for Harness Web uploads; desktop uses basename(path)). */
  name?: string;
}

/** spec 415 — non-image file staged via `/control/v1/operations` under `/tmp/krypton-prompt-attachments/`. */
export interface StagedFile {
  path: string;
  name: string;
  mimeType: string;
  bytes: number;
  isText: boolean;
}

/** spec 415 — path-free, byte-free user-row attachment summary safe for `lane.items` (ADR-0034). */
export interface PromptAttachmentSummary {
  readonly kind: 'image' | 'file';
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: number;
}

/** spec 281 — png/jpeg/gif/webp only; SVG and everything else is rejected. */
export type HarnessImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/** spec 281 — one image attached to a transcript row, backed by a Blob URL. */
export interface HarnessImage {
  imageId: string;
  /** Owning transcript row. */
  itemId: string;
  origin: 'bytes' | 'path';
  /** Absolute (or `~/`) local path; set for path images and paired byte images. */
  path: string | null;
  /** explicit = protocol field; scanned = found by `findImagePaths`. */
  discovery: 'explicit' | 'scanned';
  state: 'loading' | 'live' | 'released' | 'rejected' | 'missing';
  /** Why a `rejected` image was refused (mime / size / decode). */
  rejectReason?: string;
  mimeType: HarnessImageMime | null;
  bytes: number;
  /** Non-null only while `live`. */
  objectUrl: string | null;
  /** The same Blob used by the object URL; cleared when bytes are released. */
  blob: Blob | null;
  /** Fresh revision whenever bytes become live; cleared with the Blob. */
  contentId: string | null;
  label: string;
  source: 'agent' | 'user' | 'tool';
  /** Dedupe key within a row: `b:<mime>:<len>:<head>:<tail>` or `p:<path>`. */
  key: string;
  /** Transient label assigned only while transcript open-hint mode is active. */
  hintLabel: string | null;
}

export interface PendingImagePath {
  path: string;
  discovery: 'explicit' | 'scanned';
  /** A write/edit touched the file: reload even if this turn already showed it. */
  force: boolean;
}

/** spec 281 — per-lane image bookkeeping. */
export interface LaneImageState {
  /** Decoded bytes held by live object URLs. */
  bytes: number;
  /** Live images, oldest first — the byte-budget eviction order. */
  live: HarnessImage[];
  /** Path → imageId of the row that showed it this turn (per-turn dedupe). */
  turnPaths: Map<string, string>;
  /** Serial path-load chain (one `read_image_file` at a time per lane). */
  queue: Promise<void>;
}

export interface LanePeekState {
  visible: boolean;
  dismissedAt: number | null;
  dismissedPriority: number | null;
  lockedLaneId: string | null;
  currentLaneId: string | null;
  currentReasonKey: string | null;
  selectedAt: number;
}

export type LanePeekPayload =
  | { kind: 'permission'; toolName: string; subject: string; decision: string }
  | { kind: 'peer'; direction: 'in' | 'out' | 'awaiting'; peerDisplayName: string; ageLabel: string }
  | { kind: 'error'; message: string }
  | { kind: 'activity'; label: string; ageLabel: string }
  | null;

export interface LanePeekSummary {
  status: HarnessLaneStatus;
  headline: string;
  detail: string | null;
  payload: LanePeekPayload;
}

export interface LanePeekCandidate {
  laneId: string;
  displayName: string;
  priority: number;
  direct: boolean;
  reasonKey: string;
  reasonLabel: string;
  summary: LanePeekSummary;
  at: number;
  visualIndex: number;
}

export interface LanePeekSnapshot {
  laneId: string;
  displayName: string;
  status: HarnessLaneStatus;
  active: boolean;
  stopped: boolean;
  visualIndex: number;
  inboxDepth: number;
  pendingPeers: PendingPeerSummary[];
  latestInterLane: { direction: 'in' | 'out'; peerId: string; peerDisplayName: string; at: number; message: string } | null;
  latestPermission: { toolName: string; subject: string; decision: string; at: number } | null;
  latestMeaningful: { kind: HarnessTranscriptItem['kind']; label: string; at: number } | null;
  error: string | null;
  // Derived fields used by render; all optional to keep buildLanePeekCandidates pure-testable.
  modelName?: string | null;
  usage?: UsageInfo | null;
  metrics?: AcpLaneMetrics | null;
  mcp?: HarnessMcpLaneStats | null;
  plan?: { done: number; total: number; activeText: string | null } | null;
  activeTool?: { name: string; subject: string | null; startedAt: number } | null;
  activeTurnStartedAt?: number | null;
  recentFiles?: string[];
  pendingShell?: boolean;
  /** spec 216 — live or last thought for the dedicated thought slot. */
  thought?: { phase: 'delta' | 'veil' | 'seal'; text: string } | null;
  /** spec 277 — the lane's `#review pass` loop (authoring lane only), as the dashboard sees it. */
  reviewLoop?: TelemetryReviewLoop | null;
}

/** Slice 109 — lane-pair activity heat (peek rail). */
export type LanePeekHeatMetric = 'auto' | 'tools' | 'tokens' | 'peer' | 'process' | 'alerts';
export type LanePeekHeatWindow = '30s' | '5m' | 'session';

export interface LaneActivitySample {
  at: number;
  usageUsed: number | null;
  cpuPercent: number | null;
  rssMb: number | null;
}

export interface LaneHeatSide {
  laneId: string;
  displayName: string;
  score: number;
  toolDelta: number;
  tokenDelta: number | null;
  peerDelta: number;
  permissionDelta: number;
  errorDelta: number;
  cpuPeak: number | null;
  label: string;
}

export interface LanePairHeatSummary {
  metric: Exclude<LanePeekHeatMetric, 'auto'>;
  window: LanePeekHeatWindow;
  active: LaneHeatSide;
  peeked: LaneHeatSide;
  pairScore: number;
  dominantSide: 'active' | 'peeked' | 'balanced';
  unavailableReason: string | null;
  deltaLine: string;
}

/** Transcript + lane-local inputs for heat derivation (tests use minimal objects). */
export interface LanePeekHeatLaneInput {
  id: string;
  displayName: string;
  status: HarnessLaneStatus;
  transcript: HarnessTranscriptItem[];
  usage: UsageInfo | null;
  pendingShell: boolean;
  pendingPeerCount: number;
  metricHistory: LaneActivitySample[];
}

/** spec 133 — frontend mirror of a Rust artifact registry entry. */
export type HarnessArtifactState = 'pending' | 'registered_live';

export interface HarnessArtifactRecord {
  id: string;
  laneLabel: string;
  path: string;
  tail: string;
  title: string;
  state: HarnessArtifactState;
  size: number | null;
  hash: string | null;
  /** spec 149: per-artifact feedback token, baked into the served URL. Set at
   *  `artifact_new`; empty only for entries from a prior (pre-149) app run. */
  feedbackToken: string;
}

export interface ArtifactEventPayload {
  harnessId: string;
  laneLabel: string;
  id: string;
  path?: string;
  tail?: string;
  title?: string;
  size?: number;
  hash?: string;
  state: 'pending' | 'registered' | 'cancelled';
  registered?: boolean;
  /** spec 149: present on the `pending` event from `artifact_new`. */
  feedbackToken?: string;
}

/** spec 211 — frontend mirror of a Rust review registry entry. `registered_live`
 *  only means "the card is up"; the bundle on disk outlives the entry. */
export type HarnessReviewState = 'pending' | 'registered_live';

export interface HarnessReviewRecord {
  id: string;
  laneLabel: string;
  /** Bundle directory name — the durable id (`<date>-<slug>`). */
  slug: string;
  /** Absolute bundle directory. */
  dir: string;
  /** Absolute path to `review.md` inside the bundle. */
  path: string;
  /** Project-relative tail `.krypton/reviews/<slug>/` — the prefix the frontend
   *  matches write targets against to auto-approve the lane's own writes. */
  tail: string;
  title: string;
  state: HarnessReviewState;
  blocks: number;
  steps: number;
  findings: number;
  decisions: number;
}

export interface ReviewEventPayload {
  harnessId: string;
  laneLabel: string;
  id: string;
  threadId?: string;
  slug?: string;
  dir?: string;
  path?: string;
  tail?: string;
  title?: string;
  blocks?: number;
  steps?: number;
  findings?: number;
  decisions?: number;
  state: 'pending' | 'registered' | 'cancelled';
  registered?: boolean;
}

export interface FileTouchRecord {
  path: string;
  laneId: string;
  laneDisplayName: string;
  toolKind: 'edit' | 'write_like';
  at: number;
}

/** How long a `FileTouchRecord` stays relevant. ONE policy with two readers: the
 *  view's cross-lane permission-conflict suffix and `lane-peek`'s recent-files
 *  row. It lives beside the shape it governs because those two readers sit on
 *  opposite sides of the module graph (the view imports `lane-peek`, so the
 *  constant cannot live there without a cycle) — and because the two readers
 *  drifting apart would silently mean "recently touched" no longer agrees
 *  between the permission prompt and the peek card. */
export const FILE_TOUCH_WINDOW_MS = 10 * 60 * 1000;

/** spec 156: what the lane is doing right now, shown in the busy status chip.
 *  Written as plain field assignments on the hot streaming path (no render
 *  call); the existing 1 s composer tick paints it. */
export interface LaneActivity {
  kind: 'tool' | 'thinking' | 'writing';
  /** tool title (preferred) or kind; empty for thinking/writing */
  label: string;
}

/** spec 127: in-flight live model switch, used to revert/attribute correctly. */
export interface PendingModelSwitch {
  epoch: number;
  prevModelName: string | null;
  prevModelId: string | null;
  prevModeId: string | null;
  pickedName: string;
}

export interface PendingUserEcho {
  itemId: string;
  text: string;
  received: string;
}

/** Specs 305/398: a detached shell observed through its backend's authority. */
export interface BackgroundTask {
  /** Adapter-assigned task id, e.g. `bxs80otkx`. */
  id: string;
  /** Launch tool call, for cross-reference with the transcript row. */
  toolCallId: string;
  /** Command line as launched. */
  command: string;
  observation: { readonly kind: 'claude-output'; readonly outputPath: string }
    | { readonly kind: 'omp-job'; readonly toolCallId: string };
  startedAt: number;
  /** `exited` once the file's last line is the exit marker; `orphaned` once the
   *  marker is still absent but no matching process remains in the lane tree. */
  state: 'running' | 'exited' | 'failed' | 'cancelled' | 'orphaned' | 'unknown';
  exitCode: number | null;
  endedAt: number | null;
  bytes: number | null;
  lastLine: string;
  pid: number | null;
  cpuPercent: number | null;
  rssMb: number | null;
  /** Consecutive polls with neither an exit marker nor a live process. */
  missStreak: number;
}

export interface HarnessLane {
  id: string;
  index: number;
  backendId: string;
  displayName: string;
  /** Identity color, picked at random from `LANE_ACCENT_PALETTE` at creation
   * (never one a live lane holds) and never mutated. */
  accent: string;
  /** `r, g, b` tuple (or var) matching `accent`, for the host window glow. */
  accentRgb: string;
  client: AcpClient | null;
  status: HarnessLaneStatus;
  draft: string;
  cursor: number;
  pendingPermissions: HarnessPermission[];
  pendingQuestions: HarnessAskUser[];
  /** spec 311: remote commands awaiting the human, kept OUT of
   *  `pendingPermissions` so no auto-accept path can open SSH. */
  pendingComputerCommands: ComputerApprovalRequest[];
  transcript: HarnessTranscriptItem[];
  spawnEpoch: number;
  /** Opaque local-only connected-computer capability for this process epoch. */
  computerCapability: string | null;
  usage: UsageInfo | null;
  /** spec 214: the raw token-bearing usage for the turn in flight, kept apart
   *  from `usage` because that one is a last-wins DISPLAY aggregate — merging
   *  would destroy exactly the per-turn numbers the log exists to record.
   *  Cleared by `finishTurn` once the row is emitted. */
  lastTurnUsage: UsageInfo | null;
  /** spec 249: last token-bearing event as one coherent tuple for cache-rate
   *  display. It survives turn recording and is cleared with session usage. */
  lastTurnTokens: CacheTokenTuple | null;
  /** spec 214: 1-based turn counter within the current session. Reset on
   *  respawn, which is why a row also carries `sessionId`. */
  turnSeq: number;
  sessionId: string | null;
  modelName: string | null;
  /** spec 126: true when the configured model failed to apply (session/set_model
   *  errored/timed out). Drives the amber warning on the model chip; the chip
   *  text still shows configured intent, now flagged unconfirmed. */
  modelApplyFailed: boolean;
  /** spec 127: agent-advertised models for the picker. Empty when the backend
   *  advertises no model state — the leader-',' picker is then disabled. */
  availableModels: ModelInfo[];
  /** spec 127: confirmed current model id (marks `✓` in the picker), or null
   *  when unverified (alias applied / pre-switch state). */
  currentModelId: string | null;
  /** spec 127: bumped on every live model-switch dispatch; a resolution only
   *  mutates lane state when its captured epoch still equals this (Codex-1 #3). */
  modelSwitchEpoch: number;
  /** spec 127: set while a live switch is in flight; cleared on settle/deadline.
   *  Gates re-entry and lets the mode_update handler attribute a downgrade. */
  pendingModelSwitch: PendingModelSwitch | null;
  /** spec 388: the reasoning-effort control (the model picker's effort strip),
   *  or null when the lane has none. Refreshed when the picker opens. */
  effort: LaneEffort | null;
  /** spec 388: an effort switch is in flight; the picker refuses to open. */
  effortSwitchInFlight: boolean;
  supportsEmbeddedContext: boolean;
  /** spec 289: what lane policy the current agent session has seen. Null means
   *  not sent yet; `spawnLane` resets it for every fresh or resumed session. */
  policyDelivery: PolicyDelivery | null;
  error: string | null;
  acceptAllForTurn: boolean;
  rejectAllForTurn: boolean;
  permissionMode: 'normal' | 'acceptEdits' | 'bypass';
  /** Trusted per-turn origin set only by Rust-admitted Telegram control calls. */
  activeTelegramTurn: TelegramControlCaller | null;
  /** spec 143: armed for one peer-injected turn (auto_accept). Auto-accepts every
   *  permission EXCEPT high-risk commands, which still prompt. Reset at turn end. */
  peerAutoAcceptForTurn: boolean;
  pendingTurnExtractions: PendingExtraction[];
  currentUserId: string | null;
  pendingUserEcho: PendingUserEcho | null;
  currentAssistantId: string | null;
  /** ACP message boundary associated with currentAssistantId, when advertised. */
  currentAssistantMessageId: string | null;
  currentThoughtId: string | null;
  toolTranscriptIds: Map<string, string>;
  /** Spec 380: the latest decoded view per tool call (was the merged wire call). */
  toolViews: Map<string, ToolView>;
  seenTranscriptIds: Set<string>;
  stickToBottom: boolean;
  savedScrollTop: number;
  savedScrollAnchor: TranscriptScrollAnchor | null;
  pendingShellId: string | null;
  stagedImages: StagedImage[];
  /** spec 281: inline image bookkeeping (byte budget, per-turn dedupe, loads). */
  imageState: LaneImageState;
  /** spec 282: Claude child toolCallId → parent Task toolCallId (child rows absorbed into the card). */
  subagentChildren: Map<string, string>;
  supportsImages: boolean;
  /** spec 278: the adapter advertised `_session/steering`; Enter on a busy lane
   *  steers instead of queueing. Cleared if a steer gets "method not found". */
  supportsSteering: boolean;
  supportsOmpBackgroundJobs: boolean;
  backgroundSupportNotified: boolean;
  activeTurnStartedAt: number | null;
  /** Human label for a custom-command-driven turn (e.g. 'reviewing', 'ingesting
   *  wiki') so the busy chip reads as that operation, not a generic 'running'.
   *  Set in enqueueSystemPrompt, auto-cleared in setLaneStatus on leaving busy. */
  activeSystemLabel: string | null;
  /** spec 156: live activity segment for the busy chip (current tool /
   *  thinking / writing). Cleared on stop/error. */
  activity: LaneActivity | null;
  availableCommands: AcpAvailableCommand[];
  modesById: Map<string, AcpAgentMode>;
  currentMode: AcpAgentMode | null;
  slashPaletteIndex: number;
  slashPaletteDismissed: boolean;
  mentionPaletteIndex: number;
  mentionPaletteDismissed: boolean;
  hashPaletteIndex: number;
  hashPaletteDismissed: boolean;
  verbPaletteIndex: number;
  verbPaletteDismissed: boolean;
  plan: PlanEntry[] | null;
  planCollapsed: boolean;
  lastKilled: string;
  transcriptWindow: number;
  promptHistory: string[];
  historyIndex: number | null;
  historySavedDraft: string | null;
  /**
   * Spec 114: cached count of tool rows on this lane in
   * `started but not yet ended` state. Replaces the O(rows) scan inside
   * `updateToolTick()`. Mutated as a before/after delta in `renderTool()`
   * and decremented in `appendTranscript()` whenever the 300-row cap shifts
   * an active tool row out of the transcript.
   */
  activeToolCount: number;
  /** spec 305: detached shell commands this lane launched, newest last. Bounded
   *  by `BACKGROUND_TASK_MAX`; a running task is never dropped. */
  backgroundTasks: BackgroundTask[];
  // Spec 117: streaming-markdown parser bound to the active assistant row's
  // body. Null between turns. Only one streaming assistant row per lane at a
  // time (matches currentAssistantId).
  streamingMarkdownParser: smd.Parser | null;
  streamingMarkdownBody: HTMLElement | null;
  streamingMarkdownItemId: string | null;
  /** Cline native MCP overlay file passed via `CLINE_MCP_SETTINGS_PATH`
   *  (Cline drops `session/new` mcpServers). null when not a Cline lane. */
  clineMcpOverlayDir: string | null;
  /** spec 113 rev — krypton server names written into `<project>/.cursor/mcp.json`
   *  for the Cursor lane (removed on close). null when not a Cursor lane. */
  cursorMcpNames: string[] | null;
  /** spec 120: set when drain calls enqueueSystemPrompt; cleared on turn end. */
  pendingCoordinatorDrain: CoordinatorDrainContext | null;
  coordinatorDrainProvenanceUsed: boolean;
  /** spec 164: built-in Polly role overlay (orchestrator / implementer). Supplies
   *  the lane's role block while set. */
  pollyBuiltinRole: 'orchestrator' | 'implementer' | null;
  /** spec 164: while a lane serves as a Polly implementer it auto-accepts
   *  permissions (`permissionMode = 'bypass'`). This stashes the user's own mode
   *  so `clearPollyBuiltinRole` can restore it; null when not enlisted. */
  pollySavedPermissionMode: 'normal' | 'acceptEdits' | 'bypass' | null;
  /** spec 167: built-in Debby role overlay (orchestrator / head). Heads are
   *  plain responders; unlike Polly implementers this never changes permissions. */
  debbyBuiltinRole: DebbyBuiltinRole | null;
  /** spec 195: built-in Salty role overlay (orchestrator / model-tiered executor).
   *  Mutually exclusive with the Polly/Debby overlays. */
  saltyBuiltinRole: SaltyRole | null;
  /** spec 195: stashes the user's own permission mode while a lane serves as a
   *  bypassed Salty executor (mechanical/codex-peer), mirroring
   *  `pollySavedPermissionMode`; null when not enlisted. */
  saltySavedPermissionMode: 'normal' | 'acceptEdits' | 'bypass' | null;
  /** spec 130: lane participates in attention-triage audit. Attention tools are
   *  default-on for every harness-memory-capable lane; this flag now drives local
   *  audit/UI behavior rather than MCP tool visibility. */
  triageEquipped: boolean;
  /** spec 128: set when this lane flagged ≥1 judgement item during the current
   *  turn; read at busy→idle to classify the turn as flagged vs silent. */
  flaggedThisTurn: boolean;
  /** spec 136: prompts the user submitted while the lane was busy. FIFO — the
   *  head drains first on the next idle transition. Capped at PROMPT_QUEUE_MAX. */
  queuedPrompts: QueuedPrompt[];
  /** spec 199: timestamp of the first unacknowledged session/cancel of the
   *  current turn; null when no cancel is outstanding. Survives the
   *  busy ↔ needs_permission flap (same turn); cleared when the turn ends. */
  cancelRequestedAt: number | null;
  /** spec 199: true once CANCEL_ESCALATION_MS elapsed with the cancel still
   *  unacknowledged — the next Ctrl+C force-restarts (and resumes) the lane. */
  cancelUnacked: boolean;
  /** spec 199: pending escalation timer handle; null when disarmed. */
  cancelEscalationTimer: number | null;
}

/** spec 178: GitHub issue-fixing. A binding between a GitHub issue and the lane
 *  fixing it. Lives in a harness-level map keyed by `issueKey`, persisted to disk
 *  so it survives a Krypton restart (the lane process does not). `phase/summary/
 *  prUrl` are lane self-reported via the `issue_progress` MCP tool. */
export type IssuePhase =
  | 'investigating' | 'fixing' | 'testing'
  | 'review' | 'pr_opened' | 'done' | 'blocked';

export interface IssueBinding {
  issueKey: string; // canonical id: "owner/repo#123"
  issueUrl: string;
  repo: string; // "owner/repo"
  number: number;
  title: string;
  harnessId: string;
  laneId: string;
  laneDisplayName: string;
  dispatchedAt: number;
  phase?: IssuePhase;
  summary?: string;
  prUrl?: string;
  updatedAt: number;
}

/** spec 194: one shared working ticket per harness — reference context for every
 *  lane, NOT an assignment and NOT an `IssueBinding` (single-owner progress
 *  semantics stay with the binding). Persisted like issue bindings; the frontend
 *  is the state authority (ADR-0007). */
export interface ActiveWorkTicket {
  issueKey: string; // canonical "owner/repo#123"
  issueUrl: string;
  repo: string; // "owner/repo"
  number: number;
  title: string; // issueKey until the background `gh` enrich resolves
  state?: 'open' | 'closed';
  labels?: string[];
  fetchedAt: number;
  sourceUpdatedAt?: string; // GitHub updatedAt — staleness signal
  revision: number; // bumped on every set/refresh of the same issue
}

/** spec 238: project-local ticket workflow state. GitHub remains optional. */
export type LocalTicketStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

export interface GithubTicketReference {
  issueKey: string;
  issueUrl: string;
  repo: string;
  number: number;
  title: string;
  state?: 'open' | 'closed';
  labels?: string[];
  fetchedAt: number;
  sourceUpdatedAt?: string;
}

export interface TicketAnalysisSummary {
  relativePath: string;
  markdownCount: number;
  attachmentCount: number;
  updatedAt: number;
}

export interface TicketResource {
  name: string;
  relativePath: string;
  sizeBytes: number;
  modifiedAt: number;
}

/** Spec 342: one issue verb's latest completed run, keyed by verb in `ticket.json`. */
export interface TicketActionRun {
  at: number;
  laneDisplayName: string;
}

export interface LocalTicketSummary {
  schemaVersion: 1;
  id: string;
  title: string;
  status: LocalTicketStatus;
  createdAt: number;
  updatedAt: number;
  contextRevision: number;
  lastProgressSummary?: string;
  lastProgressAt?: number;
  github?: GithubTicketReference;
  relativePath: string;
  contextExcerpt?: string;
  resourceCount: number;
  analysis?: TicketAnalysisSummary;
  /** Spec 342: absent until the first completed action. */
  actions?: Record<string, TicketActionRun>;
}

export interface LocalTicketDetail extends LocalTicketSummary {
  contextMarkdown: string;
  resources: TicketResource[];
}

export interface ActiveTicketPointer {
  schemaVersion: 2;
  ticketId: string;
  activatedAt: number;
}

export interface TicketWorkerBinding {
  ticketId: string;
  laneId: string;
  laneDisplayName: string;
  assignedAt: number;
}

/** Bounded, read-only projection of the docked Ticket Panel for control clients. */
export interface ActiveTicketSnapshot {
  harnessId: string;
  ticket: null | {
    id: string;
    title: string;
    status: LocalTicketStatus;
    github: null | {
      issueKey: string;
      issueUrl: string;
      repo?: string;
      number?: number;
      state?: string;
    };
    worker: null | { laneDisplayName: string };
    contextExcerpt: string | null;
    resourceCount: number;
    resources: Array<{ name: string; sizeBytes: number }>;
    analysis: null | { markdownCount: number; attachmentCount: number };
    lastProgressSummary: string | null;
    actions?: Readonly<Record<TicketDockAction, DockActionState>> | null;
  };
}

/** spec 419: control-API ticket picker list reply. */
export interface TicketListReply {
  harnessId: string;
  source: 'local' | 'github';
  rows: TicketPickerRow[];
}

/** spec 419: control-API ticket picker select / action reply. */
export interface TicketSelectReply {
  snapshot: ActiveTicketSnapshot;
  action: TicketPickerAction;
  started: boolean;
}

/** spec 419: control-API ticket dock issue action reply. */
export interface TicketActionReply {
  started: boolean;
  verb: TicketDockAction;
  lane: string;
  ticketId: string;
}

/** spec 419: control-API built-in `#ticket` command reply. */
export interface TicketCommandReply {
  message: string;
  snapshot: ActiveTicketSnapshot;
}

/** spec 194/238: one row in the `#ticket` picker. */
export interface TicketPickerRow {
  kind: 'local' | 'github' | 'unavailable';
  ticketId?: string;
  number?: number;
  title: string;
  labels: string[];
  state: 'open' | 'closed' | LocalTicketStatus;
  updatedAt?: string;
  url?: string;
}

/** spec 178: the snapshot any surface pulls for one issue — the persisted binding
 *  merged with the live lane status. Refresh-safe: a browser reload re-pulls this. */
export interface IssueStatusSnapshot {
  bound: boolean;
  binding?: IssueBinding;
  laneStatus?: string;
  lastMessage?: string;
  pendingPermissions?: number;
  attention?: number;
}

/** spec 136: one user prompt captured while the lane was busy, awaiting drain. */
/** spec 278: what a busy lane does with a submitted prompt — 'steer' sends it
 *  into the running turn when the adapter supports that; 'queue' always queues. */
export type PromptDelivery = 'steer' | 'queue';

export interface QueuedPrompt {
  /** Trimmed prompt text as submitted. */
  text: string;
  /** Frozen snapshot of staged images at enqueue (isolated from later composer edits). */
  images: StagedImage[];
  /** spec 415: staged non-image files attached to a queued prompt. */
  files?: StagedFile[];
  /** Lane display names resolved via parseMentionFanOut AT ENQUEUE (empty if not a
   *  mention); drives the →lane row tag without re-parsing at render. */
  mentionTargets: string[];
  /** Frozen trusted origin; a queued Telegram turn keeps its one-turn bypass. */
  telegramCaller?: TelegramControlCaller;
  /** spec 280: the live voice delegation this prompt answers; the turn that
   *  consumes it reports its progress and final text back to that delegation. */
  liveDelegationId?: string;
  /** spec 372: prompt-dialog text — a leading `@` is a file path, so the drain
   *  skips lane-mention fan-out. */
  literal?: true;
}

export interface TranscriptScrollAnchor {
  msgId: string;
  offsetTop: number;
}

export interface SessionPickerState {
  open: boolean;
  phase: 'sessions' | 'backend' | 'loading' | 'error';
  backendCursor: number;
  sessionCursor: number;
  backendId: string | null;
  probeClient: AcpClient | null;
  initInfo: LaneInit | null;
  capabilities: AcpSessionCapabilities | null;
  sessions: AcpSessionInfo[];
  nextCursor: string | null;
  error: string | null;
}
