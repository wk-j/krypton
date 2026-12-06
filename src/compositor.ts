// Krypton — Compositor
// Manages terminal windows: creation, destruction, layout, focus, resize, move.

import { invoke } from './profiler/ipc';
import { collector } from './profiler/metrics';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

import { BackgroundStore } from './backgrounds/store';
import { WorkspaceBackground } from './backgrounds/renderer';
import { PermissionBackgroundController } from './backgrounds/permission-controller';
import { setCssVars } from './util/css-vars';
import { paneContentHoldsFocus } from './content-focus';
import { installClusterCellRendering } from './xterm-cluster-cells';
import { installDomCharMeasure } from './xterm-char-measure';
import { installInlineImages } from './xterm-images';

import {
  WindowId,
  SessionId,
  TabId,
  PaneId,
  WindowBounds,
  KryptonWindow,
  LayoutMode,
  ContentView,
  PaneContentType,
  QuickTerminalAnimation,
  QuickTerminalConfig,
  DEFAULT_QUICK_TERMINAL_CONFIG,
  Tab,
  Pane,
  PaneNode,
  SplitDirection,
  type ProgressEvent,
  type ProcessChangedEvent,
  type ProcessInfo,
  type ProcessCandidate,
  type CapturedImage,
  type ScrollState,
  type StagePlacement,
  type StageState,
  type WorkspaceRef,
} from './types';
import {
  autoTile,
  clockwiseWindowOrder,
  focusTile,
  resolveFocusLayout,
  resolveGridSlot,
} from './layout';
import {
  adjustColumnWidth,
  adjustWindowHeight,
  applyScrollCamera,
  boundsForPack,
  clampScrollCamera,
  columnsFromWindowOrder,
  consumeOrExpel,
  cyclePresetWidth,
  DEFAULT_SCROLL_LAYOUT,
  findWindowInStrip,
  insertColumnAfter,
  moveScrollColumn,
  nextInStripOrder,
  packColumns,
  parseCenterMode,
  removeWindowFromStrip,
  reorderScrollWindow,
  stripOrder,
  syncScrollColumns,
  usableViewport,
  type ScrollLayoutConfig,
} from './scroll-layout';
import {
  computeStageLayout,
  defaultStageFrame,
  focusStage,
  rotateStageOrder,
  syncStageOrder,
} from './stage-layout';
import {
  WHEEL_LIVE_SLOTS,
  computeWheelFrame,
  wheelItemKey,
  wheelLabel,
  wheelSchematic,
  wheelTextSilhouette,
  wrapWheelIndex,
  type WheelItem,
  type WheelLine,
  type WheelPaneNode,
} from './wheel-layout';
import { wheelEyeText } from './wheel-eye';
import { WheelRail } from './wheel-rail';
import { applySplitFlex, mountPaneTree } from './pane-tree-dom';
import { clampSplitRatio, findResizableSplit, findSplitByElement, nearestSplit, ratioFromPointer } from './pane-split';
import type { MarkdownContentView } from './markdown-view';
import type { CommitBrowserView, GitLogPage } from './commit-browser-view';
import { AnimationEngine, BoundsSnapshot, type StageTransitionLayer } from './animation';
import { SoundEngine } from './sound';
import { ShaderEngine } from './shaders';
import type { ShaderPreset } from './shaders';
import type { KryptonConfig, TabsConfig, ShaderConfig, KeyboardOverlayConfig, InlineAiConfig, NativeOutputConfig } from './config';
import type { InlineAcpConversation, InlineAcpSession } from './inline-ai-session';
import type { CommitExplainer } from './commit-explainer';
import type { InlineAIOverlay } from './inline-ai';
import { InlineFollowUp } from './inline-ai-follow-up';
import { closeInlineRemote, inlineRemoteMcpServers, openInlineRemote, type InlineRemote, type Osc7Report } from './inline-ai-remote';
import { ShellCommandLog, buildTerminalContext, parseOsc133, type BufferReader, type Osc133, type TerminalContextSnapshot } from './terminal-context';
import { NativeOutputLayer } from './native-output/layer';
import type { NativeGitStatusRaw } from './native-output/git-status';
import { applyComposerBloomSettings } from './acp/harness-composer-bloom';
import { setWordAutocompleteEnabled } from './acp/word-predict';
import { refreshLessons, setLessonsEnabled } from './acp/lessons';
import { refreshSvgFencePreviews } from './acp/harness-svg-fence';
import { openAcpWireProfiler, type AcpWireMode } from './acp/acp-wire';
import { DEFAULT_SHADER_CONFIG, loadConfig } from './config';
import { loopbackPath, openLoopback } from './loopback-open';
import { effectiveBackdropAlpha, type FrontendThemeEngine } from './theme';
import { ExtensionManager } from './extensions';
import type { ExtensionHost } from './extensions';
import { DashboardManager } from './dashboard';
import type { ClaudeHookManager } from './claude-hooks';
import type { RemoteHarnessWorkspace } from './acp/remote-harness-picker';
import { installPerspectiveMouseFix } from './perspective-fix';
import { FireController, type FireTrigger } from './fire';
import { ProgressGauge } from './progress-gauge';
import {
  PROGRAM_STATUS_QUERY_REPLY,
  ProgramStatusStore,
  isAttentionState,
  parseProgramStatus,
  programStatePriority,
  programStatusLabel,
  programStatusSentence,
  type ProgramStatusSummary,
} from './program-status';
import { probeRemoteCwd, type SshConnectionInfo } from './ssh-session';
import { WebviewContentView } from './webview-view';
import { usageStore, type ProviderUsageSummary, type UsageProvider } from './usage-store';
import {
  capLaneMarks,
  laneDropCap,
  laneNumber,
  laneStripKey,
  laneStripLabel,
  type HarnessLaneMark,
} from './window-footer-lanes';
import { projectBadge, type ProjectBadge } from './window-footer-project';
import { nextTitleLabel } from './window-title-label';
import { syncTitlebarToggles } from './titlebar-toggles';
import { syncTitlebarStatus } from './titlebar-status';
import { diffStatBadge, type DiffStatBadge } from './window-footer-diff-stat';
import { diffStatKey, diffStatStore, type DiffStatSource } from './diff-stat-store';
import type { ViewBus } from './view-bus';
import { SYSTEM_SOURCE, type ViewAddress } from './view-bus-types';
import {
  listHarnessEntries,
  resolveDisplayName,
  harnessEntry,
} from './acp/harness-directory';
import { getHomeLikePrefix } from './acp/harness-format';
import type {
  DiffReviewBatch,
  DiffReviewSendResult,
  DiffReviewTargets,
  ReviewBundle,
  ReviewPriorityRange,
  ReviewPrioritySnapshot,
  ReviewResponse,
  ReviewResponseSendResult,
} from './acp/types';
import type { ReviewThread, ReviewThreadVerdict } from './acp/review-thread';
import { keyHintNodes } from './ui/kbd';
import {
  WORKSPACE_SNAPSHOT_VERSION,
  planWorkspaceRecovery,
  type WorkspaceBootstrap,
  type WorkspacePaneSnapshot,
  type WorkspaceSnapshot,
  type WorkspaceWindowSnapshot,
} from './workspace-recovery';

interface AcpLanePeekCommands {
  showLanePeek(): void;
  hideLanePeek(): void;
  unlockLanePeek(): void;
  peekLaneByDelta(delta: number): void;
  activatePeekedLane(): void;
  cyclePeekHeatMetric(): void;
  cyclePeekHeatWindow(): void;
  togglePeekHeatDetail(): void;
}

export interface FocusedWorkspaceSummary {
  viewId: string | null;
  role: PaneContentType | 'quick_terminal' | null;
  title: string;
  cwd: string | null;
  windows: number;
  tabs: number;
  panes: number;
}

function hasAcpLanePeekCommands(value: ContentView | null | undefined): value is ContentView & AcpLanePeekCommands {
  return !!value
    && typeof (value as Partial<AcpLanePeekCommands>).showLanePeek === 'function'
    && typeof (value as Partial<AcpLanePeekCommands>).hideLanePeek === 'function'
    && typeof (value as Partial<AcpLanePeekCommands>).unlockLanePeek === 'function'
    && typeof (value as Partial<AcpLanePeekCommands>).peekLaneByDelta === 'function'
    && typeof (value as Partial<AcpLanePeekCommands>).activatePeekedLane === 'function'
    && typeof (value as Partial<AcpLanePeekCommands>).cyclePeekHeatMetric === 'function'
    && typeof (value as Partial<AcpLanePeekCommands>).cyclePeekHeatWindow === 'function'
    && typeof (value as Partial<AcpLanePeekCommands>).togglePeekHeatDetail === 'function';
}

function webviewTitleForUrl(url: string): string {
  try {
    const u = new URL(url);
    return `WEB // ${u.hostname}`;
  } catch {
    return 'WEB // ?';
  }
}

/** Helix's `path:line:col` open argument; the column defaults to 1. Shared by
 *  the new-tab and open-to-side paths so both land on the same position. */
function helixFileArg(path: string, line?: number | null, col?: number | null): string {
  return line !== undefined && line !== null ? `${path}:${line}:${col ?? 1}` : path;
}

/** Replace the alpha channel of an rgba() color string.
 *  e.g. replaceAlpha('rgba(6, 10, 18, 0.5)', 0.8) → 'rgba(6, 10, 18, 0.8)' */
function replaceAlpha(rgba: string, alpha: number): string {
  const m = rgba.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (m) {
    return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})`;
  }
  return rgba;
}

/** Custom key event handler for xterm.js — set by InputRouter */
type CustomKeyHandler = (e: KeyboardEvent) => boolean;

/** Terminal + addons for Quick Terminal (which has no tab/pane structure) */
interface TerminalInstance {
  terminal: Terminal;
  fitAddon: FitAddon;
}

/** Reverse lookup: session ID -> where it lives */
interface SessionLocation {
  windowId: WindowId;
  tabId: TabId;
  paneId: PaneId;
}

interface StageVisualSnapshot {
  bounds: WindowBounds;
  opacity: number;
  filter: string;
  visible: boolean;
}

interface CreateWindowOptions {
  restoring?: boolean;
}

export interface WorkspaceRestoreResult {
  reattachedSessions: number;
  missingSessions: number;
  lostContentViews: number;
  orphanSessions: number;
}

interface RestoreCounters {
  reattachedSessions: number;
  missingSessions: number;
  lostContentViews: number;
}

/**
 * Abbreviate an absolute path for display in the title bar.
 * - Replaces $HOME with ~
 * - If deeper than 2 levels, shows .../parent/leaf
 * - Max length capped at 40 chars
 */
function abbreviatePath(fullPath: string): string {
  let p = fullPath;
  // Replace home dir with ~ (detect /Users/xxx or /home/xxx prefix)
  const homeMatch = p.match(/^(\/Users\/[^/]+|\/home\/[^/]+)/);
  if (homeMatch) {
    p = '~' + p.slice(homeMatch[1].length);
  }
  // If too long, abbreviate middle segments
  const parts = p.split('/').filter(Boolean);
  if (parts.length > 3) {
    const prefix = p.startsWith('~') ? '' : '/';
    p = `${prefix}${parts[0]}/.../` + parts.slice(-2).join('/');
  }
  // Cap length
  if (p.length > 40) {
    p = '...' + p.slice(p.length - 37);
  }
  return p;
}

/** Fully transparent background for xterm.js canvas.
 *  The visual backdrop (tint + blur) is handled by the .krypton-window CSS
 *  background and backdrop-filter, which the browser composites every frame.
 *  Making the canvas background transparent ensures dynamic content behind
 *  the Tauri window (e.g. video wallpapers) is not frozen by a static
 *  canvas fill. */
const XTERM_TRANSPARENT_BG = 'rgba(0, 0, 0, 0)';

/** xterm.js built-in theme fallback (used when theme engine not yet initialized) */
const DEFAULT_TERMINAL_THEME: Record<string, string> = {
  background: XTERM_TRANSPARENT_BG,
  foreground: '#b0c4d8',
  cursor: '#0cf',
  cursorAccent: '#0a0a0f',
  selectionBackground: 'rgba(26, 58, 92, 0.6)',
  selectionForeground: '#ffffff',
  black: '#0a0a0f',
  red: '#ff3a5c',
  green: '#0cf',
  yellow: '#e8c547',
  blue: '#4a9eff',
  magenta: '#c77dff',
  cyan: '#0cf',
  white: '#b0c4d8',
  brightBlack: '#2a4a6c',
  brightRed: '#ff5c7a',
  brightGreen: '#33ddff',
  brightYellow: '#ffd866',
  brightBlue: '#6ab4ff',
  brightMagenta: '#d9a0ff',
  brightCyan: '#33ddff',
  brightWhite: '#ffffff',
};

/** Cyberpunk accent color palette for per-window coloring */
export interface AccentColor {
  name: string;
  hex: string;
  rgb: string; // "r, g, b" for rgba() usage
}

const ACCENT_PALETTE: AccentColor[] = [
  { name: 'cyan',    hex: '#00ccff', rgb: '0, 204, 255' },
  { name: 'magenta', hex: '#c77dff', rgb: '199, 125, 255' },
  { name: 'amber',   hex: '#e8c547', rgb: '232, 197, 71' },
  { name: 'green',   hex: '#39ff7f', rgb: '57, 255, 127' },
  { name: 'violet',  hex: '#7b61ff', rgb: '123, 97, 255' },
  { name: 'orange',  hex: '#ff8c42', rgb: '255, 140, 66' },
  { name: 'pink',    hex: '#ff5c8a', rgb: '255, 92, 138' },
  { name: 'teal',    hex: '#2dd4bf', rgb: '45, 212, 191' },
  { name: 'gold',    hex: '#fbbf24', rgb: '251, 191, 36' },
  { name: 'red',     hex: '#ff3a5c', rgb: '255, 58, 92' },
];

/** Minimum window dimensions */
const MIN_WIDTH = 200;
const MIN_HEIGHT = 120;

/** Counters for unique IDs */
let windowIdCounter = 0;
let tabIdCounter = 0;
let paneIdCounter = 0;

function nextWindowId(): WindowId {
  return `win-${windowIdCounter++}`;
}

function nextTabId(): TabId {
  return `tab-${tabIdCounter++}`;
}

function nextPaneId(): PaneId {
  return `pane-${paneIdCounter++}`;
}

export class Compositor {
  private windows: Map<WindowId, KryptonWindow> = new Map();
  private readonly backgroundStore = new BackgroundStore();
  private backgroundRenderer: WorkspaceBackground | null = null;
  private backgroundUnsubscribe: (() => void) | null = null;
  private backgroundPermissionActive = false;
  private backgroundsOpening: Promise<void> | null = null;
  private readonly backgroundPermissions = new PermissionBackgroundController((active) => {
    this.backgroundPermissionActive = active;
    void this.backgroundRenderer?.update(this.backgroundStore.state, active);
  });
  private sessionMap: Map<SessionId, SessionLocation> = new Map();
  /** pty-output bytes that arrived before sessionMap/qtSessionId was registered.
   *  Backend reader thread starts emitting before `spawn_pty` returns, so DA1
   *  query bytes from a fast-starting shell can race the IPC reply. Drained by
   *  flushPendingPtyOutput once the route is known. */
  private pendingPtyOutput: Map<SessionId, Uint8Array[]> = new Map();
  private pendingExitedSessions: Set<SessionId> = new Set();
  private handledExitedSessions: Set<SessionId> = new Set();
  private focusedWindowId: WindowId | null = null;
  /** ID of the dedicated AI agent window (at most one at a time) */
  private workspace: HTMLElement;
  private readonly stagePointerDownHandler = (event: MouseEvent): void => {
    this.handleStagePointerDown(event);
  };
  private onFocusChangeCallbacks: Array<(id: WindowId | null) => void> = [];
  private onRelayoutCallbacks: Array<() => void> = [];
  /** Global ViewBus, captured in attachToBus; passed to views that publish
   * system-level signals (e.g. the ACP harness attention count). */
  private bus: ViewBus | null = null;
  private customKeyHandler: CustomKeyHandler | null = null;
  private layoutMode: LayoutMode = LayoutMode.Focus;
  /** Visual order of window IDs after the last Focus layout relayout.
   *  Index 0 = left (main) column, 1..N = top-to-bottom right stack. */
  private focusVisualOrder: WindowId[] = [];
  /** Ordered list of window IDs from front (index 0) to back in Depth layout. */
  private depthOrder: WindowId[] = [];
  /** niri-style strip (spec 241). Meaningful only while layoutMode === Scroll. */
  private scrollState: ScrollState = { columns: [], cameraX: 0 };
  private scrollConfig: ScrollLayoutConfig = { ...DEFAULT_SCROLL_LAYOUT };
  private scrollPrevFocusCol = 0;
  /** Active window + recent-window ring (spec 245). */
  private stageState: StageState = {
    order: [],
    frame: { x: 0, y: 0.05, width: 0.78, height: 0.9 },
  };
  private stageFrameInitialized = false;
  private stageTransitionVersion = 0;
  /** Arc navigation rail (spec 272); created lazily while layoutMode === Wheel. */
  private wheelRail: WheelRail | null = null;
  private wheelTransitionVersion = 0;
  /** Pending card refreshes after PTY output, one per window (spec 272). */
  private wheelRefreshTimers = new Map<WindowId, ReturnType<typeof setTimeout>>();
  /** True while an overlay mode has every webview suspended. Wheel activation
   *  must not resume a webview underneath that overlay. */
  private webviewsSuspended = false;
  /** When a window is maximized, store its ID here. Only one window can be maximized at a time. */
  private maximizedWindowId: WindowId | null = null;
  /** The snapshot lives in the Rust process so it survives a WebContent death,
   *  but disappears with a true application exit. */
  private workspacePersistenceEnabled = false;
  private workspaceSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastWorkspaceSnapshotJson = '';
  private workspaceSaveChain: Promise<void> = Promise.resolve();
  private restoredQuickTerminalSessionId: number | null = null;
  /** Animation engine for layout transitions and window effects */
  private animation: AnimationEngine = new AnimationEngine();
  /** Sound engine for procedural sound effects */
  private sound: SoundEngine = new SoundEngine();

  // ─── Per-Window Accent Colors ──────────────────────────────────────
  /** Maps window ID to its assigned palette index */
  private windowColorIndex: Map<WindowId, number> = new Map();
  /** Set of palette indices currently in use */
  private usedColorIndices: Set<number> = new Set();
  /** Windows whose accent the user picked explicitly (spec 304). Value is an
   *  `ACCENT_PALETTE` entry name; the auto-allocated index stays reserved
   *  underneath so "Auto" is a one-line revert. */
  private accentPicks: Map<WindowId, string> = new Map();

  // ─── Theme Engine ─────────────────────────────────────────────────
  /** Reference to the frontend theme engine (set via setThemeEngine) */
  private themeEngine: FrontendThemeEngine | null = null;

  // ─── Claude Hook Manager ────────────────────────────────────────
  private claudeHookManager: ClaudeHookManager | null = null;

  // ─── Config-backed settings ──────────────────────────────────────
  /** xterm.js theme — built-in default, overridable by config theme.colors */
  private terminalTheme: Record<string, string> = { ...DEFAULT_TERMINAL_THEME };
  /** Font family for terminals */
  private fontFamily = "'Mononoki Nerd Font Mono', 'JetBrains Mono', 'Fira Code', monospace";
  /** Font size for terminals */
  private fontSize = 14;
  /** Line height for terminals */
  private lineHeight = 1.2;
  /** Scrollback lines */
  private scrollbackLines = 10000;
  /** Cursor style */
  private cursorStyle: 'block' | 'underline' | 'bar' = 'block';
  /** Cursor blink */
  private cursorBlink = true;
  /** Pixels per arrow key step in resize/move mode */
  private stepSize = 20;
  /** Window gap in pixels — space between tiled windows (`[workspaces] gap`) */
  private windowGap = 6;
  /** False until the first applyConfig(); later applies are hot reloads. */
  private configApplied = false;
  /** Config-driven window backdrop opacity (overrides theme alpha) */
  private configOpacity: number | null = null;

  // ─── Tabs Config ─────────────────────────────────────────────────
  private tabsConfig: TabsConfig = {
    always_show_tabbar: false,
    default_split: 'vertical',
    close_window_on_last_tab: true,
  };

  // ─── Shader Engine ──────────────────────────────────────────────
  private shaderEngine: ShaderEngine = new ShaderEngine();
  private shaderConfig: ShaderConfig = { ...DEFAULT_SHADER_CONFIG };

  // ─── Progress Tracking (OSC 9;4) ─────────────────────────────────
  private progressGauge!: ProgressGauge;

  // ─── Program Status (OSC 7501, spec 284) ──────────────────────────
  /** Per-pane OSC 7501 records. Every terminal pane reports into it; chrome,
   *  footer and `Leader !` read it back. */
  readonly programStatus = new ProgramStatusStore((viewId, _prev, next) =>
    this.handleProgramStatusChange(viewId, next));

  // ─── Program-Status Fire (specs 362, 391) ────────────────────────
  /** Opt-in workspace fire, lit from the same per-window aggregate `paintProgramStatus` shows. */
  private readonly fire: FireController;

  // ─── Quick Terminal State ─────────────────────────────────────────
  private qtConfig: QuickTerminalConfig = { ...DEFAULT_QUICK_TERMINAL_CONFIG };
  /** The Quick Terminal DOM element (null until first show) */
  private qtElement: HTMLElement | null = null;
  /** xterm.js terminal instance for Quick Terminal */
  private qtTerminal: TerminalInstance | null = null;
  /** PTY session ID for Quick Terminal */
  private qtSessionId: number | null = null;
  /** Whether the Quick Terminal is currently visible */
  private qtVisible = false;
  /** Previously focused workspace window ID (restored when QT hides) */
  private qtSavedFocusId: WindowId | null = null;
  /** Whether the Quick Terminal has been lazily initialized */
  private qtInitialized = false;

  /** Context extension manager for process-aware widgets */
  private extensions: ExtensionManager;

  /** Dashboard overlay manager */
  private dashboards: DashboardManager = new DashboardManager();

  /** Profiler HUD overlay (lazy-created on first toggle) */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private profilerHud: any = null;

  /** Keyboard overlay (spec 271) — lazy-imported on first show */
  private keyboardOverlay: import('./keyboard-overlay').KeyboardOverlay | null = null;
  private keyboardOverlayLoading: Promise<import('./keyboard-overlay').KeyboardOverlay> | null = null;
  private keyboardOverlayConfig: KeyboardOverlayConfig | null = null;
  private workspaceFooterVisible = true;

  /** Active inline AI overlay (at most one) */
  private inlineAI: InlineAIOverlay | null = null;
  /** spec 335: the follow-up watching the last accepted Cmd+K command. At most
   *  one: the backend keeps a single ACP session, so any Cmd+K ends it. */
  private inlineFollowUp: InlineFollowUp<InlineAIOverlay> | null = null;
  /** spec 335: the router's Cmd+K path, for a click on a follow-up chip. */
  private inlineAIOpener: (() => void) | null = null;
  /** spec 333: the warm ACP backend behind Inline AI, created on first Cmd+K
   *  and kept for the app's lifetime (Rust kills it on exit). */
  private inlineAcp: InlineAcpSession | null = null;
  /** Spec 376: Commit Browser explainer jobs, created on first open and kept
   *  for the app's lifetime so jobs outlive the browser. */
  private explainer: CommitExplainer | null = null;
  /** `[inline_ai]` from the last applied config; read at every Cmd+K. Set by
   *  `applyConfig`, which runs before any terminal pane exists. */
  private inlineAiConfig!: InlineAiConfig;
  /** Basename of `[shell] program`, for the Inline AI context header (spec 334). */
  private shellName: string | null = null;
  /** spec 334: OSC 133 command records per terminal; dies with the terminal. */
  private readonly shellLogs = new WeakMap<Terminal, ShellCommandLog>();
  /** spec 335/336: the kind of each terminal's latest OSC 133 event. A watch is
   *  armed only after a prompt (`A`): then the shell in front sends OSC 133,
   *  which is not so while a local fish runs `ssh` into a host that sends none. */
  private readonly osc133Last = new WeakMap<Terminal, Osc133['kind']>();
  /** spec 336: the latest OSC 7 report per PTY session (local reports too). */
  private readonly osc7BySession = new Map<SessionId, Osc7Report>();
  /** spec 336: the current conversation's SSH host channel; null for a local pane. */
  private inlineRemote: Promise<InlineRemote> | null = null;
  /** The current conversation's pane shell: local, the host's `$SHELL`, or unknown. */
  private inlineShell: string | null = null;
  /** spec 351: `[native_output]` from the last applied config; read per finished command. */
  private nativeOutputConfig: NativeOutputConfig = { enabled: true, default_view: 'native' };
  /** spec 351: the native output layer of each terminal pane; dies with the terminal. */
  private readonly nativeOutput = new WeakMap<Terminal, NativeOutputLayer>();

  /** Latest foreground process per session, populated from process-changed events.
   *  Used by findSessionsByProcess() for the Smart Prompt Dialog. */
  private processBySession: Map<SessionId, ProcessInfo> = new Map();
  private usageUnsubscribeByWindow = new Map<WindowId, () => void>();
  private usageProvidersUnsubscribeByWindow = new Map<WindowId, () => void>();
  /** spec 218: per-window subscription to the focused view's lane roster. */
  private laneMarksUnsubscribeByWindow = new Map<WindowId, () => void>();
  /** spec 320: per-window subscription to the focused view's titlebar toggles. */
  private titlebarTogglesUnsubscribeByWindow = new Map<WindowId, () => void>();
  /** spec 247: per-window subscription to the focused view's titlebar status badge. */
  private titlebarStatusUnsubscribeByWindow = new Map<WindowId, () => void>();
  /** spec 218: `laneStripKey` of each window's rendered strip; skips no-op rebuilds. */
  private laneStripKeyByWindow = new Map<WindowId, string>();
  /** spec 219: each window's rendered project badge; skips no-op repaints. */
  private projectBadgeKeyByWindow = new Map<WindowId, string>();
  /** spec 220: per-window subscription to the diff-stat poll of its repo. */
  private diffStatUnsubscribeByWindow = new Map<WindowId, () => void>();
  /** spec 220: the `diffStatKey` each window's rail is currently reporting on
   *  (null: no repo). Also the staleness guard for the async root resolution. */
  private diffStatSourceByWindow = new Map<WindowId, string | null>();
  /** spec 220: each window's rendered counts; skips no-op repaints, which is
   *  what keeps a poll that finds no change from touching the DOM at all. */
  private diffStatKeyByWindow = new Map<WindowId, string>();

  /** Callbacks invoked after config reload with the fresh config */
  private onConfigReloadCallbacks: Array<(config: KryptonConfig) => void> = [];

  constructor(workspace: HTMLElement) {
    this.workspace = workspace;
    this.fire = new FireController(workspace, Compositor.FOOTER_HEIGHT);
    this.progressGauge = new ProgressGauge({
      getWindowElement: (windowId) => this.windows.get(windowId)?.element ?? null,
      getQuickTerminalElement: () => this.qtElement,
      getWindowDisplaySession: (windowId) => this.getWindowDisplaySession(windowId),
    });
    this.setupResizeHandler();
    this.setupPtyListeners();
    this.workspace.addEventListener('mousedown', this.stagePointerDownHandler, true);

    // Initialize extension manager with host callbacks
    const host: ExtensionHost = {
      findPaneBySessionId: (sessionId) => this.findPaneBySessionId(sessionId),
      refitPane: (paneId) => this.refitPaneById(paneId),
    };
    this.extensions = new ExtensionManager(host);
    this.extensions.start();

    // Wire dashboard manager to restore terminal focus on close
    this.dashboards.onRefocus(() => this.refocusTerminal());

    // Track foreground process per session for Smart Prompt Dialog targeting
    void listen<ProcessChangedEvent>('process-changed', (event) => {
      const { session_id, process } = event.payload;
      if (process) {
        this.processBySession.set(session_id, process);
      } else {
        this.processBySession.delete(session_id);
      }
    });
  }

  /** Spec 395: preferences are independent of config/themes and recovery. */
  async initializeBackgrounds(): Promise<void> {
    if (this.backgroundRenderer) return;
    const parent = this.workspace.parentElement;
    if (!parent) return;
    this.backgroundRenderer = new WorkspaceBackground(parent, this.workspace, (message) => this.showNotification(message));
    let previous = this.backgroundStore.state;
    this.backgroundUnsubscribe = this.backgroundStore.subscribe(() => {
      const state = this.backgroundStore.state;
      if (previous === state) return;
      previous = state;
      const reset = state.active.source.kind === 'desktop' && !state.permissionRule.enabled;
      void this.backgroundRenderer?.update(state, this.backgroundPermissionActive, reset);
    });
    window.addEventListener('pagehide', () => this.disposeBackgrounds(), { once: true });
    try { await this.backgroundStore.refresh(); }
    catch (error) { console.warn('[Backgrounds] Desktop fallback:', error); }
    await this.backgroundRenderer.update(this.backgroundStore.state, this.backgroundPermissionActive, true);
  }

  private disposeBackgrounds(): void {
    this.backgroundUnsubscribe?.();
    this.backgroundUnsubscribe = null;
    this.backgroundPermissions.dispose();
    this.backgroundRenderer?.dispose();
    this.backgroundRenderer = null;
  }

  /** Apply loaded config to compositor settings. Call before creating windows. */
  applyConfig(config: KryptonConfig): void {
    // Font
    const families = Array.isArray(config.font.family)
      ? config.font.family
      : [config.font.family as unknown as string];
    const userFamilies = families.map((f) => `'${f}'`).join(', ');
    this.fontFamily = `${userFamilies}, 'Fira Code', 'Cascadia Code', monospace`;
    this.fontSize = config.font.size;
    this.lineHeight = config.font.line_height;

    // Expose cell height for CSS overlays (e.g. top-line glow)
    setCssVars(document.documentElement, {
      '--krypton-terminal-cell-height': `${this.fontSize * this.lineHeight}px`,
      '--krypton-font-family': this.fontFamily,
      '--krypton-font-size': `${this.fontSize}px`,
      '--krypton-chrome-font-size': `${Math.round(this.fontSize * 0.786)}px`,
      '--krypton-line-height': `${this.lineHeight}`,
      '--krypton-content-line-height': `${this.lineHeight}`,
      '--krypton-prose-line-height': `${this.lineHeight}`,
    });

    // Terminal
    this.scrollbackLines = config.terminal.scrollback_lines;
    this.cursorStyle = config.terminal.cursor_style;
    this.cursorBlink = config.terminal.cursor_blink;

    // Theme: if the theme engine is connected, use its xterm theme;
    // otherwise fall back to config-based color overrides.
    // The xterm canvas background is always fully transparent — the visual
    // backdrop (tint + blur) lives on .krypton-window via CSS, which the
    // browser composites every frame (required for dynamic wallpapers).
    if (this.themeEngine) {
      const xt = this.themeEngine.buildXtermTheme();
      xt.background = XTERM_TRANSPARENT_BG;
      this.terminalTheme = xt;
    } else {
      // Legacy fallback: merge config colors on top of hardcoded default
      const c = config.theme.colors;
      const theme: Record<string, string> = { ...DEFAULT_TERMINAL_THEME };
      if (c.foreground) theme.foreground = c.foreground;
      // background is always transparent — ignore config c.background for canvas
      if (c.cursor) theme.cursor = c.cursor;
      if (c.selection) theme.selectionBackground = c.selection;
      if (c.black) theme.black = c.black;
      if (c.red) theme.red = c.red;
      if (c.green) theme.green = c.green;
      if (c.yellow) theme.yellow = c.yellow;
      if (c.blue) theme.blue = c.blue;
      if (c.magenta) theme.magenta = c.magenta;
      if (c.cyan) theme.cyan = c.cyan;
      if (c.white) theme.white = c.white;
      if (c.bright_black) theme.brightBlack = c.bright_black;
      if (c.bright_red) theme.brightRed = c.bright_red;
      if (c.bright_green) theme.brightGreen = c.bright_green;
      if (c.bright_yellow) theme.brightYellow = c.bright_yellow;
      if (c.bright_blue) theme.brightBlue = c.bright_blue;
      if (c.bright_magenta) theme.brightMagenta = c.bright_magenta;
      if (c.bright_cyan) theme.brightCyan = c.bright_cyan;
      if (c.bright_white) theme.brightWhite = c.bright_white;
      this.terminalTheme = theme;
    }

    // Quick Terminal
    const qtAnim = config.quick_terminal.animation;
    const validAnims = ['slide', 'float', 'fade', 'glitch', 'none'] as const;
    this.qtConfig = {
      widthRatio: config.quick_terminal.width_ratio,
      heightRatio: config.quick_terminal.height_ratio,
      backdropBlur: config.quick_terminal.backdrop_blur,
      animationDuration: 200, // not yet in TOML, keep default
      animation: validAnims.includes(qtAnim as any) ? qtAnim as QuickTerminalAnimation : 'slide',
    };

    // Workspaces. The gap is the space between tiled windows and doubles as
    // the workspace edge inset (Grid/Scroll); clamped so a bad TOML value
    // cannot collapse or eat the viewport.
    this.windowGap = Math.max(0, Math.min(64, Math.round(config.workspaces.gap)));
    this.stepSize = config.workspaces.resize_step;

    // Default layout mode — startup only. A hot reload must not yank the user
    // out of the layout they cycled to with `Leader f`.
    if (!this.configApplied) {
      const layoutStr = config.workspaces.default_layout?.toLowerCase();
      if (layoutStr === 'grid') {
        this.layoutMode = LayoutMode.Grid;
      } else if (layoutStr === 'depth') {
        this.layoutMode = LayoutMode.Depth;
      } else if (layoutStr === 'scroll') {
        this.layoutMode = LayoutMode.Scroll;
      } else if (layoutStr === 'stage') {
        this.layoutMode = LayoutMode.Stage;
      } else if (layoutStr === 'wheel') {
        this.layoutMode = LayoutMode.Wheel;
      } else {
        this.layoutMode = LayoutMode.Focus;
      }
    }

    const scrollCfg = config.workspaces.scroll;
    this.scrollConfig = {
      defaultColumnWidth: scrollCfg?.default_column_width ?? DEFAULT_SCROLL_LAYOUT.defaultColumnWidth,
      defaultWindowHeight: scrollCfg?.default_window_height ?? DEFAULT_SCROLL_LAYOUT.defaultWindowHeight,
      presetColumnWidths: scrollCfg?.preset_column_widths?.length
        ? scrollCfg.preset_column_widths
        : DEFAULT_SCROLL_LAYOUT.presetColumnWidths,
      centerFocusedColumn: parseCenterMode(scrollCfg?.center_focused_column),
      alwaysCenterSingleColumn: scrollCfg?.always_center_single_column ?? true,
      minColumnPx: DEFAULT_SCROLL_LAYOUT.minColumnPx,
      minWindowPx: DEFAULT_SCROLL_LAYOUT.minWindowPx,
    };

    // Sound
    this.sound.applyConfig(config.sound);

    // Tabs
    if (config.tabs) {
      this.tabsConfig = config.tabs;
    }

    // Shaders
    if (config.shader) {
      this.shaderConfig = config.shader;
      this.shaderEngine = new ShaderEngine({
        fps_cap: config.shader.fps_cap,
        animate: config.shader.animate,
      });
    }

    // spec 252: live composer letter-afterimage tokens. Reload Config applies
    // them without restarting the harness view.
    applyComposerBloomSettings(document.documentElement, {
      enabled: config.acp_harness?.composer_bloom,
      durationMs: config.acp_harness?.composer_bloom_ms,
      trail: config.acp_harness?.composer_bloom_trail,
    });
    setWordAutocompleteEnabled(config.acp_harness?.word_autocomplete);
    setLessonsEnabled(config.acp_harness?.lessons);

    // Extensions — enable/disable context extensions
    if (config.extensions) {
      this.extensions.setEnabled(config.extensions.enabled);
    }

    // Fire — program states that set the workspace on fire, and their looks (specs 362, 363, 391)
    this.fire.configure(config.fire);
    for (const win of this.windows.values()) this.paintProgramStatus(win);

    // Visual — 3D perspective depth and tilt
    if (config.visual) {
      const depth = config.visual.perspective_depth;
      const tiltX = config.visual.perspective_tilt_x ?? 0;
      const tiltY = config.visual.perspective_tilt_y ?? 0;
      // Workspace uses the `perspective` property (accepts 'none'); the tilt
      // angles are mirrored on :root so perspective-fix can read them when no
      // workspace element is in scope.
      const perspProp = depth > 0 ? `${depth}px` : 'none';
      const tiltXVal = depth > 0 && tiltX !== 0 ? `${tiltX}deg` : '0deg';
      const tiltYVal = depth > 0 && tiltY !== 0 ? `${tiltY}deg` : '0deg';
      this.workspace.style.setProperty('--krypton-perspective', perspProp);
      this.workspace.style.setProperty('--krypton-perspective-tilt-x', tiltXVal);
      this.workspace.style.setProperty('--krypton-perspective-tilt-y', tiltYVal);
      const root = document.documentElement.style;
      root.setProperty('--krypton-perspective-tilt-x', tiltXVal);
      root.setProperty('--krypton-perspective-tilt-y', tiltYVal);

      // Transparency — window backdrop opacity from [visual] config.
      // Overrides the theme's backdrop alpha when set. A light-scheme theme
      // floors it (spec 321): without blur, a translucent light surface takes
      // the wallpaper's hue and the secondary ink tiers lose their contrast.
      const opacity = Math.max(0, Math.min(1, config.visual.opacity ?? 0.5));
      this.configOpacity = opacity;
      const surfaceAlpha = effectiveBackdropAlpha(this.themeEngine?.theme ?? null, opacity);

      // Override the theme's backdrop color alpha with config opacity.
      // Read the current theme backdrop color and replace its alpha channel.
      const themeBackdrop = this.themeEngine?.theme?.chrome?.backdrop?.color
        ?? 'rgba(6, 10, 18, 0.5)';
      root.setProperty('--krypton-backdrop-color', replaceAlpha(themeBackdrop, surfaceAlpha));

      // Also override quick terminal background alpha with config opacity.
      const themeQtBg = this.themeEngine?.theme?.ui?.quick_terminal?.background
        ?? 'rgba(6, 10, 18, 0.6)';
      root.setProperty('--krypton-qt-bg', replaceAlpha(themeQtBg, surfaceAlpha));

      // Update existing terminals so their background alpha matches
      this.updateTerminalThemes();

      // Glow intensity — controls the top-line brightness overlay
      const glow = Math.max(0, Math.min(3, config.visual.glow_intensity ?? 0.8));
      root.setProperty('--krypton-glow-intensity', String(glow));

      // Window border — class toggle so it survives theme re-application
      // (theme.ts rewrites the border CSS vars on every theme change).
      document.documentElement.classList.toggle(
        'krypton-no-window-border',
        config.visual.window_border === false,
      );

      // Busy progress ring — hidden by CSS while the gauge is indeterminate
      // (spec 364); percent, error and paused rings still show.
      document.documentElement.classList.toggle(
        'krypton-no-working-gauge',
        config.visual.progress_gauge_working === false,
      );

      // Where OSC 9;4 progress draws (spec 390): both displays are always
      // kept in step, CSS hides the one not picked. Default: band.
      const progressDisplay = config.visual.progress_display ?? 'band';
      document.documentElement.classList.toggle(
        'krypton-no-progress-ring',
        progressDisplay === 'band',
      );
      document.documentElement.classList.toggle(
        'krypton-no-progress-band',
        progressDisplay === 'ring',
      );
    }

    void this.applyKeyboardOverlayConfig(config.keyboard_overlay);
    this.inlineAiConfig = config.inline_ai;
    this.nativeOutputConfig = config.native_output;
    this.shellName = config.shell.program.split('/').pop() || null;

    this.configApplied = true;
  }

  /** Re-tile after a config reload so layout-affecting values (window gap,
   *  resize step) take effect without a restart. */
  private relayoutAfterConfig(): void {
    if (this.windows.size === 0) return;
    // A maximized window owns the whole workspace; leave it alone and let the
    // new gap apply when the user restores.
    if (this.maximizedWindowId) return;
    const snapshots = this.snapshotBounds();
    this.relayout();
    this.fitAll();
    this.animateRelayout(snapshots);
  }

  /** Reload config and theme from the backend and re-apply everything.
   *  Called by the command palette "Reload Config" action. */
  async reloadConfig(): Promise<void> {
    // Tell the backend to re-read the TOML file. On parse error the backend
    // leaves the user's file untouched and returns the error message — show
    // it so the user can fix it manually.
    try {
      await invoke('reload_config');
    } catch (e) {
      this.showNotification(`Config error (file NOT modified): ${e}`);
      return;
    }

    // Fetch the updated config and theme
    const config = await loadConfig();
    this.applyConfig(config);

    // Reload theme (triggers onChange → updateTerminalThemes)
    if (this.themeEngine) {
      await this.themeEngine.reload();
    }

    // Re-apply config opacity after theme reload (theme sets its own alpha)
    this.applyConfig(config);

    // Notify external consumers (e.g. MusicPlayer) of the updated config
    for (const cb of this.onConfigReloadCallbacks) {
      cb(config);
    }

    this.relayoutAfterConfig();

    console.log('[Krypton] Config reloaded via command palette');
  }

  /** Apply a config payload from the backend `config-changed` hot-reload event. */
  applyHotReload(config: KryptonConfig): void {
    this.applyConfig(config);
    for (const cb of this.onConfigReloadCallbacks) {
      cb(config);
    }
    this.relayoutAfterConfig();
  }

  /** Register a callback to be invoked after config reload with the fresh config. */
  onConfigReload(cb: (config: KryptonConfig) => void): void {
    this.onConfigReloadCallbacks.push(cb);
  }

  // ─── Pane Tree Helpers ──────────────────────────────────────────

  /** Create a persistent wrapper for a tab's pane tree content.
   *  The wrapper stays in the DOM and is shown/hidden via CSS class toggle,
   *  avoiding expensive DOM detach/reattach on tab switch. */
  private createTabWrapper(contentEl: HTMLElement): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'krypton-tab-wrapper';
    contentEl.appendChild(wrapper);
    return wrapper;
  }

  /** Create a terminal instance and return a Pane */
  private createPane(container: HTMLElement): Pane {
    const paneId = nextPaneId();
    const el = document.createElement('div');
    el.className = 'krypton-pane';
    el.dataset.paneId = paneId;
    container.appendChild(el);

    // Terminal wrapper — xterm opens into this, not the pane directly.
    // The pane is always flex column; this wrapper is the flex-growing child
    // that shrinks when extension bars are inserted as siblings.
    const terminalWrap = document.createElement('div');
    terminalWrap.className = 'krypton-pane__terminal';
    el.appendChild(terminalWrap);

    const terminal = new Terminal({
      cursorBlink: this.cursorBlink,
      cursorStyle: this.cursorStyle,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      lineHeight: this.lineHeight,
      scrollback: this.scrollbackLines,
      allowTransparency: true,
      theme: this.terminalTheme,
    });

    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    installInlineImages(terminal);
    terminal.open(terminalWrap);
    installDomCharMeasure(terminal);
    installClusterCellRendering(terminal);

    // Edge glow overlays — sit above the xterm canvas
    const glowTop = document.createElement('div');
    glowTop.className = 'krypton-glow-overlay';
    terminalWrap.appendChild(glowTop);

    const glowBottom = document.createElement('div');
    glowBottom.className = 'krypton-glow-overlay krypton-glow-overlay--bottom';
    terminalWrap.appendChild(glowBottom);

    if (this.customKeyHandler) {
      terminal.attachCustomKeyEventHandler(this.customKeyHandler);
    }

    const viewId = crypto.randomUUID();
    this.wireProgramStatus(terminal, viewId);

    // Attach shader if enabled — use short delay to let WebGL addon render first frame
    let shaderInstance = null;
    if (this.shaderConfig.enabled && this.shaderConfig.preset !== 'none') {
      console.log('[krypton:shaders] Attaching shader to pane', paneId, 'preset:', this.shaderConfig.preset);
      shaderInstance = this.shaderEngine.attach(
        el,
        this.shaderConfig.preset as ShaderPreset,
        this.shaderConfig.intensity,
      );
      console.log('[krypton:shaders] attach() returned:', shaderInstance);
    } else {
      console.log('[krypton:shaders] Shader skipped — enabled:', this.shaderConfig.enabled, 'preset:', this.shaderConfig.preset);
    }

    const pane: Pane = {
      id: paneId,
      viewId,
      sessionId: null,
      terminal,
      fitAddon,
      element: el,
      shaderInstance,
      contentView: null,
      pendingInput: [],
    };
    this.nativeOutput.set(terminal, new NativeOutputLayer(terminal, {
      enabled: () => this.nativeOutputConfig.enabled,
      defaultView: () => (this.nativeOutputConfig.default_view === 'raw' ? 'raw' : 'native'),
      rerunGitDiff: (cmdline) => this.rerunLocalGit<string>(pane, 'native_git_diff', cmdline),
      rerunGitStatus: (cmdline) => this.rerunLocalGit<NativeGitStatusRaw>(pane, 'native_git_status', cmdline),
      notify: (message) => this.showNotification(message),
    }));
    return pane;
  }

  /**
   * specs 351/352: run a finished `git diff` / `git status` once more in a
   * machine-readable form, so its card does not depend on what the pager or
   * colour config printed. Only while the pane's own shell is in front: an
   * `ssh` or `docker exec` in front means the command ran elsewhere, and
   * re-running it here would show the wrong repo. Rust validates the argv.
   */
  private async rerunLocalGit<T>(pane: Pane, command: 'native_git_diff' | 'native_git_status', cmdline: string): Promise<T | null> {
    const sessionId = pane.sessionId;
    if (sessionId === null) return null;
    try {
      const foreground = await invoke<ProcessInfo | null>('get_foreground_process', { sessionId });
      if (foreground) return null;
      const cwd = await invoke<string | null>('get_pty_cwd', { sessionId });
      if (!cwd) return null;
      return await invoke<T>(command, { cwd, cmdline });
    } catch (e) {
      console.warn(`[native-output] ${command} re-run failed:`, e);
      return null;
    }
  }

  /** spec 351 `Leader i`: flip the focused pane's newest visible card between Native and Raw. */
  toggleNativeOutput(): boolean {
    const terminal = this.getFocusedPane()?.terminal;
    return terminal ? this.nativeOutput.get(terminal)?.toggleTarget() ?? false : false;
  }

  /** spec 351 `Leader Shift+I`: copy that card's diff or status. */
  copyNativeOutput(): boolean {
    const terminal = this.getFocusedPane()?.terminal;
    return terminal ? this.nativeOutput.get(terminal)?.copyTarget() ?? false : false;
  }

  /**
   * spec 284: OSC 7501 program status for one terminal pane. Parsing rides the
   * xterm.js VT parser (split chunks, RIS visible); the feature-detection reply
   * goes out through `onData` like xterm's own DA replies, so it stays ordered
   * with a following `CSI c` and is buffered if the PTY is not spawned yet.
   */
  private wireProgramStatus(terminal: Terminal, viewId: string): void {
    terminal.parser.registerOscHandler(7501, (data: string) => {
      const report = parseProgramStatus(data);
      if (report?.type === 'query') terminal.input(PROGRAM_STATUS_QUERY_REPLY, false);
      else if (report) this.programStatus.apply(viewId, report);
      return true;
    });
    // spec 334: command boundaries for Inline AI context. Markers are taken
    // inside the handler, so they sit at the cursor row the sequence arrived on.
    const commands = new ShellCommandLog({
      mark: () => terminal.registerMarker(0),
      cursorX: () => terminal.buffer.active.cursorX,
    });
    this.shellLogs.set(terminal, commands);
    // OSC 133;A — a new prompt began, so the previous command's working/blocked
    // records are over. Observed only; never consumed.
    terminal.parser.registerOscHandler(133, (data: string) => {
      if (data === 'A' || data.startsWith('A;')) this.programStatus.dropTransient(viewId);
      const event = parseOsc133(data);
      if (event) {
        this.osc133Last.set(terminal, event.kind);
        commands.apply(event);
        // spec 335: after the log, so a failed command's record still holds its markers.
        if (this.inlineFollowUp?.viewId === viewId) this.inlineFollowUp.osc133(event);
      }
      return false;
    });
    // RIS (ESC c) removes every record; return false so xterm still resets.
    terminal.parser.registerEscHandler({ final: 'c' }, () => {
      this.programStatus.reset(viewId);
      commands.reset();
      this.endInlineFollowUp(viewId);
      return false;
    });
    // Typing into the pane means its done/error results have been seen. onKey
    // only fires for keys xterm handles, so Leader chords never acknowledge.
    terminal.onKey(() => this.programStatus.acknowledge(viewId));
  }

  /** Copy-on-select: copy terminal selection to clipboard when text is selected */
  private wireCopyOnSelect(terminal: Terminal): void {
    terminal.onSelectionChange(() => {
      const text = terminal.getSelection();
      if (text) {
        navigator.clipboard.writeText(text).catch((err) => {
          console.error('Failed to copy selection to clipboard:', err);
        });
      }
    });
  }

  /** Wire a pane's terminal to a PTY session.
   *  Shell panes call this before spawnPaneSession so xterm.js replies (e.g.
   *  fish's DA1 query sent at shell startup) are buffered into
   *  pane.pendingInput and flushed by flushPendingInput once spawn_pty resolves.
   */
  private wirePaneInput(pane: Pane, options: { bufferBeforeSession?: boolean } = {}): void {
    if (!pane.terminal) return;
    const bufferBeforeSession = options.bufferBeforeSession ?? true;
    const encoder = new TextEncoder();
    pane.terminal.onData((data: string) => {
      // spec 335: Enter submits a line a follow-up is waiting for.
      if (this.inlineFollowUp?.viewId === pane.viewId) this.inlineFollowUp.input(data);
      const bytes = encoder.encode(data);
      if (pane.sessionId !== null) {
        invoke('write_to_pty', {
          sessionId: pane.sessionId,
          data: Array.from(bytes),
        }).catch((e: unknown) => console.error('Write to PTY failed:', e));
      } else if (bufferBeforeSession) {
        for (const b of bytes) pane.pendingInput.push(b);
      }
    });
    // Keypress sound on actual keyboard input only (not mouse reporting)
    pane.terminal.onKey(({ domEvent }) => {
      this.sound.playKeypress('press', domEvent.key);
      setTimeout(() => this.sound.playKeypress('release', domEvent.key), 30 + Math.random() * 40);
    });
    // Copy-on-select
    this.wireCopyOnSelect(pane.terminal);
  }

  /** Subscribe to xterm.js OSC 0/2 title-change events with dedupe + debounce.
   *  Shells emit a title change on every preexec AND precmd hook, so running a
   *  fast command produces a "cwd → cmd → cwd" sequence in <100ms — visible as
   *  a text flicker. We coalesce within a short window and only paint the last
   *  value after the burst settles. Genuine title changes (cd into a new dir)
   *  appear after the debounce delay (imperceptible). `format` runs first;
   *  `shouldApply` gates writes by external state. */
  private wireTitleSync(
    terminal: Terminal,
    apply: (styled: string) => void,
    options?: {
      format?: (raw: string) => string;
      shouldApply?: () => boolean;
    },
  ): void {
    const DEBOUNCE_MS = 120;
    let last = '';
    let pending: string | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = (): void => {
      timer = null;
      if (pending === null || pending === last) return;
      last = pending;
      apply(pending);
      pending = null;
      this.scheduleWorkspaceStateSave();
    };
    terminal.onTitleChange((title: string) => {
      if (!title) return;
      if (options?.shouldApply && !options.shouldApply()) return;
      const styled = options?.format ? options.format(title) : title;
      if (styled === last) return;
      pending = styled;
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, DEBOUNCE_MS);
    });
  }

  /** Spawn a PTY for a pane and register it in the session map */
  private async spawnPaneSession(
    pane: Pane,
    windowId: WindowId,
    tabId: TabId,
    cwd: string | null,
    shell?: string,
    shellArgs?: string[],
  ): Promise<void> {
    if (!pane.terminal) return;
    try {
      const sessionId = await invoke<number>('spawn_pty', {
        cols: pane.terminal.cols,
        rows: pane.terminal.rows,
        cwd,
        shell,
        shellArgs,
      });
      pane.sessionId = sessionId;
      this.sessionMap.set(sessionId, { windowId, tabId, paneId: pane.id });
      this.flushPendingPtyOutput(sessionId, pane.terminal);
      this.flushPendingInput(pane);
      this.scheduleWorkspaceStateSave();
      this.closePaneIfSessionAlreadyExited(sessionId);
    } catch (e) {
      console.error(`Failed to spawn PTY for pane ${pane.id}:`, e);
      pane.terminal.write('\r\n\x1b[31mFailed to spawn shell.\x1b[0m\r\n');
    }
  }

  /** Cap on buffered pty-output bytes per sid before route is known. */
  private static readonly PENDING_PTY_OUTPUT_CAP = 64 * 1024;

  /** Append a pty-output chunk to the per-sid pending buffer, capped. */
  private bufferPendingPtyOutput(sid: SessionId, data: number[]): void {
    let buf = this.pendingPtyOutput.get(sid);
    if (!buf) {
      buf = [];
      this.pendingPtyOutput.set(sid, buf);
    }
    let total = 0;
    for (const c of buf) total += c.length;
    if (total >= Compositor.PENDING_PTY_OUTPUT_CAP) return;
    buf.push(new Uint8Array(data));
  }

  /** Drain pending pty-output for a sid into the given xterm terminal. */
  private flushPendingPtyOutput(sid: SessionId, terminal: Terminal | null): void {
    const buf = this.pendingPtyOutput.get(sid);
    if (!buf) return;
    this.pendingPtyOutput.delete(sid);
    if (!terminal) return;
    for (const chunk of buf) terminal.write(chunk);
  }

  /** Drain bytes that xterm.js produced before sessionId was set. */
  private flushPendingInput(pane: Pane): void {
    if (pane.sessionId === null || pane.pendingInput.length === 0) return;
    const data = pane.pendingInput;
    pane.pendingInput = [];
    invoke('write_to_pty', {
      sessionId: pane.sessionId,
      data,
    }).catch((e: unknown) => console.error('Flush pending input failed:', e));
  }

  private closePaneIfSessionAlreadyExited(sessionId: SessionId): void {
    if (!this.pendingExitedSessions.delete(sessionId)) return;
    this.handlePtyExit(sessionId);
  }

  /** Find a pane by ID within a pane tree */
  private findPaneInTree(node: PaneNode, paneId: PaneId): Pane | null {
    if (node.type === 'leaf') {
      return node.pane.id === paneId ? node.pane : null;
    }
    return this.findPaneInTree(node.first, paneId) ?? this.findPaneInTree(node.second, paneId);
  }

  /** Find a pane element + ID by session ID (used by ExtensionManager). */
  private findPaneBySessionId(sessionId: SessionId): { paneId: PaneId; element: HTMLElement } | null {
    const loc = this.sessionMap.get(sessionId);
    if (!loc) return null;

    const win = this.windows.get(loc.windowId);
    if (!win) return null;

    const tab = win.tabs.find((t) => t.id === loc.tabId);
    if (!tab) return null;

    const pane = this.findPaneInTree(tab.paneTree, loc.paneId);
    if (!pane) return null;

    return { paneId: pane.id, element: pane.element };
  }

  /** ViewBus integration — returns the bus address of a pane that hosts the
   *  given PTY session. Implements pty-bridge's AddressResolver. */
  addressFromSession(sessionId: SessionId): ViewAddress | null {
    const loc = this.sessionMap.get(sessionId);
    if (!loc) return null;
    const win = this.windows.get(loc.windowId);
    if (!win) return null;
    const tab = win.tabs.find((t) => t.id === loc.tabId);
    if (!tab) return null;
    const pane = this.findPaneInTree(tab.paneTree, loc.paneId);
    if (!pane) return null;
    return {
      viewId: pane.viewId,
      role: pane.contentView?.type ?? 'terminal',
      windowId: loc.windowId,
      tabId: loc.tabId,
      paneId: loc.paneId,
    };
  }

  /** ViewBus integration — find a pane (and its containing tab/window) by viewId.
   *  O(panes) walk; called from infrequent intent handlers, not the hot path. */
  private findPaneInfoByViewId(
    viewId: string,
  ): { pane: Pane; tab: Tab; win: KryptonWindow } | null {
    for (const win of this.windows.values()) {
      for (const tab of win.tabs) {
        for (const pane of this.collectPanes(tab.paneTree)) {
          if (pane.viewId === viewId) return { pane, tab, win };
        }
      }
    }
    return null;
  }

  /** Look up the DOM element of a window by id. Used by ViewBus subscribers
   *  (e.g. chrome-signals) that need to write CSS state on the chrome. */
  getWindowElement(windowId: WindowId): HTMLElement | null {
    return this.windows.get(windowId)?.element ?? null;
  }

  /** Look up the DOM element of a pane by its viewId. */
  getPaneElement(viewId: string): HTMLElement | null {
    return this.findPaneInfoByViewId(viewId)?.pane.element ?? null;
  }

  /** Returns the viewId of the currently focused pane (focused window's active tab's focused pane). */
  getFocusedViewId(): string | null {
    return this.getFocusedPane()?.viewId ?? null;
  }

  /** One-shot LED flare ack on the titlebar of the window containing
   *  the given viewId (or the focused window if omitted). Used by palette
   *  commit, hint pick, dialog confirm. Auto-cleans on animationend. */
  flashAck(viewId?: string): void {
    const targetViewId = viewId ?? this.getFocusedViewId();
    if (!targetViewId) return;
    const info = this.findPaneInfoByViewId(targetViewId);
    if (!info) return;
    const titlebar = info.win.element.querySelector<HTMLElement>('.krypton-window__titlebar');
    if (!titlebar) return;
    // Restart the animation if already running by removing-then-adding the class
    // in a microtask so the browser sees the modifier toggle.
    titlebar.classList.remove('krypton-window__titlebar--ack');
    void titlebar.offsetWidth;
    titlebar.classList.add('krypton-window__titlebar--ack');
    const cleanup = (): void => {
      titlebar.classList.remove('krypton-window__titlebar--ack');
      titlebar.removeEventListener('animationend', cleanup);
    };
    titlebar.addEventListener('animationend', cleanup);
  }

  /** Look up the current address of a view by its viewId. */
  addressOf(viewId: string): ViewAddress | null {
    const info = this.findPaneInfoByViewId(viewId);
    if (!info) return null;
    return {
      viewId,
      role: info.pane.contentView?.type ?? 'terminal',
      windowId: info.win.id,
      tabId: info.tab.id,
      paneId: info.pane.id,
    };
  }

  /** ViewBus integration — attach bridges + intent handlers to a bus.
   *  Call once at boot, before windows are created so the bus catches the
   *  initial focus-change. See docs/0105-view-protocol.md § Compositor ↔ Bus. */
  attachToBus(bus: ViewBus): void {
    this.bus = bus;
    this.onFocusChange((id) => {
      bus.publishSignal({
        kind: 'system:focus-change',
        source: SYSTEM_SOURCE,
        value: { windowId: id },
      });
    });
    this.onRelayout(() => {
      bus.publishSignal({
        kind: 'system:relayout',
        source: SYSTEM_SOURCE,
        value: {},
      });
    });

    // spec 220: a lane finishing a turn is the moment the diff stat is knowably
    // stale, so push the poll rather than waiting out its interval. One
    // subscription for the whole compositor: the store is keyed by repo and
    // ignores one no window is watching, so this costs nothing when the rail
    // is not showing counts for that repo. An SSH Harness's cwd is a remote
    // path (spec 247): it names its runtime's source and is never resolved
    // against local git.
    bus.onSignal({ kind: 'harness:lane-idle' }, (sig) => {
      const { cwd, runtimeId } = sig.value;
      if (runtimeId !== null) {
        diffStatStore.refresh({ kind: 'ssh', runtimeId, cwd });
        return;
      }
      void this.resolveRepoRoot(cwd).then((root) => {
        if (root) diffStatStore.refresh({ kind: 'local', root });
      });
    });

    bus.onIntent({ kind: 'pane:focus' }, (intent) => ({
      consumed: this.focusPaneByViewId(intent.payload.viewId),
    }));

    bus.onIntent({ kind: 'pane:close' }, (intent) => {
      const info = this.findPaneInfoByViewId(intent.payload.viewId);
      if (!info) return { consumed: false };
      this.closePaneInTab(info.tab, info.pane.id, info.win);
      return { consumed: true };
    });
  }

  /** Focus any pane by viewId: its window, its tab, then the pane itself. */
  private focusPaneByViewId(viewId: string): boolean {
    const info = this.findPaneInfoByViewId(viewId);
    if (!info) return false;
    this.focusWindow(info.win.id);
    const idx = info.win.tabs.indexOf(info.tab);
    if (idx >= 0) info.win.activeTabIndex = idx;
    info.tab.focusedPaneId = info.pane.id;
    this.updateTabBar(info.win);
    this.showActiveTab(info.win);
    this.updatePaneFocusIndicator(info.tab);
    this.focusPaneSurface(info.pane);
    return true;
  }

  // ─── Program Status (OSC 7501, spec 284) ──────────────────────────

  /** `Leader !` — focus the next pane whose program needs the user (blocked,
   *  then error, then done). Returns false when nothing needs attention. */
  focusNextProgramAttention(): boolean {
    const target = this.programStatus.nextAttention(this.getFocusedViewId());
    return target !== null && this.focusPaneByViewId(target);
  }

  /** Live panes per attention state (views, not records). Disposed views are
   *  already gone from the store, so this never counts a closed pane. */
  programStatusCounts(): { blocked: number; error: number; done: number } {
    const counts = { blocked: 0, error: 0, done: 0 };
    for (const win of this.windows.values()) {
      for (const tab of win.tabs) {
        for (const pane of this.collectPanes(tab.paneTree)) {
          const state = this.programStatus.summary(pane.viewId)?.state;
          if (state === 'blocked' || state === 'error' || state === 'done') counts[state]++;
        }
      }
    }
    return counts;
  }

  private handleProgramStatusChange(
    viewId: string,
    next: ProgramStatusSummary | null,
  ): void {
    const info = this.findPaneInfoByViewId(viewId);
    this.bus?.publishSignal({
      kind: 'view:program-status',
      source: this.addressOf(viewId) ?? SYSTEM_SOURCE,
      value: { viewId, summary: next },
    });
    if (info) {
      this.paintProgramStatus(info.win);
    } else {
      for (const win of this.windows.values()) this.paintProgramStatus(win);
    }
  }

  /** Paint the tab dots, window accent and titlebar chip of one window from
   *  the store. Tabs and the window show their highest-priority pane. The fire
   *  also reads each content view's trigger (spec 365); the chrome does not. */
  private paintProgramStatus(win: KryptonWindow): void {
    let winTop: ProgramStatusSummary | null = null;
    let fireTrigger: FireTrigger | null = null;
    for (const tab of win.tabs) {
      let tabTop: ProgramStatusSummary | null = null;
      for (const pane of this.collectPanes(tab.paneTree)) {
        const s = this.programStatus.summary(pane.viewId);
        if (s && (tabTop === null || programStatePriority(s.state) > programStatePriority(tabTop.state))) {
          tabTop = s;
        }
        fireTrigger ??= pane.contentView?.getFireTrigger?.() ?? null;
      }
      if (tabTop && tabTop.state !== 'idle') tab.element.dataset.programStatus = tabTop.state;
      else delete tab.element.dataset.programStatus;
      if (tabTop && (winTop === null || programStatePriority(tabTop.state) > programStatePriority(winTop.state))) {
        winTop = tabTop;
      }
    }
    this.fire.sync(
      win.id, winTop?.state ?? null, fireTrigger,
      win.element.querySelector<HTMLElement>('.krypton-window__chrome > .krypton-window__titlebar'),
    );

    const label = winTop ? programStatusLabel(winTop) : null;
    let chip = win.element.querySelector<HTMLElement>('.krypton-window__program-status');
    if (!winTop || label === null) {
      delete win.element.dataset.programStatus;
      if (chip) chip.hidden = true;
      return;
    }
    win.element.dataset.programStatus = winTop.state;
    if (!chip) {
      const ptyStatus = this.findPtyStatus(win.element);
      if (!ptyStatus) return;
      chip = document.createElement('span');
      chip.className = 'krypton-window__program-status';
      ptyStatus.before(chip);
    }
    chip.hidden = false;
    chip.dataset.state = winTop.state;
    chip.textContent = label;
    chip.title = programStatusSentence(winTop);
  }

  /** Re-fit a single pane by ID (triggers addon-fit + resize_pty). */
  private refitPaneById(paneId: PaneId): void {
    for (const win of this.windows.values()) {
      for (const tab of win.tabs) {
        const pane = this.findPaneInTree(tab.paneTree, paneId);
        if (pane && pane.fitAddon && pane.terminal) {
          pane.fitAddon.fit();
          this.syncTerminalCellHeight(pane.terminal);
          if (pane.sessionId !== null) {
            invoke('resize_pty', {
              sessionId: pane.sessionId,
              cols: pane.terminal.cols,
              rows: pane.terminal.rows,
            }).catch((e: unknown) => console.error('Resize PTY failed:', e));
          }
          return;
        }
      }
    }
  }

  /** Get the focused pane of the focused window's active tab */
  /** Get the content type of the focused pane (null = terminal). */
  getFocusedContentType(): PaneContentType | null {
    const pane = this.getFocusedPane();
    return pane?.contentView?.type ?? null;
  }

  showAcpLanePeek(): void {
    const view = this.getFocusedPane()?.contentView;
    if (hasAcpLanePeekCommands(view)) view.showLanePeek();
  }

  hideAcpLanePeek(): void {
    const view = this.getFocusedPane()?.contentView;
    if (hasAcpLanePeekCommands(view)) view.hideLanePeek();
  }

  unlockAcpLanePeek(): void {
    const view = this.getFocusedPane()?.contentView;
    if (hasAcpLanePeekCommands(view)) view.unlockLanePeek();
  }

  peekAcpLaneByDelta(delta: number): void {
    const view = this.getFocusedPane()?.contentView;
    if (hasAcpLanePeekCommands(view)) view.peekLaneByDelta(delta);
  }

  activateAcpPeekedLane(): void {
    const view = this.getFocusedPane()?.contentView;
    if (hasAcpLanePeekCommands(view)) view.activatePeekedLane();
  }

  cycleAcpPeekHeatMetric(): void {
    const view = this.getFocusedPane()?.contentView;
    if (hasAcpLanePeekCommands(view)) view.cyclePeekHeatMetric();
  }

  cycleAcpPeekHeatWindow(): void {
    const view = this.getFocusedPane()?.contentView;
    if (hasAcpLanePeekCommands(view)) view.cyclePeekHeatWindow();
  }

  toggleAcpPeekHeatDetail(): void {
    const view = this.getFocusedPane()?.contentView;
    if (hasAcpLanePeekCommands(view)) view.togglePeekHeatDetail();
  }

  hasFocusedWindow(): boolean {
    return this.focusedWindowId !== null && this.windows.has(this.focusedWindowId);
  }

  /** Stage a global screen capture into the focused content view, when supported. */
  stageCapturedImageOnFocusedContent(image: CapturedImage): boolean {
    const pane = this.getFocusedPane();
    return pane?.contentView?.stageCapturedImage?.(image) ?? false;
  }

  private getFocusedPane(): Pane | null {
    if (!this.focusedWindowId) return null;
    const win = this.windows.get(this.focusedWindowId);
    if (!win || win.tabs.length === 0) return null;
    const tab = win.tabs[win.activeTabIndex];
    return this.findPaneInTree(tab.paneTree, tab.focusedPaneId);
  }

  /** Get the active tab of the focused window */
  private getActiveTab(): Tab | null {
    if (!this.focusedWindowId) return null;
    const win = this.windows.get(this.focusedWindowId);
    if (!win || win.tabs.length === 0) return null;
    return win.tabs[win.activeTabIndex];
  }

  /** Collect all panes from a pane tree */
  private collectPanes(node: PaneNode): Pane[] {
    if (node.type === 'leaf') return [node.pane];
    return [...this.collectPanes(node.first), ...this.collectPanes(node.second)];
  }

  /** Dispose all terminals in a pane tree and remove from session map */
  private disposePaneTree(node: PaneNode): void {
    if (node.type === 'leaf') {
      // Clean up any active extensions on this pane
      this.extensions.onPaneDestroyed(node.pane.id);
      this.programStatus.dispose(node.pane.viewId);
      this.endInlineFollowUp(node.pane.viewId);
      if (node.pane.shaderInstance) {
        this.shaderEngine.detach(node.pane.shaderInstance);
        node.pane.shaderInstance = null;
      }
      if (node.pane.contentView) {
        this.backgroundPermissions.unregister(node.pane.contentView);
        node.pane.contentView.dispose();
      }
      if (node.pane.terminal) {
        node.pane.terminal.dispose();
      }
      if (node.pane.sessionId !== null) {
        this.sessionMap.delete(node.pane.sessionId);
        this.osc7BySession.delete(node.pane.sessionId);
      }
      node.pane.element.remove();
    } else {
      this.disposePaneTree(node.first);
      this.disposePaneTree(node.second);
      node.element.remove();
    }
  }

  /** Fit all visible panes in a pane tree and resize their PTYs */
  private fitPaneTree(node: PaneNode): void {
    if (node.type === 'leaf') {
      const pane = node.pane;
      if (pane.contentView) {
        pane.contentView.onResize?.(pane.element.clientWidth, pane.element.clientHeight);
      } else if (pane.fitAddon && pane.terminal) {
        pane.fitAddon.fit();
        this.syncTerminalCellHeight(pane.terminal);
        if (pane.sessionId !== null) {
          invoke('resize_pty', {
            sessionId: pane.sessionId,
            cols: pane.terminal.cols,
            rows: pane.terminal.rows,
          }).catch((e: unknown) => console.error('Resize PTY failed:', e));
        }
      }
    } else {
      this.fitPaneTree(node.first);
      this.fitPaneTree(node.second);
    }
  }

  /** Sync --krypton-terminal-cell-height from actual xterm rendering.
   *  fontSize * lineHeight underestimates real cell height because xterm measures
   *  the font's line box (see xterm-char-measure.ts) — this reads the ground truth. */
  private syncTerminalCellHeight(terminal: Terminal): void {
    const screenEl = terminal.element?.querySelector('.xterm-screen') as HTMLElement | null;
    if (!screenEl || terminal.rows === 0) return;
    const cellHeight = screenEl.clientHeight / terminal.rows;
    if (cellHeight > 0) {
      document.documentElement.style.setProperty('--krypton-terminal-cell-height', `${cellHeight}px`);
    }
  }

  /** Update the tab bar visibility and active state for a window */
  private updateTabBar(win: KryptonWindow): void {
    const shouldShow = this.tabsConfig.always_show_tabbar || win.tabs.length > 1;
    win.tabBarElement.classList.toggle('krypton-window__tabbar--visible', shouldShow);

    // Update active indicators.
    const tabEls = win.tabBarElement.querySelectorAll('.krypton-tab');
    tabEls.forEach((el, i) => {
      el.classList.toggle('krypton-tab--active', i === win.activeTabIndex);
    });
    this.scheduleWorkspaceStateSave();
  }

  /** Build a single tab DOM element with index, dot, and title */
  private buildTabElement(tabId: TabId, index: number, title: string): HTMLElement {
    const tabEl = document.createElement('div');
    tabEl.className = 'krypton-tab';
    tabEl.dataset.tabId = tabId;

    const indexSpan = document.createElement('span');
    indexSpan.className = 'krypton-tab__index';
    indexSpan.textContent = String(index + 1).padStart(2, '0');

    const dot = document.createElement('span');
    dot.className = 'krypton-tab__dot';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'krypton-tab__title';
    titleSpan.textContent = title;

    tabEl.appendChild(indexSpan);
    tabEl.appendChild(dot);
    tabEl.appendChild(titleSpan);
    return tabEl;
  }

  /** Rebuild the tab bar DOM for a window */
  private rebuildTabBar(win: KryptonWindow): void {
    win.tabBarElement.innerHTML = '';
    for (let i = 0; i < win.tabs.length; i++) {
      const tab = win.tabs[i];
      const tabEl = this.buildTabElement(tab.id, i, tab.title);
      tab.element = tabEl;
      win.tabBarElement.appendChild(tabEl);
    }
    this.updateTabBar(win);
    this.paintProgramStatus(win);
  }

  /** Switch the visible tab content for a window.
   *  Uses CSS visibility toggle instead of DOM detach/reattach to avoid
   *  expensive reflow — critical for agent views with large chat histories. */
  private showActiveTab(win: KryptonWindow): void {
    const activeTab = win.tabs[win.activeTabIndex];
    if (!activeTab) return;

    for (const tab of win.tabs) {
      // Ensure wrapper exists and is mounted
      if (!tab.contentWrapperEl) {
        tab.contentWrapperEl = this.createTabWrapper(win.contentElement);
        mountPaneTree(tab.paneTree, tab.contentWrapperEl);
      } else if (!tab.contentWrapperEl.parentElement) {
        win.contentElement.appendChild(tab.contentWrapperEl);
        // Re-mount pane tree if wrapper was detached (e.g. after tab close cleanup)
        if (tab.contentWrapperEl.children.length === 0) {
          mountPaneTree(tab.paneTree, tab.contentWrapperEl);
        }
      }

      // Toggle visibility
      tab.contentWrapperEl.classList.toggle(
        'krypton-tab-wrapper--hidden',
        tab !== activeTab,
      );
    }
    // Notify content views in the now-visible tab (spec 155). onShow is
    // idempotent, so redundant calls while already visible are harmless.
    for (const pane of this.collectPanes(activeTab.paneTree)) {
      pane.contentView?.onShow?.();
    }
    this.syncWindowChrome(win);
  }

  /** Re-derive the window chrome that follows this window's active tab's
   *  focused pane: the status bar items — project badge (spec 219), AI credit
   *  quotas (spec 153), lane strip (spec 218), diff stat (spec 220) — and the
   *  titlebar view toggles (spec 320) and status badge (spec 247). All follow
   *  focus *within* the window, so two windows — or a window and a background
   *  one — each report their own state. */
  private syncWindowChrome(win: KryptonWindow): void {
    this.syncWindowTitlebarToggles(win);
    // After the toggles: the badge seats itself right behind their cluster.
    this.syncWindowTitlebarStatus(win);
    this.syncWindowUsageStatus(win);
    this.syncWindowLaneStrip(win);
    void this.syncWindowDiffStat(win);
    // Last, so its `prepend` lands ahead of the quotas': DOM order is what a
    // screen reader follows, and CSS `order` puts the badge first visually.
    this.syncWindowProjectBadge(win);
    this.syncStageProjectInitials(win);
    this.syncWheelItem(win);
    this.syncWindowPlatedFoot(win);
    // OSC 9;4 progress follows the focused pane too (spec 390). A no-op
    // when the shown state did not change.
    this.progressGauge.refreshWindow(win.id);
  }

  /** Spec 366: when the shown tab is one pane whose view ends in a plate strip
   *  (`ContentView.platedFoot`), the footer continues that plate with no seam.
   *  One pane only: beside a split, the footer also runs under the other pane. */
  private syncWindowPlatedFoot(win: KryptonWindow): void {
    const tab = win.tabs[win.activeTabIndex];
    const panes = tab ? this.collectPanes(tab.paneTree) : [];
    const plated = panes.length === 1 && panes[0].contentView?.platedFoot === true;
    win.element.classList.toggle('krypton-window--plated-foot', plated);
  }

  /** The window's project path: the focused content view's working directory,
   *  else a path-like terminal title, else the PTY cwd status text. */
  private windowProjectPath(win: KryptonWindow, title: string): string | null {
    const dir = this.focusedProjectDir(win);
    if (dir) return dir;
    const status = this.findPtyStatus(win.element)?.textContent ?? '';
    if (title.startsWith('/') || title.startsWith('~/')) return title;
    return status.startsWith('/') || status.startsWith('~/') ? status : null;
  }

  private syncStageProjectInitials(win: KryptonWindow, titleOverride?: string): void {
    if (this.layoutMode !== LayoutMode.Stage) return;
    const title = titleOverride ?? win.tabs[win.activeTabIndex]?.title ?? '';
    const initials = projectBadge(this.windowProjectPath(win, title))?.initials ?? title.trim();
    win.element.dataset.stageProjectInitials = [...initials.toUpperCase()].slice(0, 2).join('');
  }

  /** Follow the active tab's focused content view and render its provider quotas. */
  private syncWindowUsageStatus(win: KryptonWindow): void {
    this.usageUnsubscribeByWindow.get(win.id)?.();
    this.usageUnsubscribeByWindow.delete(win.id);
    this.usageProvidersUnsubscribeByWindow.get(win.id)?.();
    this.usageProvidersUnsubscribeByWindow.delete(win.id);

    const tab = win.tabs[win.activeTabIndex];
    const pane = tab ? this.findPaneInTree(tab.paneTree, tab.focusedPaneId) : null;
    const view = pane?.contentView;
    const providers = [...new Set(view?.getUsageProviders?.() ?? [])];
    const rerender = (): void => this.renderWindowUsageStatus(win, providers);

    rerender();
    if (providers.length > 0) {
      this.usageUnsubscribeByWindow.set(win.id, usageStore.subscribe(providers, rerender));
    }
    if (view?.onUsageProvidersChange) {
      this.usageProvidersUnsubscribeByWindow.set(
        win.id,
        view.onUsageProvidersChange(() => this.syncWindowUsageStatus(win)),
      );
    }
  }

  private renderWindowUsageStatus(win: KryptonWindow, providers: readonly UsageProvider[]): void {
    const footer = win.element.querySelector<HTMLElement>('.krypton-window__footer');
    if (!footer) return;
    let root = footer.querySelector<HTMLElement>('.krypton-window__usage-status');
    if (!root) {
      root = document.createElement('div');
      root.className = 'krypton-window__usage-status';
      // Quotas lead the rail; the lane strip (spec 218) is pinned to the far
      // right by CSS `order`, so DOM position here is unaffected by it.
      footer.prepend(root);
    }
    root.replaceChildren();

    for (const provider of providers) {
      const summary = usageStore.summary(provider);
      if (summary.freshness !== 'off' && (summary.freshness === 'loading' || summary.quotas.length > 0)) {
        root.appendChild(this.buildWindowUsageProvider(summary));
      }
    }
    root.hidden = root.childElementCount === 0;
  }

  private buildWindowUsageProvider(summary: ProviderUsageSummary): HTMLElement {
    const segment = document.createElement('span');
    segment.className =
      `krypton-window__usage-provider krypton-window__usage-provider--${summary.freshness}`;
    const name = document.createElement('span');
    name.className = 'krypton-window__usage-name';
    name.textContent = summary.provider;
    segment.appendChild(name);

    if (summary.freshness === 'loading') {
      const pending = document.createElement('span');
      pending.className = 'krypton-window__usage-quota';
      pending.textContent = '--';
      segment.appendChild(pending);
    } else {
      for (const quota of summary.quotas) {
        const item = document.createElement('span');
        item.className = 'krypton-window__usage-quota';
        if (quota !== summary.mostConstrained) item.classList.add('krypton-window__usage-quota--secondary');
        if (quota.usedPercent >= 95) item.classList.add('krypton-window__usage-quota--critical');
        else if (quota.usedPercent >= 80) item.classList.add('krypton-window__usage-quota--warn');
        item.textContent = `${quota.label} ${Math.round(quota.usedPercent)}%`;
        segment.appendChild(item);
      }
    }

    const detail = summary.quotas.map((q) => `${q.label} ${Math.round(q.usedPercent)}%`).join(', ');
    const stale = summary.freshness === 'stale' ? `; stale${summary.error ? `: ${summary.error}` : ''}` : '';
    segment.title = `${summary.provider} usage${detail ? `: ${detail}` : ''}${stale}`;
    segment.setAttribute('aria-label', segment.title);
    return segment;
  }

  /** spec 218: follow the active tab's focused content view and render its lane
   *  roster into this window's own status bar, resubscribing to that view. */
  private syncWindowLaneStrip(win: KryptonWindow): void {
    this.laneMarksUnsubscribeByWindow.get(win.id)?.();
    this.laneMarksUnsubscribeByWindow.delete(win.id);

    const tab = win.tabs[win.activeTabIndex];
    const pane = tab ? this.findPaneInTree(tab.paneTree, tab.focusedPaneId) : null;
    const view = pane?.contentView;
    this.renderWindowLaneStrip(win, view?.getLaneMarks?.() ?? []);
    if (view?.onLaneMarksChange) {
      this.laneMarksUnsubscribeByWindow.set(
        win.id,
        view.onLaneMarksChange(() => this.renderWindowLaneStrip(win, view.getLaneMarks?.() ?? [])),
      );
    }
  }

  /** spec 320: render the focused view's titlebar toggles into this window's
   *  own titlebar, resubscribing to that view. Clicks resolve the focused view
   *  at click time, so a stale subscription can never activate the wrong view. */
  private syncWindowTitlebarToggles(win: KryptonWindow): void {
    this.titlebarTogglesUnsubscribeByWindow.get(win.id)?.();
    this.titlebarTogglesUnsubscribeByWindow.delete(win.id);

    // Scoped to the window's own chrome so nested content can never match.
    const end = win.element.querySelector<HTMLElement>(
      ':scope > .krypton-window__chrome > .krypton-window__titlebar > .krypton-window__titlebar-end',
    );
    if (!end) return;

    const focusedView = (): ContentView | undefined => {
      const tab = win.tabs[win.activeTabIndex];
      const pane = tab ? this.findPaneInTree(tab.paneTree, tab.focusedPaneId) : null;
      return pane?.contentView ?? undefined;
    };
    const activate = (id: string): void => {
      focusedView()?.activateTitlebarToggle?.(id);
    };
    const view = focusedView();
    syncTitlebarToggles(end, view?.getTitlebarToggles?.() ?? [], activate);
    if (view?.onTitlebarTogglesChange) {
      this.titlebarTogglesUnsubscribeByWindow.set(
        win.id,
        view.onTitlebarTogglesChange(() => {
          syncTitlebarToggles(end, view.getTitlebarToggles?.() ?? [], activate);
        }),
      );
    }
  }

  /** spec 247: render the focused view's titlebar status badge into this
   *  window's own titlebar, resubscribing to that view. Same focus rule and
   *  click-time resolution as `syncWindowTitlebarToggles`. */
  private syncWindowTitlebarStatus(win: KryptonWindow): void {
    this.titlebarStatusUnsubscribeByWindow.get(win.id)?.();
    this.titlebarStatusUnsubscribeByWindow.delete(win.id);

    const end = win.element.querySelector<HTMLElement>(
      ':scope > .krypton-window__chrome > .krypton-window__titlebar > .krypton-window__titlebar-end',
    );
    if (!end) return;

    const activate = (): void => {
      this.focusedContentView(win)?.activateTitlebarStatus?.();
    };
    const view = this.focusedContentView(win);
    syncTitlebarStatus(end, view?.getTitlebarStatus?.() ?? null, activate);
    if (view?.onTitlebarStatusChange) {
      this.titlebarStatusUnsubscribeByWindow.set(
        win.id,
        view.onTitlebarStatusChange(() => {
          syncTitlebarStatus(end, view.getTitlebarStatus?.() ?? null, activate);
        }),
      );
    }
  }

  /**
   * spec 218: the lane strip — one two-letter drop cap per lane of the harness
   * in this window's focused pane, with the active lane's small number.
   *
   * Per *window*, not per workspace: a window is what hosts a harness, so its
   * own 28px rail is where "which lane am I driving here" belongs, and two
   * harness windows each answer for themselves instead of competing for one
   * global highlight. The active mark magnifies its first two letters the same
   * way the project badge magnifies `KR` — scaled type, one shared baseline,
   * no SVG. Inactive marks are the two letters at rail size. Hidden entirely
   * when the focused pane has no lanes.
   */
  private renderWindowLaneStrip(win: KryptonWindow, lanes: readonly HarnessLaneMark[]): void {
    const footer = win.element.querySelector<HTMLElement>('.krypton-window__footer');
    if (!footer) return;
    let root = footer.querySelector<HTMLElement>('.krypton-window__lane-strip');
    const { marks, overflow } = capLaneMarks(lanes);
    const key = laneStripKey(marks, overflow);

    if (marks.length === 0) {
      root?.remove();
      this.laneStripKeyByWindow.delete(win.id);
      return;
    }
    if (root && this.laneStripKeyByWindow.get(win.id) === key) return;
    this.laneStripKeyByWindow.set(win.id, key);
    if (!root) {
      root = document.createElement('div');
      root.className = 'krypton-window__lane-strip';
      // Trails the rail, pinned to its right edge. CSS `order` does the
      // placing — other rail items are appended at their own times.
      footer.appendChild(root);
    }
    root.replaceChildren(...marks.map((mark) => this.buildWindowLaneMark(mark)));
    if (overflow > 0) {
      const more = document.createElement('span');
      more.className = 'krypton-window__lane-more';
      more.textContent = `+${overflow}`;
      root.appendChild(more);
    }
    root.setAttribute('aria-label', laneStripLabel(marks, overflow));
  }

  /** One lane mark: two initials, plus the active lane's number when present.
   * The full name remains in the title and strip's accessible label. */
  private buildWindowLaneMark(mark: HarnessLaneMark): HTMLElement {
    const el = document.createElement('span');
    el.className =
      'krypton-window__lane' + (mark.active ? ' krypton-window__lane--active' : '');
    const { initials } = laneDropCap(mark.displayName);
    const head = document.createElement('span');
    head.className = 'krypton-window__lane-initials';
    head.textContent = initials;
    el.appendChild(head);
    const number = mark.active ? laneNumber(mark.displayName) : null;
    if (number) {
      const superscript = document.createElement('sup');
      superscript.className = 'krypton-window__lane-number';
      superscript.textContent = number;
      el.appendChild(superscript);
    }
    el.title = `${mark.displayName} · ${mark.backendId}${mark.active ? ' · active lane' : ''}`;
    return el;
  }

  /**
   * spec 220: follow the active tab's focused content view and report its repo's
   * uncommitted line volume on this window's own rail.
   *
   * Unlike the project name beside it, the answer changes *under* a fixed
   * working directory, so this one subscribes: `diffStatStore` polls per repo
   * root — shared across every window on the same project — and the lane-idle
   * bridge in `attachToBus` pushes it a beat early at turn boundaries.
   *
   * Async because the cwd → repo root resolution is a git call (cached per cwd),
   * so the focused directory is re-read after the await: a focus change that
   * lands mid-resolution must not leave the rail subscribed to the pane the user
   * just left.
   */
  private async syncWindowDiffStat(win: KryptonWindow): Promise<void> {
    const dir = this.focusedProjectDir(win);
    const source = dir ? await this.diffStatSource(win, dir) : null;

    // The window may have closed or moved on while git answered.
    if (!this.windows.has(win.id)) return;
    // Focus may also have moved on. Two syncs in flight can finish out of order
    // — a cached root resolves instantly while an uncached one costs a git call
    // — so without this the slower, older answer would win and leave the rail
    // reporting the pane the user just left.
    if (this.focusedProjectDir(win) !== dir) return;
    const key = source ? diffStatKey(source) : null;
    if (this.diffStatSourceByWindow.has(win.id) && this.diffStatSourceByWindow.get(win.id) === key) {
      // Same repo: keep the subscription and just re-render. Cheap — the
      // key compare below drops it before it touches the DOM.
      this.renderWindowDiffStat(win, source ? diffStatBadge(diffStatStore.snapshot(source)) : null);
      return;
    }

    this.diffStatUnsubscribeByWindow.get(win.id)?.();
    this.diffStatUnsubscribeByWindow.delete(win.id);
    this.diffStatSourceByWindow.set(win.id, key);

    if (!source) {
      this.renderWindowDiffStat(win, null);
      return;
    }
    const render = (): void =>
      this.renderWindowDiffStat(win, diffStatBadge(diffStatStore.snapshot(source)));
    this.diffStatUnsubscribeByWindow.set(win.id, diffStatStore.subscribe(source, render));
    // A repo already being polled for another window has counts to show now.
    render();
  }

  /**
   * spec 220: where the focused view's counts come from. An SSH Harness's
   * directory is a path on the remote host (spec 247), so its runtime answers;
   * resolving that path locally would find nothing, or a same-named local repo.
   */
  private async diffStatSource(win: KryptonWindow, dir: string): Promise<DiffStatSource | null> {
    const workspace = this.focusedContentView(win)?.getWorkspace?.();
    if (workspace?.kind === 'ssh') return { kind: 'ssh', runtimeId: workspace.runtimeId, cwd: dir };
    const root = await this.resolveRepoRoot(dir);
    return root ? { kind: 'local', root } : null;
  }

  /**
   * spec 220: the diff stat — `+added -removed` for the focused view's repo,
   * magnified to the same size as the project's drop cap and the lane logo so
   * the rail's right end reads as one phrase: *project, volume, lane*.
   *
   * Absent when the focused pane has no repo, and absent on a clean tree — a
   * readout with nothing to report says nothing rather than holding rail space
   * for a zero.
   */
  private renderWindowDiffStat(win: KryptonWindow, badge: DiffStatBadge | null): void {
    const footer = win.element.querySelector<HTMLElement>('.krypton-window__footer');
    if (!footer) return;
    let el = footer.querySelector<HTMLElement>('.krypton-window__diff-stat');

    if (!badge) {
      el?.remove();
      this.diffStatKeyByWindow.delete(win.id);
      return;
    }
    const key = `${badge.added} ${badge.removed} ${badge.title}`;
    if (el && this.diffStatKeyByWindow.get(win.id) === key) return;
    this.diffStatKeyByWindow.set(win.id, key);

    if (!el) {
      el = document.createElement('span');
      el.className = 'krypton-window__diff-stat';
      // Visual placement is CSS `order`; the insertion point only decides
      // reading order, and the counts must follow the project they belong to.
      // Anchored on the badge rather than prepended, because this readout is
      // created after an await while the badge is not — whichever lands first,
      // a screen reader still hears "krypton" before its counts.
      const projectEl = footer.querySelector('.krypton-window__project');
      if (projectEl) projectEl.after(el);
      else footer.prepend(el);
    }
    const added = document.createElement('span');
    added.className = 'krypton-window__diff-add';
    added.textContent = badge.added;
    const removed = document.createElement('span');
    removed.className = 'krypton-window__diff-del';
    removed.textContent = badge.removed;
    el.replaceChildren(added, removed);
    // The tokens are abbreviated past a thousand; the exact counts, the file
    // count and any lower-bound caveat live here, where there is room.
    el.title = badge.title;
    el.setAttribute('aria-label', badge.title);
  }

  /** The active tab's focused pane's content view — what the window's rail
   *  currently answers for. */
  private focusedContentView(win: KryptonWindow): ContentView | null {
    const tab = win.tabs[win.activeTabIndex];
    const pane = tab ? this.findPaneInTree(tab.paneTree, tab.focusedPaneId) : null;
    return pane?.contentView ?? null;
  }

  /** The working directory the window's rail currently answers for. Shared by
   *  the project badge and the diff stat, which must never disagree about whose
   *  project they are describing. */
  private focusedProjectDir(win: KryptonWindow): string | null {
    return this.focusedContentView(win)?.getWorkingDirectory?.() ?? null;
  }

  /** spec 219: follow the active tab's focused content view and name its project
   *  on this window's own rail. Unlike the quotas and the lane strip there is
   *  nothing to subscribe to — a view's working directory is fixed for its
   *  lifetime, so the four existing sync points are exactly the moments the
   *  answer can change. */
  private syncWindowProjectBadge(win: KryptonWindow): void {
    const dir = this.focusedProjectDir(win);
    this.renderWindowProjectBadge(win, projectBadge(dir, getHomeLikePrefix()));
  }

  /**
   * spec 219: the project badge — the focused view's project name, magnified out
   * of the 28px rail so several tiled windows can be told apart at scanning
   * distance without focusing one to read it.
   *
   * It trails the rail, immediately left of the lane strip's drop-capped name, so
   * "which project" and "which lane" read as one glance target at the right end
   * instead of two at opposite corners. Only the name's first two characters
   * magnify — a drop cap — so the glance target stays a fixed size no matter how
   * long the project is called,
   * while the rest of the name stays readable at the rail's own size. The
   * magnification is `font-size` on both the project pair and the active lane,
   * so they share one baseline. Removed entirely when the focused pane has no
   * project (a terminal), so a terminal-only window's rail is unchanged.
   */
  private renderWindowProjectBadge(win: KryptonWindow, badge: ProjectBadge | null): void {
    const footer = win.element.querySelector<HTMLElement>('.krypton-window__footer');
    if (!footer) return;
    let el = footer.querySelector<HTMLElement>('.krypton-window__project');

    if (!badge) {
      el?.remove();
      this.projectBadgeKeyByWindow.delete(win.id);
      return;
    }
    const key = `${badge.label}\u0000${badge.title}`;
    if (el && this.projectBadgeKeyByWindow.get(win.id) === key) return;
    this.projectBadgeKeyByWindow.set(win.id, key);

    if (!el) {
      el = document.createElement('span');
      el.className = 'krypton-window__project';
      // Visual placement is CSS `order`, so the insertion point only decides
      // reading order: first, because the project is what identifies the window.
      footer.prepend(el);
    }
    const initials = document.createElement('span');
    initials.className = 'krypton-window__project-initials';
    initials.textContent = badge.initials;
    const rest = document.createElement('span');
    rest.className = 'krypton-window__project-rest';
    rest.textContent = badge.rest;
    el.replaceChildren(initials, rest);
    // The label is truncated; the full path is never lost, it moves here. The
    // a11y label rejoins the two halves, which a screen reader would otherwise
    // announce as two unrelated runs of text.
    el.title = badge.title;
    el.setAttribute('aria-label', `project ${badge.label} — ${badge.title}`);
  }

  private focusContentView(contentView: ContentView): void {
    if (contentView.focusView) {
      contentView.focusView();
      return;
    }
    contentView.element.focus({ preventScroll: true });
  }

  /** Move OS/DOM focus onto a pane's input surface.
   *  Native paste (Cmd+V) is delivered to document.activeElement, so compositor
   *  window focus must move DOM focus or paste lands in the previous content view. */
  private focusPaneSurface(pane: Pane): void {
    if (pane.contentView) {
      if (paneContentHoldsFocus(pane.contentView.element, document.activeElement)) {
        return;
      }
      this.focusContentView(pane.contentView);
      return;
    }
    pane.terminal?.focus();
  }

  /** Remove pane-tree elements from a content area, keeping HUD overlays */
  private clearPaneTree(contentEl: HTMLElement): void {
    const toRemove: Element[] = [];
    for (const child of Array.from(contentEl.children)) {
      const cl = child.classList;
      if (!cl.contains('krypton-fire-canvas') &&
          !cl.contains('krypton-circuit-trace-canvas') &&
          !cl.contains('krypton-uplink') &&
          !cl.contains('krypton-activity-trace')) {
        toRemove.push(child);
      }
    }
    for (const el of toRemove) el.remove();
  }

  /**
   * Set the frontend theme engine. The compositor will use it to build the
   * xterm.js theme and will register for theme change callbacks.
   */
  setThemeEngine(engine: FrontendThemeEngine): void {
    this.themeEngine = engine;

    // Use the theme engine's xterm theme if available — always force
    // transparent canvas background (visual backdrop handled by CSS).
    const xtermTheme = engine.buildXtermTheme();
    if (Object.keys(xtermTheme).length > 0) {
      xtermTheme.background = XTERM_TRANSPARENT_BG;
      this.terminalTheme = xtermTheme;
    }

    // Listen for theme changes — update all existing terminals
    engine.onChange(() => {
      this.updateTerminalThemes();
    });
  }

  /**
   * Update all existing terminal instances with the current theme.
   * Called on theme hot-reload so open terminals reflect the new colors.
   */
  private updateTerminalThemes(): void {
    if (!this.themeEngine) return;

    const xtermTheme = this.themeEngine.buildXtermTheme();
    // Canvas background is always fully transparent — the visual backdrop
    // lives on .krypton-window via CSS (see XTERM_TRANSPARENT_BG comment).
    xtermTheme.background = XTERM_TRANSPARENT_BG;
    this.terminalTheme = xtermTheme;

    // Update all workspace terminals (all panes in all tabs in all windows)
    for (const [, win] of this.windows) {
      for (const tab of win.tabs) {
        for (const pane of this.collectPanes(tab.paneTree)) {
          if (pane.terminal) pane.terminal.options.theme = xtermTheme;
        }
      }
    }

    // Update Quick Terminal if it exists
    if (this.qtTerminal) {
      this.qtTerminal.terminal.options.theme = xtermTheme;
    }

    // Index-0 windows and Quick Terminal wear the theme accent; other
    // windows keep their distinguishing palette colors. A window whose accent
    // the user picked (spec 304) is re-resolved instead, so the
    // theme-following entry tracks the new theme and the pick is never lost.
    const primary = this.paletteColor(0);
    for (const [id, win] of this.windows) {
      const pick = this.accentPicks.get(id);
      if (pick !== undefined) {
        this.applyAccentPick(win.element, pick);
      } else if ((this.windowColorIndex.get(id) ?? 0) === 0) {
        this.applyAccentColor(win.element, primary);
      }
    }
    if (this.qtElement) this.applyAccentColor(this.qtElement, primary);

    this.wheelRail?.refreshColors();
    // spec 283: re-theme rendered harness SVG cards in place.
    refreshSvgFencePreviews(document);
  }

  /**
   * Build the static striped header-accent band below the titlebar and append
   * it to `chrome`. The live oscilloscope variant (specs 188/189) was removed:
   * it redrew a canvas every frame while any window had output, which kept
   * WebKit repainting the chrome under it.
   */
  private buildHeaderAccent(chrome: HTMLElement): void {
    const div = document.createElement('div');
    div.className = 'krypton-window__header-accent';
    chrome.appendChild(div);
  }

  /**
   * Set the Claude hook manager. The compositor will use it to create
   * badge and tool indicator elements in window chrome.
   */
  setClaudeHookManager(manager: ClaudeHookManager): void {
    this.claudeHookManager = manager;
  }

  /** Get the currently focused window ID */
  get focusedId(): WindowId | null {
    return this.focusedWindowId;
  }

  /** Get the content element of the focused window (for overlay layers like visualizer) */
  getFocusedContentElement(): HTMLElement | null {
    if (!this.focusedWindowId) return null;
    const win = this.windows.get(this.focusedWindowId);
    return win?.contentElement ?? null;
  }

  /** Get all window IDs in creation order */
  get windowIds(): WindowId[] {
    return Array.from(this.windows.keys());
  }

  /** Get count of windows */
  get windowCount(): number {
    return this.windows.size;
  }

  /** Get pinned windows with their display labels and IDs */
  get pinnedWindows(): Array<{ id: WindowId; label: string }> {
    const result: Array<{ id: WindowId; label: string }> = [];
    for (const [id, win] of this.windows) {
      if (win.pinned) {
        const labelEl = win.element.querySelector<HTMLElement>('.krypton-window__label');
        const label = labelEl?.dataset.title ?? labelEl?.textContent ?? id;
        result.push({ id, label });
      }
    }
    return result;
  }

  /** Get the animation engine instance */
  get animationEngine(): AnimationEngine {
    return this.animation;
  }

  /** Get the sound engine instance */
  get soundEngine(): SoundEngine {
    return this.sound;
  }

  /** Get the extension manager instance */
  get extensionManager(): ExtensionManager {
    return this.extensions;
  }

  /** Get the dashboard manager instance */
  get dashboardManager(): DashboardManager {
    return this.dashboards;
  }

  // ─── Shader Controls ─────────────────────────────────────────────

  /** Cycle shader preset on the focused pane */
  cycleShaderPreset(): void {
    const pane = this.getFocusedPane();
    if (!pane) return;

    if (pane.shaderInstance) {
      const next = this.shaderEngine.cyclePreset(pane.shaderInstance);
      console.log(`[krypton:shaders] Cycled to preset: ${next}`);
    } else {
      // No shader yet — attach with 'crt' (first real preset)
      pane.shaderInstance = this.shaderEngine.attach(
        pane.element,
        'crt' as ShaderPreset,
        this.shaderConfig.intensity,
      );
    }
  }

  /** Toggle shaders on/off globally for all panes */
  toggleShadersGlobally(): void {
    this.shaderConfig.enabled = !this.shaderConfig.enabled;
    console.log(`[krypton:shaders] Globally ${this.shaderConfig.enabled ? 'enabled' : 'disabled'}`);

    if (this.shaderConfig.enabled) {
      // Attach shaders to all panes that don't have one
      const preset = (this.shaderConfig.preset !== 'none' ? this.shaderConfig.preset : 'crt') as ShaderPreset;
      this._forEachPane((pane) => {
        if (!pane.shaderInstance) {
          pane.shaderInstance = this.shaderEngine.attach(
            pane.element,
            preset,
            this.shaderConfig.intensity,
          );
        }
      });
    } else {
      // Detach shaders from all panes
      this._forEachPane((pane) => {
        if (pane.shaderInstance) {
          this.shaderEngine.detach(pane.shaderInstance);
          pane.shaderInstance = null;
        }
      });
    }
  }

  /** Re-apply shader settings to all existing panes (for config hot-reload) */
  reapplyShaderConfig(config: ShaderConfig): void {
    this.shaderConfig = config;
    this.shaderEngine = new ShaderEngine({
      fps_cap: config.fps_cap,
      animate: config.animate,
    });

    // Detach all existing shaders
    this._forEachPane((pane) => {
      if (pane.shaderInstance) {
        this.shaderEngine.detach(pane.shaderInstance);
        pane.shaderInstance = null;
      }
    });

    // Re-attach if enabled
    if (config.enabled && config.preset !== 'none') {
      this._forEachPane((pane) => {
        pane.shaderInstance = this.shaderEngine.attach(
          pane.element,
          config.preset as ShaderPreset,
          config.intensity,
        );
      });
    }
  }

  /** Iterate over every pane in every tab of every window */
  private _forEachPane(fn: (pane: Pane) => void): void {
    for (const [, win] of this.windows) {
      for (const tab of win.tabs) {
        for (const pane of this.collectPanes(tab.paneTree)) {
          fn(pane);
        }
      }
    }
  }

  /** Register callback for focus changes */
  onFocusChange(cb: (id: WindowId | null) => void): void {
    this.onFocusChangeCallbacks.push(cb);
  }

  /** Register callback invoked after window relayout (for resizing overlays) */
  onRelayout(cb: () => void): void {
    this.onRelayoutCallbacks.push(cb);
  }

  /** Set custom key event handler for all terminals (called by InputRouter) */
  setCustomKeyHandler(handler: CustomKeyHandler): void {
    this.customKeyHandler = handler;
    // Attach to all panes in all tabs in all windows
    for (const [, win] of this.windows) {
      for (const tab of win.tabs) {
        for (const pane of this.collectPanes(tab.paneTree)) {
          if (pane.terminal) pane.terminal.attachCustomKeyEventHandler(handler);
        }
      }
    }
    // Also attach to Quick Terminal if it exists
    if (this.qtTerminal) {
      this.qtTerminal.terminal.attachCustomKeyEventHandler(handler);
    }
  }

  /** Palette entry, with index 0 taken from the active color theme. */
  private paletteColor(index: number): AccentColor {
    if (index === 0) {
      const accent = this.themeEngine?.primaryAccent();
      if (accent) return { name: 'theme', hex: accent.hex, rgb: accent.rgb };
    }
    return ACCENT_PALETTE[index] ?? ACCENT_PALETTE[0];
  }

  /** Allocate the next available accent color from the palette */
  private allocateAccentColor(windowId: WindowId): AccentColor {
    for (let i = 0; i < ACCENT_PALETTE.length; i++) {
      if (!this.usedColorIndices.has(i)) {
        this.usedColorIndices.add(i);
        this.windowColorIndex.set(windowId, i);
        return this.paletteColor(i);
      }
    }
    // All colors in use — wrap around using window count as tiebreaker
    const idx = this.windowColorIndex.size % ACCENT_PALETTE.length;
    this.windowColorIndex.set(windowId, idx);
    return this.paletteColor(idx);
  }

  /** Free a window's accent color so it can be reused */
  private freeAccentColor(windowId: WindowId): void {
    this.accentPicks.delete(windowId);
    const idx = this.windowColorIndex.get(windowId);
    if (idx !== undefined) {
      this.windowColorIndex.delete(windowId);
      // Only free the index if no other window is using it
      let stillUsed = false;
      for (const otherIdx of this.windowColorIndex.values()) {
        if (otherIdx === idx) { stillUsed = true; break; }
      }
      if (!stillUsed) {
        this.usedColorIndices.delete(idx);
      }
    }
  }

  /** Apply accent color CSS custom properties to a DOM element */
  private applyAccentColor(el: HTMLElement, color: AccentColor): void {
    el.style.setProperty('--krypton-window-accent', color.hex);
    el.style.setProperty('--krypton-window-accent-rgb', color.rgb);
  }

  /** Palette the user picks from (spec 304). Entry 0's hex follows the active
   *  color theme; the names stay stable so a persisted pick survives a theme
   *  change. */
  accentOptions(): ReadonlyArray<AccentColor> {
    return ACCENT_PALETTE.map((entry, index) => {
      const resolved = this.paletteColor(index);
      return { name: entry.name, hex: resolved.hex, rgb: resolved.rgb };
    });
  }

  /** Palette entry name the user picked for a window, or null when automatic. */
  pickedAccentName(windowId: WindowId): string | null {
    return this.accentPicks.get(windowId) ?? null;
  }

  /** Paint a window with an explicitly picked palette color; `null` reverts it
   *  to the compositor-allocated color (or, on a harness host, to the active
   *  lane's). The auto-allocated index is never released, so the revert needs
   *  no snapshot. Spec 304. */
  setWindowAccentPick(windowId: WindowId, name: string | null): void {
    const win = this.windows.get(windowId);
    if (!win) return;
    if (name === null) {
      if (!this.accentPicks.delete(windowId)) return;
      this.clearAccentPick(win.element);
    } else {
      const entry = ACCENT_PALETTE.find((color) => color.name === name);
      if (!entry) return;
      if (this.accentPicks.get(windowId) === entry.name) return;
      this.accentPicks.set(windowId, entry.name);
      this.applyAccentPick(win.element, entry.name);
    }
    this.scheduleWorkspaceStateSave();
  }

  /** Write the pick vars + marker attribute. The stylesheet rule
   *  (`window.css` .krypton-window[data-accent-pick]) maps them onto the window
   *  accent vars with `!important`, so this beats both the compositor's own
   *  inline base and the harness lane rule without removing either. */
  private applyAccentPick(el: HTMLElement, name: string): void {
    const index = ACCENT_PALETTE.findIndex((color) => color.name === name);
    if (index < 0) return;
    const color = this.paletteColor(index);
    el.style.setProperty('--krypton-accent-pick', color.hex);
    el.style.setProperty('--krypton-accent-pick-rgb', color.rgb);
    el.dataset.accentPick = name;
  }

  private clearAccentPick(el: HTMLElement): void {
    el.style.removeProperty('--krypton-accent-pick');
    el.style.removeProperty('--krypton-accent-pick-rgb');
    delete el.dataset.accentPick;
  }

  /** Get the cwd of the focused pane's shell, if available */
  private async getFocusedCwd(): Promise<string | null> {
    const pane = this.getFocusedPane();
    if (!pane) return null;

    // If the pane has a PTY session, ask the backend for its cwd
    if (pane.sessionId !== null) {
      try {
        return await invoke<string | null>('get_pty_cwd', {
          sessionId: pane.sessionId,
        });
      } catch {
        return null;
      }
    }

    // Content view (e.g. AI agent) — use its project directory
    return pane.contentView?.getWorkingDirectory?.() ?? null;
  }

  private getFocusedWorkspace(): WorkspaceRef | null {
    return this.getFocusedPane()?.contentView?.getWorkspace?.() ?? null;
  }

  private blockLocalViewForRemote(label: string): boolean {
    if (this.getFocusedWorkspace()?.kind !== 'ssh') return false;
    this.showNotification(`${label} is not available for remote Harness files`);
    return true;
  }

  /** Create a new terminal window, spawn a PTY, and add it to the layout */
  async createWindow(options: CreateWindowOptions = {}): Promise<WindowId> {
    const restoring = options.restoring === true;
    // Exit maximize mode when creating a new window
    if (this.maximizedWindowId) {
      this.maximizedWindowId = null;
      this.showAllWindows();
    }

    // Inherit cwd from the focused window
    const cwd = await this.getFocusedCwd();
    const id = nextWindowId();

    // Build DOM structure — cyberpunk chrome
    const el = document.createElement('div');
    el.id = id;
    el.className = 'krypton-window';
    el.dataset.windowId = id;
    el.dataset.windowNumber = String(windowIdCounter);

    // Assign unique accent color
    const accentColor = this.allocateAccentColor(id);
    this.applyAccentColor(el, accentColor);

    // Session counter for display
    const sessionNum = String(windowIdCounter).padStart(2, '0');

    const chrome = document.createElement('div');
    chrome.className = 'krypton-window__chrome';

    const titlebar = document.createElement('div');
    titlebar.className = 'krypton-window__titlebar';

    // Left side: status dot + session label
    const labelGroup = document.createElement('div');
    labelGroup.className = 'krypton-window__label-group';

    const statusDot = document.createElement('div');
    statusDot.className = 'krypton-window__status-dot';

    const label = document.createElement('span');
    label.className = 'krypton-window__label';
    const tail = this.createLabelTail();
    this.paintWindowLabel(label, tail, `session_${sessionNum}`);

    labelGroup.appendChild(statusDot);
    // Claude Code badge (sparkle indicator)
    if (this.claudeHookManager) {
      labelGroup.appendChild(this.claudeHookManager.createBadge());
    }
    labelGroup.appendChild(label);

    // Right side: Claude tool indicator + PTY status + session mark
    const ptyStatus = document.createElement('span');
    ptyStatus.className = 'krypton-window__pty-status';
    ptyStatus.textContent = 'starting...';
    const titleEndChildren: HTMLElement[] = [];
    if (this.claudeHookManager) titleEndChildren.push(this.claudeHookManager.createToolIndicator());
    titleEndChildren.push(ptyStatus, tail);

    // Tab bar lives in the titlebar row, between the label and the end cluster.
    const tabBar = document.createElement('div');
    tabBar.className = 'krypton-window__tabbar';

    titlebar.appendChild(labelGroup);
    titlebar.appendChild(tabBar);
    titlebar.appendChild(this.createTitlebarEnd(...titleEndChildren));
    chrome.appendChild(titlebar);

    // Header accent bar below titlebar — static striped band.
    this.buildHeaderAccent(chrome);

    // Content area
    const content = document.createElement('div');
    content.className = 'krypton-window__content';

    // Claude Code HUD elements inside content area
    if (this.claudeHookManager) {
      content.appendChild(this.claudeHookManager.createUplinkBar());
      content.appendChild(this.claudeHookManager.createActivityTrace());
    }

    // 3D perspective wrapper — isolates the 3D context from backdrop-filter
    const perspectiveWrap = document.createElement('div');
    perspectiveWrap.className = 'krypton-window__perspective';
    perspectiveWrap.appendChild(content);

    // Footer bar (project badge, diff stat, lane strip)
    const footer = document.createElement('div');
    footer.className = 'krypton-window__footer';

    el.appendChild(chrome);
    el.appendChild(perspectiveWrap);
    el.appendChild(footer);
    this.workspace.appendChild(el);

    // Fix mouse coordinates under perspective tilt
    installPerspectiveMouseFix(content);

    // Create first tab with a single pane
    const wrapper = this.createTabWrapper(content);
    const pane = this.createPane(wrapper);
    const tabId = nextTabId();
    const tabEl = this.buildTabElement(tabId, 0, 'Shell 1');
    tabBar.appendChild(tabEl);

    const tab: Tab = {
      id: tabId,
      title: 'Shell 1',
      paneTree: { type: 'leaf', pane },
      focusedPaneId: pane.id,
      element: tabEl,
      contentWrapperEl: wrapper,
      sidePaneIds: [],
    };

    // Create window record
    const win: KryptonWindow = {
      id,
      tabs: [tab],
      activeTabIndex: 0,
      gridSlot: { col: 0, row: 0, colSpan: 1, rowSpan: 1 },
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      element: el,
      tabBarElement: tabBar,
      contentElement: content,
      pinned: false,
    };
    const stageSnapshots = this.layoutMode === LayoutMode.Stage
      ? this.snapshotStageVisuals()
      : null;
    this.windows.set(id, win);
    this.wirePaneMouse(win);
    this.updateTabBar(win);
    this.syncWindowChrome(win);

    // Focus the new window BEFORE relayout so that Focus layout
    // places it on the left (main) column immediately.
    const previousFocus = this.focusedWindowId;
    this.focusWindowQuiet(id);
    this.scrollInsertNewWindow(id, previousFocus);
    this.stageInsertNewWindow(id);

    // Snapshot existing window positions, relayout, then animate the transition
    const snapshots = this.snapshotBounds();
    this.relayout();
    await this.nextFrame();
    this.fitAll();

    // Animate: morph existing windows + entrance effect on new window
    if (restoring) {
      // The temporary pane is replaced by restoreWorkspace() immediately.
    } else if (stageSnapshots) {
      void this.animateStageTransition(stageSnapshots);
    } else if (this.layoutMode === LayoutMode.Wheel) {
      void this.syncWheelFocus();
    } else {
      this.animation.entrance(el);
      this.animateRelayout(snapshots.filter((s) => s.id !== id));
    }

    // Sound: window create
    if (!restoring) this.sound.play('window.create');

    // Listen for shell title changes (OSC 0/2 sequences)
    this.wireTitleSync(
      pane.terminal!,
      (styled) => {
        this.paintWindowLabel(label, tail, styled);
        tab.title = styled;
        const titleEl = tab.element.querySelector('.krypton-tab__title');
        if (titleEl) titleEl.textContent = styled;
      },
      {
        format: this.claudeHookManager
          ? (raw) => this.claudeHookManager!.formatTerminalTitle(raw)
          : undefined,
      },
    );

    if (!restoring) {
      // Wire input BEFORE spawning so xterm.js replies (e.g. fish DA1 reply)
      // emitted during shell startup are buffered and flushed.
      this.wirePaneInput(pane);
      await this.spawnPaneSession(pane, id, tabId, cwd);
    }

    if (pane.sessionId !== null) {
      this.paintWindowLabel(label, tail, `session_${String(pane.sessionId).padStart(2, '0')}`);
      ptyStatus.textContent = 'pty // active';
      this.updateWindowCwd(pane.sessionId, ptyStatus);
    } else if (restoring) {
      ptyStatus.textContent = 'workspace // restoring';
    } else {
      ptyStatus.textContent = 'pty // failed';
    }

    // Click to focus
    el.addEventListener('mousedown', () => {
      this.focusWindow(id);
    });

    return id;
  }

  /** Ask the long-lived Rust process whether this is the first frontend load or
   *  a replacement WebContent process. */
  async loadWorkspaceBootstrap(): Promise<WorkspaceBootstrap> {
    return invoke<WorkspaceBootstrap>('load_workspace_bootstrap');
  }

  /** Start change-triggered persistence after startup/restore has reached a
   *  coherent state. `visibilitychange` gives the backend one final snapshot
   *  before WebKit begins background scheduling. */
  startWorkspacePersistence(): void {
    if (this.workspacePersistenceEnabled) return;
    this.workspacePersistenceEnabled = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) void this.persistWorkspaceState();
    });
    this.scheduleWorkspaceStateSave();
  }

  private scheduleWorkspaceStateSave(): void {
    if (!this.workspacePersistenceEnabled) return;
    if (this.workspaceSaveTimer) clearTimeout(this.workspaceSaveTimer);
    this.workspaceSaveTimer = setTimeout(() => {
      this.workspaceSaveTimer = null;
      void this.persistWorkspaceState();
    }, 100);
  }

  private async persistWorkspaceState(): Promise<void> {
    if (!this.workspacePersistenceEnabled || this.windows.size === 0) return;
    if (this.workspaceSaveTimer) {
      clearTimeout(this.workspaceSaveTimer);
      this.workspaceSaveTimer = null;
    }
    const snapshot = this.createWorkspaceSnapshot();
    const serialized = JSON.stringify(snapshot);
    if (serialized === this.lastWorkspaceSnapshotJson) return;
    this.lastWorkspaceSnapshotJson = serialized;
    this.workspaceSaveChain = this.workspaceSaveChain.then(async () => {
      try {
        await invoke('save_workspace_state', { snapshot });
      } catch (e) {
        if (this.lastWorkspaceSnapshotJson === serialized) this.lastWorkspaceSnapshotJson = '';
        console.error('[Krypton] Failed to persist workspace state:', e);
      }
    });
    await this.workspaceSaveChain;
  }

  private snapshotPaneTree(node: PaneNode): WorkspacePaneSnapshot {
    if (node.type === 'leaf') {
      return {
        type: 'leaf',
        sessionId: node.pane.sessionId,
        contentType: node.pane.contentView?.type ?? 'terminal',
      };
    }
    return {
      type: 'split',
      direction: node.direction,
      ratio: node.ratio,
      first: this.snapshotPaneTree(node.first),
      second: this.snapshotPaneTree(node.second),
    };
  }

  private createWorkspaceSnapshot(): WorkspaceSnapshot {
    const windows = Array.from(this.windows.values());
    const indexes = new Map(windows.map((win, index) => [win.id, index]));
    const indexOf = (id: WindowId | null): number => id === null ? -1 : indexes.get(id) ?? -1;
    return {
      version: WORKSPACE_SNAPSHOT_VERSION,
      layoutMode: this.layoutMode,
      focusedWindowIndex: Math.max(0, indexOf(this.focusedWindowId)),
      maximizedWindowIndex: this.maximizedWindowId === null
        ? null
        : Math.max(0, indexOf(this.maximizedWindowId)),
      windows: windows.map((win) => ({
        activeTabIndex: win.activeTabIndex,
        pinned: win.pinned,
        ...(this.accentPicks.has(win.id) ? { accent: this.accentPicks.get(win.id) } : {}),
        tabs: win.tabs.map((tab) => ({
          title: tab.title,
          focusedPaneIndex: Math.max(
            0,
            this.collectPanes(tab.paneTree).findIndex((pane) => pane.id === tab.focusedPaneId),
          ),
          paneTree: this.snapshotPaneTree(tab.paneTree),
        })),
      })),
      depthOrder: this.depthOrder.map(indexOf).filter((index) => index >= 0),
      scrollState: {
        columns: this.scrollState.columns.map((column) => ({
          windowIndexes: column.windowIds.map(indexOf).filter((index) => index >= 0),
          width: column.width.value,
          heights: column.heights.slice(),
        })),
        cameraX: this.scrollState.cameraX,
      },
      stageState: {
        order: this.stageState.order.map(indexOf).filter((index) => index >= 0),
        frame: { ...this.stageState.frame },
      },
      quickTerminalSessionId: this.qtSessionId ?? this.restoredQuickTerminalSessionId,
      quickTerminalVisible: this.qtVisible,
    };
  }

  /** Rebuild the compositor around live backend PTYs. Content-only views cannot
   *  be recreated safely because their JS state died with WebContent, so their
   *  exact pane position is retained as an explicit recovery notice. */
  async restoreWorkspace(bootstrap: WorkspaceBootstrap): Promise<WorkspaceRestoreResult> {
    const plan = planWorkspaceRecovery(bootstrap.snapshot, bootstrap.activeSessionIds);
    const usedSessions = new Set<number>();
    const counters: RestoreCounters = {
      reattachedSessions: 0,
      missingSessions: 0,
      lostContentViews: 0,
    };
    const restoredWindowIds: WindowId[] = [];
    const snapshot = plan.snapshot;

    if (snapshot) {
      this.layoutMode = snapshot.layoutMode;
      for (const windowSnapshot of snapshot.windows) {
        restoredWindowIds.push(await this.restoreWindow(windowSnapshot, plan.activeSessionIds, usedSessions, counters));
      }
    }

    for (const sessionId of plan.orphanSessionIds) {
      if (usedSessions.has(sessionId)) continue;
      const orphan: WorkspaceWindowSnapshot = {
        activeTabIndex: 0,
        pinned: false,
        tabs: [{
          title: `Recovered PTY ${sessionId}`,
          focusedPaneIndex: 0,
          paneTree: {
            type: 'leaf',
            sessionId,
            contentType: 'terminal',
          },
        }],
      };
      restoredWindowIds.push(await this.restoreWindow(orphan, plan.activeSessionIds, usedSessions, counters));
    }

    if (snapshot?.quickTerminalSessionId !== null
        && snapshot?.quickTerminalSessionId !== undefined
        && plan.activeSessionIds.has(snapshot.quickTerminalSessionId)
        && !usedSessions.has(snapshot.quickTerminalSessionId)) {
      this.restoredQuickTerminalSessionId = snapshot.quickTerminalSessionId;
      usedSessions.add(snapshot.quickTerminalSessionId);
      counters.reattachedSessions++;
    }

    if (restoredWindowIds.length === 0) return { ...counters, orphanSessions: plan.orphanSessionIds.length };

    const idAt = (index: number): WindowId | null => restoredWindowIds[index] ?? null;
    if (snapshot) {
      this.depthOrder = snapshot.depthOrder.map(idAt).filter((id): id is WindowId => id !== null);
      this.scrollState = {
        columns: snapshot.scrollState.columns.map((column) => ({
          windowIds: column.windowIndexes.map(idAt).filter((id): id is WindowId => id !== null),
          width: { kind: 'proportion' as const, value: column.width },
          heights: column.heights.slice(),
        })).filter((column) => column.windowIds.length > 0),
        cameraX: snapshot.scrollState.cameraX,
      };
      this.stageState = {
        order: snapshot.stageState.order.map(idAt).filter((id): id is WindowId => id !== null),
        frame: { ...snapshot.stageState.frame },
      };
      this.stageFrameInitialized = true;
      const focusId = idAt(snapshot.focusedWindowIndex) ?? restoredWindowIds[0];
      this.focusWindowQuiet(focusId);
      this.maximizedWindowId = idAt(snapshot.maximizedWindowIndex ?? -1);
    } else {
      this.focusWindowQuiet(restoredWindowIds[0]);
    }

    this.relayout();
    if (this.maximizedWindowId) this.applyRestoredMaximize(this.maximizedWindowId);
    await this.nextFrame();
    this.fitAll();
    this.refocusTerminal();

    if (snapshot?.quickTerminalVisible && this.restoredQuickTerminalSessionId !== null) {
      await this.showQuickTerminal();
    }

    queueMicrotask(() => {
      for (const sessionId of usedSessions) this.closePaneIfSessionAlreadyExited(sessionId);
    });

    return { ...counters, orphanSessions: plan.orphanSessionIds.length };
  }

  private async restoreWindow(
    snapshot: WorkspaceWindowSnapshot,
    activeSessions: ReadonlySet<number>,
    usedSessions: Set<number>,
    counters: RestoreCounters,
  ): Promise<WindowId> {
    const id = await this.createWindow({ restoring: true });
    const win = this.windows.get(id);
    if (!win) throw new Error(`Restored window ${id} disappeared during reconstruction`);

    const initialTab = win.tabs[0];
    this.disposePaneTree(initialTab.paneTree);
    initialTab.contentWrapperEl?.remove();
    win.tabs = [];
    win.tabBarElement.innerHTML = '';

    for (let tabIndex = 0; tabIndex < snapshot.tabs.length; tabIndex++) {
      const tabSnapshot = snapshot.tabs[tabIndex];
      const wrapper = this.createTabWrapper(win.contentElement);
      const tabId = nextTabId();
      let tab!: Tab;
      const paneTree = this.restorePaneTree(
        tabSnapshot.paneTree,
        wrapper,
        id,
        tabId,
        activeSessions,
        usedSessions,
        counters,
        (styled) => {
          if (!tab) return;
          tab.title = styled;
          const titleEl = tab.element.querySelector('.krypton-tab__title');
          if (titleEl) titleEl.textContent = styled;
          if (win.tabs[win.activeTabIndex] === tab) this.paintWindowLabelFromEl(win.element, styled);
        },
      );
      const panes = this.collectPanes(paneTree);
      const focusedPane = panes[Math.min(tabSnapshot.focusedPaneIndex, panes.length - 1)] ?? panes[0];
      const tabEl = this.buildTabElement(tabId, tabIndex, tabSnapshot.title);
      tab = {
        id: tabId,
        title: tabSnapshot.title,
        paneTree,
        focusedPaneId: focusedPane.id,
        element: tabEl,
        contentWrapperEl: wrapper,
        sidePaneIds: [],
      };
      win.tabs.push(tab);
    }

    win.activeTabIndex = Math.min(snapshot.activeTabIndex, win.tabs.length - 1);
    win.pinned = snapshot.pinned;
    win.element.classList.toggle('krypton-window--pinned', win.pinned);
    // Spec 304: replay an explicitly picked accent. An unknown name (palette
    // renamed between releases) is dropped and the window stays automatic.
    if (snapshot.accent !== undefined && ACCENT_PALETTE.some((color) => color.name === snapshot.accent)) {
      this.accentPicks.set(id, snapshot.accent);
      this.applyAccentPick(win.element, snapshot.accent);
    }
    this.rebuildTabBar(win);
    this.showActiveTab(win);
    this.updatePaneFocusIndicator(win.tabs[win.activeTabIndex]);
    this.paintWindowLabelFromEl(win.element, win.tabs[win.activeTabIndex].title);
    const status = this.findPtyStatus(win.element);
    const hasLivePty = snapshot.tabs.some((tab) => this.snapshotHasLiveSession(tab.paneTree, activeSessions));
    if (status) status.textContent = hasLivePty ? 'pty // reattached' : 'view // recovery';
    return id;
  }

  private snapshotHasLiveSession(node: WorkspacePaneSnapshot, activeSessions: ReadonlySet<number>): boolean {
    if (node.type === 'leaf') return node.sessionId !== null && activeSessions.has(node.sessionId);
    return this.snapshotHasLiveSession(node.first, activeSessions)
      || this.snapshotHasLiveSession(node.second, activeSessions);
  }

  private restorePaneTree(
    snapshot: WorkspacePaneSnapshot,
    container: HTMLElement,
    windowId: WindowId,
    tabId: TabId,
    activeSessions: ReadonlySet<number>,
    usedSessions: Set<number>,
    counters: RestoreCounters,
    onTitle: (title: string) => void,
  ): PaneNode {
    if (snapshot.type === 'leaf') {
      const canAttach = snapshot.contentType === 'terminal'
        && snapshot.sessionId !== null
        && activeSessions.has(snapshot.sessionId)
        && !usedSessions.has(snapshot.sessionId);
      if (!canAttach) {
        const missingPty = snapshot.contentType === 'terminal';
        if (missingPty) counters.missingSessions++;
        else counters.lostContentViews++;
        return {
          type: 'leaf',
          pane: this.createRecoveryPane(container, snapshot, missingPty),
        };
      }

      const sessionId = snapshot.sessionId!;
      const pane = this.createPane(container);
      this.wirePaneInput(pane, { bufferBeforeSession: false });
      pane.sessionId = sessionId;
      usedSessions.add(sessionId);
      counters.reattachedSessions++;
      this.sessionMap.set(sessionId, { windowId, tabId, paneId: pane.id });
      this.flushPendingPtyOutput(sessionId, pane.terminal);
      pane.terminal?.write(
        `\r\n\x1b[33m[Krypton] WebContent reloaded; PTY ${sessionId} reattached. Previous on-screen scrollback was not retained.\x1b[0m\r\n`,
      );
      if (pane.terminal) this.wireTitleSync(pane.terminal, onTitle);
      return { type: 'leaf', pane };
    }

    const splitEl = document.createElement('div');
    splitEl.className = `krypton-split krypton-split--${snapshot.direction}`;
    container.appendChild(splitEl);
    const first = this.restorePaneTree(
      snapshot.first, splitEl, windowId, tabId, activeSessions, usedSessions, counters, onTitle,
    );
    const divider = document.createElement('div');
    divider.className = 'krypton-split__divider';
    splitEl.appendChild(divider);
    const second = this.restorePaneTree(
      snapshot.second, splitEl, windowId, tabId, activeSessions, usedSessions, counters, onTitle,
    );
    const node: PaneNode = {
      type: 'split',
      direction: snapshot.direction,
      ratio: snapshot.ratio,
      first,
      second,
      element: splitEl,
    };
    applySplitFlex(node);
    return node;
  }

  private createRecoveryPane(
    container: HTMLElement,
    snapshot: Extract<WorkspacePaneSnapshot, { type: 'leaf' }>,
    missingPty: boolean,
  ): Pane {
    const paneId = nextPaneId();
    const paneEl = document.createElement('div');
    paneEl.className = 'krypton-pane krypton-pane--recovery';
    paneEl.dataset.paneId = paneId;
    const notice = document.createElement('div');
    notice.className = 'krypton-recovery-notice';
    notice.tabIndex = 0;
    const heading = document.createElement('strong');
    heading.textContent = missingPty ? 'PTY SESSION UNAVAILABLE' : `${snapshot.contentType.toUpperCase()} VIEW RELOAD`;
    const detail = document.createElement('span');
    detail.textContent = missingPty
      ? 'The saved shell no longer exists. Krypton did not silently replace it with a new shell.'
      : 'The WebContent process was replaced. This view\'s JavaScript state could not be reattached; live PTY panes were preserved.';
    notice.append(heading, detail);
    paneEl.appendChild(notice);
    container.appendChild(paneEl);
    const contentView: ContentView = {
      type: snapshot.contentType,
      element: notice,
      onKeyDown: () => false,
      focusView: () => notice.focus({ preventScroll: true }),
      dispose: () => {},
    };
    return {
      id: paneId,
      viewId: crypto.randomUUID(),
      sessionId: null,
      terminal: null,
      fitAddon: null,
      element: paneEl,
      shaderInstance: null,
      contentView,
      pendingInput: [],
    };
  }

  private applyRestoredMaximize(id: WindowId): void {
    const win = this.windows.get(id);
    if (!win) return;
    for (const [otherId, other] of this.windows) {
      other.element.style.display = otherId === id ? '' : 'none';
    }
    win.bounds = {
      x: 0,
      y: 0,
      width: window.innerWidth,
      height: window.innerHeight - this.footerReserve,
    };
    this.applyBounds(win);
  }

  /**
   * Create a non-terminal window with a ContentView (e.g., diff view).
   * Uses the same chrome as regular windows but skips PTY/terminal setup.
   */
  async createContentWindow(title: string, contentView: ContentView): Promise<WindowId> {
    if (this.maximizedWindowId) {
      this.maximizedWindowId = null;
      this.showAllWindows();
    }

    const id = nextWindowId();
    const el = document.createElement('div');
    el.id = id;
    el.className = 'krypton-window';
    el.dataset.windowId = id;
    el.dataset.windowNumber = String(windowIdCounter);
    el.dataset.contentType = contentView.type;

    const accentColor = this.allocateAccentColor(id);
    this.applyAccentColor(el, accentColor);

    const chrome = document.createElement('div');
    chrome.className = 'krypton-window__chrome';

    const titlebar = document.createElement('div');
    titlebar.className = 'krypton-window__titlebar';

    const labelGroup = document.createElement('div');
    labelGroup.className = 'krypton-window__label-group';

    const statusDot = document.createElement('div');
    statusDot.className = 'krypton-window__status-dot';

    const label = document.createElement('span');
    label.className = 'krypton-window__label';
    const tail = this.createLabelTail();
    this.paintWindowLabel(label, tail, title);

    labelGroup.appendChild(statusDot);
    labelGroup.appendChild(label);

    const ptyStatus = document.createElement('span');
    ptyStatus.className = 'krypton-window__pty-status';
    ptyStatus.textContent = contentView.type.toUpperCase();

    const tabBar = document.createElement('div');
    tabBar.className = 'krypton-window__tabbar';

    titlebar.appendChild(labelGroup);
    titlebar.appendChild(tabBar);
    titlebar.appendChild(this.createTitlebarEnd(ptyStatus, tail));
    chrome.appendChild(titlebar);

    // Header accent bar below titlebar — static striped band. The view's
    // streamed output feeds the Wheel rail's activity dot (spec 272).
    this.buildHeaderAccent(chrome);
    contentView.onOutputPump = (chars: number): void => this.pumpWindowActivity(id, chars);

    const content = document.createElement('div');
    content.className = 'krypton-window__content';

    const perspectiveWrap = document.createElement('div');
    perspectiveWrap.className = 'krypton-window__perspective';
    perspectiveWrap.appendChild(content);

    const footer = document.createElement('div');
    footer.className = 'krypton-window__footer';

    el.appendChild(chrome);
    el.appendChild(perspectiveWrap);
    el.appendChild(footer);
    this.workspace.appendChild(el);

    // Create pane with content view (no terminal/PTY)
    const cvWrapper = this.createTabWrapper(content);
    const paneId = nextPaneId();
    const paneEl = document.createElement('div');
    paneEl.className = 'krypton-pane';
    paneEl.dataset.paneId = paneId;
    cvWrapper.appendChild(paneEl);

    // Mount the content view into the pane
    paneEl.appendChild(contentView.element);

    // Edge glow overlays — match terminal pane glow
    const glowTop = document.createElement('div');
    glowTop.className = 'krypton-glow-overlay';
    paneEl.appendChild(glowTop);

    const glowBottom = document.createElement('div');
    glowBottom.className = 'krypton-glow-overlay krypton-glow-overlay--bottom';
    paneEl.appendChild(glowBottom);

    const pane: Pane = {
      id: paneId,
      viewId: crypto.randomUUID(),
      sessionId: null,
      terminal: null,
      fitAddon: null,
      element: paneEl,
      shaderInstance: null,
      contentView,
      pendingInput: [],
    };
    this.backgroundPermissions.register(contentView);
    // Spec 365: same window lookup as mountContentPane, for tab moves.
    contentView.onFireTriggerChange = (): void => {
      const info = this.findPaneInfoByViewId(pane.viewId);
      if (info) this.paintProgramStatus(info.win);
    };

    const tabId = nextTabId();
    const tabEl = this.buildTabElement(tabId, 0, title);
    tabBar.appendChild(tabEl);

    const tab: Tab = {
      id: tabId,
      title,
      paneTree: { type: 'leaf', pane },
      focusedPaneId: pane.id,
      element: tabEl,
      contentWrapperEl: cvWrapper,
      sidePaneIds: [],
    };

    const win: KryptonWindow = {
      id,
      tabs: [tab],
      activeTabIndex: 0,
      gridSlot: { col: 0, row: 0, colSpan: 1, rowSpan: 1 },
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      element: el,
      tabBarElement: tabBar,
      contentElement: content,
      pinned: false,
    };
    const stageSnapshots = this.layoutMode === LayoutMode.Stage
      ? this.snapshotStageVisuals()
      : null;
    this.windows.set(id, win);
    this.wirePaneMouse(win);
    this.updateTabBar(win);
    this.syncWindowChrome(win);

    const previousFocus = this.focusedWindowId;
    this.focusWindowQuiet(id);
    this.scrollInsertNewWindow(id, previousFocus);
    this.stageInsertNewWindow(id);
    const snapshots = this.snapshotBounds();
    this.relayout();
    await this.nextFrame();
    this.fitAll();

    if (stageSnapshots) {
      void this.animateStageTransition(stageSnapshots);
    } else if (this.layoutMode === LayoutMode.Wheel) {
      void this.syncWheelFocus();
    } else {
      this.animation.entrance(el);
      this.animateRelayout(snapshots.filter((s) => s.id !== id));
    }
    this.sound.play('window.create');

    // Focus the content view
    this.focusContentView(contentView);

    el.addEventListener('mousedown', () => {
      this.focusWindow(id);
    });

    return id;
  }

  /** Check whether the given directory is inside a git repository. */
  private async isGitRepo(cwd: string | null): Promise<boolean> {
    if (!cwd) return false;
    try {
      await invoke<string>('run_command', {
        program: 'git',
        args: ['rev-parse', '--git-dir'],
        cwd,
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Cache of cwd → repo toplevel, used to match `harness:lane-idle` signals
   *  against an open Diff Window's repo (spec 155). One `git rev-parse` per
   *  unique harness cwd per app run. */
  private repoRootCache = new Map<string, string | null>();

  /**
   * spec 158: enumerate live lanes whose owning harness sits in `repoRoot`,
   * resolved on demand from the HarnessDirectory (a pull, not a broadcast — so
   * a newly-opened diff sees current state and multiple harnesses don't race).
   * Merges each matching harness's own `default` (its active lane), falling back
   * to the sole candidate.
   */
  private async resolveDiffReviewTargets(repoRoot: string): Promise<DiffReviewTargets> {
    const lanes: DiffReviewTargets['lanes'] = [];
    let matchingHarnesses = 0;
    let soleDefault: string | null = null;
    for (const entry of listHarnessEntries()) {
      if (!entry.cwd) continue;
      const root = await this.resolveRepoRoot(entry.cwd);
      if (root === null || root !== repoRoot) continue;
      const res = (await entry.control?.('diff.review-targets', {})) as
        | DiffReviewTargets
        | undefined;
      if (!res) continue;
      matchingHarnesses += 1;
      lanes.push(...res.lanes);
      soleDefault = res.default;
    }
    // Only auto-pick a default when exactly ONE harness owns this repo — its
    // active lane is then meaningful. With multiple harnesses, insertion order
    // is NOT "the active lane", so leave it null and make the human choose
    // rather than silently route to the wrong working lane (Codex-1 B3). Still
    // fall back to a sole candidate lane.
    const def =
      matchingHarnesses === 1
        ? soleDefault
        : lanes.length === 1
          ? lanes[0].displayName
          : null;
    return { lanes, default: def };
  }

  /**
   * spec 158: route a review batch to the lane that owns the target displayName.
   * `resolveDisplayName` finds the owning live harness (globally-unique names),
   * so the send lands on exactly one harness. A missing target → 'no-live-lane'
   * and the diff view keeps the batch (never silently dropped — Codex-1 B4).
   */
  private async sendDiffReview(batch: DiffReviewBatch): Promise<DiffReviewSendResult> {
    const resolved = resolveDisplayName(batch.target);
    if (!resolved) return { status: 'no-live-lane' };
    const entry = harnessEntry(resolved.harnessId);
    if (!entry || !entry.control) return { status: 'no-live-lane' };
    const res = (await entry.control('diff.review-send', {
      target: batch.target,
      batchId: batch.batchId,
      comments: batch.comments,
    })) as DiffReviewSendResult | undefined;
    return res ?? { status: 'no-live-lane' };
  }

  /**
   * spec 160: pull the merged diff review-priority snapshot for a repo. Walks
   * every harness whose cwd resolves to this repo root and merges their lanes'
   * reported ranges (the Diff Window takes the max level per hunk). A pull on
   * demand, like `resolveDiffReviewTargets` — a freshly-opened or just-refreshed
   * diff always sees current state, with no broadcast/replay problem.
   */
  private async resolveDiffReviewPriority(repoRoot: string): Promise<ReviewPrioritySnapshot> {
    const ranges: ReviewPriorityRange[] = [];
    for (const entry of listHarnessEntries()) {
      if (!entry.cwd) continue;
      const root = await this.resolveRepoRoot(entry.cwd);
      if (root === null || root !== repoRoot) continue;
      const res = (await entry.control?.('diff.review-priority', {})) as
        | ReviewPrioritySnapshot
        | undefined;
      if (res?.ranges) ranges.push(...res.ranges);
    }
    return { ranges };
  }

  /**
   * spec 211: route a Review Board response to the lane that authored it. Same
   * broker pattern as `sendDiffReview` — `resolveDisplayName` finds the owning
   * live harness (globally-unique names), so the send lands on exactly one.
   * A dead lane returns 'no-live-lane' and the Board keeps the response; it is
   * already fully recorded in the bundle either way.
   */
  private async sendReviewResponse(payload: {
    reviewId: string;
    dir: string;
    title: string;
    target: string;
    batchId: string;
    response: ReviewResponse;
    blockLabels: Record<string, string>;
  }): Promise<ReviewResponseSendResult> {
    const resolved = resolveDisplayName(payload.target);
    if (!resolved) return { status: 'no-live-lane' };
    const entry = harnessEntry(resolved.harnessId);
    if (!entry || !entry.control) return { status: 'no-live-lane' };
    const res = (await entry.control('review.response', {
      target: payload.target,
      batchId: payload.batchId,
      reviewId: payload.reviewId,
      dir: payload.dir,
      title: payload.title,
      response: payload.response,
      blockLabels: payload.blockLabels,
    })) as ReviewResponseSendResult | undefined;
    return res ?? { status: 'no-live-lane' };
  }

  private async sendReviewThreadVerdict(
    thread: ReviewThread,
    verdict: ReviewThreadVerdict,
  ): Promise<'accepted' | 'no-live-lane' | 'duplicate'> {
    for (const entry of listHarnessEntries()) {
      if (!entry.alive || !entry.control) continue;
      const result = await entry.control('review.thread.deliver', {
        threadId: thread.id,
        verdictId: verdict.id,
        cwd: thread.repoRoot,
      }) as { status?: string } | undefined;
      if (result?.status === 'accepted' || result?.status === 'duplicate') return result.status;
    }
    return 'no-live-lane';
  }

  private async retryReviewThreadGuide(thread: ReviewThread): Promise<boolean> {
    for (const entry of listHarnessEntries()) {
      if (!entry.alive || !entry.control) continue;
      const result = await entry.control('review.thread.retry-guide', {
        threadId: thread.id, cwd: thread.repoRoot,
      }) as { status?: string } | undefined;
      if (result?.status === 'accepted') return true;
    }
    return false;
  }

  /**
   * spec 211: open a Review Board over a durable bundle directory. Idempotent on
   * the slug: a review already open is focused rather than opened twice, because
   * two Boards over one bundle means last-writer-wins on `response.md`.
   */
  async openReviewBoard(options: {
    dir: string;
    slug: string;
    laneName?: string;
    cwd?: string;
    threadId?: string;
  }): Promise<void> {
    const existing = this.findReviewBoardTab(options.slug);
    if (existing) {
      await this.focusReviewBoardTab(existing);
      return;
    }

    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const cwd = options.cwd ?? (await this.getFocusedCwd()) ?? undefined;
    const boardOptions: import('./review-board/view').ReviewBoardOptions = {
      dir: options.dir,
      slug: options.slug,
      laneName: options.laneName,
      cwd,
      // A walkthrough step or an anchored finding opens the real code. The Diff
      // Window when one is open on this repo (the change under review), else the
      // Markdown/editor path — a comprehension Board over existing code may have
      // no diff at all.
      jump: (target) => void this.jumpToReviewAnchor(target, cwd),
      review: { send: (payload) => this.sendReviewResponse(payload) },
    };
    const view = options.threadId && cwd
      ? new (await import('./review-board/thread-view')).ReviewThreadView(container, {
          cwd,
          threadId: options.threadId,
          dir: options.dir,
          slug: options.slug,
          laneName: options.laneName ?? '—',
          deliver: (thread, verdict) => this.sendReviewThreadVerdict(thread, verdict),
          retryGuide: (thread) => this.retryReviewThreadGuide(thread),
        })
      : new (await import('./review-board/view')).ReviewBoardView(container, boardOptions);

    const title = options.slug.length > 28 ? `${options.slug.slice(0, 27)}…` : options.slug;
    await this.createContentTab(`REVIEW // ${title}`, view);

    // Refresh at lane quiet points, exactly like the Diff Window (ADR-0008):
    // deliberately not a filesystem watcher, plus a manual `r` in the view.
    if (this.bus && cwd) {
      const unsub = this.bus.onSignal({ kind: 'harness:lane-idle' }, (sig) => {
        void this.resolveRepoRoot(sig.value.cwd).then(async (root) => {
          const own = await this.resolveRepoRoot(cwd);
          if (root !== null && own !== null && root === own) view.requestRefresh();
        });
      });
      view.addDisposeListener(unsub);
      if (options.threadId) {
        const threadId = options.threadId;
        const unsubStatus = this.bus.onSignal({ kind: 'harness:review-thread-status' }, (sig) => {
          if (sig.value.threadId === threadId) view.requestRefresh();
        });
        view.addDisposeListener(unsubStatus);
      }
    }

    view.onClose(() => this.closeContentViewHost(view));
  }

  /** The tab hosting an already-open Board for `slug`, if there is one. */
  private findReviewBoardTab(slug: string): { windowId: WindowId; tabIndex: number } | null {
    for (const [windowId, win] of this.windows) {
      for (let tabIndex = 0; tabIndex < win.tabs.length; tabIndex++) {
        for (const pane of this.collectPanes(win.tabs[tabIndex].paneTree)) {
          const view = pane.contentView;
          if (view?.type !== 'review') continue;
          const board = view as { bundleSlug?: () => string };
          if (board.bundleSlug?.() === slug) return { windowId, tabIndex };
        }
      }
    }
    return null;
  }

  private async focusReviewBoardTab(at: { windowId: WindowId; tabIndex: number }): Promise<void> {
    const win = this.windows.get(at.windowId);
    if (!win) return;
    await this.focusWindow(at.windowId);
    if (win.activeTabIndex !== at.tabIndex) {
      win.activeTabIndex = at.tabIndex;
      this.showActiveTab(win);
      this.updateTabBar(win);
    }
    this.showNotification('review already open');
  }

  /**
   * spec 211: open a review anchor. Prefers a Diff Window already open on this
   * repo (the change under review); otherwise falls back to the Markdown viewer
   * for a `.md` and the editor for code, since a comprehension Board over
   * existing code may have no working diff to jump into.
   */
  private async jumpToReviewAnchor(
    target: { path: string; line?: number },
    cwd: string | undefined,
  ): Promise<void> {
    const diff = this.findContentViewByType('diff');
    if (diff) {
      const view = diff.pane.contentView as { revealLocation?: (p: string, l?: number) => boolean };
      await this.focusWindow(diff.windowId);
      if (view.revealLocation?.(target.path, target.line)) return;
      // The path is not in the current diff (expected on a comprehension Board
      // over existing code) — fall through to a reader rather than doing nothing.
    }
    if (target.path.endsWith('.md')) {
      await this.openMarkdownView(target.path);
      return;
    }
    const base = cwd ?? (await this.getFocusedCwd());
    const absolute = target.path.startsWith('/') ? target.path : `${base ?? '.'}/${target.path}`;
    const { openInHelixTab } = await import('./editor-open');
    const result = await openInHelixTab(this, { path: absolute, line: target.line ?? null });
    if (result !== 'opened') this.showNotification(`could not open ${target.path}`);
  }

  /** The first pane hosting a content view of `type`, if any. */
  private findContentViewByType(
    type: PaneContentType,
  ): { windowId: WindowId; pane: Pane } | null {
    for (const [windowId, win] of this.windows) {
      for (const tab of win.tabs) {
        for (const pane of this.collectPanes(tab.paneTree)) {
          if (pane.contentView?.type === type) return { windowId, pane };
        }
      }
    }
    return null;
  }

  /**
   * spec 211: `Leader Shift+R` — the review picker. Lists every durable bundle
   * (a directory walk, so previous sessions are included), newest first, for the
   * project the focused pane sits in; every open project only when it is in none.
   */
  async openReviewPicker(): Promise<void> {
    const open = listHarnessEntries().filter((e) => e.cwd);
    if (open.length === 0) {
      this.showNotification('no harness open — reviews are composed by a lane');
      return;
    }

    const { listReviewBundles, pickReview, projectLabel, scopeToFocusedProject } =
      await import('./review-board/picker');
    const { root, entries } = scopeToFocusedProject(open, await this.getFocusedCwd());
    const collected: {
      bundle: ReviewBundle;
      cwd: string | null;
      threadId?: string;
      project: string;
    }[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      const threads = entry.cwd
        ? await invoke<ReviewThread[]>('review_thread_list', { cwd: entry.cwd }).catch(() => [])
        : [];
      for (const bundle of await listReviewBundles(entry.harnessId)) {
        // Two harnesses on one project walk the same `.krypton/reviews/`.
        if (seen.has(bundle.dir)) continue;
        seen.add(bundle.dir);
        collected.push({
          bundle, cwd: entry.cwd ?? null,
          threadId: threads.find((thread) => thread.reviewSlug === bundle.slug)?.id,
          project: projectLabel(entry.cwd ?? ''),
        });
      }
    }
    collected.sort((a, b) => b.bundle.slug.localeCompare(a.bundle.slug));

    const projectByDir = new Map(collected.map((c) => [c.bundle.dir, c.project]));
    const picked = await pickReview(
      collected.map((c) => c.bundle),
      root
        ? { kind: 'project', label: projectLabel(root) }
        : { kind: 'all', projectOf: (bundle) => projectByDir.get(bundle.dir) ?? '—' },
    );
    if (!picked) return;
    const owner = collected.find((c) => c.bundle.dir === picked.dir);
    await this.openReviewBoard({
      dir: picked.dir,
      slug: picked.slug,
      laneName: picked.laneName,
      cwd: owner?.cwd ?? undefined,
      threadId: owner?.threadId,
    });
  }

  /**
   * spec 211: open the Review Board archive in the system browser. Read-only by
   * design — it shows what exists and what was left hanging; you WORK a review in
   * the app with `Leader Shift+R`.
   */
  async openReviews(): Promise<void> {
    await this.openLoopbackPage('/reviews', 'reviews');
  }

  /**
   * Spec 341: open a loopback page through the session landing and report the
   * page URL (never the session token) or why it could not open.
   */
  private async openLoopbackPage(path: string, label: string): Promise<void> {
    try {
      this.showNotification(await openLoopback(path));
    } catch (e) {
      console.error(`[Loopback] failed to open ${label}:`, e);
      this.showNotification(`${label} unavailable — ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async resolveRepoRoot(cwd: string): Promise<string | null> {
    const cached = this.repoRootCache.get(cwd);
    if (cached !== undefined) return cached;
    let root: string | null = null;
    try {
      const out = await invoke<string>('run_command', {
        program: 'git',
        args: ['rev-parse', '--show-toplevel'],
        cwd,
      });
      root = out.trim() || null;
    } catch {
      root = null;
    }
    this.repoRootCache.set(cwd, root);
    return root;
  }

  /**
   * Open a diff view window showing the working diff of the repo containing
   * the focused view's CWD. Live-refreshes at lane quiet points (spec 155).
   */
  async openDiffView(options?: { staged?: boolean }): Promise<void> {
    const workspace = this.getFocusedWorkspace();
    if (workspace?.kind === 'ssh') {
      const staged = options?.staged ?? false;
      try {
        const result = await invoke<{ success: boolean; stdout: string; stderr: string }>(
          'remote_harness_request',
          {
            runtimeId: workspace.runtimeId,
            method: 'run',
            params: {
              program: 'git',
              args: staged
                ? ['diff', '--cached', '--no-ext-diff', '--binary']
                : ['diff', 'HEAD', '--no-ext-diff', '--binary'],
              cwd: workspace.path,
            },
          },
        );
        if (!result.success) throw new Error(result.stderr);
        await this.openDiffFromString(result.stdout, staged ? 'Remote staged diff' : 'Remote working diff');
      } catch (error) {
        console.warn('remote git diff failed:', error);
        this.showNotification('Remote git diff unavailable');
      }
      return;
    }
    const cwd = await this.getFocusedCwd();
    if (!cwd) {
      this.showNotification('Not a git repository — diff view unavailable');
      return;
    }
    const staged = options?.staged ?? false;

    type WorkingDiffPayload = {
      repoRoot: string;
      diff: string;
      skipped: { path: string; reason: string }[];
    };
    let initial: WorkingDiffPayload;
    try {
      initial = await invoke<WorkingDiffPayload>('collect_working_diff', { cwd, staged });
    } catch (e) {
      console.warn('collect_working_diff failed:', e);
      this.showNotification('Not a git repository — diff view unavailable');
      return;
    }

    const { DiffContentView } = await import('./diff-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const diffView = new DiffContentView(initial.diff, container, {
      skipped: initial.skipped,
      // Anchor refreshes to the resolved repo root, not the originally focused
      // subdirectory — a lane deleting/renaming that subdirectory must not
      // permanently break refresh for an otherwise-live repo (Codex-1 review).
      refreshProvider: async () => {
        const r = await invoke<WorkingDiffPayload>('collect_working_diff', {
          cwd: initial.repoRoot,
          staged,
        });
        return { diff: r.diff, skipped: r.skipped };
      },
      // spec 158: attach review comments to a hunk and send them to a working
      // lane. Routing is resolved on demand through the HarnessDirectory (the
      // process-wide singleton), NOT a ViewBus broadcast — so exactly one
      // harness (the one owning the target) handles the send, even with
      // multiple harness views open over the same repo (Codex-1 review B1/B2).
      review: {
        resolveTargets: () => this.resolveDiffReviewTargets(initial.repoRoot),
        send: (batch) => this.sendDiffReview(batch),
      },
      // spec 160: the authoring lane's self-reported reading-order hints, pulled
      // on open and on each refresh (same broker pattern as `review` above).
      reviewPriority: {
        resolve: () => this.resolveDiffReviewPriority(initial.repoRoot),
      },
    });

    const titleFor = (count: number): string => {
      const files = `${count} file${count !== 1 ? 's' : ''}`;
      return staged ? `DIFF_STAGED // ${files}` : `DIFF // ${files}`;
    };
    await this.createContentTab(titleFor(diffView.fileCount()), diffView);

    // Refresh at lane quiet points: any harness lane in the same repo going
    // idle requests a (debounced, visibility-aware) refresh. Deliberately not
    // a filesystem watcher — see ADR-0008.
    if (this.bus) {
      const repoRoot = initial.repoRoot;
      const unsub = this.bus.onSignal({ kind: 'harness:lane-idle' }, (sig) => {
        void this.resolveRepoRoot(sig.value.cwd).then((root) => {
          if (root !== null && root === repoRoot) diffView.requestRefresh();
        });
      });
      diffView.addDisposeListener(unsub);
    }

    // Keep the tab title's file count honest across refreshes.
    const win = this.focusedWindowId ? this.windows.get(this.focusedWindowId) : null;
    const tab = win ? win.tabs[win.activeTabIndex] : undefined;
    if (tab) {
      diffView.onRefreshed((count) => {
        tab.title = titleFor(count);
        const titleEl = tab.element.querySelector('.krypton-tab__title');
        if (titleEl) titleEl.textContent = tab.title;
      });
    }

    // Wire close callback to close the view's pane (or its tab when alone)
    diffView.onClose(() => this.closeContentViewHost(diffView));
  }

  /**
   * spec 396: open the local working diff for one repo path and scroll to it.
   * A missing path still leaves the tab open and returns false. A failed collect
   * opens nothing and does not notify.
   */
  async openWorkingDiff(options: { cwd: string; staged: boolean; revealPath: string }): Promise<boolean> {
    const { cwd, staged, revealPath } = options;
    type WorkingDiffPayload = {
      repoRoot: string;
      diff: string;
      skipped: { path: string; reason: string }[];
    };
    let initial: WorkingDiffPayload;
    try {
      initial = await invoke<WorkingDiffPayload>('collect_working_diff', { cwd, staged });
    } catch (e) {
      console.warn('collect_working_diff failed:', e);
      return false;
    }

    const { DiffContentView } = await import('./diff-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const diffView = new DiffContentView(initial.diff, container, {
      skipped: initial.skipped,
      refreshProvider: async () => {
        const r = await invoke<WorkingDiffPayload>('collect_working_diff', {
          cwd: initial.repoRoot,
          staged,
        });
        return { diff: r.diff, skipped: r.skipped };
      },
      review: {
        resolveTargets: () => this.resolveDiffReviewTargets(initial.repoRoot),
        send: (batch) => this.sendDiffReview(batch),
      },
      reviewPriority: {
        resolve: () => this.resolveDiffReviewPriority(initial.repoRoot),
      },
    });

    const titleFor = (count: number): string => {
      const files = `${count} file${count !== 1 ? 's' : ''}`;
      return staged ? `DIFF_STAGED // ${files}` : `DIFF // ${files}`;
    };
    await this.createContentTab(titleFor(diffView.fileCount()), diffView);

    if (this.bus) {
      const repoRoot = initial.repoRoot;
      const unsub = this.bus.onSignal({ kind: 'harness:lane-idle' }, (sig) => {
        void this.resolveRepoRoot(sig.value.cwd).then((root) => {
          if (root !== null && root === repoRoot) diffView.requestRefresh();
        });
      });
      diffView.addDisposeListener(unsub);
    }

    const win = this.focusedWindowId ? this.windows.get(this.focusedWindowId) : null;
    const tab = win ? win.tabs[win.activeTabIndex] : undefined;
    if (tab) {
      diffView.onRefreshed((count) => {
        tab.title = titleFor(count);
        const titleEl = tab.element.querySelector('.krypton-tab__title');
        if (titleEl) titleEl.textContent = tab.title;
      });
    }

    diffView.onClose(() => this.closeContentViewHost(diffView));
    return diffView.revealLocation(revealPath);
  }

  /** spec 298: open the generated global lessons index in the Markdown Viewer. */
  async openLessons(): Promise<void> {
    const snapshot = await refreshLessons();
    if (!snapshot) {
      this.showNotification('Lessons unavailable');
      return;
    }
    await this.openMarkdownView(snapshot.indexPath);
  }

  /**
   * Open a markdown viewer window listing .md files from the focused terminal's CWD.
   */
  async openMarkdownView(initialFile?: string): Promise<void> {
    if (this.blockLocalViewForRemote('Markdown viewer')) return;
    const built = await this.buildMarkdownView(initialFile);
    if (!built) return;
    await this.createContentTab(built.title, built.view);
    built.view.onClose(() => this.closeContentViewHost(built.view));
  }

  /** A markdown viewer rooted at `root` (not the focused cwd), e.g. the spec 375
   *  knowledge library. No git gate: the root is any directory. */
  async openMarkdownAt(root: string, initialFile?: string): Promise<void> {
    const built = await this.buildMarkdownView(initialFile, root);
    if (!built) return;
    await this.createContentTab(built.title, built.view);
    built.view.onClose(() => this.closeContentViewHost(built.view));
  }

  /**
   * Spec 375: open the Commit Browser for the focused view's repo, or focus the
   * one already open on that repo root. The first page is fetched here so a
   * non-repo or an empty repo never opens a view.
   */
  async openCommitBrowser(): Promise<void> {
    if (this.blockLocalViewForRemote('Commit browser')) return;
    const cwd = await this.getFocusedCwd();
    const repoRoot = cwd ? await this.resolveRepoRoot(cwd) : null;
    if (!repoRoot) {
      this.showNotification('Commit browser: not a git repository');
      return;
    }

    for (const [windowId, win] of this.windows) {
      for (let tabIndex = 0; tabIndex < win.tabs.length; tabIndex++) {
        if (!this.collectPanes(win.tabs[tabIndex].paneTree).some((pane) => {
          // `type` names the class; the module is lazy-loaded, so no instanceof.
          const browser = pane.contentView?.type === 'commit_browser' ? pane.contentView as CommitBrowserView : null;
          return browser?.repoRoot() === repoRoot;
        })) continue;
        await this.focusWindow(windowId);
        if (win.activeTabIndex !== tabIndex) {
          win.activeTabIndex = tabIndex;
          this.showActiveTab(win);
          this.updateTabBar(win);
        }
        this.showNotification('commit browser already open');
        return;
      }
    }

    let page: GitLogPage;
    try {
      page = await invoke<GitLogPage>('git_log_page', { cwd: repoRoot, skip: 0, limit: 200 });
    } catch (e) {
      this.showNotification(`Commit browser: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }

    // Lazy chunks, like every content view opened here. The explainer outlives
    // every browser: its jobs keep running and toast when one closes.
    const { CommitBrowserView } = await import('./commit-browser-view');
    const explainer = await this.commitExplainer();
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';
    const view = new CommitBrowserView(page, container, explainer);
    view.setNotifier((message) => this.showNotification(message));
    view.onOpenDiff((diff, title) => this.openDiffFromString(diff, title));
    view.onOpenKnowledge((dir, file) => this.openMarkdownAt(dir, file ?? undefined));
    await this.createContentTab(`COMMITS // ${page.repoName}`, view);

    view.onClose(() => this.closeContentViewHost(view));
  }

  /** Spec 376: the app's one explainer-job runner, created on first use. */
  private async commitExplainer(): Promise<CommitExplainer> {
    if (!this.explainer) {
      const { CommitExplainer } = await import('./commit-explainer');
      if (!this.explainer) {
        const explainer = new CommitExplainer();
        explainer.subscribe((change) => {
          const at = `${change.job.repoName}@${change.job.sha.slice(0, 7)}`;
          if (change.kind === 'ready') this.showNotification(`Explainer ready — ${at}`);
          else if (change.kind === 'failed') this.showNotification(`Explain ${at} failed — ${change.message}`);
        });
        this.explainer = explainer;
      }
    }
    return this.explainer;
  }

  /** A markdown viewer over the focused cwd, for a new tab or a side pane.
   *  The git-repo gate is skipped when the caller targets a specific file (e.g.
   *  a .md opened from hint mode outside a git repo) or passes `root`, which
   *  replaces the focused cwd for the file list and the view. Null after
   *  notifying when the gate refuses. */
  private async buildMarkdownView(
    initialFile?: string,
    root?: string,
  ): Promise<{ view: MarkdownContentView; title: string } | null> {
    const cwd = root ?? (await this.getFocusedCwd()) ?? undefined;
    if (!root && !initialFile && !await this.isGitRepo(cwd ?? null)) {
      this.showNotification('Not a git repository — markdown viewer unavailable');
      return null;
    }

    const { listMarkdownFiles, MarkdownContentView } = await import('./markdown-view');
    const files = root
      ? await listMarkdownFiles(root)
      : initialFile && !(await this.isGitRepo(cwd ?? null))
        ? []
        : await listMarkdownFiles(cwd ?? '.');
    if (!initialFile && files.length === 0) {
      console.error('No markdown files found');
    }

    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const view = new MarkdownContentView(files, cwd ?? '.', container, initialFile);

    // Use the last path component of CWD as title
    const dirName = (cwd ?? '.').split('/').filter(Boolean).pop() ?? 'docs';
    return { view, title: `MD // ${dirName}` };
  }

  /**
   * Open the day for `date` (default: today in the local zone) — spec 225.
   *
   * Reads only. Writing a day is a lane turn (`#daily` in a harness window),
   * and the compositor has no lane to commission one with — so a day that was
   * never written says so instead of quietly producing an empty one.
   */
  async openDailyNote(date?: string): Promise<void> {
    const cwd = await this.getFocusedCwd();
    if (!cwd) {
      this.showNotification('No working directory — daily unavailable');
      return;
    }

    try {
      const { localDayStamp } = await import('./acp/journal');
      const path = await invoke<string>('daily_read_path', {
        cwd,
        date: date ?? localDayStamp(),
      });
      await this.openMarkdownView(path);
    } catch (err) {
      console.error('[daily] open failed', err);
      this.showNotification(String(err));
    }
  }

  /**
   * Open a keyboard-driven file manager in a new tab.
   * Starts in the focused terminal's CWD.
   */
  async openFileManager(): Promise<void> {
    if (this.blockLocalViewForRemote('File manager')) return;
    const cwd = await this.getFocusedCwd() ?? '/';

    const { FileManagerView } = await import('./file-manager');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const fm = new FileManagerView(cwd, container);
    fm.onOpenDiff((diff, title) => this.openDiffFromString(diff, title));

    // Derive a short title from the CWD
    const dirName = cwd.split('/').filter(Boolean).pop() ?? '/';
    await this.createContentTab(`FILE // ${dirName}`, fm);

    fm.onClose(() => this.closeContentViewHost(fm));
  }

  /**
   * Open an Obsidian vault viewer window.
   */
  async openVault(vaultPath?: string): Promise<void> {
    if (this.blockLocalViewForRemote('Vault')) return;
    const entries = await this.getVaultEntries();

    let path = vaultPath;

    if (!path) {
      if (entries.length === 0) {
        this.showNotification('No vault path configured — set [vault] path in krypton.toml');
        return;
      }
      if (entries.length === 1) {
        path = entries[0].path;
      } else {
        // Show picker — open the vault view with the first entry but pop
        // the picker immediately so the user can pick.
        const pick = await this.pickVault(entries);
        if (!pick) return;
        path = pick;
      }
    }

    path = await this.expandVaultPath(path);

    const { VaultContentView } = await import('./vault-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const vaultView = new VaultContentView(path, container);
    vaultView.setVaultSwitcher(
      () => this.getVaultEntries(),
      (p: string) => this.expandVaultPath(p),
    );

    const dirName = path.split('/').filter(Boolean).pop() ?? 'vault';
    await this.createContentTab(`VAULT // ${dirName}`, vaultView);

    vaultView.onTitleChange((newName) => this.retitleFocusedTab(`VAULT // ${newName}`));

    vaultView.onClose(() => this.closeContentViewHost(vaultView));
  }

  /**
   * Open the subscription credit usage view (Claude / Codex quotas).
   */
  async openUsageView(): Promise<void> {
    const { UsageContentView } = await import('./usage-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const usageView = new UsageContentView(container);
    await this.createContentTab('USAGE // credits', usageView);

    usageView.onClose(() => this.closeContentViewHost(usageView));
  }

  /** Open the app-managed Telegram Harness Controller settings. */
  async openTelegramSettings(): Promise<void> {
    const { TelegramSettingsContentView } = await import('./telegram-settings-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const view = new TelegramSettingsContentView(container);
    await this.createContentTab('TELEGRAM // controller', view);

    view.onClose(() => this.closeContentViewHost(view));
  }

  /** Open/focus the actual manager pane, including hidden tabs and splits. */
  async openBackgrounds(): Promise<void> {
    if (this.backgroundsOpening) return this.backgroundsOpening;
    this.backgroundsOpening = this.openBackgroundsOnce().catch((error: unknown) => {
      this.showNotification(`Cannot open Backgrounds: ${String(error)}`);
    }).finally(() => { this.backgroundsOpening = null; });
    return this.backgroundsOpening;
  }

  private async openBackgroundsOnce(): Promise<void> {
    for (const [windowId, win] of this.windows) {
      for (let i = 0; i < win.tabs.length; i++) {
        const tab = win.tabs[i];
        const pane = this.collectPanes(tab.paneTree).find((p) => p.contentView?.type === 'backgrounds');
        if (!pane?.contentView) continue;
        win.activeTabIndex = i;
        tab.focusedPaneId = pane.id;
        await this.focusWindow(windowId);
        this.showActiveTab(win);
        this.updateTabBar(win);
        this.focusContentView(pane.contentView);
        return;
      }
    }
    const { BackgroundsView } = await import('./backgrounds/view');
    const view = new BackgroundsView(this.backgroundStore, () => this.backgroundPermissionActive);
    view.onClose(() => this.closeContentViewHost(view));
    try {
      if (this.focusedWindowId) await this.createContentTab('BACKGROUNDS // workspace', view);
      else await this.createContentWindow('BACKGROUNDS // workspace', view);
    } catch (error) { view.dispose(); throw error; }
  }

  /** Open or focus the app-owned SSH connection manager. */
  async openConnectedComputers(): Promise<void> {
    for (const [windowId, win] of this.windows) {
      for (let tabIndex = 0; tabIndex < win.tabs.length; tabIndex++) {
        if (!this.collectPanes(win.tabs[tabIndex].paneTree).some(
          (pane) => pane.contentView?.type === 'connected_computers',
        )) continue;
        await this.focusWindow(windowId);
        win.activeTabIndex = tabIndex;
        this.showActiveTab(win);
        this.updateTabBar(win);
        return;
      }
    }
    const { ConnectedComputersContentView } = await import('./connected-computers-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';
    const view = new ConnectedComputersContentView(container);
    await this.createContentTab('CONNECTIONS // computers', view);
    view.onClose(() => this.closeContentViewHost(view));
    view.onOpenSshTerminal(async (profile) => {
      const shellArgs = ['-tt'];
      if (profile.user) shellArgs.push('-l', profile.user);
      if (profile.port) shellArgs.push('-p', String(profile.port));
      shellArgs.push('--', profile.host);
      await this.createTab({ title: `SSH // ${profile.id}`, shell: 'ssh', shellArgs, cwd: null });
    });
  }

  /**
   * Open the live harness lane monitor dashboard in the system browser.
   */
  async openDashboard(): Promise<void> {
    await this.openLoopbackPage('/dashboard', 'dashboard');
  }

  /** Spec 341: open the loopback Home page — every browser surface in one place. */
  async openLoopbackHome(): Promise<void> {
    await this.openLoopbackPage('/', 'Krypton Home');
  }

  /**
   * Open the artifact gallery in the system browser.
   */
  async openGallery(): Promise<void> {
    await this.openLoopbackPage('/gallery', 'gallery');
  }

  /** Open the live GenUI component catalog in the system browser. */
  async openGenUiGallery(): Promise<void> {
    await this.openLoopbackPage('/genui-gallery', 'GenUI gallery');
  }

  /**
   * Open the docs browser in the system browser.
   */
  async openDocs(): Promise<void> {
    await this.openLoopbackPage('/docs', 'docs');
  }

  /**
   * Open the GitHub issue analysis viewer in the system browser (spec 192).
   */
  async openAnalyses(): Promise<void> {
    await this.openLoopbackPage('/analyses', 'analyses');
  }

  /**
   * Open the capability-gated, read-only Terminal Control monitor.
   */
  async openTermctrlMonitor(): Promise<void> {
    let url: string;
    try {
      url = await invoke<string>('get_termctrl_monitor_url');
    } catch (e) {
      console.error('[Termctrl] failed to get monitor URL:', e);
      this.showNotification('termctrl monitor unavailable');
      return;
    }
    await this.openLoopbackPage(loopbackPath(url), 'termctrl monitor');
  }

  /**
   * Open the capability-gated ACP wire profiler (spec 288). Opening it is the
   * request to profile, so capture is switched to `meta` when it is off.
   */
  async openAcpWire(): Promise<void> {
    try {
      const { enabledMeta } = await openAcpWireProfiler();
      if (enabledMeta) this.showNotification('ACP wire capture: META');
    } catch (e) {
      console.error('[AcpWire] failed to open profiler:', e);
      this.showNotification('acp wire profiler open failed');
    }
  }

  /** Set the ACP wire capture mode (spec 288); `full` keeps message bodies. */
  async setAcpWireMode(mode: AcpWireMode): Promise<void> {
    try {
      await invoke<string>('acp_wire_set_mode', { mode });
      this.showNotification(
        mode === 'full'
          ? 'ACP wire capture: FULL — prompts and file contents kept in memory'
          : `ACP wire capture: ${mode.toUpperCase()}`,
      );
    } catch (e) {
      console.error('[AcpWire] failed to set mode:', e);
      this.showNotification('acp wire capture change failed');
    }
  }

  /** Empty the ACP wire ring (spec 288). */
  async clearAcpWire(): Promise<void> {
    try {
      await invoke('acp_wire_clear');
      this.showNotification('ACP wire buffer cleared');
    } catch (e) {
      console.error('[AcpWire] failed to clear:', e);
      this.showNotification('acp wire clear failed');
    }
  }

  /**
   * Open a Pencil (Excalidraw) window. With no path it shows the picker
   * over the configured `[pencil] dir`; with a path it opens that file
   * directly (refocusing an existing tab if the same file is already open).
   */
  async openPencil(filePath?: string): Promise<void> {
    if (this.blockLocalViewForRemote('Pencil')) return;
    let path = filePath;

    if (!path) {
      type PencilCfg = { dir?: string };
      let dir = '';
      try {
        const cfg = await invoke<{ pencil?: PencilCfg }>('get_config');
        dir = cfg.pencil?.dir ?? '';
      } catch (e) {
        console.error('[Pencil] failed to read config:', e);
      }
      if (!dir) {
        this.showNotification('No pencil dir configured — set [pencil] dir in krypton.toml');
        return;
      }
      const expandedDir = await this.expandVaultPath(dir);
      let entries: Array<{ path: string; modified_ms: number }> = [];
      try {
        entries = await invoke<Array<{ path: string; modified_ms: number }>>('scan_pencil_dir', {
          dir: expandedDir,
        });
      } catch (e) {
        this.showNotification(`Pencil: scan failed — ${e}`);
        return;
      }
      const pick = await this.pickPencilFile(expandedDir, entries);
      if (!pick) return;
      path = pick;
    }

    if (!path) return;

    // Refocus existing Pencil tab on the same file, if any.
    if (this.focusExistingPencilTab(path)) return;

    const { PencilContentView } = await import('./pencil-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const view = new PencilContentView(path, container);
    view.setNotifier((message) => this.showNotification(message));
    view.setOpenDrawingHandler(() => this.openPencilInCurrentView(view));
    view.setNewDrawingHandler(() => this.createPencilDrawing(view.getWorkingDirectory()));

    const base = (path.split('/').pop() ?? 'pencil').replace(/\.excalidraw$/, '');
    await this.createContentTab(`PENCIL // ${base}`, view);

    view.onTitleChange((newName) => this.retitleFocusedTab(`PENCIL // ${newName}`));
  }

  /** Prompt for a new Pencil drawing and open it, defaulting to the focused drawing's directory. */
  async createPencilDrawing(rootDir?: string): Promise<void> {
    let dir = rootDir ?? '';
    if (!dir) {
      type PencilCfg = { dir?: string };
      try {
        const cfg = await invoke<{ pencil?: PencilCfg }>('get_config');
        dir = cfg.pencil?.dir ?? '';
      } catch (e) {
        console.error('[Pencil] failed to read config:', e);
      }
    }
    if (!dir) {
      this.showNotification('No pencil dir configured — set [pencil] dir in krypton.toml');
      return;
    }

    const expandedDir = await this.expandVaultPath(dir);
    const path = await this.promptPencilFileName(expandedDir);
    if (!path) return;
    await this.openPencil(path);
  }

  /** Pick an existing drawing and replace the currently focused Pencil view. */
  async openPencilInCurrentView(
    currentView: ContentView & { getWorkingDirectory(): string | null; filePath?: string },
  ): Promise<void> {
    const currentDir = currentView.getWorkingDirectory();
    if (!currentDir) {
      this.showNotification('No Pencil directory available');
      return;
    }
    const rootDir = await this.expandVaultPath(currentDir);
    let entries: Array<{ path: string; modified_ms: number }> = [];
    try {
      entries = await invoke<Array<{ path: string; modified_ms: number }>>('scan_pencil_dir', {
        dir: rootDir,
      });
    } catch (e) {
      this.showNotification(`Pencil: scan failed — ${e}`);
      return;
    }
    const path = await this.pickPencilFile(rootDir, entries, { allowNew: false });
    if (!path) return;
    await this.replacePencilView(currentView, path);
  }

  private async replacePencilView(
    currentView: ContentView & { filePath?: string },
    path: string,
  ): Promise<void> {
    let target:
      | { winId: WindowId; win: KryptonWindow; tab: Tab; tabIndex: number; pane: Pane }
      | null = null;
    for (const [winId, win] of this.windows) {
      for (let tabIndex = 0; tabIndex < win.tabs.length; tabIndex++) {
        const tab = win.tabs[tabIndex];
        for (const pane of this.collectPanes(tab.paneTree)) {
          if (pane.contentView === currentView) {
            target = { winId, win, tab, tabIndex, pane };
            break;
          }
        }
        if (target) break;
      }
      if (target) break;
    }

    if (!target || target.pane.contentView?.type !== 'pencil') {
      this.showNotification('No focused Pencil view');
      return;
    }

    const currentPath = currentView.filePath;
    if (currentPath === path) return;

    const { PencilContentView } = await import('./pencil-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const nextView = new PencilContentView(path, container);
    nextView.setNotifier((message) => this.showNotification(message));
    nextView.setOpenDrawingHandler(() => this.openPencilInCurrentView(nextView));
    nextView.setNewDrawingHandler(() => this.createPencilDrawing(nextView.getWorkingDirectory()));

    const previousView = target.pane.contentView;
    previousView.dispose();
    previousView.element.remove();
    target.pane.contentView = nextView;
    target.pane.element.insertBefore(nextView.element, target.pane.element.firstChild);

    const base = (path.split('/').pop() ?? 'pencil').replace(/\.excalidraw$/, '');
    target.tab.title = `PENCIL // ${base}`;
    const titleEl = target.tab.element.querySelector('.krypton-tab__title');
    if (titleEl) titleEl.textContent = target.tab.title;
    nextView.onTitleChange((newName) => this.retitleFocusedTab(`PENCIL // ${newName}`));

    this.focusWindow(target.winId);
    target.win.activeTabIndex = target.tabIndex;
    this.showActiveTab(target.win);
    await this.nextFrame();
    this.fitWindow(target.win.id);
    nextView.element.focus();
  }

  /** Return true and refocus if any tab in any window holds a PencilContentView for `filePath`. */
  private focusExistingPencilTab(filePath: string): boolean {
    for (const [winId, win] of this.windows) {
      for (let i = 0; i < win.tabs.length; i++) {
        const tab = win.tabs[i];
        for (const pane of this.collectPanes(tab.paneTree)) {
          const cv = pane.contentView;
          if (cv && cv.type === 'pencil' && (cv as { filePath?: string }).filePath === filePath) {
            this.focusWindow(winId);
            win.activeTabIndex = i;
            this.showActiveTab(win);
            return true;
          }
        }
      }
    }
    return false;
  }

  private formatPencilMtime(ms: number): string {
    if (!ms) return '';
    const diffSec = Math.max(0, (Date.now() - ms) / 1000);
    if (diffSec < 60) return 'just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    if (diffSec < 30 * 86400) return `${Math.floor(diffSec / 86400)}d ago`;
    return new Date(ms).toISOString().slice(0, 10);
  }

  private dirname(path: string): string {
    const idx = path.lastIndexOf('/');
    return idx >= 0 ? path.slice(0, idx) : '';
  }

  private basename(path: string): string {
    return path.split('/').pop() ?? path;
  }

  /** Picker for the Pencil window. Shows "+ New drawing" first, then entries (mtime sorted). */
  private pickPencilFile(
    rootDir: string,
    entries: Array<{ path: string; modified_ms: number }>,
    options: { allowNew?: boolean } = {},
  ): Promise<string | null> {
    return new Promise((resolve) => {
      type Row = { kind: 'new' } | { kind: 'file'; path: string; rel: string; mtime: number };
      const rows: Row[] = options.allowNew === false ? [] : [{ kind: 'new' }];
      const stripPrefix = (p: string): string =>
        p.startsWith(rootDir + '/') ? p.slice(rootDir.length + 1) : p;
      for (const e of entries) {
        rows.push({ kind: 'file', path: e.path, rel: stripPrefix(e.path), mtime: e.modified_ms });
      }

      const overlay = document.createElement('div');
      overlay.className = 'krypton-vault-picker-overlay';
      const panel = document.createElement('div');
      panel.className = 'krypton-vault-picker';

      const title = document.createElement('div');
      title.className = 'krypton-vault-picker__title';
      title.textContent = options.allowNew === false ? 'OPEN DRAWING HERE' : 'OPEN .EXCALIDRAW';
      panel.appendChild(title);

      const list = document.createElement('div');
      list.className = 'krypton-vault-picker__list';
      panel.appendChild(list);

      let selected = 0;
      const render = (): void => {
        list.innerHTML = '';
        rows.forEach((r, i) => {
          const row = document.createElement('div');
          row.className = 'krypton-vault-picker__item';
          if (i === selected) row.classList.add('krypton-vault-picker__item--selected');

          const name = document.createElement('span');
          name.className = 'krypton-vault-picker__name';
          const meta = document.createElement('span');
          meta.className = 'krypton-vault-picker__path';

          if (r.kind === 'new') {
            name.textContent = '+ New drawing';
            meta.textContent = rootDir;
          } else {
            name.textContent = r.rel.replace(/\.excalidraw$/, '');
            meta.textContent = this.formatPencilMtime(r.mtime);
          }
          row.appendChild(name);
          row.appendChild(meta);
          row.addEventListener('click', () => {
            selected = i;
            commit();
          });
          list.appendChild(row);
        });
      };
      render();

      const hint = document.createElement('div');
      hint.className = 'krypton-vault-picker__hint';
      hint.replaceChildren(
        ...(rows.length === 0
          ? keyHintNodes([{ keys: [], label: 'No drawings found' }, { keys: ['Esc'], label: 'cancel' }], '    ')
          : keyHintNodes([{ keys: ['j', 'k'], keySeparator: '/', label: 'select' }, { keys: ['Enter'], label: 'open' }, { keys: ['r'], label: 'rename' }, { keys: ['Esc'], label: 'cancel' }], '    ')),
      );
      panel.appendChild(hint);

      overlay.appendChild(panel);
      document.body.appendChild(overlay);

      const cleanup = (): void => {
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
      };

      const promptName = (): void => {
        // Replace list with a single-line input prompt for the new file name.
        list.innerHTML = '';
        const inputWrap = document.createElement('div');
        inputWrap.className = 'krypton-vault-picker__item krypton-vault-picker__item--selected';
        const label = document.createElement('span');
        label.className = 'krypton-vault-picker__name';
        label.textContent = 'Name';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'krypton-pencil-prompt-input';
        input.placeholder = 'sketch';
        input.style.cssText =
          'flex:1;background:transparent;border:none;outline:none;color:inherit;font:inherit;padding:2px 6px;';
        inputWrap.appendChild(label);
        inputWrap.appendChild(input);
        list.appendChild(inputWrap);
        title.textContent = 'NEW DRAWING';
        hint.replaceChildren(...keyHintNodes([{ keys: ['Enter'], label: 'create' }, { keys: ['Esc'], label: 'back' }], '    '));
        document.removeEventListener('keydown', onKey, true);
        input.addEventListener('keydown', (ev) => {
          ev.stopPropagation();
          if (ev.key === 'Escape') {
            ev.preventDefault();
            cleanup();
            resolve(null);
          } else if (ev.key === 'Enter') {
            ev.preventDefault();
            const name = input.value.trim();
            if (!name) return;
            const safe = name.endsWith('.excalidraw') ? name : `${name}.excalidraw`;
            const full = `${rootDir}/${safe}`;
            cleanup();
            resolve(full);
          }
        });
        setTimeout(() => input.focus(), 0);
      };

      const promptRename = (): void => {
        const r = rows[selected];
        if (!r || r.kind !== 'file') return;
        list.innerHTML = '';
        const inputWrap = document.createElement('div');
        inputWrap.className = 'krypton-vault-picker__item krypton-vault-picker__item--selected';
        const label = document.createElement('span');
        label.className = 'krypton-vault-picker__name';
        label.textContent = 'Rename';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'krypton-pencil-prompt-input';
        input.value = this.basename(r.path).replace(/\.excalidraw$/, '');
        input.style.cssText =
          'flex:1;background:transparent;border:none;outline:none;color:inherit;font:inherit;padding:2px 6px;';
        inputWrap.appendChild(label);
        inputWrap.appendChild(input);
        list.appendChild(inputWrap);
        title.textContent = 'RENAME DRAWING';
        hint.replaceChildren(...keyHintNodes([{ keys: ['Enter'], label: 'rename' }, { keys: ['Esc'], label: 'back' }], '    '));
        document.removeEventListener('keydown', onKey, true);
        input.addEventListener('keydown', (ev) => {
          ev.stopPropagation();
          if (ev.key === 'Escape') {
            ev.preventDefault();
            title.textContent = options.allowNew === false ? 'OPEN DRAWING HERE' : 'OPEN .EXCALIDRAW';
            hint.replaceChildren(...keyHintNodes([{ keys: ['j', 'k'], keySeparator: '/', label: 'select' }, { keys: ['Enter'], label: 'open' }, { keys: ['r'], label: 'rename' }, { keys: ['Esc'], label: 'cancel' }], '    '));
            render();
            document.addEventListener('keydown', onKey, true);
            return;
          }
          if (ev.key !== 'Enter') return;
          ev.preventDefault();
          const name = input.value.trim();
          if (!name) return;
          const safe = name.endsWith('.excalidraw') ? name : `${name}.excalidraw`;
          const nextPath = `${this.dirname(r.path)}/${safe}`;
          if (nextPath === r.path) {
            title.textContent = options.allowNew === false ? 'OPEN DRAWING HERE' : 'OPEN .EXCALIDRAW';
            hint.replaceChildren(...keyHintNodes([{ keys: ['j', 'k'], keySeparator: '/', label: 'select' }, { keys: ['Enter'], label: 'open' }, { keys: ['r'], label: 'rename' }, { keys: ['Esc'], label: 'cancel' }], '    '));
            render();
            document.addEventListener('keydown', onKey, true);
            return;
          }
          void invoke('rename_pencil_file', { fromPath: r.path, toPath: nextPath })
            .then(() => {
              r.path = nextPath;
              r.rel = stripPrefix(nextPath);
              r.mtime = Date.now();
              title.textContent = options.allowNew === false ? 'OPEN DRAWING HERE' : 'OPEN .EXCALIDRAW';
              hint.replaceChildren(...keyHintNodes([{ keys: ['j', 'k'], keySeparator: '/', label: 'select' }, { keys: ['Enter'], label: 'open' }, { keys: ['r'], label: 'rename' }, { keys: ['Esc'], label: 'cancel' }], '    '));
              render();
              document.addEventListener('keydown', onKey, true);
            })
            .catch((e: unknown) => {
              this.showNotification(`Pencil: rename failed — ${e}`);
              title.textContent = options.allowNew === false ? 'OPEN DRAWING HERE' : 'OPEN .EXCALIDRAW';
              hint.replaceChildren(...keyHintNodes([{ keys: ['j', 'k'], keySeparator: '/', label: 'select' }, { keys: ['Enter'], label: 'open' }, { keys: ['r'], label: 'rename' }, { keys: ['Esc'], label: 'cancel' }], '    '));
              render();
              document.addEventListener('keydown', onKey, true);
            });
        });
        setTimeout(() => {
          input.focus();
          input.select();
        }, 0);
      };

      const commit = (): void => {
        const r = rows[selected];
        if (!r) return;
        if (r.kind === 'new') {
          promptName();
          return;
        }
        cleanup();
        resolve(r.path);
      };

      const onKey = (ev: KeyboardEvent): void => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          cleanup();
          resolve(null);
          return;
        }
        if (ev.key === 'Enter') {
          ev.preventDefault();
          ev.stopPropagation();
          if (rows.length === 0) return;
          commit();
          return;
        }
        if (ev.key === 'r') {
          ev.preventDefault();
          ev.stopPropagation();
          promptRename();
          return;
        }
        if (ev.key === 'j' || ev.key === 'ArrowDown') {
          ev.preventDefault();
          ev.stopPropagation();
          selected = Math.min(selected + 1, rows.length - 1);
          render();
          return;
        }
        if (ev.key === 'k' || ev.key === 'ArrowUp') {
          ev.preventDefault();
          ev.stopPropagation();
          selected = Math.max(selected - 1, 0);
          render();
          return;
        }
      };
      document.addEventListener('keydown', onKey, true);
    });
  }

  private promptPencilFileName(rootDir: string): Promise<string | null> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'krypton-vault-picker-overlay';
      const panel = document.createElement('div');
      panel.className = 'krypton-vault-picker';

      const title = document.createElement('div');
      title.className = 'krypton-vault-picker__title';
      title.textContent = 'NEW DRAWING';
      panel.appendChild(title);

      const list = document.createElement('div');
      list.className = 'krypton-vault-picker__list';
      panel.appendChild(list);

      const inputWrap = document.createElement('div');
      inputWrap.className = 'krypton-vault-picker__item krypton-vault-picker__item--selected';
      const label = document.createElement('span');
      label.className = 'krypton-vault-picker__name';
      label.textContent = 'Name';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'krypton-pencil-prompt-input';
      input.placeholder = 'sketch';
      input.style.cssText =
        'flex:1;background:transparent;border:none;outline:none;color:inherit;font:inherit;padding:2px 6px;';
      inputWrap.appendChild(label);
      inputWrap.appendChild(input);
      list.appendChild(inputWrap);

      const hint = document.createElement('div');
      hint.className = 'krypton-vault-picker__hint';
      hint.replaceChildren(...keyHintNodes([{ keys: ['Enter'], label: 'create' }, { keys: ['Esc'], label: 'cancel' }], '    '));
      panel.appendChild(hint);

      overlay.appendChild(panel);
      document.body.appendChild(overlay);

      const cleanup = (): void => {
        overlay.remove();
      };

      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Escape') {
          ev.preventDefault();
          cleanup();
          resolve(null);
        } else if (ev.key === 'Enter') {
          ev.preventDefault();
          const name = input.value.trim();
          if (!name) return;
          const safe = name.endsWith('.excalidraw') ? name : `${name}.excalidraw`;
          cleanup();
          resolve(`${rootDir}/${safe}`);
        }
      });
      setTimeout(() => input.focus(), 0);
    });
  }

  /**
   * Open the Hurl client window for the focused terminal's cwd.
   */
  async openHurlClient(): Promise<void> {
    if (this.blockLocalViewForRemote('Hurl')) return;
    const cwd = await this.getFocusedCwd() ?? '/';

    const { HurlContentView } = await import('./hurl-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';

    const view = new HurlContentView(cwd, container);
    view.setEditorHandler((fileDir, editor, filePath) => {
      void this.openEditorTab(fileDir, editor, filePath);
    });

    const dirName = cwd.split('/').filter(Boolean).pop() ?? '/';
    await this.createContentTab(`HURL // ${dirName}`, view);

    view.onClose(() => this.closeContentViewHost(view));
  }

  /** Spec 410: open Harness Web in the OS browser (Krypton starts its proxy on first use). */
  async openHarnessWeb(): Promise<void> {
    try {
      const url = await invoke<string>('harness_web_open');
      this.showNotification(`harness web · ${url}`);
    } catch (e) {
      console.error('[HarnessWeb] failed to open:', e);
      this.showNotification(`harness web unavailable — ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Open the capability-gated Hurl web client in the OS browser (spec 227).
   */
  async openHurlWebClient(): Promise<void> {
    const cwd = (await this.getFocusedCwd())
      ?? (await invoke<string>('get_app_cwd').catch(() => '/'));
    let url: string;
    try {
      url = await invoke<string>('get_hurl_web_url', { cwd });
    } catch (e) {
      console.error('[Hurl] failed to get web client URL:', e);
      this.showNotification('hurl web client unavailable');
      return;
    }
    await this.openLoopbackPage(loopbackPath(url), 'hurl web client');
  }

  /**
   * Spawn a new tab running `<editor> <filePath>` in `fileDir`. Used by the
   * Hurl view's `e` key.
   */
  async openEditorTab(fileDir: string | null, editor: string, filePath: string): Promise<boolean> {
    if (!this.focusedWindowId) return false;
    const win = this.windows.get(this.focusedWindowId);
    if (!win) return false;

    const tabId = nextTabId();
    const wrapper = this.createTabWrapper(win.contentElement);
    const pane = this.createPane(wrapper);

    const label = `EDIT ${filePath.split('/').pop() ?? ''}`.trim();
    const tabEl = this.buildTabElement(tabId, win.tabs.length, label);

    const tab: Tab = {
      id: tabId,
      title: label,
      paneTree: { type: 'leaf', pane },
      focusedPaneId: pane.id,
      element: tabEl,
      contentWrapperEl: wrapper,
      sidePaneIds: [],
    };

    win.tabs.push(tab);
    win.activeTabIndex = win.tabs.length - 1;
    this.rebuildTabBar(win);
    this.showActiveTab(win);

    await this.nextFrame();
    this.fitWindow(win.id);

    if (!await this.spawnEditorSession(pane, win.id, tabId, fileDir, editor, [filePath])) {
      const failedTabIndex = win.tabs.findIndex((t) => t.id === tabId);
      if (failedTabIndex >= 0) {
        this.closeTabByIndex(win, failedTabIndex);
      }
      return false;
    }
    pane.terminal?.focus();
    this.sound.play('tab.create');
    return true;
  }

  /** Wire input and spawn `<editor> <args>` in `pane`. Pre-session xterm.js
   *  replies are not flushed into full-screen editor processes: shell panes
   *  need them during startup, editors can read them as literal text. Returns
   *  false when the spawn fails; the caller removes the pane or tab. */
  private async spawnEditorSession(
    pane: Pane,
    windowId: WindowId,
    tabId: TabId,
    cwd: string | null,
    editor: string,
    args: string[],
  ): Promise<boolean> {
    this.wirePaneInput(pane, { bufferBeforeSession: false });
    if (!pane.terminal) return true;
    try {
      const sessionId = await invoke<number>('spawn_pty', {
        cols: pane.terminal.cols,
        rows: pane.terminal.rows,
        cwd,
        shell: editor,
        shellArgs: args,
      });
      pane.sessionId = sessionId;
      this.sessionMap.set(sessionId, { windowId, tabId, paneId: pane.id });
      this.flushPendingPtyOutput(sessionId, pane.terminal);
      this.flushPendingInput(pane);
      this.closePaneIfSessionAlreadyExited(sessionId);
      return true;
    } catch (e) {
      console.error(`Failed to spawn editor: ${String(e)}`);
      return false;
    }
  }

  async openHelixTab(filePath: string, line?: number | null, col?: number | null): Promise<boolean> {
    const cwd = await this.getFocusedCwd();
    return this.openEditorTab(cwd, 'hx', helixFileArg(filePath, line, col));
  }

  /**
   * Resolve the configured vault list, merging the legacy single `path` entry
   * with the named `vaults` array. Duplicates (by path) are collapsed.
   */
  async getVaultEntries(): Promise<Array<{ name: string; path: string }>> {
    type VaultCfg = { path?: string; paths?: Array<{ name?: string; path?: string }> };
    let cfg: VaultCfg = {};
    try {
      const config = await invoke<{ vault?: VaultCfg }>('get_config');
      cfg = config.vault ?? {};
    } catch {
      // Config unavailable
    }

    const out: Array<{ name: string; path: string }> = [];
    const seen = new Set<string>();
    const push = (name: string, path: string): void => {
      if (!path || seen.has(path)) return;
      seen.add(path);
      out.push({ name: name || path.split('/').filter(Boolean).pop() || path, path });
    };

    if (cfg.path) push(cfg.path.split('/').filter(Boolean).pop() ?? 'default', cfg.path);
    for (const v of cfg.paths ?? []) {
      if (v?.path) push(v.name ?? '', v.path);
    }

    // Auto-detect the focused project's code wiki (`<cwd>/docs/wiki`, spec 144)
    // so it appears in the picker without a [vault] entry. `list_directory`
    // throws if the path is missing or not a directory, so a successful call
    // means the wiki exists.
    try {
      const cwd = await this.getFocusedCwd();
      if (cwd) {
        const wikiPath = `${cwd.replace(/\/+$/, '')}/docs/wiki`;
        await invoke('list_directory', { path: wikiPath, showHidden: false });
        push('docs/wiki', wikiPath);
      }
    } catch {
      // No docs/wiki in the focused directory — skip.
    }

    return out;
  }

  /** Expand `~/` in a path to the user's home directory. */
  async expandVaultPath(path: string): Promise<string> {
    if (path.startsWith('~/')) {
      try {
        const home = await invoke<string>('get_env_var', { name: 'HOME' });
        if (home) return home + path.slice(1);
      } catch {
        // Keep path as-is
      }
    }
    return path;
  }

  /**
   * Show a transient overlay picker listing configured vaults.
   * Resolves with the selected path, or null if cancelled.
   */
  private pickVault(entries: Array<{ name: string; path: string }>): Promise<string | null> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'krypton-vault-picker-overlay';

      const panel = document.createElement('div');
      panel.className = 'krypton-vault-picker';

      const title = document.createElement('div');
      title.className = 'krypton-vault-picker__title';
      title.textContent = 'SELECT VAULT';
      panel.appendChild(title);

      const list = document.createElement('div');
      list.className = 'krypton-vault-picker__list';
      panel.appendChild(list);

      let selected = 0;
      const render = (): void => {
        list.innerHTML = '';
        entries.forEach((e, i) => {
          const row = document.createElement('div');
          row.className = 'krypton-vault-picker__item';
          if (i === selected) row.classList.add('krypton-vault-picker__item--selected');

          const name = document.createElement('span');
          name.className = 'krypton-vault-picker__name';
          name.textContent = e.name;
          const p = document.createElement('span');
          p.className = 'krypton-vault-picker__path';
          p.textContent = e.path;
          row.appendChild(name);
          row.appendChild(p);
          row.addEventListener('click', () => {
            cleanup();
            resolve(e.path);
          });
          list.appendChild(row);
        });
      };
      render();

      const hint = document.createElement('div');
      hint.className = 'krypton-vault-picker__hint';
      hint.replaceChildren(...keyHintNodes([{ keys: ['j', 'k'], keySeparator: '/', label: 'select' }, { keys: ['Enter'], label: 'open' }, { keys: ['Esc'], label: 'cancel' }], '    '));
      panel.appendChild(hint);

      overlay.appendChild(panel);
      document.body.appendChild(overlay);

      const cleanup = (): void => {
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
      };

      const onKey = (ev: KeyboardEvent): void => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          cleanup();
          resolve(null);
          return;
        }
        if (ev.key === 'Enter') {
          ev.preventDefault();
          ev.stopPropagation();
          const p = entries[selected]?.path ?? null;
          cleanup();
          resolve(p);
          return;
        }
        if (ev.key === 'j' || ev.key === 'ArrowDown') {
          ev.preventDefault();
          ev.stopPropagation();
          selected = Math.min(selected + 1, entries.length - 1);
          render();
          return;
        }
        if (ev.key === 'k' || ev.key === 'ArrowUp') {
          ev.preventDefault();
          ev.stopPropagation();
          selected = Math.max(selected - 1, 0);
          render();
          return;
        }
        const digit = Number.parseInt(ev.key, 10);
        if (!Number.isNaN(digit) && digit >= 1 && digit <= entries.length) {
          ev.preventDefault();
          ev.stopPropagation();
          cleanup();
          resolve(entries[digit - 1].path);
        }
      };
      document.addEventListener('keydown', onKey, true);

      // Expose for vault-view direct use
      (overlay as unknown as { __pickerResolve: typeof resolve }).__pickerResolve = resolve;
    });
  }

  /** Public API so VaultContentView can reuse the picker. */
  async pickVaultPath(): Promise<string | null> {
    const entries = await this.getVaultEntries();
    if (entries.length < 2) return null;
    return this.pickVault(entries);
  }

  /**
   * Open (or focus) the dedicated AI agent window.
   * At most one agent window exists at a time; subsequent calls focus the existing one.
   */
  async openAgentView(): Promise<void> {
    if (this.blockLocalViewForRemote('Local AI Agent')) return;
    const { AgentView } = await import('./agent/agent-view');

    // Resolve CWD from the focused pane for per-project session and tool scoping.
    // This handles both terminals and content views such as the ACP Harness.
    const projectDir = await this.getFocusedCwd();

    const agentView = new AgentView();
    agentView.setProjectDir(projectDir);
    agentView.onClose(() => this.closeContentViewHost(agentView));
    agentView.onOpenContext((ctrl) => this.openContextView(ctrl));
    agentView.onOpenDiff((diff, title) => this.openDiffFromString(diff, title));

    // Resolve active model preset name for the tab title
    let modelLabel = 'agent';
    try {
      const config = await invoke<{ agent?: { active?: string } }>('get_config');
      if (config?.agent?.active) modelLabel = config.agent.active;
    } catch { /* use fallback */ }

    await this.createContentTab(`AI  ${modelLabel}`, agentView);
  }

  /**
   * Open the ACP Harness view. The harness owns several independent ACP
   * subprocesses for the focused working directory and routes one prompt at a
   * time to the active lane.
   */
  async openAcpHarnessView(projectDirOverride: string | null = null): Promise<void> {
    const { AcpHarnessView } = await import('./acp/acp-harness-view');
    const projectDir = projectDirOverride ?? await this.getFocusedCwd();
    const workspace: WorkspaceRef = { kind: 'local', path: projectDir };
    const view = new AcpHarnessView(
      projectDir,
      this.bus,
      () => this.openTelegramSettings(),
      (path, line, column) => this.openHelixTab(path, line, column),
      // spec 211: the compositor owns tab creation, so the harness hands a review
      // card's bundle back here rather than opening a window itself.
      (options) => void this.openReviewBoard(options),
      (path) => this.openMarkdownView(path),
      workspace,
      // spec 322: backend updates run in a terminal tab of the focused window;
      // spec 323 follow-up commands too, in the harness's project dir.
      (options) => this.createTab({ ...options, cwd: options.cwd ?? null }),
      // spec 296: Shift+<label> / Alt+click open a file beside the harness.
      (path, line, column) => this.openToSide({ kind: 'file', path, line, col: column }),
    );
    view.setOpenWorkingDiff((options) => this.openWorkingDiff(options));

    await this.mountAcpHarnessView(view);
  }

  /** Open one Harness whose agents and project operations execute through SSH. */
  async openRemoteAcpHarnessView(): Promise<void> {
    const launchPane = this.getFocusedPane();
    const terminalSessionId = launchPane?.contentView ? null : launchPane?.sessionId ?? null;
    const { showRemoteHarnessPicker, rememberLastProjectDir } = await import('./acp/remote-harness-picker');
    const choices = await invoke<import('./acp/remote-harness-picker').RemoteHarnessChoices>(
      'remote_harness_choices',
      { terminalSessionId },
    );
    const launch = await showRemoteHarnessPicker(this.workspace, choices);
    if (!launch) return;

    let remote: RemoteHarnessWorkspace;
    try {
      remote = await invoke('remote_harness_connect', { launch });
    } catch (error) {
      this.showNotification(`Remote Harness connection failed: ${error}`);
      return;
    }
    // spec 247: the next Current SSH launch to this destination prefills it.
    if (launch.kind === 'focused_ssh' && choices.focusedSsh) {
      rememberLastProjectDir(choices.focusedSsh, remote.path);
    }

    const { AcpHarnessView } = await import('./acp/acp-harness-view');
    const workspace: WorkspaceRef = {
      kind: 'ssh',
      source: remote.source,
      profile: remote.profile,
      user: remote.user,
      host: remote.host,
      port: remote.port,
      path: remote.path,
      runtimeId: remote.runtimeId,
    };
    const view = new AcpHarnessView(
      remote.path,
      this.bus,
      () => this.openTelegramSettings(),
      null,
      null,
      null,
      workspace,
      null,
    );
    view.setOpenWorkingDiff((options) => this.openWorkingDiff(options));
    await this.mountAcpHarnessView(view);
  }

  private async mountAcpHarnessView(view: import('./acp/acp-harness-view').AcpHarnessView): Promise<void> {

    // Replace the launching terminal tab: open the harness as a content tab in
    // the SAME window, then close the terminal tab it launched from — so the
    // harness takes the terminal's place (leader+Y intent) without spawning a
    // new window or disturbing sibling tabs / other windows.
    const launchWin = this.focusedWindowId ? this.windows.get(this.focusedWindowId) : undefined;
    if (!launchWin) {
      // No window to host a tab (empty workspace) — fall back to a dedicated
      // window so leader+Y still opens the harness.
      const harnessWindowId = await this.createContentWindow('ACP Harness', view);
      view.onClose(() => this.closeWindow(harnessWindowId));
      return;
    }

    const launchTabId = launchWin.tabs[launchWin.activeTabIndex]?.id ?? null;

    // Harness is a tab now — closing it closes its pane or tab, not the window.
    view.onClose(() => this.closeContentViewHost(view));
    await this.createContentTab('ACP Harness', view);

    // Drop the terminal tab we launched from. createContentTab appended the
    // harness tab and made it active, so it survives; only the terminal tab is
    // removed and the harness slides into its place.
    if (launchTabId) {
      const tabIndex = launchWin.tabs.findIndex((t) => t.id === launchTabId);
      if (tabIndex !== -1) this.closeTabByIndex(launchWin, tabIndex);
    }
  }

  // ─── Inline AI Overlay ──────────────────────────────────────────────

  /**
   * Open the inline AI overlay on the focused terminal window.
   * Returns true if opened, false if not possible (no terminal pane).
   */
  async openInlineAI(): Promise<boolean> {
    // Already open — just focus the input
    if (this.inlineAI) return true;

    const pane = this.getFocusedPane();
    if (!pane || pane.contentView) {
      // Not a terminal pane
      console.warn('[Krypton] Inline AI requires a terminal pane');
      return false;
    }

    const win = this.focusedWindowId ? this.windows.get(this.focusedWindowId) : null;
    if (!win) return false;

    // spec 335: Cmd+K in the pane of a follow-up that has a fix re-opens it.
    // Anywhere else, or while the command still runs, it is a new query, and
    // the new session would end that follow-up's conversation anyway.
    const followUp = this.inlineFollowUp;
    if (followUp) {
      this.inlineFollowUp = null;
      const resumed = followUp.viewId === pane.viewId ? followUp.resume() : null;
      if (resumed) {
        this.inlineAI = resumed;
        resumed.attach(win.contentElement);
        this.sound.play('mode.enter');
        return true;
      }
      followUp.dispose();
    }

    const sessionId = pane.sessionId;
    let cwd: string | null = null;
    if (sessionId !== null) {
      try {
        cwd = await invoke<string>('get_pty_cwd', { sessionId });
      } catch { /* the backend falls back to Krypton's own cwd */ }
    }
    const foreground = sessionId !== null ? this.processBySession.get(sessionId) ?? null : null;
    const ssh = foreground?.name === 'ssh' && sessionId !== null ? await this.detectSsh(sessionId) : null;
    // spec 336: in an SSH pane the agent's checks run on that host through a
    // separate channel; connecting starts now and overlaps typing. The
    // `<pane_host>` block then replaces the header's SSH line and local shell.
    const remote = ssh !== null && sessionId !== null && this.inlineAiConfig.remote_checks
      ? openInlineRemote(sessionId, `${ssh.user}@${ssh.host}`, this.osc7BySession.get(sessionId) ?? null)
      : null;
    this.inlineShell = ssh === null ? this.shellName : null;
    remote?.then((state) => {
      if (this.inlineRemote === remote) this.inlineShell = state.kind === 'on' ? state.info.shell : null;
    });
    this.inlineRemote = remote;
    // spec 334: snapshot the pane before the lazy imports below, so it shows
    // what the user was looking at when they pressed Cmd+K.
    const context = pane.terminal && this.inlineAiConfig.context
      ? this.snapshotTerminalContext(pane.terminal, foreground, cwd, remote ? null : ssh, remote ? null : this.shellName)
      : null;

    const { InlineAIOverlay } = await import('./inline-ai');
    if (!this.inlineAcp) {
      // Lazy like the overlay itself: keeps the ACP client out of the startup chunk.
      const { InlineAcpSession } = await import('./inline-ai-session');
      this.inlineAcp = new InlineAcpSession();
    }
    // Opening now starts the backend (≈2.5 s cold) while the user types.
    const session = this.inlineAcp.open(this.inlineAiConfig, cwd, {
      role: 'inline_ai',
      label: `Inline AI · ${cwd ?? 'Terminal'} · ${pane.viewId}`,
      harness_id: null,
      lane_id: null,
    }, remote?.then(inlineRemoteMcpServers));
    // spec 336: the channel's capability lives exactly as long as the conversation.
    const conversation: InlineAcpConversation = remote
      ? {
          prompt: (text, onEvent) => session.prompt(text, onEvent),
          close: () => {
            session.close();
            void remote.then((state) => {
              if (state.kind === 'on') closeInlineRemote(state.info.token);
            });
          },
        }
      : session;

    const overlay: InlineAIOverlay = new InlineAIOverlay(
      conversation,
      {
        writePty: (data: string) => this.writeToFocusedPty(data),
        onClose: () => this.closeInlineAI(),
        onAccept: (command: string, run: boolean) => this.acceptInlineAI(overlay, command, run),
      },
      cwd,
      context,
      remote,
    );

    this.inlineAI = overlay;
    overlay.attach(win.contentElement);
    this.sound.play('mode.enter');
    return true;
  }

  /** The `user@host` of the pane's foreground ssh, or null. */
  private async detectSsh(sessionId: SessionId): Promise<{ user: string; host: string } | null> {
    try {
      const info = await invoke<SshConnectionInfo | null>('detect_ssh_session', { sessionId });
      return info ? { user: info.user, host: info.host } : null;
    } catch {
      return null;
    }
  }

  /** spec 336: the latest OSC 7 report per PTY session, from the PTY bridge. */
  noteOsc7(sessionId: SessionId, cwd: string, hostname: string): void {
    this.osc7BySession.set(sessionId, { host: hostname, cwd });
  }

  /**
   * spec 335: ↵ / ⇧↵ wrote `command` into the focused pane. Keep the overlay's
   * conversation and watch the command there, or close the overlay as before
   * when the pane cannot be watched.
   */
  private acceptInlineAI(overlay: InlineAIOverlay, command: string, run: boolean): void {
    if (this.inlineAI !== overlay) return;
    this.inlineAI = null;
    const pane = this.getFocusedPane();
    const terminal = pane?.terminal ?? null;
    // The write went to the Quick Terminal if it is visible, and that has no OSC 133.
    const watchable = pane !== null && terminal !== null && pane.contentView === null && !this.qtVisible
      && this.inlineAiConfig.follow_up && this.osc133Last.get(terminal) === 'prompt';
    if (!watchable) {
      overlay.close();
      this.refocusTerminal();
      return;
    }
    overlay.detach();
    const viewId = pane.viewId;
    const followUp: InlineFollowUp<InlineAIOverlay> = new InlineFollowUp(
      {
        viewId,
        element: pane.element,
        mark: () => terminal.registerMarker(0),
        buffer: () => this.bufferReader(terminal),
        records: () => this.shellLogs.get(terminal)?.records() ?? [],
      },
      overlay,
      command,
      run,
      {
        shell: this.inlineShell,
        includeOutput: this.inlineAiConfig.context,
        onResume: () => {
          if (this.focusPaneByViewId(viewId)) this.inlineAIOpener?.();
        },
        onEnd: () => {
          if (this.inlineFollowUp === followUp) this.inlineFollowUp = null;
        },
      },
    );
    this.inlineFollowUp = followUp;
    this.refocusTerminal();
  }

  /** spec 335: the follow-up's pane closed or its terminal was reset. */
  private endInlineFollowUp(viewId: string): void {
    if (this.inlineFollowUp?.viewId !== viewId) return;
    this.inlineFollowUp.dispose();
    this.inlineFollowUp = null;
  }

  /** spec 335: the router's Cmd+K path, which a follow-up chip click takes. */
  setInlineAIOpener(open: () => void): void {
    this.inlineAIOpener = open;
  }

  /** spec 334: the `<terminal_context>` block for one terminal pane. */
  private snapshotTerminalContext(
    terminal: Terminal,
    foreground: ProcessInfo | null,
    cwd: string | null,
    ssh: { user: string; host: string } | null,
    shell: string | null,
  ): TerminalContextSnapshot {
    return buildTerminalContext({
      cwd,
      shell,
      foreground,
      ssh,
      selection: terminal.getSelection(),
      buffer: this.bufferReader(terminal),
      log: this.shellLogs.get(terminal)?.records() ?? [],
    });
  }

  /** The terminal's active buffer as the context builders read it (specs 334, 335). */
  private bufferReader(terminal: Terminal): BufferReader {
    const active = terminal.buffer.active;
    return {
      type: active.type,
      length: active.length,
      viewportY: active.viewportY,
      rows: terminal.rows,
      line: (row) => {
        const line = active.getLine(row);
        return line ? { text: line.translateToString(false), wrapped: line.isWrapped } : null;
      },
    };
  }

  /** Close the inline AI overlay and return focus to the terminal. */
  closeInlineAI(): void {
    if (this.inlineAI) {
      this.inlineAI.close();
      this.inlineAI = null;
      this.refocusTerminal();
    }
  }

  /** Whether the inline AI overlay is currently open */
  get isInlineAIOpen(): boolean {
    return this.inlineAI !== null;
  }

  /** Forward a keyboard event to the inline AI overlay. Returns true if consumed. */
  handleInlineAIKey(e: KeyboardEvent): boolean {
    return this.inlineAI?.onKeyDown(e) ?? false;
  }

  /** Toggle the profiler HUD overlay (non-modal, docked top-right). */
  async toggleProfilerHud(): Promise<void> {
    if (!this.profilerHud) {
      const { ProfilerHud } = await import('./profiler/profiler-hud');
      this.profilerHud = new ProfilerHud();
    }
    this.profilerHud.toggle();
  }

  /** Toggle the keyboard overlay (Leader Shift+K / palette). Runtime-only, not persisted. */
  async toggleKeyboardOverlay(): Promise<void> {
    const overlay = await this.ensureKeyboardOverlay();
    overlay.setEnabled(!overlay.isEnabled);
  }

  /** Workspace footer visibility, so the keyboard overlay docks and the fire
   *  burns above the rail or the screen edge (spec 391), and windows tile
   *  into the rail's height while it is hidden (spec 409). */
  setWorkspaceFooterVisible(visible: boolean): void {
    if (visible === this.workspaceFooterVisible) return;
    this.workspaceFooterVisible = visible;
    this.keyboardOverlay?.setFooterVisible(visible);
    this.fire.setFloor(this.footerReserve);
    if (this.windows.size === 0) return;
    // A maximized window (outside Wheel, whose relayout owns maximize) is
    // not tiled by relayout(); re-apply its full-workspace bounds instead.
    if (this.maximizedWindowId && this.layoutMode !== LayoutMode.Wheel) {
      this.applyRestoredMaximize(this.maximizedWindowId);
      this.fitAll();
      return;
    }
    const snapshots = this.snapshotBounds();
    this.relayout();
    this.fitAll();
    this.animateRelayout(snapshots);
  }

  /** Bottom space layouts reserve for the workspace footer: its height while
   *  shown, nothing while hidden (spec 409). */
  private get footerReserve(): number {
    return this.workspaceFooterVisible ? Compositor.FOOTER_HEIGHT : 0;
  }

  /** Apply `[keyboard_overlay]` at startup and on reload. `enabled` only changes
   *  visibility when its value changes, so a runtime toggle survives unrelated reloads. */
  private async applyKeyboardOverlayConfig(config: KeyboardOverlayConfig | undefined): Promise<void> {
    if (!config) return;
    const previous = this.keyboardOverlayConfig;
    this.keyboardOverlayConfig = config;
    if (!this.keyboardOverlay && !this.keyboardOverlayLoading && !config.enabled) return;
    const overlay = await this.ensureKeyboardOverlay();
    overlay.applyConfig(config);
    if (!previous || previous.enabled !== config.enabled) overlay.setEnabled(config.enabled);
  }

  private ensureKeyboardOverlay(): Promise<import('./keyboard-overlay').KeyboardOverlay> {
    if (this.keyboardOverlay) return Promise.resolve(this.keyboardOverlay);
    this.keyboardOverlayLoading ??= import('./keyboard-overlay').then(
      ({ KeyboardOverlay, DEFAULT_KEYBOARD_OVERLAY_CONFIG }) => {
        const overlay = new KeyboardOverlay(
          () => this.getFocusedSessionId(),
          this.keyboardOverlayConfig ?? DEFAULT_KEYBOARD_OVERLAY_CONFIG,
        );
        overlay.setFooterVisible(this.workspaceFooterVisible);
        this.keyboardOverlay = overlay;
        return overlay;
      },
    );
    return this.keyboardOverlayLoading;
  }

  /**
   * Open a dedicated context inspector window for an agent controller.
   * Subscribes to live state changes for real-time updates.
   */
  async openContextView(controller: import('./agent/agent').AgentController): Promise<void> {
    const { ContextView } = await import('./agent/context-view');
    const contextView = new ContextView(controller);
    contextView.onClose(() => this.closeContentViewHost(contextView));
    await this.createContentTab('CTX  agent', contextView);
  }

  /**
   * Open a diff view from a unified diff string (used by agent inline diff).
   */
  async openDiffFromString(unifiedDiff: string, title: string): Promise<void> {
    const { DiffContentView } = await import('./diff-view');
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow:hidden;';
    const diffView = new DiffContentView(unifiedDiff, container);
    diffView.onClose(() => this.closeContentViewHost(diffView));
    await this.createContentTab(title, diffView);
  }

  /** Close a window and destroy all its tabs/panes */
  async closeWindow(id: WindowId): Promise<void> {
    const win = this.windows.get(id);
    if (!win) return;
    const stageSnapshots = this.layoutMode === LayoutMode.Stage
      ? this.snapshotStageVisuals()
      : null;
    const stageNextFocus = stageSnapshots
      ? this.stageState.order.find((candidate) => candidate !== id && this.windows.has(candidate)) ?? null
      : null;
    // Wheel: the window that slides into the closed slot, else the one before it.
    const wheelIds = this.layoutMode === LayoutMode.Wheel ? this.windowIds : null;
    const wheelIndex = wheelIds ? wheelIds.indexOf(id) : -1;
    const wheelNextFocus = wheelIds
      ? wheelIds[wheelIndex + 1] ?? wheelIds[wheelIndex - 1] ?? null
      : null;
    this.usageUnsubscribeByWindow.get(id)?.();
    this.usageUnsubscribeByWindow.delete(id);
    this.usageProvidersUnsubscribeByWindow.get(id)?.();
    this.usageProvidersUnsubscribeByWindow.delete(id);
    this.laneMarksUnsubscribeByWindow.get(id)?.();
    this.laneMarksUnsubscribeByWindow.delete(id);
    this.titlebarTogglesUnsubscribeByWindow.get(id)?.();
    this.titlebarTogglesUnsubscribeByWindow.delete(id);
    this.titlebarStatusUnsubscribeByWindow.get(id)?.();
    this.titlebarStatusUnsubscribeByWindow.delete(id);
    this.laneStripKeyByWindow.delete(id);
    this.projectBadgeKeyByWindow.delete(id);
    // spec 220: the last window on a repo stops its poll (the store is
    // ref-counted), so a closed workspace costs nothing.
    this.diffStatUnsubscribeByWindow.get(id)?.();
    this.diffStatUnsubscribeByWindow.delete(id);
    this.diffStatSourceByWindow.delete(id);
    this.diffStatKeyByWindow.delete(id);

    // Exit maximize mode if the maximized window is being closed
    if (this.maximizedWindowId === id) {
      this.maximizedWindowId = null;
      this.showAllWindows();
    }

    // Dispose all tabs and their pane trees
    for (const tab of win.tabs) {
      this.disposePaneTree(tab.paneTree);
    }

    // This window no longer counts toward the workspace fire (spec 391)
    this.fire.remove(win.id);

    // Free accent color for reuse
    this.freeAccentColor(id);

    // Sound: window close
    this.sound.play('window.close');

    // Play exit animation, then remove from DOM
    await this.animation.exit(win.element);
    win.element.remove();

    // Snapshot remaining windows before relayout
    const scrollClose = this.layoutMode === LayoutMode.Scroll
      ? removeWindowFromStrip(this.scrollState.columns, id)
      : null;
    if (scrollClose) this.scrollState.columns = scrollClose.columns;

    this.windows.delete(id);
    if (stageSnapshots) {
      this.stageState.order = syncStageOrder(this.stageState.order, this.windowIds, stageNextFocus);
    }
    const snapshots = this.snapshotBounds();

    if (this.focusedWindowId === id) {
      const remaining = this.windowIds;
      const nextId = stageNextFocus && this.windows.has(stageNextFocus)
        ? stageNextFocus
        : wheelNextFocus && this.windows.has(wheelNextFocus)
        ? wheelNextFocus
        : scrollClose?.focusId && this.windows.has(scrollClose.focusId)
        ? scrollClose.focusId
        : remaining.length > 0 ? remaining[remaining.length - 1] : null;
      if (nextId) {
        this.focusWindowQuiet(nextId);
      } else {
        this.focusedWindowId = null;
        this.notifyFocusChange();
        // Last window closed — quit the app
        getCurrentWindow().close();
        return;
      }
    }

    this.relayout();
    await this.nextFrame();
    this.fitAll();
    if (stageSnapshots) {
      void this.animateStageTransition(stageSnapshots);
    } else if (this.layoutMode === LayoutMode.Wheel) {
      void this.syncWheelFocus();
    } else {
      this.animateRelayout(snapshots);
    }

    // Re-focus the terminal after relayout/fit — the fit cycle can steal focus
    this.refocusTerminal();
  }

  /**
   * Set focus state (CSS class, terminal focus, callbacks) without triggering
   * a relayout. Used internally when a relayout will follow immediately after.
   */
  private focusWindowQuiet(id: WindowId): void {
    if (!this.windows.has(id)) return;

    if (this.focusedWindowId) {
      const prev = this.windows.get(this.focusedWindowId);
      if (prev) {
        prev.element.classList.remove('krypton-window--focused');
      }
    }

    this.focusedWindowId = id;
    const win = this.windows.get(id);
    if (win) {
      win.element.classList.add('krypton-window--focused');
      // Move DOM focus onto the active pane (terminal or content view).
      if (win.tabs.length > 0) {
        const tab = win.tabs[win.activeTabIndex];
        const pane = this.findPaneInTree(tab.paneTree, tab.focusedPaneId);
        if (pane) {
          this.focusPaneSurface(pane);
        }
      }
    }

    this.notifyFocusChange();
  }

  /** Focus a window by ID */
  focusWindow(id: WindowId): void {
    if (!this.windows.has(id)) return;
    const previousId = this.focusedWindowId;
    const stageSnapshots = previousId !== id && this.layoutMode === LayoutMode.Stage
      ? this.snapshotStageVisuals()
      : null;

    if (previousId !== id) {
      this.sound.play('window.focus');
    }

    this.focusWindowQuiet(id);

    if (stageSnapshots) {
      this.stageState.order = focusStage(this.stageState.order, id);
      this.relayout();
      void this.animateStageTransition(stageSnapshots);
      return;
    }

    // Wheel: roles flip and the rail rotates + docks; no bounds change, so no fit.
    if (previousId !== id && this.layoutMode === LayoutMode.Wheel) {
      void this.syncWheelFocus();
      return;
    }

    // In Focus layout, the focused window is always the left (main) panel.
    // Relayout so the newly focused window swaps to the left and the
    // previously focused window moves into the right stack.
    // Scroll: camera follows the newly focused column.
    const needsRelayout = previousId !== id && (
      this.layoutMode === LayoutMode.Scroll
      || ((this.layoutMode === LayoutMode.Focus || this.layoutMode === LayoutMode.Depth) && this.windows.size > 1)
    );
    if (needsRelayout) {
      const snapshots = this.snapshotBounds();
      this.relayout();
      this.fitAll();
      this.animateRelayout(snapshots);
    }
  }

  /** Focus window by direction relative to current focused window */
  focusDirection(direction: 'left' | 'down' | 'up' | 'right'): void {
    if (this.layoutMode === LayoutMode.Wheel) {
      void this.wheelStep(direction === 'left' || direction === 'up' ? -1 : 1);
      return;
    }
    if (this.layoutMode === LayoutMode.Stage) {
      if (direction === 'left' || direction === 'up') {
        void this.stagePrevious();
      } else {
        void this.stageNext();
      }
      return;
    }
    if (this.layoutMode === LayoutMode.Scroll) {
      if (direction === 'left' || direction === 'right') {
        this.scrollFocusColumn(direction === 'left' ? -1 : 1);
      } else {
        this.scrollFocusRow(direction === 'up' ? -1 : 1);
      }
      return;
    }
    if (!this.focusedWindowId || this.windows.size <= 1) return;
    const bestId = this.findWindowInDirection(this.focusedWindowId, direction);
    if (bestId) {
      this.focusWindow(bestId);
    }
  }

  /**
   * Focus window by index (1-based), relative to the currently focused window.
   * Index 1 = current window (no-op), 2 = next window, 3 = two ahead, etc.
   * The order wraps around so all windows are always reachable.
   */
  focusByIndex(index: number): void {
    if (this.layoutMode === LayoutMode.Wheel) {
      // Absolute position on the wheel, not relative to the focused window.
      const id = this.windowIds[index - 1];
      if (id) this.focusWindow(id);
      return;
    }
    if (this.layoutMode === LayoutMode.Stage) {
      const id = this.stageState.order[index - 1];
      if (id) this.focusWindow(id);
      return;
    }
    if (this.layoutMode === LayoutMode.Scroll) {
      const order = stripOrder(this.scrollState.columns);
      if (index >= 1 && index <= order.length) this.focusWindow(order[index - 1]);
      return;
    }
    const ids = this.windowIds;
    if (ids.length === 0 || index < 1 || index > ids.length) return;

    // Rotate the list so the focused window is at position 0
    const focusIdx = this.focusedWindowId ? ids.indexOf(this.focusedWindowId) : 0;
    const rotated = [...ids.slice(focusIdx), ...ids.slice(0, focusIdx)];

    this.focusWindow(rotated[index - 1]);
  }

  /**
   * Swap the focused window with the nearest window in the given direction.
   * The two windows exchange their positions in the layout. Focus stays on
   * the originally focused window (now at the target's old position).
   */
  swapInDirection(direction: 'left' | 'down' | 'up' | 'right'): void {
    if (this.layoutMode === LayoutMode.Wheel) {
      this.wheelMove(direction === 'left' || direction === 'up' ? -1 : 1);
      return;
    }
    if (this.layoutMode === LayoutMode.Scroll) {
      this.scrollMove(direction);
      return;
    }
    if (!this.focusedWindowId) return;
    const current = this.windows.get(this.focusedWindowId);
    if (!current) return;
    if (this.windows.size <= 1) return;

    // Find nearest window in the given direction (same algorithm as focusDirection)
    const targetId = this.findWindowInDirection(this.focusedWindowId, direction);
    if (!targetId) return;

    // Snapshot before swap for animation
    const snapshots = this.snapshotBounds();

    // Swap positions in the Map by rebuilding insertion order.
    // This swaps where each window appears in creation-order iteration,
    // which determines their layout slot assignment.
    const entries = Array.from(this.windows.entries());
    const idxA = entries.findIndex(([id]) => id === this.focusedWindowId);
    const idxB = entries.findIndex(([id]) => id === targetId);

    // Swap the entries
    const tmp = entries[idxA];
    entries[idxA] = entries[idxB];
    entries[idxB] = tmp;

    // Rebuild the map in the new order
    this.windows = new Map(entries);

    // Relayout and animate
    this.relayout();
    this.fitAll();
    this.animateRelayout(snapshots);
  }

  /**
   * Find the nearest window in a direction from a given source window.
   * Returns the window ID or null if none found.
   */
  private findWindowInDirection(sourceId: WindowId, direction: 'left' | 'down' | 'up' | 'right'): WindowId | null {
    const source = this.windows.get(sourceId);
    if (!source) return null;

    const ids = this.windowIds;
    let bestId: WindowId | null = null;
    let bestDist = Infinity;
    const curCx = source.bounds.x + source.bounds.width / 2;
    const curCy = source.bounds.y + source.bounds.height / 2;

    for (const [id, win] of this.windows) {
      if (id === sourceId) continue;
      const cx = win.bounds.x + win.bounds.width / 2;
      const cy = win.bounds.y + win.bounds.height / 2;

      let matches = false;
      let dist = 0;

      switch (direction) {
        case 'left':
          matches = cx < curCx;
          dist = (curCx - cx) + Math.abs(curCy - cy) * 0.5;
          break;
        case 'right':
          matches = cx > curCx;
          dist = (cx - curCx) + Math.abs(curCy - cy) * 0.5;
          break;
        case 'up':
          matches = cy < curCy;
          dist = (curCy - cy) + Math.abs(curCx - cx) * 0.5;
          break;
        case 'down':
          matches = cy > curCy;
          dist = (cy - curCy) + Math.abs(curCx - cx) * 0.5;
          break;
      }

      if (matches && dist < bestDist) {
        bestDist = dist;
        bestId = id;
      }
    }

    // Wrap around if nothing found in that direction
    if (!bestId) {
      const currentIdx = ids.indexOf(sourceId);
      switch (direction) {
        case 'right':
        case 'down':
          bestId = ids[(currentIdx + 1) % ids.length];
          break;
        case 'left':
        case 'up':
          bestId = ids[(currentIdx - 1 + ids.length) % ids.length];
          break;
      }
    }

    return bestId;
  }

  /**
   * Cycle focus through windows. direction: 1 = next, -1 = previous.
   *
   * In Focus layout, cycling follows the visual stack order:
   *   index 0 = left (main) column, 1..N = top-to-bottom in the right stack.
   * Pressing "next" (Cmd+Shift+.) goes: left -> top of right stack -> downward -> wrap to left.
   * Pressing "prev" (Cmd+Shift+,) goes the opposite direction.
   *
   * In Grid layout, cycling follows the clockwise visual order.
   */
  focusCycle(direction: 1 | -1): void {
    if (this.windows.size <= 1) return;

    if (this.layoutMode === LayoutMode.Wheel) {
      void this.wheelStep(direction);
      return;
    }

    if (this.layoutMode === LayoutMode.Stage) {
      if (direction > 0) void this.stageNext();
      else void this.stagePrevious();
      return;
    }

    if (this.layoutMode === LayoutMode.Scroll) {
      // Scroll never wraps: stop at either end of the strip (spec 241).
      const next = nextInStripOrder(this.scrollState.columns, this.focusedWindowId, direction);
      if (next) this.focusWindow(next);
      return;
    }

    if (this.layoutMode === LayoutMode.Focus && this.focusVisualOrder.length > 1) {
      // Use the visual order captured during the last relayout. Pinned windows
      // stay in the right stack but remain reachable in the clockwise cycle.
      const order = this.focusVisualOrder;
      const currentIdx = this.focusedWindowId ? order.indexOf(this.focusedWindowId) : 0;
      const startIdx = currentIdx === -1 ? 0 : currentIdx;
      const nextIdx = (startIdx + direction + order.length) % order.length;
      this.focusWindow(order[nextIdx]);
    } else {
      const ids = this.layoutMode === LayoutMode.Grid
        ? clockwiseWindowOrder(Array.from(this.windows.values()))
        : this.windowIds;
      const currentIdx = this.focusedWindowId ? ids.indexOf(this.focusedWindowId) : 0;
      const nextIdx = (currentIdx + direction + ids.length) % ids.length;
      this.focusWindow(ids[nextIdx]);
    }
  }

  /**
   * Toggle pin state of a window. Pinned windows stick to the right column
   * in Focus layout while remaining reachable during focus cycling.
   * If no windowId is provided, toggles the focused window.
   */
  async togglePin(windowId?: WindowId): Promise<void> {
    const id = windowId ?? this.focusedWindowId;
    if (!id) return;
    const win = this.windows.get(id);
    if (!win) return;

    win.pinned = !win.pinned;

    // Update CSS class for visual indicator
    if (win.pinned) {
      win.element.classList.add('krypton-window--pinned');
      this.sound.play('window.pin');
    } else {
      win.element.classList.remove('krypton-window--pinned');
      this.sound.play('window.unpin');
    }

    // If we just pinned the currently focused (main) window in Focus layout,
    // move focus to the next unpinned window so the main column isn't empty.
    if (win.pinned && this.layoutMode === LayoutMode.Focus && this.focusedWindowId === id) {
      const unpinnedId = this.windowIds.find((wid) => {
        const w = this.windows.get(wid);
        return w && !w.pinned && wid !== id;
      });
      if (unpinnedId) {
        this.focusWindowQuiet(unpinnedId);
      }
    }

    // Relayout with animation
    const snapshots = this.snapshotBounds();
    this.relayout();
    await this.nextFrame();
    this.fitAll();
    this.animateRelayout(snapshots);
  }

  /**
   * Get the active (focused) terminal's xterm.js Terminal instance.
   * Returns the Quick Terminal's instance if it's focused, otherwise
   * the focused workspace window's terminal. Used by SelectionController.
   */
  getActiveTerminal(): Terminal | null {
    if (this.qtVisible && this.qtTerminal) {
      return this.qtTerminal.terminal;
    }
    const pane = this.getFocusedPane();
    return pane ? pane.terminal : null;
  }

  /** Get the PTY session ID of the focused pane (or Quick Terminal if visible) */
  getFocusedSessionId(): number | null {
    if (this.qtVisible && this.qtSessionId !== null) {
      return this.qtSessionId;
    }
    const pane = this.getFocusedPane();
    return pane?.sessionId ?? null;
  }

  /** Foreground process of the focused pane's session, from the authoritative
   *  `processBySession` map (populated from `process-changed` in the constructor,
   *  never reset on focus change). The workspace footer reads this directly rather
   *  than relying on the event-driven bus, because `process-changed` fires only
   *  when a process *changes* — a steady-state tab's one-shot event may have fired
   *  before later subscribers existed, so the bus has nothing to replay. */
  getFocusedProcess(): ProcessInfo | null {
    const sessionId = this.getFocusedSessionId();
    if (sessionId === null) return null;
    return this.processBySession.get(sessionId) ?? null;
  }

  /** Resolve the focused terminal/content view working directory. */
  async getFocusedWorkingDirectory(): Promise<string | null> {
    if (this.qtVisible && this.qtSessionId !== null) {
      try {
        return await invoke<string | null>('get_pty_cwd', { sessionId: this.qtSessionId });
      } catch {
        return null;
      }
    }
    return this.getFocusedCwd();
  }

  /** Compact focused-view summary for workspace-level HUD surfaces. */
  getFocusedWorkspaceSummary(): FocusedWorkspaceSummary {
    const total = this.getWorkspaceCounts();
    if (this.qtVisible) {
      return {
        viewId: null,
        role: 'quick_terminal',
        title: 'quick_terminal',
        cwd: null,
        ...total,
      };
    }

    const pane = this.getFocusedPane();
    const win = this.focusedWindowId ? this.windows.get(this.focusedWindowId) : null;
    const tab = win?.tabs[win.activeTabIndex] ?? null;
    return {
      viewId: pane?.viewId ?? null,
      role: pane?.contentView?.type ?? (pane ? 'terminal' : null),
      title: tab?.title ?? win?.id ?? '',
      cwd: pane?.contentView?.getWorkingDirectory?.() ?? null,
      ...total,
    };
  }

  private getWorkspaceCounts(): { windows: number; tabs: number; panes: number } {
    let tabs = 0;
    let panes = 0;
    for (const win of this.windows.values()) {
      tabs += win.tabs.length;
      for (const tab of win.tabs) panes += this.collectPanes(tab.paneTree).length;
    }
    return { windows: this.windows.size, tabs, panes };
  }

  /** Get the currently focused pane (public accessor for input routing) */
  getFocusedPanePublic(): Pane | null {
    return this.getFocusedPane();
  }

  /** Read the current xterm.js selection from the focused terminal pane.
   *  Returns null if the focused pane isn't a terminal or the selection is empty. */
  getFocusedSelection(): string | null {
    const pane = this.getFocusedPane();
    if (!pane || !pane.terminal) return null;
    const text = pane.terminal.getSelection();
    return text.length > 0 ? text : null;
  }

  /** Enumerate every session whose current foreground process matches `name`.
   *  Returns rich per-session info (window, pid, title) for the Smart Prompt Dialog. */
  findSessionsByProcess(name: string): ProcessCandidate[] {
    const results: ProcessCandidate[] = [];
    for (const [sessionId, info] of this.processBySession) {
      if (info.name !== name) continue;
      const loc = this.sessionMap.get(sessionId);
      if (!loc) continue;
      const win = this.windows.get(loc.windowId);
      if (!win) continue;
      const tab = win.tabs.find((t) => t.id === loc.tabId);
      const windowTitle = tab?.title ?? win.id;
      results.push({ sessionId, windowId: win.id, windowTitle, pid: info.pid });
    }
    return results;
  }

  /** spec 372: the window hosting the Harness pane that owns lane `displayName`
   *  (globally unique), so the prompt dialog can flash it after a send. */
  findWindowIdForLane(displayName: string): WindowId | null {
    for (const win of this.windows.values()) {
      for (const tab of win.tabs) {
        for (const pane of this.collectPanes(tab.paneTree)) {
          const marks = pane.contentView?.getLaneMarks?.();
          if (marks?.some((mark) => mark.displayName === displayName)) return win.id;
        }
      }
    }
    return null;
  }

  /** Briefly flash a window's chrome to confirm a prompt was delivered to it. */
  flashWindow(windowId: WindowId): void {
    const win = this.windows.get(windowId);
    if (!win) return;
    const el = win.element;
    el.classList.remove('krypton-window--flash');
    void el.offsetWidth;
    el.classList.add('krypton-window--flash');
    window.setTimeout(() => {
      el.classList.remove('krypton-window--flash');
    }, 400);
  }

  /** Get the workspace element — used by overlays that need to mount globally. */
  get workspaceElement(): HTMLElement {
    return this.workspace;
  }

  /** Refocus the terminal of the currently focused pane */
  refocusTerminal(): void {
    const pane = this.getFocusedPane();
    if (pane) this.focusPaneSurface(pane);
  }

  /** Scroll the focused terminal by the given number of pages (negative = up) */
  scrollPages(pages: number): void {
    // If Quick Terminal is visible, scroll it instead
    if (this.qtVisible && this.qtTerminal) {
      this.qtTerminal.terminal.scrollPages(pages);
      return;
    }
    const pane = this.getFocusedPane();
    if (pane) {
      pane.terminal?.scrollPages(pages);
    }
  }

  /**
   * Write raw bytes to the focused terminal's PTY session.
   * Handles both regular panes and Quick Terminal.
   * Used by InputRouter for modifier key combinations that xterm.js
   * doesn't translate correctly (e.g., Shift+Enter).
   */
  writeToFocusedPty(data: string): void {
    const encoder = new TextEncoder();
    const bytes = Array.from(encoder.encode(data));

    // If Quick Terminal is visible, write to its PTY
    if (this.qtVisible && this.qtSessionId !== null) {
      invoke('write_to_pty', { sessionId: this.qtSessionId, data: bytes })
        .catch((e) => console.error('QT write to PTY failed:', e));
      return;
    }

    // Otherwise write to focused pane's PTY
    const pane = this.getFocusedPane();
    if (pane && pane.sessionId !== null) {
      invoke('write_to_pty', { sessionId: pane.sessionId, data: bytes })
        .catch((e: unknown) => console.error('Write to PTY failed:', e));
    }
  }

  /** Get the current layout mode */
  get currentLayoutMode(): LayoutMode {
    return this.layoutMode;
  }

  /** Cycle layout modes: Grid → Focus → Depth → Scroll → Stage → Wheel → Grid */
  async toggleFocusLayout(): Promise<void> {
    const order: LayoutMode[] = [
      LayoutMode.Grid,
      LayoutMode.Focus,
      LayoutMode.Depth,
      LayoutMode.Scroll,
      LayoutMode.Stage,
      LayoutMode.Wheel,
    ];
    const idx = order.indexOf(this.layoutMode);
    const next = order[(idx + 1) % order.length];
    await this.applyLayoutMode(next);
  }

  /** Jump to a layout mode, converting strip/grid state as needed. */
  async applyLayoutMode(mode: LayoutMode): Promise<void> {
    if (this.layoutMode === mode) return;
    this.sound.play('layout.toggle');
    const snapshots = this.snapshotBounds();
    const prev = this.layoutMode;
    const stageSnapshots = prev === LayoutMode.Stage || mode === LayoutMode.Stage
      ? this.snapshotStageVisuals()
      : null;

    if (prev === LayoutMode.Depth) this.clearDepthStyles();
    if (prev === LayoutMode.Scroll) this.leaveScrollLayout();
    if (prev === LayoutMode.Stage) this.leaveStageLayout();
    if (prev === LayoutMode.Wheel) this.leaveWheelLayout();

    this.layoutMode = mode;
    if (mode === LayoutMode.Scroll) this.enterScrollLayout();
    if (mode === LayoutMode.Stage) this.enterStageLayout();

    this.maximizedWindowId = null;
    this.showAllWindows();
    this.relayout();
    await this.nextFrame();
    this.fitAll();
    if (stageSnapshots) {
      await this.animateStageTransition(stageSnapshots);
    } else if (mode === LayoutMode.Wheel) {
      // Previews carry rail-owned transforms that a relayout morph would override.
      this.animateRelayout(snapshots.filter((s) => s.id === this.focusedWindowId));
    } else {
      this.animateRelayout(snapshots);
    }
  }

  /** Whether a window is currently maximized */
  get isMaximized(): boolean {
    return this.maximizedWindowId !== null;
  }

  /**
   * Toggle maximize on the focused window.
   * When maximized, the window fills the workspace area and all other windows are hidden.
   * Pressing again restores the normal layout.
   */
  async toggleMaximize(): Promise<void> {
    if (!this.focusedWindowId) return;

    const snapshots = this.snapshotBounds();

    if (this.maximizedWindowId === this.focusedWindowId) {
      // Sound: window restore
      this.sound.play('window.restore');
      // Restore: un-maximize, show all windows, relayout
      this.maximizedWindowId = null;
      this.showAllWindows();
      this.relayout();
      await this.nextFrame();
      this.fitAll();
      this.animateRelayout(snapshots);
    } else {
      // Sound: window maximize
      this.sound.play('window.maximize');
      // Maximize: hide other windows, expand focused to fill workspace area
      this.maximizedWindowId = this.focusedWindowId;
      const win = this.windows.get(this.focusedWindowId);
      if (!win) return;

      // Hide all other windows
      for (const [id, w] of this.windows) {
        if (id !== this.focusedWindowId) {
          w.element.style.display = 'none';
        }
      }
      // Wheel: the rail hides with them; restore's relayout brings it back.
      this.wheelRail?.setBounds(null);

      // Expand to fill the workspace area: full width, but full height MINUS the
      // fixed bottom footer rail while it is shown — otherwise the maximized
      // window overlaps the workspace status bar. Mirrors the reservation grid
      // layouts make (see relayoutGrid's `vh - footerReserve`).
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      win.bounds = { x: 0, y: 0, width: vw, height: vh - this.footerReserve };
      this.applyBounds(win);
      await this.nextFrame();
      this.fitWindow(this.focusedWindowId);

      // Animate the focused window morphing to full size
      const focusSnap = snapshots.find((s) => s.id === this.focusedWindowId);
      if (focusSnap) {
        this.animateRelayout([focusSnap]);
      }
    }
  }

  /** Show all windows (restore display after maximize) */
  private showAllWindows(): void {
    for (const [, win] of this.windows) {
      win.element.style.display = '';
    }
  }

  // ─── Tab / Pane Public API ─────────────────────────────────────

  /** Create a new tab in the focused window */
  async createTab(options?: { title?: string; shell?: string; shellArgs?: string[]; cwd?: string | null }): Promise<number | null> {
    if (!this.focusedWindowId) return null;
    const win = this.windows.get(this.focusedWindowId);
    if (!win) return null;

    const cwd = options?.cwd === undefined ? await this.getFocusedCwd() : options.cwd;
    const tabId = nextTabId();

    // Create a new wrapper for this tab's pane tree
    const wrapper = this.createTabWrapper(win.contentElement);
    const pane = this.createPane(wrapper);

    const tabNum = win.tabs.length + 1;
    const title = options?.title ?? `Shell ${tabNum}`;
    const tabEl = this.buildTabElement(tabId, tabNum - 1, title);

    const tab: Tab = {
      id: tabId,
      title,
      paneTree: { type: 'leaf', pane },
      focusedPaneId: pane.id,
      element: tabEl,
      contentWrapperEl: wrapper,
      sidePaneIds: [],
    };

    win.tabs.push(tab);
    win.activeTabIndex = win.tabs.length - 1;
    this.rebuildTabBar(win);
    this.showActiveTab(win);

    await this.nextFrame();
    this.fitWindow(win.id);

    // Wire input BEFORE spawn so xterm.js replies during startup are buffered.
    this.wirePaneInput(pane);
    await this.spawnPaneSession(pane, win.id, tabId, cwd, options?.shell, options?.shellArgs);

    // Title change listener
    if (pane.terminal) {
      this.wireTitleSync(pane.terminal, (styled) => {
        tab.title = styled;
        const titleEl = tab.element.querySelector('.krypton-tab__title');
        if (titleEl) titleEl.textContent = styled;
      });
    }

    pane.terminal?.focus();
    this.sound.play('tab.create');
    return pane.sessionId ?? null;
  }

  /** Rename the currently active tab in the focused window. */
  retitleFocusedTab(title: string): void {
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    if (!win) return;
    const tab = win.tabs[win.activeTabIndex];
    if (!tab) return;
    tab.title = title;
    const titleEl = tab.element.querySelector('.krypton-tab__title');
    if (titleEl) titleEl.textContent = title;
  }

  /** Create a new tab with a content view in the focused window */
  async createContentTab(title: string, contentView: ContentView): Promise<void> {
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    if (!win) return;

    const tabId = nextTabId();

    // Create wrapper and pane with content view (no terminal/PTY)
    const ctWrapper = this.createTabWrapper(win.contentElement);
    const pane = this.mountContentPane(ctWrapper, contentView, win.id);

    const tabNum = win.tabs.length + 1;
    const tabEl = this.buildTabElement(tabId, tabNum - 1, title);

    const tab: Tab = {
      id: tabId,
      title,
      paneTree: { type: 'leaf', pane },
      focusedPaneId: pane.id,
      element: tabEl,
      contentWrapperEl: ctWrapper,
      sidePaneIds: [],
    };

    win.tabs.push(tab);
    win.activeTabIndex = win.tabs.length - 1;
    this.rebuildTabBar(win);
    this.showActiveTab(win);

    await this.nextFrame();
    this.fitWindow(win.id);

    this.focusContentView(contentView);
    this.sound.play('tab.create');
  }

  /** Build a leaf pane hosting `contentView` inside `container` (no terminal/PTY). */
  private mountContentPane(container: HTMLElement, contentView: ContentView, winId: WindowId): Pane {
    const paneId = nextPaneId();
    const paneEl = document.createElement('div');
    paneEl.className = 'krypton-pane';
    paneEl.dataset.paneId = paneId;
    container.appendChild(paneEl);

    paneEl.appendChild(contentView.element);

    // Edge glow overlays — match terminal pane glow
    const glowTop = document.createElement('div');
    glowTop.className = 'krypton-glow-overlay';
    paneEl.appendChild(glowTop);

    const glowBottom = document.createElement('div');
    glowBottom.className = 'krypton-glow-overlay krypton-glow-overlay--bottom';
    paneEl.appendChild(glowBottom);

    // This view's streamed output feeds the host window's Wheel rail
    // activity dot (spec 272), the same as the launching terminal's PTY output.
    contentView.onOutputPump = (chars: number): void => this.pumpWindowActivity(winId, chars);

    const pane: Pane = {
      id: paneId,
      viewId: crypto.randomUUID(),
      sessionId: null,
      terminal: null,
      fitAddon: null,
      element: paneEl,
      shaderInstance: null,
      contentView,
      pendingInput: [],
    };
    this.backgroundPermissions.register(contentView);
    // Spec 365: repaint whichever window holds this pane now, so the fire
    // follows the view across tab moves (a captured winId would go stale).
    contentView.onFireTriggerChange = (): void => {
      const info = this.findPaneInfoByViewId(pane.viewId);
      if (info) this.paintProgramStatus(info.win);
    };
    return pane;
  }

  /** Open a URL in an in-app webview pane (feature 102). */
  async openWebview(url: string): Promise<void> {
    if (!this.focusedWindowId) {
      console.warn('openWebview: no focused window');
      return;
    }
    const title = webviewTitleForUrl(url);
    const view = new WebviewContentView(url);
    view.onOpenInNewPane = (newUrl: string) => {
      void this.openWebview(newUrl);
    };
    await this.createContentTab(title, view);
  }

  /** Hide all in-app webviews; used before opening overlays that native
   *  child webviews would otherwise occlude (palette, dashboard, hints). */
  suspendAllWebviews(): void {
    this.webviewsSuspended = true;
    this.forEachWebviewView((v) => v.suspend());
  }

  /** Restore previously-suspended webviews. Bounds are re-synced. Webviews in
   *  windows the Wheel layout keeps hidden stay suspended: a native webview
   *  ignores `visibility: hidden` and would cover the active window. */
  resumeAllWebviews(): void {
    this.webviewsSuspended = false;
    for (const win of this.windows.values()) {
      if (win.element.dataset.wheelRole === 'hidden') continue;
      this.setWindowWebviewsSuspended(win, false);
    }
  }

  private setWindowWebviewsSuspended(win: KryptonWindow, suspended: boolean): void {
    for (const tab of win.tabs) {
      this.walkPaneTreeForWebviews(tab.paneTree, (v) => (suspended ? v.suspend() : v.resume()));
    }
  }

  private forEachWebviewView(fn: (view: WebviewContentView) => void): void {
    for (const win of this.windows.values()) {
      for (const tab of win.tabs) {
        this.walkPaneTreeForWebviews(tab.paneTree, fn);
      }
    }
  }

  private walkPaneTreeForWebviews(node: PaneNode, fn: (view: WebviewContentView) => void): void {
    if (node.type === 'leaf') {
      const v = node.pane.contentView;
      if (v instanceof WebviewContentView) fn(v);
    } else {
      this.walkPaneTreeForWebviews(node.first, fn);
      this.walkPaneTreeForWebviews(node.second, fn);
    }
  }

  /** Close the active tab in the focused window */
  async closeTab(): Promise<void> {
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    if (!win || win.tabs.length === 0) return;

    if (win.tabs.length === 1) {
      // Last tab — close the window
      if (this.tabsConfig.close_window_on_last_tab) {
        await this.closeWindow(win.id);
      }
      return;
    }

    this.closeTabByIndex(win, win.activeTabIndex);
    this.sound.play('tab.close');
  }

  /** Internal: close a specific tab by index */
  private closeTabByIndex(win: KryptonWindow, tabIndex: number): void {
    const tab = win.tabs[tabIndex];
    this.disposePaneTree(tab.paneTree);
    // Remove the tab's persistent wrapper from DOM
    tab.contentWrapperEl?.remove();
    win.tabs.splice(tabIndex, 1);

    // Adjust active tab index
    if (win.activeTabIndex >= win.tabs.length) {
      win.activeTabIndex = win.tabs.length - 1;
    }

    this.rebuildTabBar(win);
    this.showActiveTab(win);
    this.fitWindow(win.id);

    // Focus the new active tab's pane
    if (win.tabs.length > 0) {
      const newTab = win.tabs[win.activeTabIndex];
      const pane = this.findPaneInTree(newTab.paneTree, newTab.focusedPaneId);
      if (pane) this.focusPaneSurface(pane);
    }
  }

  /** Switch to the previous or next tab in the focused window */
  switchTab(direction: -1 | 1): void {
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    if (!win || win.tabs.length <= 1) return;

    win.activeTabIndex = (win.activeTabIndex + direction + win.tabs.length) % win.tabs.length;
    this.updateTabBar(win);
    this.showActiveTab(win);

    const tab = win.tabs[win.activeTabIndex];
    const pane = this.findPaneInTree(tab.paneTree, tab.focusedPaneId);
    if (pane) this.focusPaneSurface(pane);

    // Tab wrappers stay mounted (CSS visibility toggle, no DOM detach/reattach),
    // so fit can run immediately without waiting for reflow.
    this.fitWindow(win.id);

    // The focused pane changed even though the window didn't — notify so
    // focus-change listeners (e.g. the workspace footer) re-read the active
    // tab's cwd/title/role instead of showing the previous tab's values.
    this.notifyFocusChange();

    this.sound.play('tab.switch');
  }

  /** Move the active tab from the focused window to another window by index */
  moveTabToWindow(targetIndex: number): void {
    if (!this.focusedWindowId) return;
    const srcWin = this.windows.get(this.focusedWindowId);
    if (!srcWin || srcWin.tabs.length === 0) return;

    // Get target window by index (1-based, relative to window order)
    const ids = this.windowIds;
    if (targetIndex < 1 || targetIndex > ids.length) return;
    const focusIdx = ids.indexOf(this.focusedWindowId);
    const rotated = [...ids.slice(focusIdx), ...ids.slice(0, focusIdx)];
    const targetId = rotated[targetIndex - 1];
    if (targetId === this.focusedWindowId) return; // No-op: same window

    const targetWin = this.windows.get(targetId);
    if (!targetWin) return;

    // Detach the tab from source
    const tab = srcWin.tabs[srcWin.activeTabIndex];

    // Detach the tab's wrapper from source window (don't destroy it)
    tab.contentWrapperEl?.remove();

    srcWin.tabs.splice(srcWin.activeTabIndex, 1);

    // Update session map for all panes in the moved tab
    for (const pane of this.collectPanes(tab.paneTree)) {
      if (pane.sessionId !== null) {
        this.sessionMap.set(pane.sessionId, {
          windowId: targetId,
          tabId: tab.id,
          paneId: pane.id,
        });
      }
    }

    // Attach to target window — re-parent the wrapper into the target's content
    if (tab.contentWrapperEl) {
      targetWin.contentElement.appendChild(tab.contentWrapperEl);
    }
    targetWin.tabs.push(tab);
    targetWin.activeTabIndex = targetWin.tabs.length - 1;

    // Update source window
    if (srcWin.tabs.length === 0) {
      this.closeWindow(srcWin.id);
    } else {
      if (srcWin.activeTabIndex >= srcWin.tabs.length) {
        srcWin.activeTabIndex = srcWin.tabs.length - 1;
      }
      this.rebuildTabBar(srcWin);
      this.showActiveTab(srcWin);
      this.fitWindow(srcWin.id);
    }

    // Update target window
    this.rebuildTabBar(targetWin);
    this.showActiveTab(targetWin);
    this.fitWindow(targetWin.id);

    this.sound.play('tab.move');
  }

  /** Split the focused pane */
  async splitPane(direction?: SplitDirection): Promise<void> {
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    if (!win || win.tabs.length === 0) return;

    const tab = win.tabs[win.activeTabIndex];
    const splitDir = direction ?? (this.tabsConfig.default_split as SplitDirection);
    const cwd = await this.getFocusedCwd();

    const newPane = this.insertBesidePane(tab, win, tab.focusedPaneId, splitDir, (container) => this.createPane(container));
    if (!newPane) return;

    // Wire input BEFORE spawn so xterm.js replies during startup are buffered.
    this.wirePaneInput(newPane);
    await this.spawnPaneSession(newPane, win.id, tab.id, cwd);

    // Title change listener for new pane
    if (newPane.terminal) {
      this.wireTitleSync(
        newPane.terminal,
        (styled) => {
          tab.title = styled;
        },
        { shouldApply: () => tab.focusedPaneId === newPane.id },
      );
    }

    tab.focusedPaneId = newPane.id;

    await this.nextFrame();
    this.fitPaneTree(tab.paneTree);
    newPane.terminal?.focus();
    this.updatePaneFocusIndicator(tab);
    this.sound.play('pane.split');
  }

  /** Replace `anchorId`'s leaf with a split holding the anchor first and a leaf
   *  built by `makeLeaf` second, at an even ratio, then rebuild the tab's split
   *  DOM. Returns the new pane; null when the anchor is not in the tree. */
  private insertBesidePane(
    tab: Tab,
    win: KryptonWindow,
    anchorId: PaneId,
    direction: SplitDirection,
    makeLeaf: (container: HTMLElement) => Pane,
  ): Pane | null {
    // `as` keeps TS from narrowing to `null`: the closure below assigns it.
    let created = null as Pane | null;
    const replaceInTree = (node: PaneNode): PaneNode => {
      if (node.type === 'leaf' && node.pane.id === anchorId) {
        const splitEl = document.createElement('div');
        splitEl.className = `krypton-split krypton-split--${direction}`;

        const divider = document.createElement('div');
        divider.className = 'krypton-split__divider';

        // Reparent the anchor pane into the split
        node.pane.element.remove();
        splitEl.appendChild(node.pane.element);
        splitEl.appendChild(divider);

        created = makeLeaf(splitEl);

        return {
          type: 'split',
          direction,
          ratio: 0.5,
          first: node,
          second: { type: 'leaf', pane: created },
          element: splitEl,
        };
      }
      if (node.type === 'split') {
        return {
          ...node,
          first: replaceInTree(node.first),
          second: replaceInTree(node.second),
        };
      }
      return node;
    };

    tab.paneTree = replaceInTree(tab.paneTree);
    if (!created) return null;
    this.remountPaneTree(tab, win);
    return created;
  }

  /** Rebuild a tab's split DOM from its pane tree after the tree changed. */
  private remountPaneTree(tab: Tab, win: KryptonWindow): void {
    const container = tab.contentWrapperEl ?? win.contentElement;
    this.clearPaneTree(container);
    mountPaneTree(tab.paneTree, container);
  }

  /**
   * spec 296: open `target` in a split beside the focused pane, in the same tab.
   * Panes created here form the tab's side column: a markdown side pane is
   * reused for the next markdown file, other targets stack inside the column,
   * so the origin pane shrinks only once. Helix side panes are never replaced:
   * no command kills a PTY, so replacing one would orphan the editor.
   */
  async openToSide(
    target: { kind: 'file'; path: string; line?: number | null; col?: number | null } | { kind: 'markdown' },
  ): Promise<boolean> {
    const isMarkdown = target.kind === 'markdown' || target.path.toLowerCase().endsWith('.md');
    if (isMarkdown && this.blockLocalViewForRemote('Markdown viewer')) return false;
    if (!this.focusedWindowId) return false;
    const win = this.windows.get(this.focusedWindowId);
    const tab = win?.tabs[win.activeTabIndex];
    if (!win || !tab) return false;

    const sideId = tab.sidePaneIds[tab.sidePaneIds.length - 1];
    const side = sideId ? this.findPaneInTree(tab.paneTree, sideId) : null;
    const sideView = side?.contentView;
    if (isMarkdown && side && sideView?.type === 'markdown') {
      if (target.kind === 'file') await (sideView as MarkdownContentView).showFile(target.path);
      tab.focusedPaneId = side.id;
      this.focusPaneSurface(side);
      this.updatePaneFocusIndicator(tab);
      return true;
    }

    // An existing side column takes the new pane below its last entry; without
    // one, the new pane opens a column to the right of the focused pane.
    const anchorId = side?.id ?? tab.focusedPaneId;
    const direction: SplitDirection = side ? 'horizontal' : 'vertical';
    // The tab or anchor can go away while the awaits below run.
    const anchorAlive = (): boolean =>
      win.tabs.includes(tab) && this.findPaneInTree(tab.paneTree, anchorId) !== null;

    let leaf: Pane | null;
    if (isMarkdown) {
      const built = await this.buildMarkdownView(target.kind === 'file' ? target.path : undefined);
      if (!built) return false;
      if (!anchorAlive()) {
        built.view.dispose();
        return false;
      }
      leaf = this.insertBesidePane(tab, win, anchorId, direction, (container) =>
        this.mountContentPane(container, built.view, win.id));
      if (!leaf) return false;
      built.view.onClose(() => this.closeContentViewHost(built.view));
    } else {
      const cwd = await this.getFocusedCwd();
      if (!anchorAlive()) return false;
      leaf = this.insertBesidePane(tab, win, anchorId, direction, (container) => this.createPane(container));
      if (!leaf) return false;
      // Size the terminal before Helix starts so it draws at the split's size.
      await this.nextFrame();
      this.fitPaneTree(tab.paneTree);
      const fileArg = helixFileArg(target.path, target.line, target.col);
      if (!await this.spawnEditorSession(leaf, win.id, tab.id, cwd, 'hx', [fileArg])) {
        this.closePaneInTab(tab, leaf.id, win);
        return false;
      }
    }

    tab.sidePaneIds.push(leaf.id);
    tab.focusedPaneId = leaf.id;
    await this.nextFrame();
    this.fitPaneTree(tab.paneTree);
    this.focusPaneSurface(leaf);
    this.updatePaneFocusIndicator(tab);
    this.sound.play('pane.split');
    return true;
  }

  /** Close the pane hosting `view`: only that pane when its tab has others,
   *  otherwise its tab, or its window when that is the last tab and
   *  `close_window_on_last_tab` is set. Content views call this from `onClose`,
   *  so a view inside a split never closes the panes beside it. */
  private closeContentViewHost(view: ContentView): void {
    for (const win of this.windows.values()) {
      for (let i = 0; i < win.tabs.length; i++) {
        const tab = win.tabs[i];
        const panes = this.collectPanes(tab.paneTree);
        const pane = panes.find((candidate) => candidate.contentView === view);
        if (!pane) continue;
        if (panes.length > 1) {
          this.closePaneInTab(tab, pane.id, win);
          this.sound.play('pane.close');
        } else if (win.tabs.length > 1) {
          this.closeTabByIndex(win, i);
          this.sound.play('tab.close');
        } else if (this.tabsConfig.close_window_on_last_tab) {
          void this.closeWindow(win.id);
        }
        return;
      }
    }
  }

  /** spec 296: move the focused pane's nearest divider on the pressed axis by
   *  one `resize_step`. The divider moves in the pressed direction whichever
   *  side of it the focused pane is on. */
  resizeFocusedSplit(direction: 'left' | 'right' | 'up' | 'down'): void {
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    const tab = win?.tabs[win.activeTabIndex];
    if (!tab) return;
    const sideways = direction === 'left' || direction === 'right';
    const split = findResizableSplit(tab.paneTree, tab.focusedPaneId, sideways ? 'vertical' : 'horizontal');
    if (!split) return;
    const extent = sideways ? split.element.clientWidth : split.element.clientHeight;
    if (extent <= 0) return;
    const sign = direction === 'left' || direction === 'up' ? -1 : 1;
    this.setSplitRatio(split, split.ratio + sign * this.stepSize / extent);
  }

  /** spec 296: reset the focused pane's nearest split to 50/50. */
  equalizeFocusedSplit(): void {
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    const tab = win?.tabs[win.activeTabIndex];
    if (!tab) return;
    const split = nearestSplit(tab.paneTree, tab.focusedPaneId);
    if (split) this.setSplitRatio(split, 0.5);
  }

  private setSplitRatio(split: Extract<PaneNode, { type: 'split' }>, ratio: number): void {
    split.ratio = clampSplitRatio(ratio);
    applySplitFlex(split);
    this.fitPaneTree(split);
    this.scheduleWorkspaceStateSave();
  }

  /** spec 296: pane click-to-focus and divider drag on a window's content area.
   *  The click listener runs beside the window's own `focusWindow` listener
   *  and does not `preventDefault`, so clicks inside views behave as before. */
  private wirePaneMouse(win: KryptonWindow): void {
    const content = win.contentElement;
    content.addEventListener('mousedown', (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const paneId = target?.closest<HTMLElement>('.krypton-pane')?.dataset.paneId;
      const tab = win.tabs[win.activeTabIndex];
      if (!tab || !paneId || paneId === tab.focusedPaneId) return;
      const pane = this.findPaneInTree(tab.paneTree, paneId);
      if (!pane) return;
      tab.focusedPaneId = pane.id;
      this.updatePaneFocusIndicator(tab);
      this.focusPaneSurface(pane);
    });

    content.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target instanceof Element ? e.target : null;
      const divider = target?.closest<HTMLElement>('.krypton-split__divider');
      const splitEl = divider?.parentElement;
      const tab = win.tabs[win.activeTabIndex];
      const split = splitEl && tab ? findSplitByElement(tab.paneTree, splitEl) : null;
      if (!divider || !splitEl || !split) return;
      e.preventDefault();
      divider.setPointerCapture(e.pointerId);
      splitEl.classList.add('krypton-split--dragging');

      // One flex write per frame; terminals refit once on release so a drag
      // never sends resize_pty per frame.
      let frame = 0;
      let x = e.clientX;
      let y = e.clientY;
      const apply = (): void => {
        frame = 0;
        split.ratio = clampSplitRatio(ratioFromPointer(splitEl.getBoundingClientRect(), split.direction, x, y));
        applySplitFlex(split);
      };
      const move = (ev: PointerEvent): void => {
        x = ev.clientX;
        y = ev.clientY;
        if (!frame) frame = requestAnimationFrame(apply);
      };
      const end = (): void => {
        if (frame) {
          cancelAnimationFrame(frame);
          apply();
        }
        divider.removeEventListener('pointermove', move);
        divider.removeEventListener('pointerup', end);
        divider.removeEventListener('pointercancel', end);
        if (divider.hasPointerCapture(e.pointerId)) divider.releasePointerCapture(e.pointerId);
        splitEl.classList.remove('krypton-split--dragging');
        this.fitPaneTree(split);
        this.scheduleWorkspaceStateSave();
      };
      divider.addEventListener('pointermove', move);
      divider.addEventListener('pointerup', end);
      divider.addEventListener('pointercancel', end);
    });
  }

  /** Close the focused pane */
  async closePane(): Promise<void> {
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    if (!win || win.tabs.length === 0) return;

    const tab = win.tabs[win.activeTabIndex];
    const panes = this.collectPanes(tab.paneTree);

    if (panes.length <= 1) {
      // Only one pane — close the tab instead
      await this.closeTab();
      return;
    }

    this.closePaneInTab(tab, tab.focusedPaneId, win);
    this.sound.play('pane.close');
  }

  /** Internal: close a pane within a tab, promote its sibling */
  private closePaneInTab(tab: Tab, paneId: PaneId, win: KryptonWindow): void {
    // Find and dispose the pane
    const pane = this.findPaneInTree(tab.paneTree, paneId);
    if (pane) {
      this.programStatus.dispose(pane.viewId);
      this.endInlineFollowUp(pane.viewId);
      if (pane.contentView) {
        this.backgroundPermissions.unregister(pane.contentView);
        pane.contentView.dispose();
      }
      pane.terminal?.dispose();
      if (pane.sessionId !== null) {
        this.sessionMap.delete(pane.sessionId);
        this.osc7BySession.delete(pane.sessionId);
      }
      pane.element.remove();
    }

    // Remove the pane from the tree, promoting the sibling
    const removeFromTree = (node: PaneNode): PaneNode | null => {
      if (node.type === 'leaf') {
        return node.pane.id === paneId ? null : node;
      }
      const firstResult = removeFromTree(node.first);
      const secondResult = removeFromTree(node.second);

      if (!firstResult) {
        // Remove the split container element
        node.element.remove();
        return secondResult;
      }
      if (!secondResult) {
        node.element.remove();
        return firstResult;
      }
      return { ...node, first: firstResult, second: secondResult };
    };

    const newTree = removeFromTree(tab.paneTree);
    if (newTree) {
      tab.paneTree = newTree;
    }

    this.remountPaneTree(tab, win);

    // A side pane leaves the column; once nothing but side panes remain, the
    // column is no longer beside anything.
    const remainingPanes = this.collectPanes(tab.paneTree);
    tab.sidePaneIds = tab.sidePaneIds.filter((id) => id !== paneId);
    if (remainingPanes.every((p) => tab.sidePaneIds.includes(p.id))) {
      tab.sidePaneIds = [];
    }

    // Focus the first remaining pane
    if (remainingPanes.length > 0) {
      tab.focusedPaneId = remainingPanes[0].id;
      this.focusPaneSurface(remainingPanes[0]);
      this.updatePaneFocusIndicator(tab);
    }

    this.fitPaneTree(tab.paneTree);
  }

  /** Move focus to the nearest pane in `direction` within the focused window's
   *  active tab. Returns false when no pane lies that way (or the tab has one). */
  focusPaneDirection(direction: 'left' | 'down' | 'up' | 'right'): boolean {
    if (!this.focusedWindowId) return false;
    const win = this.windows.get(this.focusedWindowId);
    if (!win || win.tabs.length === 0) return false;

    const tab = win.tabs[win.activeTabIndex];
    const panes = this.collectPanes(tab.paneTree);
    if (panes.length <= 1) return false;

    const currentPane = this.findPaneInTree(tab.paneTree, tab.focusedPaneId);
    if (!currentPane) return false;

    const curRect = currentPane.element.getBoundingClientRect();
    const curCx = curRect.left + curRect.width / 2;
    const curCy = curRect.top + curRect.height / 2;

    let bestPane: Pane | null = null;
    let bestDist = Infinity;

    for (const p of panes) {
      if (p.id === tab.focusedPaneId) continue;
      const rect = p.element.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;

      let matches = false;
      let dist = 0;

      switch (direction) {
        case 'left':  matches = cx < curCx; dist = (curCx - cx) + Math.abs(curCy - cy) * 0.5; break;
        case 'right': matches = cx > curCx; dist = (cx - curCx) + Math.abs(curCy - cy) * 0.5; break;
        case 'up':    matches = cy < curCy; dist = (curCy - cy) + Math.abs(curCx - cx) * 0.5; break;
        case 'down':  matches = cy > curCy; dist = (cy - curCy) + Math.abs(curCx - cx) * 0.5; break;
      }

      if (matches && dist < bestDist) {
        bestDist = dist;
        bestPane = p;
      }
    }

    if (!bestPane) return false;
    tab.focusedPaneId = bestPane.id;
    this.focusPaneSurface(bestPane);
    this.updatePaneFocusIndicator(tab);
    this.sound.play('pane.focus');
    return true;
  }

  /** Cycle pane focus forward (+1) or backward (-1) within the active tab */
  cyclePaneFocus(direction: -1 | 1): void {
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    if (!win || win.tabs.length === 0) return;

    const tab = win.tabs[win.activeTabIndex];
    const panes = this.collectPanes(tab.paneTree);
    if (panes.length <= 1) return;

    const currentIndex = panes.findIndex(p => p.id === tab.focusedPaneId);
    if (currentIndex === -1) return;

    const nextIndex = (currentIndex + direction + panes.length) % panes.length;
    const nextPane = panes[nextIndex];

    tab.focusedPaneId = nextPane.id;
    this.focusPaneSurface(nextPane);
    this.updatePaneFocusIndicator(tab);
    this.sound.play('pane.focus');
  }

  /** Update the visual pane focus indicator within a tab */
  private updatePaneFocusIndicator(tab: Tab): void {
    const panes = this.collectPanes(tab.paneTree);
    for (const p of panes) {
      p.element.classList.toggle('krypton-pane--focused', p.id === tab.focusedPaneId);
    }
    const win = [...this.windows.values()].find((candidate) => candidate.tabs[candidate.activeTabIndex] === tab);
    if (win) this.syncWindowChrome(win);
    this.scheduleWorkspaceStateSave();
  }

  // ─── Quick Terminal ───────────────────────────────────────────────

  /** Whether the Quick Terminal is currently visible */
  get isQuickTerminalVisible(): boolean {
    return this.qtVisible;
  }

  /** Whether the Quick Terminal is currently focused */
  get isQuickTerminalFocused(): boolean {
    return this.qtVisible;
  }

  /** Toggle the Quick Terminal overlay */
  async toggleQuickTerminal(): Promise<void> {
    if (this.qtVisible) {
      await this.hideQuickTerminal();
    } else {
      await this.showQuickTerminal();
    }
  }

  /** Show the Quick Terminal (lazy-creates PTY on first call) */
  private async showQuickTerminal(): Promise<void> {
    if (this.qtVisible) return;
    this.sound.play('tab.create');

    // Save currently focused workspace window for restoration
    this.qtSavedFocusId = this.focusedWindowId;

    // Lazy-initialize the Quick Terminal on first show
    if (!this.qtInitialized) {
      await this.initQuickTerminal();
    }

    if (!this.qtElement || !this.qtTerminal) return;

    // Position centered on screen
    this.positionQuickTerminal();

    // Show the element
    this.qtElement.classList.add('krypton-quick-terminal--visible');
    this.qtVisible = true;
    this.scheduleWorkspaceStateSave();

    // Unfocus workspace window visually and blur any focused content view
    if (this.focusedWindowId) {
      const prev = this.windows.get(this.focusedWindowId);
      if (prev) {
        prev.element.classList.remove('krypton-window--focused');
        // Blur the active pane's content view (e.g. agent) so it releases keyboard focus
        if (prev.tabs.length > 0) {
          const tab = prev.tabs[prev.activeTabIndex];
          const pane = this.findPaneInTree(tab.paneTree, tab.focusedPaneId);
          if (pane?.contentView) {
            pane.contentView.element.blur();
          }
        }
      }
    }

    // Focus the Quick Terminal (add focused styling)
    this.qtElement.classList.add('krypton-window--focused');

    // Fit terminal BEFORE animation so reflow doesn't cause a visible jump
    await this.nextFrame();
    this.qtTerminal.fitAddon.fit();
    if (this.qtSessionId !== null) {
      invoke('resize_pty', {
        sessionId: this.qtSessionId,
        cols: this.qtTerminal.terminal.cols,
        rows: this.qtTerminal.terminal.rows,
      }).catch((e) => console.error('QT resize PTY failed:', e));
    }

    // Animate show based on configured style
    const duration = this.qtConfig.animationDuration;
    const anim = this.animateQtShow(this.qtElement, duration);

    // Focus xterm.js
    this.qtTerminal.terminal.focus();

    if (anim) {
      try {
        await anim.finished;
      } catch {
        // Animation cancelled
      }
    }
  }

  /** Hide the Quick Terminal and restore previous focus */
  private async hideQuickTerminal(): Promise<void> {
    if (!this.qtVisible || !this.qtElement) return;
    this.sound.play('tab.close');

    // Animate hide based on configured style
    const duration = this.qtConfig.animationDuration;
    const anim = this.animateQtHide(this.qtElement, duration);

    if (anim) {
      try {
        await anim.finished;
      } catch {
        // Animation cancelled
      }
    }

    // Hide element
    this.qtElement.classList.remove('krypton-quick-terminal--visible');
    this.qtElement.classList.remove('krypton-window--focused');
    // Cancel fill-forwards so next show starts clean
    if (anim) anim.cancel();
    this.qtVisible = false;
    this.scheduleWorkspaceStateSave();

    // Blur the Quick Terminal's xterm.js so browser focus is released
    if (this.qtTerminal) {
      this.qtTerminal.terminal.blur();
    }

    // Restore focus to the previously focused workspace window.
    // We need to re-add the focused CSS class (removed during show)
    // and re-focus the xterm.js terminal so it receives keyboard input.
    const restoreId = this.qtSavedFocusId ?? (this.windows.size > 0 ? this.windowIds[this.windowIds.length - 1] : null);
    if (restoreId && this.windows.has(restoreId)) {
      const win = this.windows.get(restoreId)!;
      win.element.classList.add('krypton-window--focused');
      this.focusedWindowId = restoreId;

      // Refocus the restored window's active pane (terminal or content view)
      if (win.tabs.length > 0) {
        const tab = win.tabs[win.activeTabIndex];
        const pane = this.findPaneInTree(tab.paneTree, tab.focusedPaneId);
        if (pane) {
          this.focusPaneSurface(pane);
        }
      }
      this.notifyFocusChange();
    }
    this.qtSavedFocusId = null;
  }

  /**
   * Fully destroy the Quick Terminal (DOM + terminal + state).
   * Called when the QT shell exits (Ctrl+D). Hides first if visible,
   * then tears down everything so the next toggle recreates from scratch.
   */
  private async destroyQuickTerminal(): Promise<void> {
    // Hide with animation + restore workspace focus if currently visible
    if (this.qtVisible) {
      await this.hideQuickTerminal();
    }

    // Dispose xterm.js terminal
    if (this.qtTerminal) {
      this.qtTerminal.terminal.dispose();
      this.qtTerminal = null;
    }

    // Remove DOM element
    if (this.qtElement) {
      this.qtElement.remove();
      this.qtElement = null;
    }

    // Reset state so next toggle lazy-creates everything fresh
    this.qtSessionId = null;
    this.restoredQuickTerminalSessionId = null;
    this.qtInitialized = false;
    this.scheduleWorkspaceStateSave();
  }

  /** Lazily initialize the Quick Terminal DOM + PTY */
  private async initQuickTerminal(): Promise<void> {
    // Build DOM — same cyberpunk chrome as regular windows
    const el = document.createElement('div');
    el.id = 'quick-terminal';
    el.className = 'krypton-window krypton-quick-terminal';

    // Quick Terminal uses the theme's primary accent (palette index 0)
    this.applyAccentColor(el, this.paletteColor(0));

    const chrome = document.createElement('div');
    chrome.className = 'krypton-window__chrome';

    const titlebar = document.createElement('div');
    titlebar.className = 'krypton-window__titlebar';

    const labelGroup = document.createElement('div');
    labelGroup.className = 'krypton-window__label-group';

    const statusDot = document.createElement('div');
    statusDot.className = 'krypton-window__status-dot';

    const label = document.createElement('span');
    label.className = 'krypton-window__label';
    const tail = this.createLabelTail();
    this.paintWindowLabel(label, tail, 'QUICK_TERMINAL');

    labelGroup.appendChild(statusDot);
    labelGroup.appendChild(label);

    const qtPtyStatus = document.createElement('span');
    qtPtyStatus.className = 'krypton-window__pty-status';
    qtPtyStatus.textContent = 'starting...';

    titlebar.appendChild(labelGroup);
    titlebar.appendChild(this.createTitlebarEnd(qtPtyStatus, tail));
    chrome.appendChild(titlebar);

    this.buildHeaderAccent(chrome);

    const content = document.createElement('div');
    content.className = 'krypton-window__content';

    const body = document.createElement('div');
    body.className = 'krypton-window__body';
    content.appendChild(body);

    // 3D perspective wrapper
    const perspectiveWrap = document.createElement('div');
    perspectiveWrap.className = 'krypton-window__perspective';
    perspectiveWrap.appendChild(content);

    const footer = document.createElement('div');
    footer.className = 'krypton-window__footer';

    el.appendChild(chrome);
    el.appendChild(perspectiveWrap);
    el.appendChild(footer);
    this.workspace.appendChild(el);
    this.qtElement = el;

    // Fix mouse coordinates under perspective tilt
    installPerspectiveMouseFix(content);

    // Create xterm.js terminal with config-backed settings
    const terminal = new Terminal({
      cursorBlink: this.cursorBlink,
      cursorStyle: this.cursorStyle,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      lineHeight: this.lineHeight,
      scrollback: this.scrollbackLines,
      allowTransparency: true,
      theme: this.terminalTheme,
    });

    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    installInlineImages(terminal);
    terminal.open(body);
    installDomCharMeasure(terminal);
    installClusterCellRendering(terminal);

    // Edge glow overlays
    const qtGlowTop = document.createElement('div');
    qtGlowTop.className = 'krypton-glow-overlay';
    body.appendChild(qtGlowTop);

    const qtGlowBottom = document.createElement('div');
    qtGlowBottom.className = 'krypton-glow-overlay krypton-glow-overlay--bottom';
    body.appendChild(qtGlowBottom);

    // Attach custom key handler
    if (this.customKeyHandler) {
      terminal.attachCustomKeyEventHandler(this.customKeyHandler);
    }

    // Listen for shell title changes (OSC 0/2 sequences)
    this.wireTitleSync(terminal, (styled) => {
      this.paintWindowLabel(label, tail, styled);
    });

    this.qtTerminal = { terminal, fitAddon };

    // Attach shader to Quick Terminal if enabled
    if (this.shaderConfig.enabled && this.shaderConfig.preset !== 'none') {
      this.shaderEngine.attach(
        body,
        this.shaderConfig.preset as ShaderPreset,
        this.shaderConfig.intensity,
      );
    }

    // Wire input BEFORE spawn so xterm.js replies during shell startup
    // (e.g. fish's DA1 reply) are buffered and flushed once sessionId is set.
    const qtPendingInput: number[] = [];
    const qtEncoder = new TextEncoder();
    terminal.onData((data: string) => {
      const bytes = qtEncoder.encode(data);
      if (this.qtSessionId !== null) {
        invoke('write_to_pty', {
          sessionId: this.qtSessionId,
          data: Array.from(bytes),
        }).catch((e) => console.error('QT write to PTY failed:', e));
      } else {
        for (const b of bytes) qtPendingInput.push(b);
      }
    });

    // Reattach the pre-reload Quick Terminal PTY when available. Only a true
    // first initialization spawns a new shell.
    const restoredSessionId = this.restoredQuickTerminalSessionId;
    try {
      const sessionId = restoredSessionId ?? await invoke<number>('spawn_pty', {
        cols: terminal.cols,
        rows: terminal.rows,
        cwd: await this.getFocusedCwd(),
      });
      this.qtSessionId = sessionId;
      this.restoredQuickTerminalSessionId = null;
      qtPtyStatus.textContent = restoredSessionId === null ? 'pty // active' : 'pty // reattached';

      // Drain backend pty-output that arrived before this sid was registered.
      this.flushPendingPtyOutput(sessionId, terminal);

      if (qtPendingInput.length > 0) {
        const drained = qtPendingInput.splice(0);
        invoke('write_to_pty', { sessionId, data: drained })
          .catch((e) => console.error('QT flush pending input failed:', e));
      }

      if (restoredSessionId !== null) {
        terminal.write(
          `\r\n\x1b[33m[Krypton] WebContent reloaded; Quick Terminal PTY ${sessionId} reattached. Previous on-screen scrollback was not retained.\x1b[0m\r\n`,
        );
        await invoke('resize_pty', { sessionId, cols: terminal.cols, rows: terminal.rows });
      }

      // Fetch initial CWD for Quick Terminal
      this.updateWindowCwd(sessionId, qtPtyStatus);
    } catch (e) {
      console.error('Failed to spawn Quick Terminal PTY:', e);
      terminal.write('\r\n\x1b[31mFailed to spawn shell.\x1b[0m\r\n');
      qtPtyStatus.textContent = 'pty // failed';
    }

    // Keypress sound on actual keyboard input only (not mouse reporting)
    terminal.onKey(({ domEvent }) => {
      this.sound.playKeypress('press', domEvent.key);
      setTimeout(() => this.sound.playKeypress('release', domEvent.key), 30 + Math.random() * 40);
    });
    // Copy-on-select
    this.wireCopyOnSelect(terminal);

    this.qtInitialized = true;
    this.scheduleWorkspaceStateSave();
  }

  /** Position the Quick Terminal centered on the viewport */
  /** Build WAAPI show animation for Quick Terminal based on configured style */
  private animateQtShow(el: HTMLElement, duration: number): Animation | null {
    switch (this.qtConfig.animation) {
      case 'slide':
        return el.animate(
          [
            { transform: 'translateY(-100%)', opacity: '0' },
            { transform: 'translateY(0)', opacity: '1' },
          ],
          { duration, easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)', fill: 'none' },
        );
      case 'float':
        return el.animate(
          [
            { transform: 'perspective(800px) rotateX(16deg) translateZ(-60px) translateY(-40px)', opacity: '0' },
            { transform: 'perspective(800px) rotateX(1.5deg) translateZ(20px) translateY(0)', opacity: '1' },
          ],
          { duration, easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)', fill: 'none' },
        );
      case 'fade':
        return el.animate(
          [
            { opacity: '0', transform: 'scale(0.96)' },
            { opacity: '1', transform: 'scale(1)' },
          ],
          { duration, easing: 'ease-out', fill: 'none' },
        );
      case 'glitch': {
        const d = duration;
        return el.animate(
          [
            { clipPath: 'inset(40% 0 60% 0)', opacity: '0.6', offset: 0 },
            { clipPath: 'inset(10% 0 30% 0)', opacity: '0.8', offset: 0.25 },
            { clipPath: 'inset(60% 0 5% 0)', opacity: '0.7', offset: 0.5 },
            { clipPath: 'inset(20% 0 10% 0)', opacity: '0.9', offset: 0.75 },
            { clipPath: 'inset(0 0 0 0)', opacity: '1', offset: 1 },
          ],
          { duration: d, easing: 'steps(4, end)', fill: 'none' },
        );
      }
      case 'none':
        return null;
    }
  }

  /** Build WAAPI hide animation for Quick Terminal based on configured style */
  private animateQtHide(el: HTMLElement, duration: number): Animation | null {
    switch (this.qtConfig.animation) {
      case 'slide':
        return el.animate(
          [
            { transform: 'translateY(0)', opacity: '1' },
            { transform: 'translateY(-100%)', opacity: '0' },
          ],
          { duration, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
        );
      case 'float':
        return el.animate(
          [
            { transform: 'perspective(800px) rotateX(1.5deg) translateZ(20px) translateY(0)', opacity: '1' },
            { transform: 'perspective(800px) rotateX(16deg) translateZ(-60px) translateY(-40px)', opacity: '0' },
          ],
          { duration, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
        );
      case 'fade':
        return el.animate(
          [
            { opacity: '1', transform: 'scale(1)' },
            { opacity: '0', transform: 'scale(0.96)' },
          ],
          { duration, easing: 'ease-in', fill: 'forwards' },
        );
      case 'glitch': {
        const d = duration;
        return el.animate(
          [
            { clipPath: 'inset(0 0 0 0)', opacity: '1', offset: 0 },
            { clipPath: 'inset(20% 0 10% 0)', opacity: '0.9', offset: 0.25 },
            { clipPath: 'inset(60% 0 5% 0)', opacity: '0.7', offset: 0.5 },
            { clipPath: 'inset(10% 0 30% 0)', opacity: '0.8', offset: 0.75 },
            { clipPath: 'inset(40% 0 60% 0)', opacity: '0', offset: 1 },
          ],
          { duration: d, easing: 'steps(4, end)', fill: 'forwards' },
        );
      }
      case 'none':
        return null;
    }
  }

  private positionQuickTerminal(): void {
    if (!this.qtElement) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.round(vw * this.qtConfig.widthRatio);
    const h = Math.round(vh * this.qtConfig.heightRatio);
    const x = Math.round((vw - w) / 2);
    const y = Math.round((vh - h) / 2);

    this.qtElement.style.left = `${x}px`;
    this.qtElement.style.top = `${y}px`;
    this.qtElement.style.width = `${w}px`;
    this.qtElement.style.height = `${h}px`;
  }

  // ─── Resize & Move ───────────────────────────────────────────────

  /** Resize the focused window by a directional step */
  resizeFocused(direction: 'left' | 'down' | 'up' | 'right'): void {
    if (this.layoutMode === LayoutMode.Stage) {
      const usableH = Math.max(
        1,
        window.innerHeight - this.footerReserve - this.windowGap * 2,
      );
      if (direction === 'left' || direction === 'right') {
        this.stageState.frame.width += (direction === 'right' ? 1 : -1)
          * this.stepSize / Math.max(1, window.innerWidth);
      } else {
        this.stageState.frame.height += (direction === 'down' ? 1 : -1)
          * this.stepSize / usableH;
      }
      this.relayout();
      this.fitAll();
      return;
    }
    if (this.layoutMode === LayoutMode.Scroll) {
      this.resizeScrollColumn(direction);
      return;
    }
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    if (!win) return;

    const b = win.bounds;

    switch (direction) {
      case 'right':
        b.width = Math.max(MIN_WIDTH, b.width + this.stepSize);
        break;
      case 'left':
        b.width = Math.max(MIN_WIDTH, b.width - this.stepSize);
        break;
      case 'down':
        b.height = Math.max(MIN_HEIGHT, b.height + this.stepSize);
        break;
      case 'up':
        b.height = Math.max(MIN_HEIGHT, b.height - this.stepSize);
        break;
    }

    this.applyBounds(win);
    this.fitWindow(this.focusedWindowId);
  }

  /** Move the focused window by a directional step */
  moveFocused(direction: 'left' | 'down' | 'up' | 'right'): void {
    if (this.layoutMode === LayoutMode.Stage) {
      const usableH = Math.max(
        1,
        window.innerHeight - this.footerReserve - this.windowGap * 2,
      );
      if (direction === 'left' || direction === 'right') {
        this.stageState.frame.x += (direction === 'right' ? 1 : -1)
          * this.stepSize / Math.max(1, window.innerWidth);
      } else {
        this.stageState.frame.y += (direction === 'down' ? 1 : -1)
          * this.stepSize / usableH;
      }
      this.relayout();
      return;
    }
    if (this.layoutMode === LayoutMode.Scroll) {
      this.scrollMove(direction);
      return;
    }
    if (!this.focusedWindowId) return;
    const win = this.windows.get(this.focusedWindowId);
    if (!win) return;

    const b = win.bounds;

    switch (direction) {
      case 'left':
        b.x = Math.max(0, b.x - this.stepSize);
        break;
      case 'right':
        b.x = Math.min(window.innerWidth - MIN_WIDTH, b.x + this.stepSize);
        break;
      case 'up':
        b.y = Math.max(0, b.y - this.stepSize);
        break;
      case 'down':
        b.y = Math.min(window.innerHeight - MIN_HEIGHT, b.y + this.stepSize);
        break;
    }

    this.applyBounds(win);
  }

  // ─── Layout ──────────────────────────────────────────────────────

  /** Capture a snapshot of all windows' current bounds (for animation) */
  private snapshotBounds(): BoundsSnapshot[] {
    const snapshots: BoundsSnapshot[] = [];
    for (const [id, win] of this.windows) {
      snapshots.push({
        id,
        bounds: { ...win.bounds },
      });
    }
    return snapshots;
  }

  /** Animate layout transition from snapshots to current bounds */
  private async animateRelayout(snapshots: BoundsSnapshot[]): Promise<void> {
    await this.animation.animateLayoutTransition(
      snapshots,
      (id) => this.windows.get(id)?.bounds ?? null,
      (id) => this.windows.get(id)?.element ?? null,
      this.workspace,
    );
    this.replayBufferedInput();
  }

  /**
   * Replay any keyboard events that were buffered during animation.
   * The events are dispatched to the focused terminal's xterm.js instance.
   */
  private replayBufferedInput(): void {
    const events = this.animation.flushInputBuffer();
    if (events.length === 0) return;

    const pane = this.getFocusedPane();
    if (pane) {
      // Replay each buffered keydown by re-dispatching to the terminal's textarea
      const textarea = pane.terminal?.textarea;
      if (textarea) {
        for (const event of events) {
          textarea.dispatchEvent(new KeyboardEvent('keydown', {
            key: event.key,
            code: event.code,
            keyCode: event.keyCode,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            metaKey: event.metaKey,
          }));
        }
      }
    }
  }

  /** Single grid window: size as fraction of viewport (centered, not filled) */
  private static readonly DEFAULT_WIDTH_RATIO = 0.95;
  private static readonly DEFAULT_HEIGHT_RATIO = 0.90;
  /** Height of the fixed bottom workspace footer rail (matches
   *  .krypton-workspace-footer height in workspace-footer.css). Layouts reserve
   *  it through `footerReserve`, which is 0 while the footer is hidden. */
  private static readonly FOOTER_HEIGHT = 28;
  /** Trailing delay before a Wheel card redraws its text silhouette after PTY output. */
  private static readonly WHEEL_REFRESH_MS = 1000;
  /** Depth layout: window size as fraction of viewport */
  private static readonly DEPTH_WIDTH_RATIO = 0.88;
  private static readonly DEPTH_HEIGHT_RATIO = 0.90;
  /** Depth layout: maximum visible layers (GPU budget) */
  private static readonly DEPTH_MAX_VISIBLE = 4;

  /** Recalculate grid layout and apply positions to all windows */
  relayout(): void {
    collector.layoutStart();
    const count = this.windows.size;
    if (count === 0) { collector.layoutEnd(); return; }

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    if (this.layoutMode === LayoutMode.Scroll) {
      this.relayoutScroll(vw, vh, true);
      collector.layoutEnd();
      return;
    }

    if (this.layoutMode === LayoutMode.Stage) {
      this.relayoutStage(vw, vh);
      collector.layoutEnd();
      return;
    }

    if (this.layoutMode === LayoutMode.Wheel) {
      this.relayoutWheel(vw, vh);
      collector.layoutEnd();
      return;
    }

    // Single window
    if (count === 1) {
      const win = this.windows.values().next().value;
      if (!win) return;

      if (this.layoutMode === LayoutMode.Focus) {
        // Focus mode: full height, 65% width, inset by the configured gap.
        const frame = resolveFocusLayout(
          vw,
          vh,
          this.windowGap,
          this.footerReserve,
          Compositor.FOCUS_MAIN_RATIO,
        );
        win.gridSlot = { col: 0, row: 0, colSpan: 1, rowSpan: 1 };
        win.bounds = frame.main;
      } else if (this.layoutMode === LayoutMode.Depth) {
        // Depth mode: centered inset, single window
        const w = Math.round(vw * Compositor.DEPTH_WIDTH_RATIO);
        const h = Math.round(vh * Compositor.DEPTH_HEIGHT_RATIO);
        win.gridSlot = { col: 0, row: 0, colSpan: 1, rowSpan: 1 };
        win.bounds = {
          x: Math.round((vw - w) / 2),
          y: Math.round((vh - h) / 2),
          width: w,
          height: h,
        };
        win.element.classList.add('krypton-window--depth');
        this.applyDepthLayer(win, 0);
        this.depthOrder = [win.id];
      } else {
        // Grid mode: a lone window stays at a comfortable centered default size.
        // (Filling the viewport is reserved for multi-window grids — see relayoutGrid.)
        const w = Math.round(vw * Compositor.DEFAULT_WIDTH_RATIO);
        const h = Math.round(vh * Compositor.DEFAULT_HEIGHT_RATIO);
        win.gridSlot = { col: 0, row: 0, colSpan: 1, rowSpan: 1 };
        win.bounds = {
          x: Math.round((vw - w) / 2),
          y: Math.round((vh - h) / 2),
          width: w,
          height: h,
        };
      }

      this.applyBounds(win);
      collector.layoutEnd();
      return;
    }

    if (this.layoutMode === LayoutMode.Focus) {
      this.relayoutFocus(vw, vh, count);
    } else if (this.layoutMode === LayoutMode.Depth) {
      this.relayoutDepth(vw, vh);
    } else {
      this.relayoutGrid(vw, vh, count);
    }
    collector.layoutEnd();
  }

  /** Grid layout: tile windows to fill the viewport, inset by the window gap on every edge */
  private relayoutGrid(vw: number, vh: number, count: number): void {
    const { slots, gridCols, gridRows } = autoTile(count);

    const gap = this.windowGap;
    const totalW = vw - gap * 2;
    const totalH = vh - gap * 2 - this.footerReserve;
    const offsetX = gap;
    const offsetY = gap;

    const cellW = (totalW - gap * (gridCols - 1)) / gridCols;
    const cellH = (totalH - gap * (gridRows - 1)) / gridRows;

    let i = 0;
    for (const [, win] of this.windows) {
      if (i >= slots.length) break;
      const slot = slots[i];
      win.gridSlot = slot;

      win.bounds = {
        x: Math.round(offsetX + slot.col * (cellW + gap)),
        y: Math.round(offsetY + slot.row * (cellH + gap)),
        width: Math.round(cellW * slot.colSpan + gap * (slot.colSpan - 1)),
        height: Math.round(cellH * slot.rowSpan + gap * (slot.rowSpan - 1)),
      };
      this.applyBounds(win);

      i++;
    }
  }

  /** Ratio of screen width the focused window occupies in Focus layout */
  private static readonly FOCUS_MAIN_RATIO = 0.65;

  /** Focus layout: focused window on left (full height, 65% width), rest fill remaining area.
   *  Pinned windows are always placed in the right column (below unpinned stack). */
  private relayoutFocus(vw: number, vh: number, count: number): void {
    const ids = this.windowIds;
    const gap = this.windowGap;
    const frame = resolveFocusLayout(
      vw,
      vh,
      gap,
      this.footerReserve,
      Compositor.FOCUS_MAIN_RATIO,
    );
    const stackW = frame.stack.width;
    const availH = frame.main.height;

    // Separate windows into unpinned and pinned lists (preserving creation order)
    const unpinnedIds: WindowId[] = [];
    const pinnedIds: WindowId[] = [];
    for (const id of ids) {
      const w = this.windows.get(id);
      if (!w) continue;
      if (w.pinned) {
        pinnedIds.push(id);
      } else {
        unpinnedIds.push(id);
      }
    }

    // Determine which window takes the main (left) column.
    // Must be an unpinned window. If the focused window is pinned (or no
    // unpinned windows exist), fall back to the first unpinned window,
    // or the first pinned window as last resort.
    let mainId: WindowId | null = null;
    if (unpinnedIds.length > 0) {
      if (this.focusedWindowId && unpinnedIds.includes(this.focusedWindowId)) {
        mainId = this.focusedWindowId;
      } else {
        mainId = unpinnedIds[0];
      }
    } else if (pinnedIds.length > 0) {
      // All windows are pinned — first pinned window takes main column
      mainId = this.focusedWindowId && pinnedIds.includes(this.focusedWindowId)
        ? this.focusedWindowId
        : pinnedIds[0];
    }

    if (!mainId) return;

    // Build the right-column stack: unpinned windows (excl. main) in cycle
    // order, then pinned windows.
    const mainIdxInUnpinned = unpinnedIds.indexOf(mainId);
    const unpinnedStack: WindowId[] = [];
    if (mainIdxInUnpinned !== -1) {
      // Cycle order starting after the main window
      for (let offset = 1; offset < unpinnedIds.length; offset++) {
        unpinnedStack.push(unpinnedIds[(mainIdxInUnpinned + offset) % unpinnedIds.length]);
      }
    }

    const rightStack = [...unpinnedStack, ...pinnedIds];
    // If mainId is a pinned window (all pinned case), remove it from rightStack
    const mainIdxInRight = rightStack.indexOf(mainId);
    if (mainIdxInRight !== -1) {
      rightStack.splice(mainIdxInRight, 1);
    }

    const stackCount = rightStack.length;

    // Calculate right-column cell heights with a separator between
    // unpinned and pinned sections (2x gap).
    const pinSeparatorGap = (unpinnedStack.length > 0 && pinnedIds.length > 0) ? gap : 0;
    const totalGaps = (stackCount > 1 ? gap * (stackCount - 1) : 0) + pinSeparatorGap;
    const stackCellH = stackCount > 0 ? (availH - totalGaps) / stackCount : availH;

    // Build visual order and apply bounds
    this.focusVisualOrder = [mainId];

    // Main window: left column, full height
    const mainWin = this.windows.get(mainId);
    if (mainWin) {
      mainWin.gridSlot = { col: 0, row: 0, colSpan: 1, rowSpan: Math.max(1, stackCount) };
      mainWin.bounds = frame.main;
      this.applyBounds(mainWin);
    }

    // Right-column windows
    let y = frame.stack.y;
    for (let i = 0; i < rightStack.length; i++) {
      const winId = rightStack[i];
      const win = this.windows.get(winId);
      if (!win) continue;

      this.focusVisualOrder.push(winId);

      // Add extra separator gap between unpinned and pinned sections
      if (i === unpinnedStack.length && pinSeparatorGap > 0) {
        y += pinSeparatorGap;
      }

      win.gridSlot = { col: 1, row: i, colSpan: 1, rowSpan: 1 };
      win.bounds = {
        x: frame.stack.x,
        y: Math.round(y),
        width: stackW,
        height: Math.round(stackCellH),
      };
      this.applyBounds(win);

      y += stackCellH + gap;
    }
  }

  // ─── Depth / Z-Stack Layout ─────────────────────────────────────

  /** Build depth order: focused window first, then remaining in MRU-like order */
  private buildDepthOrder(): WindowId[] {
    const ids = this.windowIds;
    if (ids.length === 0) return [];

    // If we already have a depth order, preserve it but ensure focused is at front
    if (this.depthOrder.length > 0 && this.focusedWindowId) {
      // Remove any stale IDs and duplicates, add any new ones
      const validIds = new Set(ids);
      const seen = new Set<WindowId>();
      const filtered: WindowId[] = [];
      for (const id of this.depthOrder) {
        if (validIds.has(id) && !seen.has(id)) {
          seen.add(id);
          filtered.push(id);
        }
      }

      // Move focused to front
      const focusIdx = filtered.indexOf(this.focusedWindowId);
      if (focusIdx > 0) {
        filtered.splice(focusIdx, 1);
        filtered.unshift(this.focusedWindowId);
      } else if (focusIdx === -1) {
        filtered.unshift(this.focusedWindowId);
      }

      // Add any windows not yet in the depth order (excluding focused, already added)
      const inOrder = new Set(filtered);
      const newIds = ids.filter((id) => !inOrder.has(id));
      return [...filtered, ...newIds];
    }

    // First time: focused at front, rest in creation order
    if (this.focusedWindowId && ids.includes(this.focusedWindowId)) {
      const rest = ids.filter((id) => id !== this.focusedWindowId);
      return [this.focusedWindowId, ...rest];
    }
    return [...ids];
  }

  /** Depth layout: all windows at same bounds, layered as a card stack */
  private relayoutDepth(vw: number, vh: number): void {
    const w = Math.round(vw * Compositor.DEPTH_WIDTH_RATIO);
    const h = Math.round(vh * Compositor.DEPTH_HEIGHT_RATIO);
    const x = Math.round((vw - w) / 2);
    const y = Math.round((vh - h) / 2);

    this.depthOrder = this.buildDepthOrder();

    for (let i = 0; i < this.depthOrder.length; i++) {
      const win = this.windows.get(this.depthOrder[i]);
      if (!win) continue;

      win.gridSlot = { col: 0, row: 0, colSpan: 1, rowSpan: 1 };
      win.bounds = { x, y, width: w, height: h };
      this.applyBounds(win);
      win.element.classList.add('krypton-window--depth');
      this.applyDepthLayer(win, i);
    }
  }

  /** Apply depth-layer visual properties to a window using 3D perspective */
  private applyDepthLayer(win: KryptonWindow, depth: number): void {
    const el = win.element;

    if (depth >= Compositor.DEPTH_MAX_VISIBLE) {
      el.style.display = 'none';
      return;
    }

    el.style.display = '';
    el.style.zIndex = `${100 - depth}`;
    el.style.pointerEvents = depth === 0 ? 'auto' : 'none';

    // Card-stack: shift each layer up so its top border peeks above the front.
    // No translateZ/rotateX — perspective projection fights the Y offset.
    // Depth cue comes from scale + opacity + brightness instead.
    const ty = -depth * 40;         // 40px peek per layer
    const scale = 1 - depth * 0.04; // 4% smaller per layer
    el.style.transform = `translateY(${ty}px) scale(${scale})`;
    el.style.transformOrigin = 'center top';
    el.style.opacity = `${Math.max(0.3, 1 - depth * 0.15)}`;
    el.style.filter = depth > 0
      ? `brightness(${1 - depth * 0.08})`
      : '';
  }

  /** Clear all depth-specific inline styles (when leaving Depth mode) */
  private clearDepthStyles(): void {
    for (const [, win] of this.windows) {
      win.element.classList.remove('krypton-window--depth');
      win.element.style.transform = '';
      win.element.style.opacity = '';
      win.element.style.filter = '';
      win.element.style.pointerEvents = '';
      win.element.style.display = '';
      win.element.style.zIndex = '';
      win.element.style.transformOrigin = '';
    }
    this.depthOrder = [];
  }

  /** Depth: pull next card to front (rotate stack forward) */
  async depthPullForward(): Promise<void> {
    if (this.layoutMode !== LayoutMode.Depth || this.depthOrder.length < 2) return;

    // Capture old depth indices for animation
    const oldDepths = new Map<WindowId, number>();
    for (let i = 0; i < this.depthOrder.length; i++) {
      oldDepths.set(this.depthOrder[i], i);
    }

    // Rotate: front goes to back
    const front = this.depthOrder.shift()!;
    this.depthOrder.push(front);

    // Focus the new front window
    this.focusWindowQuiet(this.depthOrder[0]);
    this.notifyFocusChange();

    // Apply new layout
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    this.relayoutDepth(vw, vh);
    await this.nextFrame();
    this.fitAll();

    // Animate the shuffle
    const layers = new Map<WindowId, { element: HTMLElement; oldDepth: number; newDepth: number }>();
    for (let i = 0; i < this.depthOrder.length; i++) {
      const id = this.depthOrder[i];
      const win = this.windows.get(id);
      if (!win || i >= Compositor.DEPTH_MAX_VISIBLE) continue;
      const od = oldDepths.get(id) ?? i;
      if (od !== i) {
        layers.set(id, { element: win.element, oldDepth: od, newDepth: i });
      }
    }
    await this.animation.depthShuffle(layers, 'forward');
    this.replayBufferedInput();
  }

  /** Depth: push front card to back (rotate stack backward) */
  async depthPushBack(): Promise<void> {
    if (this.layoutMode !== LayoutMode.Depth || this.depthOrder.length < 2) return;

    const oldDepths = new Map<WindowId, number>();
    for (let i = 0; i < this.depthOrder.length; i++) {
      oldDepths.set(this.depthOrder[i], i);
    }

    // Rotate: back comes to front
    const back = this.depthOrder.pop()!;
    this.depthOrder.unshift(back);

    this.focusWindowQuiet(this.depthOrder[0]);
    this.notifyFocusChange();

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    this.relayoutDepth(vw, vh);
    await this.nextFrame();
    this.fitAll();

    const layers = new Map<WindowId, { element: HTMLElement; oldDepth: number; newDepth: number }>();
    for (let i = 0; i < this.depthOrder.length; i++) {
      const id = this.depthOrder[i];
      const win = this.windows.get(id);
      if (!win || i >= Compositor.DEPTH_MAX_VISIBLE) continue;
      const od = oldDepths.get(id) ?? i;
      if (od !== i) {
        layers.set(id, { element: win.element, oldDepth: od, newDepth: i });
      }
    }
    await this.animation.depthShuffle(layers, 'backward');
    this.replayBufferedInput();
  }

  // ─── Stage layout (spec 245) ────────────────────────────────────

  private enterStageLayout(): void {
    if (!this.stageFrameInitialized) {
      this.stageState.frame = defaultStageFrame(
        window.innerWidth,
        window.innerHeight,
        this.windowGap,
        this.footerReserve,
      );
      this.stageFrameInitialized = true;
    }
    const visualOrder = Array.from(this.windows.values())
      .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
      .map((win) => win.id);
    this.stageState.order = syncStageOrder([], visualOrder, this.focusedWindowId);
  }

  private leaveStageLayout(): void {
    const next = new Map<WindowId, KryptonWindow>();
    for (const id of this.stageState.order) {
      const win = this.windows.get(id);
      if (win) next.set(id, win);
    }
    for (const [id, win] of this.windows) {
      if (!next.has(id)) next.set(id, win);
    }
    this.windows = next;
    this.clearStageStyles();
    this.stageState.order = [];
  }

  private stageInsertNewWindow(id: WindowId): void {
    if (this.layoutMode !== LayoutMode.Stage) return;
    this.stageState.order = syncStageOrder(
      this.stageState.order,
      this.windowIds,
      id,
    );
  }

  private relayoutStage(vw: number, vh: number): void {
    if (!this.stageFrameInitialized) {
      this.stageState.frame = defaultStageFrame(
        vw,
        vh,
        this.windowGap,
        this.footerReserve,
      );
      this.stageFrameInitialized = true;
    }
    this.stageState.order = syncStageOrder(
      this.stageState.order,
      this.windowIds,
      this.focusedWindowId,
    );
    const result = computeStageLayout({
      order: this.stageState.order,
      frame: this.stageState.frame,
      viewportWidth: vw,
      viewportHeight: vh,
      gap: this.windowGap,
      footerHeight: this.footerReserve,
    });
    this.stageState.frame = result.frame;

    for (let i = 0; i < result.placements.length; i++) {
      const placement = result.placements[i];
      const win = this.windows.get(placement.id);
      if (!win) continue;
      win.gridSlot = { col: placement.role === 'active' ? 1 : 0, row: i, colSpan: 1, rowSpan: 1 };
      this.applyStagePlacement(win, placement);
    }
  }

  private applyStagePlacement(
    win: KryptonWindow,
    placement: StagePlacement,
  ): void {
    const el = win.element;
    win.bounds = { ...placement.baseBounds };
    this.applyBounds(win);
    el.classList.add('krypton-window--stage');
    el.dataset.stageRole = placement.role;
    this.syncStageProjectInitials(win);
    el.style.transformOrigin = 'top left';
    el.style.transform = placement.role === 'active'
      ? 'none'
      : `translate(${placement.translateX}px, ${placement.translateY}px) scale(${placement.scale})`;
    el.style.opacity = `${placement.opacity}`;
    el.style.filter = placement.role === 'shelf' ? 'brightness(0.78)' : '';
    if (placement.role === 'shelf') {
      el.style.setProperty('--krypton-stage-inverse-scale', `${1 / placement.scale}`);
    } else {
      el.style.removeProperty('--krypton-stage-inverse-scale');
    }
    el.style.zIndex = `${placement.zIndex}`;
    el.style.visibility = placement.role === 'hidden' ? 'hidden' : '';
    el.style.pointerEvents = placement.role === 'hidden' ? 'none' : 'auto';
  }

  private clearStageStyles(): void {
    for (const [, win] of this.windows) {
      const el = win.element;
      el.classList.remove('krypton-window--stage');
      delete el.dataset.stageRole;
      delete el.dataset.stageProjectInitials;
      el.style.transform = '';
      el.style.transformOrigin = '';
      el.style.opacity = '';
      el.style.filter = '';
      el.style.zIndex = '';
      el.style.visibility = '';
      el.style.pointerEvents = '';
      el.style.removeProperty('--krypton-stage-inverse-scale');
    }
  }

  private snapshotStageVisuals(): Map<WindowId, StageVisualSnapshot> {
    const snapshots = new Map<WindowId, StageVisualSnapshot>();
    for (const [id, win] of this.windows) {
      const rect = win.element.getBoundingClientRect();
      const style = getComputedStyle(win.element);
      const opacity = Number.parseFloat(style.opacity);
      snapshots.set(id, {
        bounds: {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        },
        opacity: Number.isFinite(opacity) ? opacity : 1,
        filter: style.filter || 'none',
        visible: style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0,
      });
    }
    return snapshots;
  }

  private async animateStageTransition(
    snapshots: Map<WindowId, StageVisualSnapshot>,
  ): Promise<void> {
    const transitionVersion = ++this.stageTransitionVersion;
    const layers = new Map<WindowId, StageTransitionLayer>();
    for (const [id, win] of this.windows) {
      if (win.element.dataset.stageRole === 'hidden') continue;
      const old = snapshots.get(id);
      const base = win.bounds;
      const fromTransform = old?.visible
        ? `translate(${old.bounds.x - base.x}px, ${old.bounds.y - base.y}px) scale(${old.bounds.width / Math.max(1, base.width)}, ${old.bounds.height / Math.max(1, base.height)})`
        : 'translateY(12px) scale(0.96)';
      const toOpacity = Number.parseFloat(win.element.style.opacity);
      layers.set(id, {
        element: win.element,
        fromTransform,
        toTransform: win.element.style.transform || 'none',
        fromOpacity: old?.visible ? old.opacity : 0,
        toOpacity: Number.isFinite(toOpacity) ? toOpacity : 1,
        fromFilter: old?.visible ? old.filter : 'none',
        toFilter: win.element.style.filter || 'none',
      });
    }
    await this.animation.stageTransition(layers);
    if (transitionVersion === this.stageTransitionVersion) {
      this.replayBufferedInput();
    }
  }

  async stageNext(): Promise<void> {
    await this.rotateStage(1);
  }

  async stagePrevious(): Promise<void> {
    await this.rotateStage(-1);
  }

  async resetStageLayout(): Promise<void> {
    if (this.layoutMode !== LayoutMode.Stage) return;
    const snapshots = this.snapshotStageVisuals();
    this.stageState.frame = defaultStageFrame(
      window.innerWidth,
      window.innerHeight,
      this.windowGap,
      this.footerReserve,
    );
    this.stageState.order = syncStageOrder([], this.windowIds, this.focusedWindowId);
    this.relayout();
    await this.nextFrame();
    this.fitAll();
    await this.animateStageTransition(snapshots);
  }

  private async rotateStage(direction: 1 | -1): Promise<void> {
    if (this.layoutMode !== LayoutMode.Stage || this.stageState.order.length < 2) return;
    const snapshots = this.snapshotStageVisuals();
    this.stageState.order = rotateStageOrder(this.stageState.order, direction);
    const nextId = this.stageState.order[0];
    this.sound.play('window.focus');
    this.focusWindowQuiet(nextId);
    this.relayout();
    await this.animateStageTransition(snapshots);
  }

  private handleStagePointerDown(event: MouseEvent): void {
    if (this.layoutMode !== LayoutMode.Stage) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const element = target.closest<HTMLElement>('.krypton-window--stage[data-stage-role="shelf"]');
    const id = element?.dataset.windowId;
    if (!id || id === this.focusedWindowId) return;
    event.preventDefault();
    event.stopPropagation();
    this.focusWindow(id);
  }

  // ─── Wheel layout (spec 272) ────────────────────────────────────

  private ensureWheelRail(): WheelRail {
    if (!this.wheelRail) {
      this.wheelRail = new WheelRail(this.workspace, {
        onActivate: (id) => this.focusWindow(id),
        previewElement: (id) => this.windows.get(id)?.element ?? null,
        motionEnabled: () => this.animation.motionEnabled,
      });
    }
    return this.wheelRail;
  }

  private leaveWheelLayout(): void {
    this.wheelTransitionVersion++;
    this.wheelRail?.dispose();
    this.wheelRail = null;
    for (const timer of this.wheelRefreshTimers.values()) clearTimeout(timer);
    this.wheelRefreshTimers.clear();
    for (const win of this.windows.values()) {
      const el = win.element;
      el.classList.remove('krypton-window--wheel');
      delete el.dataset.wheelRole;
      el.style.visibility = '';
      el.style.pointerEvents = '';
      el.style.zIndex = '';
      // The rail already released its previews; clear anything left mid-morph.
      el.style.transform = '';
      el.style.transformOrigin = '';
      el.style.opacity = '';
      if (!this.webviewsSuspended) this.setWindowWebviewsSuspended(win, false);
    }
  }

  /** Every window shares the main frame; only the focused one is visible. */
  private relayoutWheel(vw: number, vh: number): void {
    const rail = this.ensureWheelRail();
    const frame = computeWheelFrame(vw, vh, this.windowGap, this.footerReserve);
    const maximizedId = this.maximizedWindowId && this.windows.has(this.maximizedWindowId)
      ? this.maximizedWindowId
      : null;
    let row = 0;
    for (const win of this.windows.values()) {
      win.gridSlot = { col: 1, row: row++, colSpan: 1, rowSpan: 1 };
      win.bounds = win.id === maximizedId
        ? { x: 0, y: 0, width: vw, height: vh - this.footerReserve }
        : { ...frame.main };
      this.applyBounds(win);
    }
    rail.setBounds(maximizedId ? null : frame.rail, frame.main);
    this.syncWheelRoles();
  }

  /** Roles: `active` fills the main frame; `preview` is a live window the rail
   *  scales onto a card within WHEEL_LIVE_SLOTS of it (spec 273); the rest are
   *  `hidden`. Previews never take input and keep their webviews suspended. */
  private syncWheelRoles(): void {
    if (this.layoutMode !== LayoutMode.Wheel) return;
    const ids = this.windowIds;
    const activeId = this.focusedWindowId && this.windows.has(this.focusedWindowId)
      ? this.focusedWindowId
      : ids[0] ?? null;
    const activeIndex = activeId ? ids.indexOf(activeId) : 0;
    const previews = this.wheelRail?.isVisible ?? false;
    for (const win of this.windows.values()) {
      const active = win.id === activeId;
      const preview = !active && previews
        && Math.abs(ids.indexOf(win.id) - activeIndex) <= WHEEL_LIVE_SLOTS;
      const el = win.element;
      el.classList.add('krypton-window--wheel');
      el.dataset.wheelRole = active ? 'active' : preview ? 'preview' : 'hidden';
      el.style.visibility = active || preview ? '' : 'hidden';
      el.style.pointerEvents = active ? '' : 'none';
      el.style.zIndex = active || preview ? '2' : '1';
      if (!active) {
        this.setWindowWebviewsSuspended(win, true);
      } else if (!this.webviewsSuspended) {
        this.setWindowWebviewsSuspended(win, false);
      }
    }
    if (this.wheelRail) {
      this.wheelRail.setItems(Array.from(this.windows.values(), (win) => this.buildWheelItem(win)));
      this.wheelRail.setActive(activeId ? ids.indexOf(activeId) : 0);
    }
  }

  /** Refresh one card after a title, cwd, tab, or pane change. */
  private syncWheelItem(win: KryptonWindow, titleOverride?: string): void {
    if (this.layoutMode !== LayoutMode.Wheel || !this.wheelRail) return;
    this.wheelRail.updateItem(this.buildWheelItem(win, titleOverride));
  }

  /** PTY output changes a card's text silhouette; rebuild it at most once a second per window. */
  private scheduleWheelItemRefresh(win: KryptonWindow): void {
    if (!this.wheelRail || this.wheelRefreshTimers.has(win.id)) return;
    this.wheelRefreshTimers.set(win.id, setTimeout(() => {
      this.wheelRefreshTimers.delete(win.id);
      if (this.windows.get(win.id) === win) this.syncWheelItem(win);
    }, Compositor.WHEEL_REFRESH_MS));
  }

  /** Output throughput from a content view: Wheel activity dot. */
  private pumpWindowActivity(id: WindowId, bytes: number): void {
    this.wheelRail?.pump(id, bytes);
  }

  private buildWheelItem(win: KryptonWindow, titleOverride?: string): WheelItem {
    const tab = win.tabs[win.activeTabIndex];
    const title = titleOverride ?? this.findLabel(win.element)?.dataset.title ?? tab?.title ?? '';
    const badge = projectBadge(this.windowProjectPath(win, title), getHomeLikePrefix());
    const label = wheelLabel(badge?.label ?? null, title);
    const schematic = tab ? wheelSchematic(this.toWheelPaneNode(tab.paneTree), tab.focusedPaneId) : [];
    const tabCount = win.tabs.length;
    const eyeText = wheelEyeText(label, title);
    return { id: win.id, label, schematic, tabCount, eyeText, key: wheelItemKey(label, schematic, tabCount, eyeText) };
  }

  private toWheelPaneNode(node: PaneNode): WheelPaneNode {
    if (node.type === 'leaf') {
      const { pane } = node;
      if (!pane.contentView && pane.terminal) {
        return { type: 'leaf', id: pane.id, contentType: 'terminal', lines: this.terminalSilhouette(pane.terminal) };
      }
      return { type: 'leaf', id: pane.id, contentType: pane.contentView?.type ?? 'terminal' };
    }
    return {
      type: 'split',
      direction: node.direction,
      ratio: node.ratio,
      first: this.toWheelPaneNode(node.first),
      second: this.toWheelPaneNode(node.second),
    };
  }

  /** The terminal's visible rows as text bars for its Wheel card. */
  private terminalSilhouette(term: Terminal): WheelLine[] {
    const buffer = term.buffer.active;
    const rows: string[] = [];
    for (let r = 0; r < term.rows; r++) {
      rows.push(buffer.getLine(buffer.viewportY + r)?.translateToString(true) ?? '');
    }
    return wheelTextSilhouette(rows, term.cols);
  }

  /** Next (1) / previous (-1) window on the wheel, wrapping at both ends. */
  async wheelStep(direction: 1 | -1): Promise<void> {
    if (this.layoutMode !== LayoutMode.Wheel || this.windows.size < 2) return;
    const ids = this.windowIds;
    const current = this.focusedWindowId ? ids.indexOf(this.focusedWindowId) : 0;
    const nextId = ids[wrapWheelIndex(current + direction, ids.length)];
    if (!nextId || nextId === this.focusedWindowId) return;
    this.sound.play('window.focus');
    this.focusWindowQuiet(nextId);
    await this.syncWheelFocus();
  }

  async wheelNext(): Promise<void> {
    await this.wheelStep(1);
  }

  async wheelPrevious(): Promise<void> {
    await this.wheelStep(-1);
  }

  /** Swap mode: move the focused window one slot earlier/later on the wheel. */
  private wheelMove(delta: 1 | -1): void {
    if (!this.focusedWindowId) return;
    const entries = Array.from(this.windows.entries());
    const from = entries.findIndex(([id]) => id === this.focusedWindowId);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= entries.length) return;
    [entries[from], entries[to]] = [entries[to], entries[from]];
    this.windows = new Map(entries);
    this.syncWheelRoles();
    this.scheduleWorkspaceStateSave();
  }

  /**
   * Show the focused window in the main frame: flip roles, rotate the rail,
   * and slide the incoming window in. A switch away from a maximized window
   * restores the Wheel frame first so the new window is not left hidden.
   */
  /** Apply a Wheel focus change. The rail rotates and flies the incoming window
   *  from its card into the main frame and the outgoing one back (spec 273). */
  private async syncWheelFocus(): Promise<void> {
    const version = ++this.wheelTransitionVersion;
    if (this.maximizedWindowId && this.maximizedWindowId !== this.focusedWindowId) {
      this.maximizedWindowId = null;
      this.showAllWindows();
      this.relayout();
      await this.nextFrame();
      if (version !== this.wheelTransitionVersion) return;
      this.fitAll();
    } else {
      this.syncWheelRoles();
    }
    // focusWindowQuiet ran while this window was still `visibility: hidden`,
    // which cannot take DOM focus — focus it again now that it is visible.
    if (!this.qtVisible) this.refocusTerminal();
    if (version === this.wheelTransitionVersion) this.replayBufferedInput();
  }

  // ─── Scroll tiling (spec 241) ────────────────────────────────────

  private enterScrollLayout(): void {
    const wins = Array.from(this.windows.values()).sort((a, b) => {
      const dx = a.bounds.x - b.bounds.x;
      return dx !== 0 ? dx : a.bounds.y - b.bounds.y;
    });
    this.scrollState = {
      columns: columnsFromWindowOrder(
        wins.map((w) => w.id),
        this.scrollConfig.defaultColumnWidth,
        this.scrollConfig.defaultWindowHeight,
      ),
      cameraX: 0,
    };
    this.scrollPrevFocusCol = 0;
  }

  private leaveScrollLayout(): void {
    const next = new Map<WindowId, KryptonWindow>();
    for (const id of stripOrder(this.scrollState.columns)) {
      const win = this.windows.get(id);
      if (win) next.set(id, win);
    }
    for (const [id, win] of this.windows) {
      if (!next.has(id)) next.set(id, win);
    }
    this.windows = next;
    this.scrollState = { columns: [], cameraX: 0 };
    this.scrollPrevFocusCol = 0;
  }

  private scrollInsertNewWindow(id: WindowId, previousFocus: WindowId | null): void {
    if (this.layoutMode !== LayoutMode.Scroll) return;
    const loc = previousFocus && previousFocus !== id
      ? findWindowInStrip(this.scrollState.columns, previousFocus)
      : null;
    const focusedCol = loc ? loc.col : Math.max(0, this.scrollState.columns.length - 1);
    this.scrollState.columns = insertColumnAfter(
      this.scrollState.columns,
      focusedCol,
      id,
      this.scrollConfig.defaultColumnWidth,
      this.scrollConfig.defaultWindowHeight,
    );
  }

  private relayoutScroll(vw: number, vh: number, snap: boolean): void {
    this.scrollState.columns = syncScrollColumns(
      this.scrollState.columns,
      this.windowIds,
      this.scrollConfig.defaultColumnWidth,
      this.scrollConfig.defaultWindowHeight,
    );
    const gap = this.windowGap;
    const { usableW, usableH } = usableViewport(vw, vh, gap, this.footerReserve);
    const packed = packColumns(
      this.scrollState.columns,
      usableW,
      usableH,
      gap,
      this.scrollConfig.minColumnPx,
      this.scrollConfig.minWindowPx,
    );
    const loc = this.focusedWindowId
      ? findWindowInStrip(this.scrollState.columns, this.focusedWindowId)
      : null;
    const focusedCol = loc?.col ?? 0;
    if (snap) {
      this.scrollState.cameraX = applyScrollCamera(
        packed,
        this.scrollState.cameraX,
        focusedCol,
        this.scrollPrevFocusCol,
        this.scrollConfig,
      );
    } else {
      this.scrollState.cameraX = clampScrollCamera(this.scrollState.cameraX, packed);
    }
    this.scrollPrevFocusCol = focusedCol;

    const bounds = boundsForPack(packed, this.scrollState.cameraX);
    for (const [id, b] of bounds) {
      const win = this.windows.get(id);
      if (!win) continue;
      const at = findWindowInStrip(this.scrollState.columns, id);
      win.gridSlot = { col: at?.col ?? 0, row: at?.row ?? 0, colSpan: 1, rowSpan: 1 };
      win.bounds = {
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: Math.round(b.width),
        height: Math.round(b.height),
      };
      this.applyBounds(win);
    }
  }

  private scrollFocusColumn(dir: -1 | 1): void {
    if (!this.focusedWindowId) return;
    const loc = findWindowInStrip(this.scrollState.columns, this.focusedWindowId);
    if (!loc) return;
    const dest = loc.col + dir;
    const col = this.scrollState.columns[dest];
    if (!col) return;
    const row = Math.min(loc.row, col.windowIds.length - 1);
    this.focusWindow(col.windowIds[row]);
  }

  private scrollFocusRow(dir: -1 | 1): void {
    if (!this.focusedWindowId) return;
    const loc = findWindowInStrip(this.scrollState.columns, this.focusedWindowId);
    if (!loc) return;
    const col = this.scrollState.columns[loc.col];
    const dest = loc.row + dir;
    if (!col || dest < 0 || dest >= col.windowIds.length) return;
    this.focusWindow(col.windowIds[dest]);
  }

  scrollConsumeOrExpel(dir: -1 | 1): void {
    if (this.layoutMode !== LayoutMode.Scroll || !this.focusedWindowId) return;
    const result = consumeOrExpel(
      this.scrollState.columns,
      this.focusedWindowId,
      dir,
      this.scrollConfig.defaultColumnWidth,
    );
    if (!result) return;
    const snapshots = this.snapshotBounds();
    this.scrollState.columns = result.columns;
    this.focusWindowQuiet(result.focusId);
    this.relayout();
    this.fitAll();
    this.animateRelayout(snapshots);
    this.sound.play('swap.complete');
  }

  scrollCycleColumnWidth(): void {
    if (this.layoutMode !== LayoutMode.Scroll || !this.focusedWindowId) return;
    const loc = findWindowInStrip(this.scrollState.columns, this.focusedWindowId);
    if (!loc) return;
    const snapshots = this.snapshotBounds();
    const next = this.scrollState.columns.slice();
    const src = next[loc.col];
    next[loc.col] = {
      windowIds: src.windowIds.slice(),
      width: cyclePresetWidth(src.width, this.scrollConfig.presetColumnWidths),
      heights: src.heights.slice(),
    };
    this.scrollState.columns = next;
    this.relayout();
    this.fitAll();
    this.animateRelayout(snapshots);
    this.sound.play('resize.step');
  }

  private resizeScrollColumn(direction: 'left' | 'down' | 'up' | 'right'): void {
    if (!this.focusedWindowId) return;
    const loc = findWindowInStrip(this.scrollState.columns, this.focusedWindowId);
    if (!loc) return;
    const { usableW, usableH } = usableViewport(
      window.innerWidth,
      window.innerHeight,
      this.windowGap,
      this.footerReserve,
    );
    if (direction === 'up' || direction === 'down') {
      const delta = this.stepSize / usableH;
      this.scrollState.columns = adjustWindowHeight(
        this.scrollState.columns,
        loc.col,
        loc.row,
        direction === 'down' ? delta : -delta,
      );
    } else {
      const delta = this.stepSize / usableW;
      this.scrollState.columns = adjustColumnWidth(
        this.scrollState.columns,
        loc.col,
        direction === 'right' ? delta : -delta,
      );
    }
    this.relayout();
    this.fitAll();
  }

  private scrollMove(direction: 'left' | 'down' | 'up' | 'right'): void {
    if (!this.focusedWindowId) return;
    const loc = findWindowInStrip(this.scrollState.columns, this.focusedWindowId);
    if (!loc) return;
    const snapshots = this.snapshotBounds();
    if (direction === 'left' || direction === 'right') {
      this.scrollState.columns = moveScrollColumn(
        this.scrollState.columns,
        loc.col,
        direction === 'left' ? -1 : 1,
      );
    } else {
      this.scrollState.columns = reorderScrollWindow(
        this.scrollState.columns,
        loc.col,
        loc.row,
        direction === 'up' ? -1 : 1,
      );
    }
    this.relayout();
    this.fitAll();
    this.animateRelayout(snapshots);
  }

  /** Fit all terminals to their containers and resize PTYs */
  fitAll(): void {
    for (const [, win] of this.windows) {
      if (this.layoutMode === LayoutMode.Stage && win.element.dataset.stageRole === 'hidden') {
        continue;
      }
      this.fitWindow(win.id);
    }
    this.fire.resize();
    for (const cb of this.onRelayoutCallbacks) cb();
  }

  /** Fit the active tab's pane tree for a window */
  private fitWindow(id: WindowId): void {
    const win = this.windows.get(id);
    if (!win || win.tabs.length === 0) return;

    const tab = win.tabs[win.activeTabIndex];
    this.fitPaneTree(tab.paneTree);
  }

  /** Apply a window's bounds to its DOM element */
  private applyBounds(win: KryptonWindow): void {
    const b = win.bounds;
    const el = win.element;
    el.style.left = `${b.x}px`;
    el.style.top = `${b.y}px`;
    el.style.width = `${b.width}px`;
    el.style.height = `${b.height}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    this.scheduleWorkspaceStateSave();
  }

  // ─── PTY Events ──────────────────────────────────────────────────

  private setupPtyListeners(): void {
    listen<[number, number[]]>('pty-output', (event) => {
      const [sid, data] = event.payload;

      // Record bytes for profiler PTY throughput
      collector.recordPtyBytes(sid, data.length);

      // Detect standalone BEL character (\x07) for terminal bell sound.
      // Skip BEL when it appears as an OSC sequence terminator (e.g. \x1b]0;title\x07)
      // by checking that \x07 is not preceded by an active OSC/escape context.
      for (let i = 0; i < data.length; i++) {
        if (data[i] === 7) {
          // Look backwards for an ESC ] (OSC start) without a closing ST (\x1b\\)
          let inOsc = false;
          for (let j = i - 1; j >= 0; j--) {
            // Found ESC (0x1b) followed by ] (0x5d) = OSC start
            if (data[j] === 0x5d && j > 0 && data[j - 1] === 0x1b) {
              inOsc = true;
              break;
            }
            // Found another ESC or standalone BEL before finding OSC — stop looking
            if (data[j] === 0x1b || data[j] === 7) break;
          }
          if (!inOsc) {
            this.sound.play('terminal.bell');
            break; // One bell per output chunk is enough
          }
        }
      }

      // Check Quick Terminal first
      if (this.qtSessionId === sid && this.qtTerminal) {
        this.qtTerminal.terminal.write(new Uint8Array(data));
        return;
      }

      // Look up via session map (O(1) instead of linear scan)
      const loc = this.sessionMap.get(sid);
      if (loc) {
        const win = this.windows.get(loc.windowId);
        if (win) {
          // Drive the window's Wheel activity dot with output throughput.
          this.wheelRail?.pump(win.id, data.length);
          this.scheduleWheelItemRefresh(win);
          const tab = win.tabs.find((t) => t.id === loc.tabId);
          if (tab) {
            const pane = this.findPaneInTree(tab.paneTree, loc.paneId);
            if (pane) {
              pane.terminal?.write(new Uint8Array(data));
            }
          }
        }
        return;
      }

      // No route yet — backend reader emitted before spawn_pty's IPC reply
      // registered the sid. Buffer up to PENDING_PTY_OUTPUT_CAP bytes per sid.
      this.bufferPendingPtyOutput(sid, data);
    });

    listen<number>('pty-exit', (event) => {
      this.pendingPtyOutput.delete(event.payload);
      this.handlePtyExit(event.payload);
    });

    // ─── Progress Bar (OSC 9;4) ────────────────────────────────────
    listen<ProgressEvent>('pty-progress', (event) => {
      const { session_id: sid, state, progress } = event.payload;

      // Quick Terminal
      if (this.qtSessionId === sid) {
        this.progressGauge.handleProgress(sid, state, progress, null);
        return;
      }

      // Regular window: look up via session map
      const loc = this.sessionMap.get(sid);
      if (loc) {
        this.progressGauge.handleProgress(sid, state, progress, loc.windowId);
      }
    });
  }

  private handlePtyExit(sid: SessionId): void {
    if (this.handledExitedSessions.has(sid)) return;
    this.progressGauge.clearSession(sid);

    // Quick Terminal PTY exited — hide, clean up, recreate on next toggle
    if (this.qtSessionId === sid) {
      this.handledExitedSessions.add(sid);
      this.qtSessionId = null;
      this.sound.play('terminal.exit');
      this.destroyQuickTerminal();
      return;
    }

    // Look up which pane this session belongs to
    const loc = this.sessionMap.get(sid);
    if (!loc) {
      this.pendingExitedSessions.add(sid);
      return;
    }
    this.handledExitedSessions.add(sid);
    this.sessionMap.delete(sid);
    this.osc7BySession.delete(sid);

    const win = this.windows.get(loc.windowId);
    if (!win) return;

    this.sound.play('terminal.exit');

    // Find the tab and close the pane
    const tabIndex = win.tabs.findIndex((t) => t.id === loc.tabId);
    if (tabIndex < 0) return;
    const tab = win.tabs[tabIndex];
    const panes = this.collectPanes(tab.paneTree);

    if (panes.length === 1) {
      // Last pane in tab — close the tab
      if (win.tabs.length === 1) {
        // Last tab in window — close window
        const statusEl = this.findPtyStatus(win.element);
        if (statusEl) statusEl.textContent = 'pty // exited';
        this.closeWindow(win.id);
      } else {
        this.closeTabByIndex(win, tabIndex);
      }
    } else {
      // Close just this pane within the tab
      this.closePaneInTab(tab, loc.paneId, win);
    }
  }

  /**
   * For a regular window, the session whose OSC 9;4 progress it shows: the
   * active tab's focused pane.
   */
  private getWindowDisplaySession(windowId: WindowId): SessionId | null {
    const win = this.windows.get(windowId);
    if (!win) return null;
    const tab = win.tabs[win.activeTabIndex];
    if (!tab) return null;
    const focusedPane = this.findPaneInTree(tab.paneTree, tab.focusedPaneId);
    return focusedPane?.sessionId ?? null;
  }

  // ─── SSH Session Multiplexing ─────────────────────────────────────

  /**
   * Clone the SSH session from the focused pane into a new tab.
   * Detects the active SSH connection and spawns a new PTY that
   * piggybacks on the same connection via ControlMaster.
   */
  async cloneSshSession(): Promise<void> {
    const sessionId = this.getFocusedSessionId();
    if (sessionId === null) return;

    const win = this.focusedWindowId ? this.windows.get(this.focusedWindowId) : null;
    if (!win) return;

    try {
      // Detect SSH connection in the current terminal
      const info = await invoke<SshConnectionInfo | null>('detect_ssh_session', { sessionId });
      if (!info) {
        this.showNotification('No SSH session detected in focused terminal');
        return;
      }

      // Probe the remote CWD from the live SSH shell before we switch tabs.
      // This injects a command into the existing PTY and captures the output.
      const remoteCwd = await probeRemoteCwd(sessionId);

      // Create a new tab in the current window
      const tabId = nextTabId();

      // Create wrapper for the new tab's pane tree
      const sshWrapper = this.createTabWrapper(win.contentElement);
      const pane = this.createPane(sshWrapper);

      const tabEl = document.createElement('div');
      tabEl.className = 'krypton-tab';
      tabEl.dataset.tabId = tabId;
      const titleSpan = document.createElement('span');
      titleSpan.className = 'krypton-tab__title';
      titleSpan.textContent = `SSH ${info.user}@${info.host}`;
      tabEl.appendChild(titleSpan);

      const tab: Tab = {
        id: tabId,
        title: `SSH ${info.user}@${info.host}`,
        paneTree: { type: 'leaf', pane },
        focusedPaneId: pane.id,
        element: tabEl,
        contentWrapperEl: sshWrapper,
        sidePaneIds: [],
      };

      win.tabs.push(tab);
      win.activeTabIndex = win.tabs.length - 1;
      this.rebuildTabBar(win);
      this.showActiveTab(win);

      await this.nextFrame();
      this.fitWindow(win.id);

      // Wire input BEFORE spawn so xterm.js replies during shell startup are buffered.
      this.wirePaneInput(pane);
      // Spawn cloned SSH PTY with the probed remote CWD
      const newSessionId = await invoke<number>('clone_ssh_session', {
        sessionId,
        cols: pane.terminal!.cols,
        rows: pane.terminal!.rows,
        remoteCwd,
      });
      pane.sessionId = newSessionId;
      this.sessionMap.set(newSessionId, { windowId: win.id, tabId, paneId: pane.id });
      this.flushPendingPtyOutput(newSessionId, pane.terminal);
      this.flushPendingInput(pane);

      // Update titlebar
      const ptyStatus = this.findPtyStatus(win.element);
      if (ptyStatus) {
        ptyStatus.textContent = `SSH: ${info.user}@${info.host}`;
      }

      this.wireTitleSync(pane.terminal!, (styled) => {
        tab.title = styled;
        titleSpan.textContent = styled;
      });

      pane.terminal?.focus();
      this.sound.play('tab.create');
    } catch (e) {
      console.error('Failed to clone SSH session:', e);
      this.showNotification(`SSH clone failed: ${e}`);
    }
  }

  /**
   * Clone the SSH session from the focused pane into a new window.
   */
  async cloneSshSessionToNewWindow(): Promise<void> {
    const sessionId = this.getFocusedSessionId();
    if (sessionId === null) return;

    try {
      // Detect SSH connection
      const info = await invoke<SshConnectionInfo | null>('detect_ssh_session', { sessionId });
      if (!info) {
        this.showNotification('No SSH session detected in focused terminal');
        return;
      }

      // Probe the remote CWD from the live SSH shell before spawning
      const remoteCwd = await probeRemoteCwd(sessionId);

      // Create a new window (reuses createWindow's DOM setup)
      const newWindowId = await this.createWindow();
      const win = this.windows.get(newWindowId);
      if (!win) return;

      // Get the pane that was just created
      const activeTab = win.tabs[win.activeTabIndex];
      if (!activeTab) return;
      const pane = activeTab.paneTree.type === 'leaf' ? activeTab.paneTree.pane : null;
      if (!pane || pane.sessionId === null) return;

      // The createWindow already spawned a shell PTY — we need to replace it
      // with a cloned SSH session. Remove the old session from the map.
      const oldSessionId = pane.sessionId;
      this.sessionMap.delete(oldSessionId);

      // Spawn cloned SSH PTY with the probed remote CWD
      const newSessionId = await invoke<number>('clone_ssh_session', {
        sessionId,
        cols: pane.terminal!.cols,
        rows: pane.terminal!.rows,
        remoteCwd,
      });
      pane.sessionId = newSessionId;
      this.sessionMap.set(newSessionId, {
        windowId: newWindowId,
        tabId: activeTab.id,
        paneId: pane.id,
      });
      this.flushPendingPtyOutput(newSessionId, pane.terminal);

      // Update titlebar to show SSH info
      const ptyStatus = this.findPtyStatus(win.element);
      if (ptyStatus) {
        ptyStatus.textContent = `SSH: ${info.user}@${info.host}`;
      }
      this.paintWindowLabelFromEl(win.element, `ssh_${info.host}`);

      // Update tab title
      activeTab.title = `SSH ${info.user}@${info.host}`;
      const titleSpan = activeTab.element.querySelector('.krypton-tab__title');
      if (titleSpan) {
        titleSpan.textContent = activeTab.title;
      }
    } catch (e) {
      console.error('Failed to clone SSH session to new window:', e);
      this.showNotification(`SSH clone failed: ${e}`);
    }
  }

  /**
   * Show a brief notification toast. Falls through silently if the method
   * is not yet implemented (notifications are a nice-to-have).
   */
  private showNotification(message: string): void {
    console.warn(`[krypton] ${message}`);
    // A floating plate styled by `.krypton-toast` (window.css, spec 366).
    const toast = document.createElement('div');
    toast.className = 'krypton-toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    requestAnimationFrame(() => { toast.classList.add('krypton-toast--visible'); });
    setTimeout(() => {
      toast.classList.remove('krypton-toast--visible');
      setTimeout(() => toast.remove(), 200);
    }, 2500);
  }

  // ─── Window Title Helpers ─────────────────────────────────────────

  /**
   * Fetch the CWD for a PTY session and update the status element.
   * Called once after spawn and could be called periodically.
   */
  private async updateWindowCwd(
    sessionId: number,
    statusEl: HTMLElement,
  ): Promise<void> {
    try {
      const cwd = await invoke<string | null>('get_pty_cwd', { sessionId });
      if (cwd) {
        statusEl.textContent = abbreviatePath(cwd);
        const win = this.windows.get(statusEl.closest<HTMLElement>('.krypton-window')?.id ?? '');
        if (win) {
          this.syncStageProjectInitials(win);
          this.syncWheelItem(win);
        }
      }
    } catch {
      // Session may have exited — ignore
    }
  }

  /**
   * Find the pty-status element within a window's DOM.
   */
  private findPtyStatus(windowEl: HTMLElement): HTMLElement | null {
    return windowEl.querySelector('.krypton-window__pty-status');
  }

  /**
   * Find the label element within a window's DOM.
   */
  private findLabel(windowEl: HTMLElement): HTMLElement | null {
    return windowEl.querySelector('.krypton-window__label');
  }

  /** Session identity mark, dock-zoomed on the focused titlebar's right edge (spec 226). */
  private createLabelTail(): HTMLSpanElement {
    const tail = document.createElement('span');
    tail.className = 'krypton-window__label-tail';
    tail.setAttribute('aria-hidden', 'true');
    return tail;
  }

  /** Right-side titlebar cluster: tool HUD, PTY status, then the session mark. */
  private createTitlebarEnd(...children: HTMLElement[]): HTMLDivElement {
    const end = document.createElement('div');
    end.className = 'krypton-window__titlebar-end';
    for (const child of children) end.appendChild(child);
    return end;
  }

  private paintWindowLabel(label: HTMLElement, tail: HTMLElement, text: string): void {
    const parts = nextTitleLabel(text, tail.textContent ?? '');
    label.dataset.title = text;
    label.setAttribute('aria-label', text);
    label.textContent = parts.rest;
    tail.textContent = parts.tail;
    tail.hidden = parts.tail.length === 0;
    const win = this.windows.get(label.closest<HTMLElement>('.krypton-window')?.id ?? '');
    if (win) {
      this.syncStageProjectInitials(win, text);
      this.syncWheelItem(win, text);
    }
  }

  private paintWindowLabelFromEl(windowEl: HTMLElement, text: string): void {
    const label = this.findLabel(windowEl);
    const tail = windowEl.querySelector<HTMLElement>('.krypton-window__label-tail');
    if (label && tail) this.paintWindowLabel(label, tail, text);
  }


  // ─── Window Resize Handler ───────────────────────────────────────

  private setupResizeHandler(): void {
    this.workspace.addEventListener('wheel', (e: WheelEvent) => {
      if (this.layoutMode !== LayoutMode.Scroll) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest('.krypton-window, .krypton-workspace-footer')) return;
      e.preventDefault();
      this.scrollState.cameraX += e.deltaX + e.deltaY;
      this.relayoutScroll(window.innerWidth, window.innerHeight, false);
    }, { passive: false });

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    window.addEventListener('resize', () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        this.relayout();
        this.fitAll();
        // Reposition Quick Terminal if visible
        if (this.qtVisible) {
          this.positionQuickTerminal();
          if (this.qtTerminal && this.qtSessionId !== null) {
            this.qtTerminal.fitAddon.fit();
            invoke('resize_pty', {
              sessionId: this.qtSessionId,
              cols: this.qtTerminal.terminal.cols,
              rows: this.qtTerminal.terminal.rows,
            }).catch((e) => console.error('QT resize PTY failed:', e));
          }
        }
      }, 50);
    });
  }

  private nextFrame(): Promise<void> {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  private notifyFocusChange(): void {
    for (const cb of this.onFocusChangeCallbacks) {
      cb(this.focusedWindowId);
    }
    this.scheduleWorkspaceStateSave();
  }
}
