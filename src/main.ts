// Krypton — Application Entry Point
// Initializes the theme engine, compositor, input router, and which-key popup.

import '@xterm/xterm/css/xterm.css';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from './profiler/ipc';
import { Compositor } from './compositor';
import { InputRouter } from './input-router';
import { WhichKey } from './which-key';
import { CommandScope } from './command-palette';
import { PromptDialog } from './prompt-dialog';
import { syncNativeOutputMode } from './native-output/layer';
import { Mode } from './types';
import { FileScope, GrepScope, ProjectRoot } from './quick-file-search';
import { SearchPalette } from './search-palette';
import { QuickOverview } from './quick-overview';
import { loadConfig, type KryptonConfig } from './config';
import { FrontendThemeEngine } from './theme';
import { createGitDashboard } from './dashboards/git';
import { createOpenCodeDashboard } from './dashboards/opencode';
import { createCursorTrail } from './cursor-trail';
import { ClaudeHookManager } from './claude-hooks';
import { MusicPlayer } from './music';
import { WorkspaceFooter } from './workspace-footer';
import { BackendLinkProbe } from './backend-link';
import { installGlobalCopyOnSelect } from './copy-on-select';
import { getViewBus } from './view-bus';
import { startPtyBridge } from './pty-bridge';
import { startChromeSignals } from './chrome-signals';
import { startAcpControlBridge } from './acp/control-bridge';
import { checkBackendUpdates } from './acp/backend-updates';

interface CaptureResult {
  path: string;
  data: string;
}

