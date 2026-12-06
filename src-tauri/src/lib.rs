pub mod acp;
mod acp_install;
mod acp_lane_models;
mod acp_updates;
pub mod acp_wire;
mod backgrounds;
mod child_process;
mod commands;
mod computer_read_only;
mod config;
pub mod connected_computers;
pub mod control;
mod e2e;
mod e2e_web;
pub mod git;
pub mod harness_web;
pub mod hook_server;
pub mod hurl;
mod inline_remote;
pub mod journal;
pub mod knowledge;
pub mod lessons;
pub mod live_assist;
mod live_voice;
mod loopback_app;
pub mod music;
pub mod native_host;
pub mod pencil;
mod process_metrics;
mod prompt_history;
mod pty;
mod quick_search;
mod rails;
pub mod remote_harness;
mod review_excerpt;
mod review_threads;
mod session;
mod shell_integration;
pub mod sound;
pub mod ssh;
mod ssh_channel;
mod svg_fonts;
pub mod telegram;
pub mod termctrl_monitor;
pub mod theme;
pub mod ticket_bundle;
pub mod timeline;
pub mod timeline_conflicts;
mod trail;
pub mod usage;
pub mod usage_log;
pub mod util;
pub mod webview;
mod workspace_state;
pub mod xenon;

use std::sync::{Arc, Mutex, RwLock};
use tauri::Manager;

use crate::util::emit::EmitExt;