async function main(): Promise<void> {
  const workspace = document.getElementById('krypton-workspace');
  if (!workspace) {
    console.error('Workspace element not found');
    return;
  }

  // Clear any static HTML windows (we'll create them dynamically)
  workspace.innerHTML = '';

  // Initialize theme engine — loads the active theme from backend and
  // sets CSS custom properties. Also starts listening for hot-reload events.
  const themeEngine = new FrontendThemeEngine();
  try {
    const theme = await themeEngine.init();
    console.log('[Krypton] Theme loaded:', theme.meta.display_name);
  } catch (e) {
    console.error('[Krypton] Failed to load theme, using CSS defaults:', e);
  }

  // Load configuration from backend
  let config;
  try {
    config = await loadConfig();
    console.log('[Krypton] Config loaded:', config);
  } catch (e) {
    console.error('[Krypton] Failed to load config, using defaults:', e);
  }

  // Global copy-on-select: any text selection in a DOM view auto-copies to
  // the clipboard. Editable elements and xterm canvases are skipped — the
  // terminal pane keeps its own xterm-side handler. See docs/0081-global-copy-on-select.md.
  installGlobalCopyOnSelect();

  // Initialize compositor
  const compositor = new Compositor(workspace);
  try { await compositor.initializeBackgrounds(); }
  catch (error) { console.warn('[Backgrounds] Initialization unavailable:', error); }

  // Connect theme engine to compositor (updates terminals on theme change)
  compositor.setThemeEngine(themeEngine);

  void listen<KryptonConfig>('config-changed', (event) => {
    compositor.applyHotReload(event.payload);
  });

  // ViewBus — pub/sub channel for cross-view state and intents.
  // Attached *before* applyConfig so the bus catches the first focus/relayout
  // signals emitted while the initial window is created. See docs/0105-view-protocol.md.
  const bus = getViewBus();
  compositor.attachToBus(bus);
  startChromeSignals(bus, compositor);
  try {
    await startAcpControlBridge(compositor);
  } catch (e) {
    console.error('[Krypton] Failed to start ACP control bridge:', e);
  }
  try {
    await startPtyBridge(bus, compositor, {
      onCwd: (sessionId, cwd, hostname) => {
        compositor.noteOsc7(sessionId, cwd, hostname);
        void invoke('set_ssh_remote_cwd', { sessionId, cwd, hostname })
          .catch(() => { /* ignore — ssh feature may be disabled */ });
      },
      onShellForeground: (viewId) => compositor.programStatus.dropTransient(viewId),
    });
  } catch (e) {
    console.error('[Krypton] Failed to start PTY bridge:', e);
  }

  // Apply config if loaded
  if (config) {
    compositor.applyConfig(config);
  }

  // Initialize input router
  const inputRouter = new InputRouter(compositor);

  // Apply hints config if loaded
  if (config) {
    inputRouter.hintController.applyConfig(config.hints);
  }

  // Wire the custom key handler so xterm.js yields control to InputRouter
  compositor.setCustomKeyHandler(inputRouter.customKeyHandler);

  // Search Palette (spec 349): Commands | Files | Grep tabs in one overlay.
  // Cmd+Shift+P opens it on Commands, Cmd+O on Files.
  const commandScope = new CommandScope(compositor);
  const projectRoot = new ProjectRoot(compositor);
  const searchPalette = new SearchPalette(
    {
      commands: commandScope,
      files: new FileScope(compositor, projectRoot),
      grep: new GrepScope(compositor, projectRoot),
    },
    compositor.soundEngine,
    () => inputRouter.exitSearchPalette(),
  );
  inputRouter.setSearchPalette(searchPalette);

  // Shared workspace footer: mode/focus/project status plus music segment.
  const workspaceFooter = new WorkspaceFooter({
    workspace,
    compositor,
    inputRouter,
    bus,
  });
  workspaceFooter.start();
  // spec 409: `[workspaces] status_bar` sets startup visibility, before the
  // first window so the first layout already reserves the right height.
  workspaceFooter.applyConfig(config?.workspaces?.status_bar ?? true);
  inputRouter.setWorkspaceFooter(workspaceFooter);
  commandScope.setWorkspaceFooter(workspaceFooter);
  // Keyboard overlay (spec 271) docks above the footer rail, or the screen edge
  // when hidden; layouts reserve the rail's height only while it shows (spec 409).
  compositor.setWorkspaceFooterVisible(workspaceFooter.isVisible);
  workspaceFooter.onVisibleChange((visible) => compositor.setWorkspaceFooterVisible(visible));

  // Initialize smart prompt dialog (Cmd+Shift+K → dispatch prompt to Claude tab)
  const promptDialog = new PromptDialog(compositor, () => inputRouter.exitPromptDialog());
  inputRouter.setPromptDialog(promptDialog);

  // Initialize the quick overview dialog (read-only peek modal; first consumer
  // is hint mode's filepath action — see docs/0210-quick-overview-dialog.md)
  const quickOverview = new QuickOverview(compositor, () => inputRouter.exitQuickOverview());
  inputRouter.setQuickOverview(quickOverview);

  // Global shortcut events emitted from Rust (Ctrl+Shift+K / Ctrl+Shift+S).
  // These fire even when Krypton is not focused.
  void listen('capture-requested', () => {
    if (compositor.getFocusedContentType() !== 'acp_harness') {
      void promptDialog.captureAndStage();
      return;
    }
    void (async (): Promise<void> => {
      try {
        const result = await invoke<CaptureResult | null>('capture_screen');
        if (result === null) return;
        compositor.stageCapturedImageOnFocusedContent({
          path: result.path,
          data: result.data,
          mimeType: 'image/png',
        });
      } catch (e) {
        console.error('[Krypton] capture_screen failed:', e);
      }
    })();
  });
  void listen('prompt-dialog-requested', async () => {
    if (promptDialog.isVisible) {
      promptDialog.close();
    } else {
      await getCurrentWindow().setFocus();
      inputRouter.enterPromptDialog();
    }
  });

  // Initialize dashboard manager and register built-in dashboards
  const dashboardManager = compositor.dashboardManager;
  inputRouter.setDashboardManager(dashboardManager);
  dashboardManager.register(createGitDashboard(compositor));
  dashboardManager.register(createOpenCodeDashboard(compositor));

  // Initialize music player
  const musicPlayer = new MusicPlayer();
  musicPlayer.setWorkspaceFooter(workspaceFooter);
  await musicPlayer.init(workspace, compositor);
  dashboardManager.register(musicPlayer.createDashboard());
  inputRouter.setMusicPlayer(musicPlayer);

  // Apply music config if loaded
  if (config?.music) {
    musicPlayer.applyConfig(config.music);
  }

  // spec 213: backend link indicator — a periodic authenticated probe of the
  // Xenon server, published to the ViewBus for the workspace footer. Without
  // it a dead server, a revoked token, and a healthy link are indistinguishable
  // until a `#push` fails.
  const backendLink = new BackendLinkProbe(bus);
  backendLink.setIntervalSecs(config?.xenon?.probe_interval_secs ?? 60);
  inputRouter.setBackendLinkProbe(backendLink);
  void backendLink.start();

  // Re-apply music config on hot-reload
  compositor.onConfigReload((newConfig) => {
    if (newConfig.music) {
      musicPlayer.applyConfig(newConfig.music);
    }
    // spec 409: acts only when `status_bar` itself changed.
    workspaceFooter.applyConfig(newConfig.workspaces?.status_bar ?? true);
    backendLink.setIntervalSecs(newConfig.xenon?.probe_interval_secs ?? 60);
    // `[xenon].enabled` / `base_url` are read per-probe in Rust, so one probe
    // now is all a hot-reload needs to reflect a config change in the footer.
    void backendLink.probeNow();
  });

  // Initialize which-key popup (shows available keys per mode)
  const whichKey = new WhichKey();
  inputRouter.onModeChange((mode, contentType, leaderKeys, layoutMode) => {
    whichKey.setMode(mode, contentType, leaderKeys, layoutMode);
    // spec 351: Selection/Hint paint on raw cells; Compositor reveals Raw cards' bars.
    syncNativeOutputMode({
      suspended: mode === Mode.Selection || mode === Mode.Hint,
      leader: mode === Mode.Compositor,
    });
  });

  // Surface unhandled promise rejections and uncaught errors in the console
  window.addEventListener('unhandledrejection', (e) => {
    console.error('[Krypton] Unhandled rejection:', e.reason);
  });
  window.addEventListener('error', (e) => {
    console.error('[Krypton] Uncaught error:', e.message || e.error);
  });

  // Initialize Claude Code hook integration
  const claudeHooks = new ClaudeHookManager();
  compositor.setClaudeHookManager(claudeHooks);
  claudeHooks.init().catch((e) => {
    console.warn('[Krypton] Claude hook integration unavailable:', e);
  });

  // A WebContent process can be replaced while the Rust backend and PTYs stay
  // alive. Rebuild from the backend-held snapshot instead of treating every
  // frontend bootstrap as a true application launch.
  try {
    const bootstrap = await compositor.loadWorkspaceBootstrap();
    if (bootstrap.lifecycle === 'reload') {
      const restored = await compositor.restoreWorkspace(bootstrap);
      console.info(
        `[Krypton] WebContent reload: reattached ${restored.reattachedSessions} PTY session(s), `
        + `${restored.lostContentViews} content view(s) require recovery`,
      );
      if (compositor.windowCount === 0) await compositor.createWindow();
      if (restored.missingSessions > 0 || restored.lostContentViews > 0) {
        console.warn(
          `[Krypton] WebContent reloaded: ${restored.reattachedSessions} PTY(s) reattached; `
          + `${restored.missingSessions + restored.lostContentViews} pane(s) could not be resumed.`,
        );
      }
    } else {
      console.info('[Krypton] Application startup: creating initial terminal');
      await compositor.createWindow();
    }
  } catch (e) {
    console.error('[Krypton] Workspace bootstrap failed; creating a fresh terminal:', e);
    await compositor.createWindow();
    console.warn('[Krypton] Workspace recovery failed; a fresh terminal was created.');
  }
  compositor.startWorkspacePersistence();
  // spec 322: once per launch, ask whether Grok/OMP are behind.
  void checkBackendUpdates();

  // Initialize cursor trail (rainbow flame effect on mouse + text cursor).
  // Disabled via [terminal] cursor_trail = false; hot-reload toggles it live.
  const cursorTrail = createCursorTrail();
  cursorTrail.setCompositor(compositor);
  if (config?.terminal.cursor_trail !== false) {
    cursorTrail.init();
  }
  compositor.onConfigReload((newConfig) => {
    cursorTrail.setEnabled(newConfig.terminal.cursor_trail);
  });

  // Play startup sound after first window is ready
  compositor.soundEngine.play('startup');

  // Diagnostic logging — remove after root cause is identified
  compositor.soundEngine.startDiagnostics();
}

main().catch(console.error);