/// Reserve fds 0/1/2 with `/dev/null` when launched as a macOS GUI bundle.
///
/// When the app is started via Finder/Dock/launchd, stdin/stdout/stderr are
/// closed. Any subsequent `open(2)` (notably `posix_openpt` inside
/// `portable-pty::openpty`) returns the lowest free fd — i.e. 0, 1, or 2. The
/// PTY master end then occupies stderr; later `log::info!` / `tracing::warn!`
/// / `eprintln!` calls from Krypton or its deps write to fd 2, which is the
/// **master** side of a child shell's PTY. That looks to the slave (fish/zsh)
/// like keyboard input, and the shell tries to execute each log line as a
/// command. Reserving 0/1/2 with `/dev/null` forces `openpty` to allocate
/// fds ≥ 3 and keeps standard streams harmless.
#[cfg(unix)]
fn ensure_std_fds() {
    unsafe {
        let null = libc::open(c"/dev/null".as_ptr(), libc::O_RDWR);
        if null < 0 {
            return;
        }
        for target in 0..=2 {
            if libc::fcntl(target, libc::F_GETFD) == -1 {
                libc::dup2(null, target);
            }
        }
        if null > 2 {
            libc::close(null);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(unix)]
    ensure_std_fds();

    let pty_manager = Arc::new(pty::PtyManager::new());
    let pty_manager_for_poller = pty_manager.clone();

    // Load configuration from disk (creates default file if missing)
    let krypton_config = Arc::new(RwLock::new(config::load_config()));

    // Initialize theme engine (loads built-in themes)
    let theme_engine = Arc::new(theme::ThemeEngine::new());

    // Initialize sound engine
    let sound_engine: sound::SoundEngineState = Mutex::new(sound::SoundEngine::new());

    // Initialize hurl runner state
    let hurl_state = Arc::new(hurl::HurlState::default());

    // Initialize hook server state
    let hook_server = Arc::new(hook_server::HookServer::new());
    if let Ok(cfg) = krypton_config.read() {
        hook_server.acp_wire.apply_config(&cfg.acp_wire);
    }
    let control_server = Arc::new(control::ControlServer::default());
    let telegram_service = telegram::TelegramService::new(control_server.clone());

    // Initialize SSH manager
    let ssh_socket_dir = config::config_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("/tmp"))
        .join("ssh-sockets");
    let ssh_persist = krypton_config
        .read()
        .map(|cfg| cfg.ssh.control_persist)
        .unwrap_or(600);
    let ssh_manager = Arc::new(ssh::SshManager::new(ssh_socket_dir, ssh_persist));
    // Clean up stale sockets from previous runs
    ssh_manager.cleanup_sockets();
    let remote_harness_registry = Arc::new(remote_harness::RemoteHarnessRegistry::new());
    let connected_computers = Arc::new(connected_computers::ConnectedComputerManager::new());

    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app: &tauri::AppHandle, shortcut, event| {
                    use tauri_plugin_global_shortcut::{Code, ShortcutState};
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    match shortcut.key {
                        Code::KeyK => {
                            app.emit_or_log("prompt-dialog-requested", ());
                        }
                        Code::KeyS => {
                            app.emit_or_log("capture-requested", ());
                        }
                        #[cfg(target_os = "macos")]
                        Code::KeyI => {
                            if let Err(error) = live_assist::toggle_on_main(app) {
                                log::warn!("Live Assist toggle failed: {error}");
                            }
                        }
                        Code::Digit0 => {
                            // Panic recenter: recover an invisible/offscreen window.
                            let _ = live_assist::hide_on_main(app);
                            if let Some(w) = app.get_webview_window("main") {
                                recover_window(&w);
                            }
                        }
                        _ => {}
                    }
                })
                .build(),
        )
        .manage(pty_manager)
        .manage(krypton_config.clone())
        .manage(theme_engine)
        .manage(sound_engine)
        .manage(ssh_manager)
        .manage(remote_harness_registry)
        .manage(Arc::new(inline_remote::InlineRemoteManager::new()))
        .manage(connected_computers.clone())
        .manage(Arc::new(backgrounds::BackgroundManager::new()))
        .manage(hook_server.clone())
        .manage(hook_server.acp_wire.clone())
        .manage(control_server.clone())
        .manage(telegram_service.clone())
        .manage(hurl_state.clone())
        .manage(live_assist::LiveAssistState::default())
        .manage(live_voice::LiveVoiceState::default())
        .manage(quick_search::QuickSearchState::new())
        .manage(Arc::new(acp::AcpRegistry::new()))
        .manage(Arc::new(webview::WebviewRegistry::new()))
        .manage(Arc::new(process_metrics::MetricsSampler::new()))
        .manage(Arc::new(usage_log::UsageOutbox::new()))
        .manage(workspace_state::WorkspaceState::default())
        .manage(Arc::new(prompt_history::PromptHistoryStore::new()))
        .manage(Arc::new(e2e::E2eState::default()))
        .manage(Arc::new(rails::RailsState::default()))
        .manage(Arc::new(harness_web::HarnessWebProcess::default()))
        // MusicEngine is initialized in .setup() because it needs app_handle
        .invoke_handler(tauri::generate_handler![
            commands::spawn_pty,
            harness_web::harness_web_open,
            backgrounds::background_list,
            backgrounds::background_import,
            backgrounds::background_apply,
            backgrounds::background_rule_save,
            backgrounds::background_reset,
            backgrounds::background_remove,
            e2e::e2e_write_guides,
            e2e::e2e_status,
            e2e::e2e_run,
            e2e::e2e_rerun,
            e2e::e2e_cancel,
            e2e::e2e_find_run,
            trail::trail_begin,
            trail::trail_trust,
            trail::trail_run_repro,
            rails::rails_load,
            rails::rails_trust,
            rails::rails_run_check,
            rails::rails_cancel,
            rails::rails_record_run,
            rails::rails_history,
            rails::rails_record_check,
            rails::rails_check_runs,
            connected_computers::computer_list,
            connected_computers::computer_profile_save,
            connected_computers::computer_profile_delete,
            connected_computers::computer_reload,
            connected_computers::computer_connect,
            connected_computers::computer_disconnect,
            connected_computers::computer_lane_register,
            connected_computers::computer_approval_decide,
            commands::get_pty_cwd,
            commands::write_to_pty,
            commands::resize_pty,
            workspace_state::load_workspace_bootstrap,
            workspace_state::save_workspace_state,
            commands::get_config,
            commands::get_theme,
            commands::list_themes,
            commands::set_theme,
            commands::reload_config,
            commands::open_url,
            commands::list_lessons,
            commands::acp_wire_set_mode,
            commands::acp_wire_clear,
            commands::get_acp_wire_url,
            commands::get_foreground_process,
            commands::get_pty_secure_input,
            commands::get_java_stats,
            commands::find_java_pid,
            commands::find_java_server,
            commands::find_java_server_for_session,
            commands::find_java_server_by_cwd,
            commands::list_directory,
            commands::search_files,
            commands::stat_files,
            commands::usage_record,
            commands::usage_today,
            commands::usage_flush,
            commands::journal_append,
            commands::daily_note_build,
            commands::daily_write_path,
            commands::daily_read_path,
            commands::xenon_push,
            commands::xenon_status,
            commands::xenon_probe,
            commands::xenon_handoff_list,
            commands::xenon_handoff_fetch,
            commands::xenon_set_token,
            commands::read_vault_files,
            commands::read_file,
            commands::write_file,
            commands::create_harness_memory,
            commands::clear_harness_memory_lane,
            commands::handoff_bind,
            commands::handoff_unbind,
            commands::get_app_cwd,
            commands::list_harness_memory,
            commands::dispose_harness_memory,
            commands::acp_bus_reply,
            commands::acp_publish_telemetry,
            commands::acp_control_reply,
            commands::acp_control_publish,
            commands::live_assist_dispatch,
            commands::live_assist_toggle,
            commands::live_assist_hide,
            commands::live_assist_ready,
            commands::acp_collect_review_git_state,
            commands::collect_working_diff,
            commands::native_git_diff,
            commands::native_git_status,
            commands::git_log_page,
            commands::git_commit_diff,
            commands::git_panel_status,
            commands::git_panel_commit_context,
            commands::git_panel_stage,
            commands::git_panel_unstage,
            commands::git_panel_discard,
            commands::git_panel_commit,
            commands::knowledge_write_path,
            commands::knowledge_job_prepare,
            commands::knowledge_store,
            commands::knowledge_list,
            commands::review_thread_preview,
            commands::review_thread_create,
            commands::review_thread_reissue_guide,
            commands::review_thread_cancel_guide,
            commands::review_thread_list,
            commands::review_thread_read,
            commands::review_thread_save_draft,
            commands::review_thread_check,
            commands::review_thread_submit,
            commands::review_thread_mark_delivery,
            commands::review_thread_mark_guide,
            commands::working_diff_stat,
            commands::collect_reference_git_state,
            commands::list_harness_mcp_stats,
            commands::acp_cancel_pending_artifacts,
            commands::acp_revoke_artifact_feedback,
            commands::acp_refresh_artifact,
            commands::acp_list_harness_artifacts,
            commands::acp_cancel_pending_reviews,
            commands::acp_refresh_review,
            commands::list_review_bundles,
            commands::read_review_bundle,
            commands::write_review_response,
            commands::backup_review_response,
            commands::acp_set_lane_triage_equipped,
            hook_server::acp_save_issue_bindings,
            hook_server::acp_load_issue_bindings,
            hook_server::acp_save_active_ticket,
            hook_server::acp_load_active_ticket,
            hook_server::acp_store_command_manifest,
            ticket_bundle::acp_list_ticket_bundles,
            ticket_bundle::acp_create_ticket_bundle,
            ticket_bundle::acp_load_ticket_bundle,
            ticket_bundle::acp_append_ticket_note,
            ticket_bundle::acp_add_ticket_resource,
            ticket_bundle::acp_update_ticket_status,
            ticket_bundle::acp_update_ticket_github,
            ticket_bundle::acp_record_ticket_action,
            ticket_bundle::acp_set_ticket_worker,
            timeline::timeline_settings,
            timeline::timeline_set_enabled,
            timeline::timeline_pending_count,
            commands::save_temp_image,
            commands::read_image_file,
            commands::capture_screen,
            commands::get_env_var,
            commands::run_command,
            commands::run_shell,
            commands::kill_shell,
            commands::get_default_shell,
            commands::query_sqlite,
            prompt_history::harness_prompt_log,
            prompt_history::harness_word_corpus,
            svg_fonts::svg_font_faces,
            commands::set_ssh_remote_cwd,
            commands::detect_ssh_session,
            commands::clone_ssh_session,
            remote_harness::remote_harness_choices,
            remote_harness::remote_harness_connect,
            remote_harness::remote_harness_forward_memory,
            remote_harness::remote_harness_reconnect,
            remote_harness::remote_harness_request,
            remote_harness::remote_harness_disconnect,
            inline_remote::inline_remote_open,
            inline_remote::inline_remote_close,
            sound::sound_play,
            sound::sound_play_keypress,
            sound::sound_apply_config,
            sound::sound_load_pack,
            sound::sound_get_packs,
            music::music_load_dir,
            music::music_load_file,
            music::music_play,
            music::music_pause,
            music::music_stop,
            music::music_next,
            music::music_previous,
            music::music_play_index,
            music::music_seek,
            music::music_set_volume,
            music::music_toggle_repeat,
            music::music_toggle_shuffle,
            music::music_get_state,
            commands::set_agent_active,
            commands::get_hook_server_port,
            commands::loopback_url,
            commands::get_termctrl_monitor_url,
            commands::get_hurl_web_url,
            commands::get_e2e_web_url,
            commands::get_hook_server_config_snippet,
            telegram::telegram_get_status,
            telegram::telegram_set_enabled,
            telegram::telegram_set_rich_messages,
            telegram::telegram_set_token,
            telegram::telegram_remove_token,
            telegram::telegram_test_connection,
            telegram::telegram_add_user,
            telegram::telegram_remove_user,
            telegram::telegram_add_group,
            telegram::telegram_remove_group,
            telegram::telegram_start_pairing,
            telegram::telegram_cancel_pairing,
            telegram::telegram_accept_pairing,
            telegram::telegram_reject_pairing,
            session::session_create,
            session::session_append,
            session::session_load,
            session::session_continue_recent,
            session::session_list,
            hurl::list_hurl_files,
            hurl::hurl_read_env_file,
            hurl::hurl_run,
            hurl::hurl_cancel,
            hurl::hurl_save_cache,
            hurl::hurl_load_cached,
            hurl::hurl_clear_cache,
            hurl::hurl_load_sidebar_state,
            hurl::hurl_save_sidebar_state,
            quick_search::quick_search_warm_root,
            quick_search::quick_search_query,
            quick_search::quick_grep_query,
            quick_search::quick_search_record_pick,
            acp::acp_list_backends,
            acp::acp_spawn,
            acp::acp_list_instances,
            acp::acp_set_instance_owner,
            acp::computer_cli_available,
            acp::acp_initialize,
            acp::acp_set_mcp_servers,
            acp::acp_session_new,
            acp::acp_session_list,
            acp::acp_session_resume,
            acp::acp_session_load,
            acp::acp_set_lane_model,
            acp::acp_lane_effort,
            acp::acp_set_lane_effort,
            acp::acp_remember_lane_choice,
            acp::acp_set_session_mode,
            acp::acp_prompt,
            acp::acp_steer,
            acp::acp_omp_background_job_status,
            acp::acp_cancel,
            acp::acp_permission_response,
            acp::acp_ask_user_response,
            acp::acp_elicitation_response,
            acp::acp_fs_write_response,
            acp::acp_dispose,
            acp::acp_get_lane_metrics,
            acp::acp_background_task_status,
            acp::read_mcp_config_file,
            acp::acp_login_env,
            acp::write_cline_mcp_overlay,
            acp::remove_cline_mcp_overlay,
            acp::gc_cline_mcp_overlays,
            acp::prepare_cursor_mcp,
            acp::cleanup_cursor_mcp,
            acp_updates::acp_backend_updates,
            usage::usage_fetch_claude,
            usage::usage_fetch_codex,
            usage::usage_fetch_copilot,
            usage::usage_fetch_cursor,
            usage::usage_fetch_grok,
            live_voice::live_voice_signal,
            live_voice::live_voice_open_sideband,
            live_voice::live_voice_send,
            live_voice::live_voice_close,
            pencil::read_pencil_file,
            pencil::write_pencil_file,
            pencil::rename_pencil_file,
            pencil::scan_pencil_dir,
            webview::spawn_webview,
            webview::navigate_webview,
            webview::resize_webview,
            webview::set_webview_visible,
            webview::focus_webview,
            webview::close_webview,
            webview::webview_back,
            webview::webview_forward,
            webview::webview_reload,
            webview::forward_chord,
            webview::forward_action,
            webview::forward_title,
        ])
        .setup(move |app| {
            connected_computers.bind_app(app.handle().clone());
            // File logging is enabled in release too, so invisible-window and
            // similar post-mortem bugs are diagnosable from ~/Library/Logs/Krypton/.
            app.handle().plugin(
                tauri_plugin_log::Builder::default()
                    .clear_targets()
                    .target(tauri_plugin_log::Target::new(
                        tauri_plugin_log::TargetKind::LogDir { file_name: None },
                    ))
                    .level(log::LevelFilter::Info)
                    .build(),
            )?;
            acp::remove_retired_junie_overlays();

            // Size the window to cover the entire screen including menu bar and dock
            // (macOS fullscreen mode breaks transparency, so we manually set position/size)
            let window = app
                .get_webview_window("main")
                .expect("main window not found");

            apply_fullscreen_geometry(&window);
            let _ = window.set_always_on_top(true);
            let _ = window.set_always_on_top(false);

            // Register global shortcuts:
            //   Ctrl+Shift+S = screen capture
            //   Ctrl+Shift+0 = panic recenter (recover invisible/offscreen window)
            {
                use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
                app.handle()
                    .global_shortcut()
                    .register(Shortcut::new(
                        Some(Modifiers::CONTROL | Modifiers::SHIFT),
                        Code::KeyS,
                    ))
                    .unwrap_or_else(|e| log::warn!("Failed to register Ctrl+Shift+S: {e}"));
                // Panic-recenter shortcut. Quad-modifier (Cmd+Ctrl+Shift+0) is
                // used because the user's own global-shortcut tooling owns the
                // simpler Ctrl+Shift+0 combo.
                match app.handle().global_shortcut().register(Shortcut::new(
                    Some(Modifiers::META | Modifiers::CONTROL | Modifiers::SHIFT),
                    Code::Digit0,
                )) {
                    Ok(()) => log::info!("registered panic recenter: Cmd+Ctrl+Shift+0"),
                    Err(e) => log::warn!("Failed to register Cmd+Ctrl+Shift+0: {e}"),
                }
                #[cfg(target_os = "macos")]
                match app.handle().global_shortcut().register(Shortcut::new(
                    Some(Modifiers::CONTROL | Modifiers::SHIFT),
                    Code::KeyI,
                )) {
                    Ok(()) => log::info!("registered Live Assist: Ctrl+Shift+I"),
                    Err(e) => log::warn!("Failed to register Ctrl+Shift+I: {e}"),
                }
            }

            // Initialize sound engine with resource path and config
            {
                let resource_dir = util::resource_dir::resource_dir(app.handle())
                    .expect("failed to resolve resource directory");
                let sound_config = krypton_config.read().ok().map(|cfg| cfg.sound.clone());
                let sound_state = app.state::<sound::SoundEngineState>();
                let mut engine = sound_state
                    .lock()
                    .expect("sound engine lock poisoned at init");
                engine.init(resource_dir);
                if let Some(cfg) = sound_config {
                    engine.apply_config(cfg);
                }
            }

            // spec 214: the per-turn usage sender. One long-lived task woken by
            // every recorded turn; it idles on a heartbeat when there is
            // nothing to send, so an app with Xenon unconfigured costs nothing.
            {
                let outbox = app.state::<Arc<usage_log::UsageOutbox>>().inner().clone();
                let config = krypton_config.clone();
                tauri::async_runtime::spawn(usage_log::run_sender(outbox, config));
            }

            // Initialize music engine
            {
                let music_config = krypton_config
                    .read()
                    .ok()
                    .map(|cfg| cfg.music.clone())
                    .unwrap_or_default();
                let music_engine = music::MusicEngine::new(app.handle().clone(), &music_config);
                app.manage::<music::MusicEngineState>(std::sync::Mutex::new(music_engine));
            }

            // Start the loopback HTTP server (harness memory MCP, browser
            // surfaces, hurl/termctrl/acp-wire viewers, Claude hook endpoint)
            {
                let (server_enabled, server_port) = krypton_config
                    .read()
                    .map(|cfg| (cfg.loopback_server.enabled, cfg.loopback_server.port))
                    .unwrap_or((true, 8765));
                if server_enabled {
                    hook_server::start(
                        app.handle().clone(),
                        hook_server.clone(),
                        server_port,
                        hurl_state.clone(),
                        krypton_config.clone(),
                    );
                }
            }

            {
                let (enabled, control_port, cors_origins, install_native_host, native_browsers) =
                    krypton_config
                        .read()
                        .map(|cfg| {
                            (
                                cfg.acp_controller.enabled,
                                cfg.acp_controller.port,
                                cfg.acp_controller.cors_origins.clone(),
                                cfg.acp_controller.install_native_host,
                                cfg.acp_controller.native_host_browsers.clone(),
                            )
                        })
                        .unwrap_or((true, 8766, Vec::new(), true, vec!["chrome".to_string()]));
                if enabled {
                    control::start(
                        app.handle().clone(),
                        control_server.clone(),
                        control_port,
                        cors_origins,
                    );
                    // Zero-config browser-extension bridge: drop the native-messaging
                    // host manifest so the extension can fetch the control token
                    // without manual setup (doc 176). Best-effort.
                    if install_native_host {
                        native_host::install_manifests(&native_browsers);
                    }
                }
            }

            // Telegram is an app-managed transport over the same typed control
            // dispatcher. Attaching starts it only when its own setting and
            // credential are both present.
            telegram_service.attach(app.handle().clone());

            // Start process detection poller for context-aware extensions
            let poller_handle = app.handle().clone();
            let poller_config = krypton_config.clone();
            let poller_pty = pty_manager_for_poller;
            std::thread::spawn(move || {
                start_process_poller(poller_handle, poller_config, poller_pty);
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == live_assist::WINDOW_LABEL {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = live_assist::hide_on_main(window.app_handle());
                }
                return;
            }
            if window.label() != "main" {
                return;
            }
            let Some(webview) = window.app_handle().get_webview_window("main") else {
                return;
            };
            match event {
                tauri::WindowEvent::ScaleFactorChanged { .. } => {
                    log::info!("scale factor changed; reapplying fullscreen geometry");
                    apply_fullscreen_geometry(&webview);
                }
                tauri::WindowEvent::Focused(true) if window_is_offscreen(&webview) => {
                    log::warn!("window detected offscreen on focus; recentering");
                    apply_fullscreen_geometry(&webview);
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
                // Tear down ACP adapters synchronously on exit so their child
                // process groups (including MCP servers) don't outlive the app
                // and get reparented to launchd.
                let registry = app.state::<Arc<acp::AcpRegistry>>().inner().clone();
                let remote_registry = app
                    .state::<Arc<remote_harness::RemoteHarnessRegistry>>()
                    .inner()
                    .clone();
                let control = app.state::<Arc<control::ControlServer>>().inner().clone();
                app.state::<telegram::TelegramService>().shutdown();
                e2e::shutdown(app.state::<Arc<e2e::E2eState>>().inner());
                rails::shutdown(app.state::<Arc<rails::RailsState>>().inner());
                app.state::<Arc<harness_web::HarnessWebProcess>>()
                    .shutdown();
                app.state::<Arc<connected_computers::ConnectedComputerManager>>()
                    .shutdown();
                control.remove_descriptor();
                tauri::async_runtime::block_on(async move {
                    acp::dispose_all(&registry).await;
                    remote_registry.dispose_all().await;
                });
            }
        });
}

/// Apply fullscreen geometry to the main window, covering the current monitor.
///
/// Falls back from current → primary → first-available monitor, and finally to
/// a hardcoded 1440×900 default if no monitor is resolvable. Without the
/// fallback chain, `current_monitor()` returning `None` would leave the window
/// at its default (possibly zero-sized) rect, which is invisible on a
/// transparent, decorationless window.
fn apply_fullscreen_geometry(window: &tauri::WebviewWindow) {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .or_else(|| {
            window
                .available_monitors()
                .ok()
                .and_then(|v| v.into_iter().next())
        });

    if let Some(m) = monitor {
        let pos = m.position();
        let size = m.size();
        let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
            pos.x, pos.y,
        )));
        let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
            size.width,
            size.height,
        )));
        log::info!(
            "applied fullscreen geometry: pos=({},{}) size={}x{}",
            pos.x,
            pos.y,
            size.width,
            size.height
        );
    } else {
        let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
            0, 0,
        )));
        let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(1440, 900)));
        log::warn!("no monitor resolvable; applied fallback 1440x900 at (0,0)");
    }
}

/// Returns true if the window's rect does not intersect any available monitor.
fn window_is_offscreen(window: &tauri::WebviewWindow) -> bool {
    let Ok(pos) = window.outer_position() else {
        return false;
    };
    let Ok(size) = window.outer_size() else {
        return false;
    };
    let Ok(monitors) = window.available_monitors() else {
        return false;
    };
    if monitors.is_empty() {
        return false;
    }

    let wx = pos.x;
    let wy = pos.y;
    let ww = size.width as i32;
    let wh = size.height as i32;

    for m in monitors {
        let mp = m.position();
        let ms = m.size();
        let mw = ms.width as i32;
        let mh = ms.height as i32;
        let overlap_x = wx < mp.x + mw && mp.x < wx + ww;
        let overlap_y = wy < mp.y + mh && mp.y < wy + wh;
        if overlap_x && overlap_y {
            return false;
        }
    }
    true
}

/// Bring the window back to a visible, focused state. Invoked by the
/// Ctrl+Shift+0 "panic recenter" global shortcut — the user-facing escape
/// hatch when the window becomes invisible or stranded on a disconnected
/// monitor.
fn recover_window(window: &tauri::WebviewWindow) {
    log::info!("panic recenter: recovering window visibility");
    // Force a hide/show cycle: when WKWebView loses its surface layer after
    // sleep/wake, the window rect can still be valid (so window_is_offscreen
    // returns false) yet nothing renders. Hide+show forces the compositor to
    // reattach a surface. The always_on_top flicker mirrors the macOS focus
    // workaround used at startup.
    let _ = window.hide();
    let _ = window.show();
    let _ = window.unminimize();
    apply_fullscreen_geometry(window);
    let _ = window.set_always_on_top(true);
    let _ = window.set_always_on_top(false);
    let _ = window.set_focus();
}

// ─── Process Detection Poller ─────────────────────────────────────

/// Payload emitted as a `process-changed` Tauri event.
#[derive(Clone, serde::Serialize)]
struct ProcessChangedPayload {
    session_id: u32,
    process: Option<pty::ProcessInfo>,
    previous: Option<String>,
}

/// Poll all active PTY sessions for foreground process changes.
/// Emits `process-changed` events when a session's foreground process changes.
fn start_process_poller(
    app_handle: tauri::AppHandle,
    config: Arc<RwLock<config::KryptonConfig>>,
    pty_manager: Arc<pty::PtyManager>,
) {
    use std::collections::HashMap;
    use std::time::Duration;

    let mut last_known: HashMap<u32, Option<String>> = HashMap::new();

    loop {
        // Read current config for enabled state and poll interval
        let (enabled, poll_ms) = match config.read() {
            Ok(cfg) => (cfg.extensions.enabled, cfg.extensions.poll_interval_ms),
            Err(_) => (true, 500),
        };

        if !enabled {
            // Extensions disabled — sleep longer and clear state
            last_known.clear();
            std::thread::sleep(Duration::from_secs(2));
            continue;
        }

        // Get all active session IDs
        let session_ids = pty_manager.active_session_ids();

        // Clean up stale entries
        last_known.retain(|id, _| session_ids.contains(id));

        // Poll each session
        for &sid in &session_ids {
            let current = pty_manager.get_foreground_process(sid);
            let current_name = current.as_ref().map(|p| p.name.clone());

            let previous = last_known.get(&sid).cloned().flatten();

            // Only emit if the process name actually changed
            if current_name != last_known.get(&sid).cloned().flatten() {
                let payload = ProcessChangedPayload {
                    session_id: sid,
                    process: current,
                    previous: previous.clone(),
                };
                app_handle.emit_or_log("process-changed", &payload);
            }

            last_known.insert(sid, current_name);
        }

        std::thread::sleep(Duration::from_millis(poll_ms));
    }
}
