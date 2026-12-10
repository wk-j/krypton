// Krypton — Configuration
// TOML config parser with serde. Loads from ~/.config/krypton/krypton.toml,
// falls back to built-in defaults for any missing fields.

use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

/// Accept either a single string or an array of strings for `font.family`.
/// Normalizes to `Vec<String>` so the frontend always receives an array.
fn deserialize_font_family<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum StringOrVec {
        Single(String),
        Multiple(Vec<String>),
    }
    match StringOrVec::deserialize(deserializer)? {
        StringOrVec::Single(s) => Ok(vec![s]),
        StringOrVec::Multiple(v) => Ok(v),
    }
}

/// Top-level configuration.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct KryptonConfig {
    pub shell: ShellConfig,
    pub font: FontConfig,
    pub terminal: TerminalConfig,
    pub theme: ThemeConfig,
    pub quick_terminal: QuickTerminalConfig,
    pub workspaces: WorkspacesConfig,
    pub sound: SoundConfig,
    pub hints: HintsConfig,
    pub tabs: TabsConfig,
    pub shader: ShaderConfig,
    pub visual: VisualConfig,
    pub extensions: ExtensionsConfig,
    pub ssh: SshConfig,
    pub hooks: HooksConfig,
    pub fire: FireConfig,
    pub loopback_server: LoopbackServerConfig,
    pub acp_controller: AcpControllerConfig,
    pub harness_web: HarnessWebConfig,
    pub music: MusicConfig,
    pub agent: AgentConfig,
    pub inline_ai: InlineAiConfig,
    pub native_output: NativeOutputConfig,
    pub vault: VaultConfig,
    pub hurl: HurlConfig,
    pub pencil: PencilConfig,
    pub acp_harness: AcpHarnessConfig,
    pub acp_wire: AcpWireConfig,
    pub xenon: XenonConfig,
    pub usage_log: UsageLogConfig,
    pub daily_note: DailyNoteConfig,
    pub keyboard_overlay: KeyboardOverlayConfig,
    pub knowledge: KnowledgeConfig,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct HurlConfig {
    /// Absolute path to the `hurl` binary. If empty, Krypton resolves it from
    /// PATH (then via a login shell on macOS).
    pub binary_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ShellConfig {
    pub program: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct FontConfig {
    #[serde(deserialize_with = "deserialize_font_family")]
    pub family: Vec<String>,
    pub size: f64,
    pub line_height: f64,
    pub ligatures: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TerminalConfig {
    pub scrollback_lines: u32,
    pub cursor_style: String,
    pub cursor_blink: bool,
    pub cursor_trail: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ThemeConfig {
    pub name: String,
    pub colors: ThemeColors,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ThemeColors {
    pub foreground: Option<String>,
    pub background: Option<String>,
    pub cursor: Option<String>,
    pub selection: Option<String>,
    pub black: Option<String>,
    pub red: Option<String>,
    pub green: Option<String>,
    pub yellow: Option<String>,
    pub blue: Option<String>,
    pub magenta: Option<String>,
    pub cyan: Option<String>,
    pub white: Option<String>,
    pub bright_black: Option<String>,
    pub bright_red: Option<String>,
    pub bright_green: Option<String>,
    pub bright_yellow: Option<String>,
    pub bright_blue: Option<String>,
    pub bright_magenta: Option<String>,
    pub bright_cyan: Option<String>,
    pub bright_white: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct QuickTerminalConfig {
    pub width_ratio: f64,
    pub height_ratio: f64,
    pub backdrop_blur: u32,
    pub animation: String,
    pub shell: String,
    pub cwd: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct WorkspacesConfig {
    pub startup: String,
    pub default_layout: String,
    pub gap: u32,
    pub padding: u32,
    pub resize_step: u32,
    pub move_step: u32,
    pub resize_step_large: u32,
    pub move_step_large: u32,
    pub scroll: ScrollLayoutConfig,
    /// Show the workspace status bar at startup. Leader `Shift+B` toggles it
    /// at runtime (not persisted); Reload Config applies it only when this
    /// value changes (spec 409).
    pub status_bar: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ScrollLayoutConfig {
    pub default_column_width: f64,
    pub default_window_height: f64,
    pub preset_column_widths: Vec<f64>,
    pub center_focused_column: String,
    pub always_center_single_column: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SoundConfig {
    pub enabled: bool,
    pub volume: f64,
    pub pack: String,
    /// Keyboard type for keypress sounds.
    /// Options: "cherry-mx-blue", "cherry-mx-red", "cherry-mx-brown",
    /// "topre", "buckling-spring", "membrane", "none"
    pub keyboard_type: String,
    /// Volume multiplier for keypress sounds (0.0–1.0)
    pub keyboard_volume: f64,
    /// Per-event overrides. Values can be:
    /// - boolean (true = use master volume, false = disabled)
    /// - float (0.0–1.0 = custom volume for this event)
    ///
    /// Represented as `serde_json::Value` to support both bool and float.
    pub events: std::collections::HashMap<String, serde_json::Value>,
}

impl Default for SoundConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            volume: 0.5,
            pack: "deep-glyph".to_string(),
            keyboard_type: "cherry-mx-brown".to_string(),
            keyboard_volume: 1.0,
            events: std::collections::HashMap::new(),
        }
    }
}

// ─── Hints ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct HintsConfig {
    pub alphabet: String,
    pub rules: Vec<HintRule>,
    /// What selecting a `filepath` hint does: peek in the Quick Overview
    /// dialog (default) or open the file in an editor tab directly.
    pub file_action: HintFileAction,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HintFileAction {
    #[default]
    Peek,
    Editor,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HintRule {
    pub name: String,
    pub regex: String,
    pub action: HintAction,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum HintAction {
    Copy,
    Open,
    Paste,
}

fn default_true() -> bool {
    true
}

impl Default for HintsConfig {
    fn default() -> Self {
        Self {
            alphabet: "asdfghjklqweruiop".to_string(),
            rules: vec![
                HintRule {
                    name: "url".to_string(),
                    regex: r#"https?://[^\s<>"\x60{}()\[\]]+(?:\([^\s<>"\x60{}()\[\]]*\))*[^\s<>"\x60{}()\[\]]*"#.to_string(),
                    action: HintAction::Open,
                    enabled: true,
                },
                HintRule {
                    name: "filepath".to_string(),
                    regex: r"~?/?(?:[\w@.\-]+/)+[\w@.\-]+".to_string(),
                    action: HintAction::Copy,
                    enabled: true,
                },
                HintRule {
                    name: "email".to_string(),
                    regex: r"[\w.+\-]+@[\w.\-]+\.[a-zA-Z]{2,}".to_string(),
                    action: HintAction::Copy,
                    enabled: true,
                },
            ],
            file_action: HintFileAction::Peek,
        }
    }
}

// ─── Shader ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ShaderConfig {
    pub enabled: bool,
    pub preset: String,
    pub intensity: f64,
    pub animate: bool,
    pub fps_cap: u32,
}

impl Default for ShaderConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            preset: "none".to_string(),
            intensity: 0.5,
            animate: true,
            fps_cap: 30,
        }
    }
}

// ─── Tabs ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TabsConfig {
    /// Show the tab bar even when there is only one tab
    pub always_show_tabbar: bool,
    /// Default direction for pane splits ("vertical" or "horizontal")
    pub default_split: String,
    /// Close window when the last tab is closed
    pub close_window_on_last_tab: bool,
}

impl Default for TabsConfig {
    fn default() -> Self {
        Self {
            always_show_tabbar: false,
            default_split: "vertical".to_string(),
            close_window_on_last_tab: true,
        }
    }
}

// ─── Visual ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct VisualConfig {
    /// 3D perspective depth in pixels. Higher = subtler effect. 0 = disabled.
    pub perspective_depth: u16,
    /// X-axis tilt angle in degrees (top/bottom). 0 = no tilt.
    #[serde(alias = "perspective_tilt")]
    pub perspective_tilt_x: f64,
    /// Y-axis tilt angle in degrees (left/right). 0 = no tilt.
    pub perspective_tilt_y: f64,
    /// Window backdrop opacity (0.0 = fully transparent, 1.0 = fully opaque).
    /// Controls the alpha channel of terminal window backgrounds.
    pub opacity: f64,
    /// Window backdrop blur radius in pixels. 0 = no blur.
    /// Controls the CSS backdrop-filter blur on terminal windows.
    pub blur: u32,
    /// Top-line glow brightness boost. 0.0 = off, 0.8 = default, higher = stronger.
    /// Controls the brightness() filter on the glow overlay (added to 1.0).
    pub glow_intensity: f64,
    /// Show the accent-colored outline around terminal windows. false = hidden.
    pub window_border: bool,
    /// Show the centred progress ring while a program reports OSC 9;4 busy
    /// (state 3). false = hidden; other progress states still show (spec 364).
    /// Applies to the ring only; the header band shows busy regardless.
    pub progress_gauge_working: bool,
    /// Where OSC 9;4 progress is drawn: the header band, the centre ring, or
    /// both (spec 390).
    pub progress_display: ProgressDisplay,
}

/// `[visual] progress_display` — which surface draws OSC 9;4 progress (spec 390).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ProgressDisplay {
    /// The header band under the titlebar fills to the percentage.
    #[default]
    Band,
    /// The centred ring behind the terminal text (spec 18).
    Ring,
    /// Band and ring together.
    Both,
}

impl Default for VisualConfig {
    fn default() -> Self {
        Self {
            perspective_depth: 800,
            perspective_tilt_x: 2.0,
            perspective_tilt_y: 0.0,
            opacity: 0.5,
            blur: 12,
            glow_intensity: 0.8,
            window_border: true,
            progress_gauge_working: true,
            progress_display: ProgressDisplay::Band,
        }
    }
}

// ─── Keyboard Overlay (spec 271) ───────────────────────────────────

/// Read-only on-screen keyboard with wireframe hands, docked center-bottom of
/// the workspace screen. Mirrors the "Keyboard study: ghost hands" artifact.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct KeyboardOverlayConfig {
    /// Show the overlay at startup. Leader `Shift+K` toggles it at runtime.
    pub enabled: bool,
    /// Key label set: "auto" (follows typed script, us <-> th), "us", "de", "th".
    pub layout: String,
    /// Keyboard width as a fraction of the workspace width (0.2–0.8). The
    /// mouse pad adds to it; the whole overlay is capped at the workspace width.
    pub width_ratio: f64,
    /// Whole-overlay alpha (0.1–1.0).
    pub opacity: f64,
    /// Hide keys while a terminal password prompt has echo off.
    pub mask_secure_input: bool,
    /// After 5 s idle, the hands play demo phrases (visual only, never typed).
    pub idle_ghost: bool,
    /// Draw a mouse right of the keyboard; the right hand grips it while the
    /// pointer moves and lights its buttons on click.
    pub mouse: bool,
}

impl Default for KeyboardOverlayConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            layout: "auto".to_string(),
            width_ratio: 0.36,
            opacity: 0.7,
            mask_secure_input: true,
            idle_ghost: false,
            mouse: true,
        }
    }
}

// ─── Extensions ────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ExtensionsConfig {
    /// Master toggle for context-aware extensions
    pub enabled: bool,
    /// How often to poll the foreground process of each PTY session (milliseconds)
    pub poll_interval_ms: u64,
}

impl Default for ExtensionsConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            poll_interval_ms: 500,
        }
    }
}

// ─── SSH ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SshConfig {
    /// Master toggle for SSH session multiplexing
    pub enabled: bool,
    /// Seconds to keep a ControlMaster alive after the last client disconnects
    pub control_persist: u64,
    /// Default target for clone action: "tab" or "window"
    pub clone_target: String,
}

impl Default for SshConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            control_persist: 600,
            clone_target: "tab".to_string(),
        }
    }
}

// ─── Hooks ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct HooksConfig {
    /// Ingest Claude Code hook events on `POST /hook`. This gates that one
    /// endpoint only; the server hosting it is `[loopback_server]`. Read per
    /// request, so Reload Config applies it without a restart.
    pub enabled: bool,
}

impl Default for HooksConfig {
    fn default() -> Self {
        Self { enabled: true }
    }
}

// ─── Program-status fire (specs 0362, 0363) ────────────────────────

/// One fire look (spec 0363). Every key is optional: `[fire.<state>]` falls
/// back to `[fire]`, then to the built-in look. Ranges and colour validity are
/// checked in the frontend (`src/fire.ts`), never here.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FireLook {
    /// Flame height multiplier; 1 = the spec 0362 look. Clamped to 0.25..3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    /// Brightness multiplier. Clamped to 0.1..2.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intensity: Option<f64>,
    /// Animation speed multiplier. Clamped to 0.25..4.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<f64>,
    /// CSS colours; unset falls back to the `krypton-fire-*` theme tokens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub low: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hot: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct FireConfig {
    /// OSC 7501 program states that set a terminal window on fire:
    /// "working", "blocked", "error", "done". Empty (the default) = off.
    /// Unknown values are dropped by the frontend with a warning.
    pub on: Vec<String>,
    /// `[fire]` look keys shared by every state.
    #[serde(flatten)]
    pub look: FireLook,
    /// `[fire.<state>]` overrides, key by key.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub working: Option<FireLook>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<FireLook>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<FireLook>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done: Option<FireLook>,
}

// ─── Loopback server ───────────────────────────────────────────────

/// The one loopback HTTP host (`hook_server.rs`). It serves the harness
/// memory MCP endpoint, every browser surface (dashboard, gallery, docs,
/// journal, reviews, analyses, commands, tools), the hurl / termctrl /
/// acp-wire viewers, artifact and doc feedback, and the Claude Code `/hook`
/// endpoint. With it off, ACP lanes run without `krypton-harness-memory` and
/// no `#`-command surface can open.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct LoopbackServerConfig {
    /// Start the loopback server at launch. Load-time only; restart Krypton
    /// after changing it.
    pub enabled: bool,
    /// Port to listen on. Defaults to 8765; 0 requests an ephemeral port. If a
    /// configured nonzero port is busy, startup falls back to an ephemeral port.
    pub port: u16,
}

impl Default for LoopbackServerConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            port: 8765,
        }
    }
}

/// `[harness_web]` — the Harness Web proxy (spec 410). Krypton starts
/// `krypton-web` on first use (`Leader W`); it needs `[acp_controller]` enabled.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct HarnessWebConfig {
    /// Loopback port for the page. Defaults to 8767; 0 requests an ephemeral
    /// port, and a busy nonzero port falls back to one. Load-time only.
    pub port: u16,
}

impl Default for HarnessWebConfig {
    fn default() -> Self {
        Self { port: 8767 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AcpControllerConfig {
    /// Start the authenticated local `kryptonctl` control endpoint at launch.
    pub enabled: bool,
    /// Fixed loopback port for the control API so external clients (e.g. a
    /// browser extension) have a stable, bindable URL instead of a random port.
    /// On bind conflict the server falls back to an OS-assigned ephemeral port.
    /// `0` = always auto-assign. See doc 175 / 176.
    pub port: u16,
    /// Exact browser origins allowed to call the control API directly (CORS).
    /// Empty = no CORS headers emitted (proxy-only mode, the secure default);
    /// a browser app must reach the API through its own server-side proxy.
    /// Never use `"*"`. Example: `["http://localhost:5173"]`. See doc 175.
    pub cors_origins: Vec<String>,
    /// Write the Chrome Native Messaging host manifest on launch so the browser
    /// extension can fetch the control token with zero setup. See doc 176.
    pub install_native_host: bool,
    /// Which browsers' `NativeMessagingHosts` dirs to target when installing the
    /// host manifest: any of `chrome`, `chromium`, `edge`, `brave`.
    pub native_host_browsers: Vec<String>,
}

impl Default for AcpControllerConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            port: 8766,
            cors_origins: Vec::new(),
            install_native_host: true,
            native_host_browsers: vec!["chrome".to_string()],
        }
    }
}

// ─── Xenon resource server ─────────────────────────────────────────

/// Publishing target for harness-generated resources (spec 212). The bearer
/// token is deliberately absent: it lives in the OS credential vault under
/// service `com.krypton.xenon`, keyed by `base_url` (ADR-0015's pattern).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct XenonConfig {
    /// Master switch. While false, `#push` is inert.
    pub enabled: bool,
    /// Server root, e.g. `https://xenon.example.com`. Empty = unconfigured.
    pub base_url: String,
    /// Project slug override. Empty derives `<owner>.<repo>` from the git
    /// remote, falling back to a path-derived name. Must be a single path
    /// segment — the server addresses projects with one.
    pub project: String,
    /// Which kinds a bare `#push` covers; empty means all of them.
    ///
    /// Listing `review` also publishes a Board on first registration. Listing
    /// `attention` publishes a flag when raised, because the flag has no on-disk
    /// form. Later review edits and all other kinds stay manual.
    pub auto_push: Vec<String>,
    /// spec 213: how often the workspace footer's backend-link segment probes
    /// the server, in seconds. `0` disables the interval, leaving the segment
    /// to update only on `⌘P X` and after a `#push`.
    pub probe_interval_secs: u64,
}

impl Default for XenonConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: String::new(),
            project: String::new(),
            auto_push: Vec::new(),
            // Frequent enough that a link fault is noticed within a minute,
            // rare enough that an idle workspace is not a chatty client.
            probe_interval_secs: 60,
        }
    }
}

// ─── LLM usage log (spec 214) ──────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct UsageLogConfig {
    /// Master switch for recording per-turn token statistics at all.
    pub enabled: bool,
    /// Stream recorded turns to Xenon as they happen. Needs `[xenon].enabled`
    /// and a stored token; without either, rows still accumulate locally and
    /// upload once Xenon is configured.
    ///
    /// This is deliberately NOT an `[xenon].auto_push` entry. That list is for
    /// resource kinds whose default is manual and whose automation is a
    /// per-user opt-in; usage inverts it — streaming is the definition of the
    /// feature and this is the opt-*out* (ADR-0019).
    pub publish: bool,
    /// Local `.krypton/usage/<date>.jsonl` files older than this are deleted at
    /// startup. `0` disables pruning.
    pub retain_days: u64,
}

impl Default for UsageLogConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            publish: true,
            // Long enough to answer "what did last quarter cost" from the local
            // log alone; short enough that the directory never becomes a thing
            // anyone has to manage.
            retain_days: 90,
        }
    }
}

// ─── Developer daily note (spec 223) ───────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DailyNoteConfig {
    /// Master switch for journal capture. Off means no rows are appended; a
    /// note can still be composed from usage, git, reviews, and artifacts.
    pub enabled: bool,
    /// `.krypton/journal/<date>.jsonl` files older than this are deleted at
    /// startup. `0` disables pruning. Rendered `.md` notes are never pruned —
    /// they are the record, the jsonl is only its input.
    pub retain_days: u64,
    /// Where rendered notes go. Relative to the project root unless absolute,
    /// which is how notes land directly in an Obsidian vault.
    pub output_dir: String,
    /// Absolute paths to other projects also summarised in the note. Explicit
    /// rather than a machine-wide scan: a daily note should not depend on what
    /// else happens to be on disk.
    pub extra_projects: Vec<String>,
}

impl Default for DailyNoteConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            // Longer than the usage log's 90: the journal is the only prose
            // record of a day, and prose is what you want a year later.
            retain_days: 400,
            output_dir: ".krypton/journal".to_string(),
            extra_projects: Vec::new(),
        }
    }
}

// ─── Knowledge explainers (spec 375) ───────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct KnowledgeConfig {
    /// Where commit explainers (`<repo>-<sha7>.md`) are written. Absolute or
    /// `~/`; may point into an Obsidian vault. Shared by every repo.
    pub dir: String,
    /// ACP backend that runs the background Commit Browser explainer (spec 376).
    pub backend: String,
    /// Model id for the explainer agent.
    pub model: String,
    /// Session mode for the explainer agent.
    pub mode: String,
    /// Max concurrent explainer jobs (clamped to 1–4 by the frontend).
    pub parallel: u32,
}

impl Default for KnowledgeConfig {
    fn default() -> Self {
        Self {
            dir: "~/.config/krypton/knowledge".to_string(),
            backend: "codex".to_string(),
            model: "gpt-6.1-sol[high]".to_string(),
            mode: "workspace-write".to_string(),
            parallel: 2,
        }
    }
}

// ─── Music ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MusicConfig {
    /// Master toggle for the music player
    pub enabled: bool,
    /// Default volume (0.0–1.0)
    pub volume: f64,
    /// Default directory to scan for MP3 files
    pub directory: String,
    /// Enable Circuit Trace background visualizer
    pub visualizer: bool,
    /// Background canvas opacity (0.0–1.0)
    pub visualizer_opacity: f64,
}

impl Default for MusicConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            volume: 0.7,
            directory: "~/Music".to_string(),
            visualizer: true,
            visualizer_opacity: 0.18,
        }
    }
}

// ─── Agent ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentConfig {
    /// Name of the active model preset
    pub active: String,
    /// Named model presets
    pub models: Vec<AgentModelConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentModelConfig {
    /// Unique preset name, e.g. "zai", "ollama-gemma4"
    pub name: String,
    /// Provider identifier: "zai", "ollama", "openai", "anthropic", etc.
    pub provider: String,
    /// Model identifier: "glm-4.7", "gemma4:latest", "gpt-4o", etc.
    pub model: String,
    /// API endpoint URL
    pub base_url: String,
    /// Environment variable name for the API key (empty = no key needed)
    pub api_key_env: String,
    /// Model's context window size in tokens
    pub context_window: u32,
    /// Maximum output tokens
    pub max_tokens: u32,
    /// Whether this model supports image input (vision)
    #[serde(default)]
    pub vision: bool,
}

/// `[inline_ai]` — the ACP backend behind the terminal's `Cmd+K` overlay
/// (spec 333). No API key: the backend CLI's own login authenticates it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct InlineAiConfig {
    /// ACP backend id, from the same id space as `acp_list_backends`.
    pub backend: String,
    /// Model id/alias applied after `session/new`; empty keeps the default.
    pub model: String,
    /// Agent-side session mode applied after `session/new`; empty keeps the
    /// backend's own. `default` makes Claude ask before any state-changing
    /// command, which the inline permission fence then declines.
    pub mode: String,
    /// spec 334: attach the pane snapshot (selection, last command + output,
    /// screen tail; secrets redacted) to the first prompt of each `Cmd+K`.
    pub context: bool,
    /// spec 335: watch a command accepted from `Cmd+K` and, when it fails,
    /// ask the same conversation for a corrected command.
    pub follow_up: bool,
    /// spec 336: in an SSH pane, give `Cmd+K` the `host_exec` tool so it can
    /// run read-only checks on that host over a separate SSH channel.
    pub remote_checks: bool,
}

impl Default for InlineAiConfig {
    fn default() -> Self {
        Self {
            backend: "claude".to_string(),
            model: "haiku".to_string(),
            mode: "default".to_string(),
            context: true,
            follow_up: true,
            remote_checks: true,
        }
    }
}

/// `[native_output]` — native cards painted over a shell command's output
/// (spec 351). `default_view` (`native` | `raw`) is validated in the
/// frontend, so an unknown value falls back there rather than failing the
/// whole config load.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct NativeOutputConfig {
    /// `false`: no native cards.
    pub enabled: bool,
    /// View new cards open in: `native` or `raw`.
    pub default_view: String,
}

impl Default for NativeOutputConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            default_view: "native".to_string(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct VaultConfig {
    /// Default vault path (single-vault config).
    pub path: String,
    /// Named vault entries — populates the multi-vault picker UI.
    pub paths: Vec<VaultEntry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct VaultEntry {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PencilConfig {
    /// Directory scanned by the Pencil picker. Tilde-expanded at use time.
    pub dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AcpHarnessConfig {
    pub idle_flash_sound: bool,
    pub memory_footer: bool,
    /// spec 252: fading letter afterimage on the harness composer prompt.
    pub composer_bloom: bool,
    /// Afterimage duration in milliseconds. Prototype range 180–700; default 320.
    pub composer_bloom_ms: u32,
    /// How many inserted graphemes receive an afterimage on one paste. Prototype range 1–12; default 5.
    pub composer_bloom_trail: u32,
    /// spec 285: ghost-text word completion in the harness composer. Prompts are
    /// logged to the shared prompt history regardless of this flag.
    pub word_autocomplete: bool,
    /// Optional SSH targets for remote ACP Harnesses. Connection/auth details
    /// stay in the user's OpenSSH config; Krypton stores only the alias and
    /// absolute remote project directory.
    pub remote_profiles: Vec<RemoteHarnessProfile>,
    /// Per-backend model selection. Keyed by backend id (`opencode`,
    /// `claude`, `codex`, `cursor`, `cline`, `fx`). `active` is the
    /// model applied to the lane: OpenCode and fx
    /// via `session/set_config_option`, and any ACP-native backend that advertises
    /// model state in `session/new` (verified: `claude`) via a post-`session/new`
    /// `session/set_model` (sent verbatim so aliases like `opus`/`sonnet`
    /// resolve adapter-side; a failure is non-fatal — the lane keeps the agent
    /// default). `models` is an informational allow-list shown in the UI; it is
    /// not enforced and is not the model discovery source. Backends that do not
    /// advertise model state yet (Cursor, OMP, Pi, Grok, Cline) are accepted but
    /// ignored at spawn — the entry only drives the model chip; they auto-enable
    /// if/when their adapter advertises model state. `active` is snapshotted at
    /// spawn: editing it takes effect only on the next spawn/`#new`/`#new!`/lane
    /// restart, never on a live lane (respawn-to-apply).
    pub lane_models: HashMap<String, LaneModelConfig>,
    /// spec 306: cheap-model turn sidecar. Defaults every assist task inherits,
    /// plus per-task overrides keyed by the task id (`follow-up`). Krypton
    /// holds no task knowledge: unknown scalar keys inside a task table flow to
    /// the frontend untouched as that task's `options`.
    #[serde(default)]
    pub assist: AcpHarnessAssistConfig,
    /// spec 337: the per-harness Rails verifier (check step + headless judge).
    #[serde(default)]
    pub rails: AcpHarnessRailsConfig,
}

/// `[acp_harness.rails]` — spec 337. Like `assist`, `mode` and the numeric
/// ranges are validated and clamped in the frontend (`src/acp/rails/config.ts`),
/// never here, so a bad value degrades instead of failing the config load.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AcpHarnessRailsConfig {
    /// `off` | `manual` | `auto`. `auto` still needs a trusted manifest.
    pub mode: String,
    /// ACP backend id the judge step spawns (`claude`, `codex`, …).
    pub backend: String,
    /// ACP model id or alias for the judge; empty keeps the backend default.
    pub model: String,
    /// Judge-step deadline. Clamped to 10_000..180_000 in the frontend.
    pub timeout_ms: u64,
    /// Judge payload cap. Clamped to 4_000..80_000.
    pub max_input_chars: u32,
    /// Quiet time after a lane goes idle before a run. Clamped to 1_000..60_000.
    pub debounce_ms: u64,
    /// spec 339: shortest time from the newest recorded run's start to the next
    /// auto run's start; `0` = off. Clamped to 0..3_600_000.
    pub min_interval_ms: u64,
}

impl Default for AcpHarnessRailsConfig {
    fn default() -> Self {
        Self {
            mode: "auto".to_string(),
            backend: "claude".to_string(),
            model: "haiku".to_string(),
            timeout_ms: 60_000,
            max_input_chars: 32_000,
            debounce_ms: 5_000,
            min_interval_ms: 0,
        }
    }
}

/// `[acp_harness.assist]` — the generic knobs the engine enforces. `mode` is
/// validated in the frontend (`off` | `manual` | `auto`), never here, so an
/// unknown value degrades to `off` rather than failing the whole config load.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AcpHarnessAssistConfig {
    /// `off` | `manual` | `auto`. Default `off`: the sidecar spends the same
    /// subscription quota the lane agents spend, once per turn.
    pub mode: String,
    /// ACP backend id the sidecar spawns, from the same id space as
    /// `[acp_harness.lane_models.<backend>]` and `acp_list_backends`
    /// (`claude`, `codex`, `omp`, …). No API key: the backend CLI's own login
    /// authenticates the call.
    pub backend: String,
    /// ACP model id or alias handed to `session/set_model`. Empty keeps
    /// whatever default the backend picks for the session.
    pub model: String,
    /// Per-call deadline. Clamped to 1_000..20_000 in the frontend.
    pub timeout_ms: u64,
    /// Hard cap on the payload handed to the model. Clamped to 500..20_000.
    pub max_input_chars: u32,
    /// Per-task overrides keyed by registered assist task id.
    pub tasks: HashMap<String, AssistTaskOverride>,
}

impl Default for AcpHarnessAssistConfig {
    fn default() -> Self {
        Self {
            mode: "off".to_string(),
            backend: "claude".to_string(),
            model: "haiku".to_string(),
            timeout_ms: 8_000,
            max_input_chars: 6_000,
            tasks: HashMap::new(),
        }
    }
}

/// `[acp_harness.assist.tasks.<id>]` — every generic key optional, falling back
/// to `[acp_harness.assist]`. Any other scalar key (`count = 3`) is captured
/// verbatim in `options` and handed to the task that knows its meaning.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AssistTaskOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_input_chars: Option<u32>,
    /// Task-specific knobs. Krypton never interprets these.
    #[serde(flatten)]
    pub options: toml::value::Table,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RemoteHarnessProfile {
    pub name: String,
    pub host: String,
    pub project_dir: String,
    pub connect_timeout_seconds: u64,
}

impl Default for RemoteHarnessProfile {
    fn default() -> Self {
        Self {
            name: String::new(),
            host: String::new(),
            project_dir: String::new(),
            connect_timeout_seconds: 15,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LaneModelConfig {
    pub active: String,
    pub models: Vec<String>,
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            active: "zai".to_string(),
            models: vec![
                AgentModelConfig {
                    name: "zai".to_string(),
                    provider: "zai".to_string(),
                    model: "glm-5.1".to_string(),
                    base_url: "https://api.z.ai/api/coding/paas/v4".to_string(),
                    api_key_env: "ZAI_API_KEY".to_string(),
                    context_window: 128000,
                    max_tokens: 8192,
                    vision: false,
                },
                AgentModelConfig {
                    name: "ollama-qwen3.5".to_string(),
                    provider: "ollama".to_string(),
                    model: "qwen3.5:latest".to_string(),
                    base_url: "http://localhost:11434/v1".to_string(),
                    api_key_env: "".to_string(),
                    context_window: 32768,
                    max_tokens: 8192,
                    vision: false,
                },
                AgentModelConfig {
                    name: "ollama-gemma4".to_string(),
                    provider: "ollama".to_string(),
                    model: "gemma4:latest".to_string(),
                    base_url: "http://localhost:11434/v1".to_string(),
                    api_key_env: "".to_string(),
                    context_window: 128000,
                    max_tokens: 8192,
                    vision: false,
                },
            ],
        }
    }
}

impl Default for AcpHarnessConfig {
    fn default() -> Self {
        Self {
            idle_flash_sound: true,
            memory_footer: true,
            composer_bloom: true,
            composer_bloom_ms: 320,
            composer_bloom_trail: 5,
            word_autocomplete: true,
            remote_profiles: Vec::new(),
            lane_models: HashMap::new(),
            assist: AcpHarnessAssistConfig::default(),
            rails: AcpHarnessRailsConfig::default(),
        }
    }
}

// ─── ACP wire profiler (spec 288) ──────────────────────────────────

/// What the ACP wire tap records. `Full` keeps message bodies — prompts, file
/// contents, tool output — in memory; `Meta` keeps only size/method/id/timing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AcpWireCapture {
    #[default]
    Off,
    Meta,
    Full,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AcpWireConfig {
    /// Capture mode applied at launch and on Reload Config.
    pub capture: AcpWireCapture,
    /// Ring buffer size in events. Clamped to 1000–200000.
    pub ring_events: usize,
    /// Memory cap for captured payloads in `full` mode, MiB. Clamped to 8–512.
    pub full_payload_mb: usize,
}

impl Default for AcpWireConfig {
    fn default() -> Self {
        Self {
            capture: AcpWireCapture::Off,
            ring_events: 20_000,
            full_payload_mb: 64,
        }
    }
}

// ─── Defaults ──────────────────────────────────────────────────────

impl Default for ShellConfig {
    fn default() -> Self {
        let program = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
        Self {
            program,
            args: vec!["--login".to_string()],
        }
    }
}

impl Default for FontConfig {
    fn default() -> Self {
        Self {
            family: vec!["Mononoki Nerd Font Mono".to_string()],
            size: 14.0,
            line_height: 1.2,
            ligatures: true,
        }
    }
}

impl Default for TerminalConfig {
    fn default() -> Self {
        Self {
            scrollback_lines: 10000,
            cursor_style: "block".to_string(),
            cursor_blink: true,
            cursor_trail: true,
        }
    }
}

impl Default for ThemeConfig {
    fn default() -> Self {
        Self {
            name: "krypton-dark".to_string(),
            colors: ThemeColors::default(),
        }
    }
}

impl Default for QuickTerminalConfig {
    fn default() -> Self {
        Self {
            width_ratio: 0.6,
            height_ratio: 0.5,
            backdrop_blur: 20,
            animation: "slide".to_string(),
            shell: String::new(),
            cwd: String::new(),
        }
    }
}

impl Default for WorkspacesConfig {
    fn default() -> Self {
        Self {
            startup: "single".to_string(),
            default_layout: "focus".to_string(),
            gap: 6,
            padding: 0,
            resize_step: 20,
            move_step: 20,
            resize_step_large: 100,
            move_step_large: 100,
            scroll: ScrollLayoutConfig::default(),
            status_bar: true,
        }
    }
}

impl Default for ScrollLayoutConfig {
    fn default() -> Self {
        Self {
            default_column_width: 0.5,
            default_window_height: 1.0,
            preset_column_widths: vec![1.0 / 3.0, 0.5, 2.0 / 3.0],
            center_focused_column: "always".to_string(),
            always_center_single_column: true,
        }
    }
}

// ─── Config Path ───────────────────────────────────────────────────

/// Get the config directory path: ~/.config/krypton/
/// We always use ~/.config/krypton/ regardless of platform (matching the spec),
/// rather than the platform-specific dirs::config_dir() which on macOS returns
/// ~/Library/Application Support.
pub fn config_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|d| d.join(".config").join("krypton"))
}

/// Get the config file path: ~/.config/krypton/krypton.toml
pub fn config_path() -> Option<PathBuf> {
    config_dir().map(|d| d.join("krypton.toml"))
}

// ─── Load / Save ───────────────────────────────────────────────────

/// Load config from disk. NEVER writes to the user's config file under any
/// circumstance — not on first launch, not on parse error, not ever. If the
/// file is missing or malformed, returns an error and the caller falls back
/// to in-memory defaults.
pub fn load_config_result() -> Result<KryptonConfig, String> {
    let path = config_path().ok_or_else(|| "Could not determine config directory".to_string())?;

    if !path.exists() {
        return Err(format!(
            "Config file not found at {}; using in-memory defaults",
            path.display()
        ));
    }

    let contents = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read config at {}: {e}", path.display()))?;

    toml::from_str::<KryptonConfig>(&contents)
        .map_err(|e| format!("Failed to parse config at {}: {e}", path.display()))
        .inspect(|_| log::info!("Loaded config from {}", path.display()))
}

/// Startup-friendly wrapper: on any error, logs and falls back to in-memory
/// defaults. The user's file on disk is never modified.
pub fn load_config() -> KryptonConfig {
    match load_config_result() {
        Ok(cfg) => cfg,
        Err(e) => {
            log::error!("{e}");
            log::warn!("Using in-memory defaults; your config file was NOT modified");
            KryptonConfig::default()
        }
    }
}

/// Restrict a theme id to lowercase `[a-z0-9_-]`.
pub fn sanitize_theme_name(name: &str) -> String {
    name.chars()
        .flat_map(|c| c.to_lowercase())
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

/// Rewrite only `[theme].name` in a krypton.toml body. Comments and other
/// sections are preserved. Does not touch `[theme.colors]`.
pub fn patch_theme_name(contents: &str, name: &str) -> String {
    let name = sanitize_theme_name(name);
    let assignment = format!("name = \"{name}\"");
    if let Some((sec_start, sec_end)) = theme_section_range(contents) {
        let section = &contents[sec_start..sec_end];
        if let Some((rel_start, rel_end)) = name_assignment_range(section) {
            let abs_start = sec_start + rel_start;
            let abs_end = sec_start + rel_end;
            return format!(
                "{}{}{}",
                &contents[..abs_start],
                assignment,
                &contents[abs_end..]
            );
        }
        let insert_at = contents[sec_start..]
            .find('\n')
            .map(|i| sec_start + i + 1)
            .unwrap_or(sec_end);
        return format!(
            "{}{}\n{}",
            &contents[..insert_at],
            assignment,
            &contents[insert_at..]
        );
    }
    let mut out = contents.to_string();
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out.push_str("\n[theme]\n");
    out.push_str(&assignment);
    out.push('\n');
    out
}

/// Persist `theme.name` in the user's krypton.toml. Never creates the file.
pub fn persist_theme_name(name: &str) -> Result<(), String> {
    let path = config_path().ok_or_else(|| "Could not determine config directory".to_string())?;
    if !path.exists() {
        return Err(format!(
            "Config file not found at {}; theme applied in memory only",
            path.display()
        ));
    }
    let contents = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read config at {}: {e}", path.display()))?;
    let patched = patch_theme_name(&contents, name);
    fs::write(&path, patched)
        .map_err(|e| format!("Failed to write config at {}: {e}", path.display()))
}

fn theme_section_range(contents: &str) -> Option<(usize, usize)> {
    let header = "[theme]";
    let mut search = 0;
    while let Some(idx) = contents[search..].find(header) {
        let start = search + idx;
        let after = start + header.len();
        let at_line = start == 0 || contents.as_bytes().get(start - 1) == Some(&b'\n');
        let next = contents.as_bytes().get(after).copied();
        let exact = matches!(next, None | Some(b'\n' | b'\r' | b' ' | b'\t' | b'#'));
        if at_line && exact {
            let rest = &contents[after..];
            let end = rest
                .find("\n[")
                .map(|i| after + i)
                .unwrap_or(contents.len());
            return Some((start, end));
        }
        search = after;
    }
    None
}

fn name_assignment_range(section: &str) -> Option<(usize, usize)> {
    let mut offset = 0;
    for line in section.split_inclusive('\n') {
        let body_len = line.trim_end_matches(['\n', '\r']).len();
        let trimmed = line.trim();
        if !trimmed.starts_with('#') {
            if let Some(eq) = trimmed.find('=') {
                if trimmed[..eq].trim() == "name" {
                    return Some((offset, offset + body_len));
                }
            }
        }
        offset += line.len();
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retired_typesafe_configuration_is_ignored_without_losing_active_settings() {
        let cfg: KryptonConfig = toml::from_str(
            r#"
[theme]
name = "nord"
[xenon]
enabled = true
[typesafe]
enabled = true
api_key_env = "LEGACY_TYPESAFE_KEY"
base_url = "https://example.invalid"
[typesafe.timeline_topics]
mode = "suggest"
debounce_ms = 350
min_confidence = 0.65
"#,
        )
        .unwrap();

        assert_eq!(cfg.theme.name, "nord");
        assert!(cfg.xenon.enabled);
        let serialized = toml::to_string(&cfg).unwrap();
        assert!(!serialized.contains("[typesafe"));
        assert!(!serialized.contains("LEGACY_TYPESAFE_KEY"));
    }

    #[test]
    fn legacy_acp_harness_lessons_key_is_silently_ignored() {
        let cfg: KryptonConfig = toml::from_str(
            r#"
[acp_harness]
lessons = false
"#,
        )
        .unwrap();
        let serialized = toml::to_string(&cfg).unwrap();
        assert!(!serialized.contains("lessons"));
    }

    #[test]
    fn patch_replaces_existing_theme_name() {
        let src = "[theme]\nname = \"krypton-dark\"\n\n[theme.colors]\nforeground = \"#fff\"\n";
        let out = patch_theme_name(src, "legacy-radiance");
        assert!(out.contains("name = \"legacy-radiance\""));
        assert!(out.contains("[theme.colors]"));
        assert!(out.contains("foreground = \"#fff\""));
        assert!(!out.contains("krypton-dark"));
    }

    #[test]
    fn patch_does_not_touch_theme_colors_header() {
        let src = "[theme.colors]\nred = \"#f00\"\n";
        let out = patch_theme_name(src, "nord");
        assert!(out.contains("[theme]\nname = \"nord\""));
        assert!(out.contains("[theme.colors]"));
    }

    #[test]
    fn patch_inserts_name_when_section_exists() {
        let src = "[theme]\n\n[font]\nsize = 13\n";
        let out = patch_theme_name(src, "ocean");
        assert!(out.contains("[theme]\nname = \"ocean\"\n"));
        assert!(out.contains("[font]"));
    }

    #[test]
    fn sanitize_drops_path_chars() {
        assert_eq!(sanitize_theme_name("Foo/Bar.toml"), "foobartoml");
        assert_eq!(sanitize_theme_name("Legacy-Radiance"), "legacy-radiance");
    }

    #[test]
    fn workspaces_status_bar_defaults_on_and_parses_false() {
        let cfg: KryptonConfig = toml::from_str("[workspaces]\ngap = 6\n").unwrap();
        assert!(cfg.workspaces.status_bar);
        let cfg: KryptonConfig = toml::from_str("[workspaces]\nstatus_bar = false\n").unwrap();
        assert!(!cfg.workspaces.status_bar);
        assert_eq!(cfg.workspaces.gap, 6);
    }

    #[test]
    fn visual_progress_display_defaults_to_band_and_parses_each_value() {
        let cfg: KryptonConfig = toml::from_str("[visual]\nopacity = 0.5\n").unwrap();
        assert_eq!(cfg.visual.progress_display, ProgressDisplay::Band);
        for (raw, want) in [
            ("band", ProgressDisplay::Band),
            ("ring", ProgressDisplay::Ring),
            ("both", ProgressDisplay::Both),
        ] {
            let src = format!("[visual]\nprogress_display = \"{raw}\"\n");
            let cfg: KryptonConfig = toml::from_str(&src).unwrap();
            assert_eq!(cfg.visual.progress_display, want);
        }
        assert!(toml::from_str::<KryptonConfig>("[visual]\nprogress_display = \"bar\"\n").is_err());
    }

    #[test]
    fn acp_harness_bloom_defaults_when_omitted() {
        let cfg: KryptonConfig =
            toml::from_str("[acp_harness]\nidle_flash_sound = false\n").unwrap();
        assert!(!cfg.acp_harness.idle_flash_sound);
        assert!(cfg.acp_harness.composer_bloom);
        assert_eq!(cfg.acp_harness.composer_bloom_ms, 320);
        assert_eq!(cfg.acp_harness.composer_bloom_trail, 5);
    }

    #[test]
    fn acp_harness_word_autocomplete_defaults_on_and_parses_off() {
        let cfg: KryptonConfig = toml::from_str("[acp_harness]\n").unwrap();
        assert!(cfg.acp_harness.word_autocomplete);
        let cfg: KryptonConfig =
            toml::from_str("[acp_harness]\nword_autocomplete = false\n").unwrap();
        assert!(!cfg.acp_harness.word_autocomplete);
    }

    #[test]
    fn acp_harness_assist_defaults_when_section_omitted() {
        let cfg: KryptonConfig = toml::from_str("[acp_harness]\n").unwrap();
        let assist = &cfg.acp_harness.assist;
        assert_eq!(assist.mode, "off");
        assert_eq!(assist.backend, "claude");
        assert_eq!(assist.model, "haiku");
        assert_eq!(assist.timeout_ms, 8_000);
        assert_eq!(assist.max_input_chars, 6_000);
        assert!(assist.tasks.is_empty());
    }

    #[test]
    fn acp_harness_rails_defaults_when_section_omitted() {
        let cfg: KryptonConfig = toml::from_str("[acp_harness]\n").unwrap();
        let rails = &cfg.acp_harness.rails;
        assert_eq!(rails.mode, "auto");
        assert_eq!(rails.backend, "claude");
        assert_eq!(rails.model, "haiku");
        assert_eq!(rails.timeout_ms, 60_000);
        assert_eq!(rails.max_input_chars, 32_000);
        assert_eq!(rails.debounce_ms, 5_000);
        assert_eq!(rails.min_interval_ms, 0);
    }

    #[test]
    fn acp_harness_rails_partial_table_keeps_defaults_and_serializes_snake_case() {
        let cfg: KryptonConfig = toml::from_str(
            "[acp_harness.rails]\nmode = \"manual\"\nmodel = \"\"\ndebounce_ms = 2000\nmin_interval_ms = 600000\n",
        )
        .unwrap();
        let rails = &cfg.acp_harness.rails;
        assert_eq!(rails.mode, "manual");
        assert_eq!(rails.model, "");
        assert_eq!(rails.debounce_ms, 2_000);
        assert_eq!(rails.backend, "claude");
        assert_eq!(rails.timeout_ms, 60_000);
        assert_eq!(rails.max_input_chars, 32_000);

        // The frontend reads `acp_harness.rails` from the untyped get_config blob.
        let json = serde_json::to_value(&cfg.acp_harness).unwrap();
        assert_eq!(json["rails"]["mode"], serde_json::json!("manual"));
        assert_eq!(json["rails"]["debounce_ms"], serde_json::json!(2000));
        assert_eq!(json["rails"]["max_input_chars"], serde_json::json!(32000));
        // A key the struct does not declare would never reach the frontend.
        assert_eq!(json["rails"]["min_interval_ms"], serde_json::json!(600000));
    }

    #[test]
    fn inline_ai_partial_table_keeps_the_fenced_defaults() {
        let cfg: KryptonConfig = toml::from_str("[inline_ai]\nbackend = \"codex\"\n").unwrap();
        assert_eq!(cfg.inline_ai.backend, "codex");
        assert_eq!(cfg.inline_ai.model, "haiku");
        assert_eq!(cfg.inline_ai.mode, "default");
        assert!(cfg.inline_ai.context);
        assert!(cfg.inline_ai.follow_up);
        assert!(cfg.inline_ai.remote_checks);
    }

    #[test]
    fn native_output_defaults_when_section_missing() {
        let cfg: KryptonConfig = toml::from_str("").unwrap();
        assert!(cfg.native_output.enabled);
        assert_eq!(cfg.native_output.default_view, "native");
        let cfg: KryptonConfig =
            toml::from_str("[native_output]\ndefault_view = \"raw\"\n").unwrap();
        assert!(cfg.native_output.enabled);
        assert_eq!(cfg.native_output.default_view, "raw");
    }

    #[test]
    fn acp_harness_assist_task_override_keeps_unknown_keys_in_options() {
        let cfg: KryptonConfig = toml::from_str(
            "[acp_harness.assist]\nmode = \"manual\"\n\n\
             [acp_harness.assist.tasks.follow-up]\n\
             mode = \"auto\"\nbackend = \"codex\"\nmodel = \"gpt-5\"\ncount = 3\n",
        )
        .unwrap();
        let assist = &cfg.acp_harness.assist;
        // Global: the explicit key wins, the rest stay at their defaults.
        assert_eq!(assist.mode, "manual");
        assert_eq!(assist.backend, "claude");
        assert_eq!(assist.model, "haiku");
        assert_eq!(assist.timeout_ms, 8_000);

        let task = assist
            .tasks
            .get("follow-up")
            .expect("follow-up override parsed");
        assert_eq!(task.mode.as_deref(), Some("auto"));
        assert_eq!(task.backend.as_deref(), Some("codex"));
        assert_eq!(task.model.as_deref(), Some("gpt-5"));
        assert_eq!(task.timeout_ms, None);
        assert_eq!(task.max_input_chars, None);
        // `count` is task-specific: Rust carries it, never interprets it, and it
        // must not leak into the typed fields.
        assert_eq!(
            task.options.get("count").and_then(|v| v.as_integer()),
            Some(3)
        );
        assert_eq!(task.options.len(), 1);

        // And it survives the trip to the frontend as a plain JSON scalar.
        let json = serde_json::to_value(task).unwrap();
        assert_eq!(json["count"], serde_json::json!(3));
        assert_eq!(json["mode"], serde_json::json!("auto"));
        assert_eq!(json["backend"], serde_json::json!("codex"));
        assert!(json.get("timeout_ms").is_none());
    }

    #[test]
    fn acp_wire_defaults_off_and_parses_lowercase_mode() {
        let cfg: KryptonConfig = toml::from_str("").unwrap();
        assert_eq!(cfg.acp_wire.capture, AcpWireCapture::Off);
        assert_eq!(cfg.acp_wire.ring_events, 20_000);
        let cfg: KryptonConfig = toml::from_str("[acp_wire]\ncapture = \"full\"\n").unwrap();
        assert_eq!(cfg.acp_wire.capture, AcpWireCapture::Full);
        assert_eq!(cfg.acp_wire.full_payload_mb, 64);
        assert!(toml::from_str::<KryptonConfig>("[acp_wire]\ncapture = \"Full\"\n").is_err());
    }

    #[test]
    fn hooks_and_loopback_server_switches_are_independent() {
        // The memory-off bug: a pre-split `[hooks]` (which carried the server's
        // `enabled`/`port`) must no longer stop the loopback server or move it.
        let legacy: KryptonConfig =
            toml::from_str("[hooks]\nenabled = false\nport = 64732\n").unwrap();
        assert!(!legacy.hooks.enabled);
        assert!(legacy.loopback_server.enabled);
        assert_eq!(legacy.loopback_server.port, 8765);

        // And the server switch leaves Claude hook ingestion alone.
        let split: KryptonConfig =
            toml::from_str("[loopback_server]\nenabled = false\nport = 64999\n").unwrap();
        assert!(!split.loopback_server.enabled);
        assert_eq!(split.loopback_server.port, 64999);
        assert!(split.hooks.enabled);
    }

    #[test]
    fn retired_hook_animation_is_ignored_and_fire_states_parse() {
        // Spec 0362 removed `[hooks] animation`; an old file must still load
        // with its other settings instead of falling back to defaults.
        let cfg: KryptonConfig = toml::from_str(
            "[hooks]\nenabled = false\nanimation = \"matrix\"\n[fire]\non = [\"working\", \"error\"]\n",
        )
        .unwrap();
        assert!(!cfg.hooks.enabled);
        assert_eq!(
            cfg.fire.on,
            vec!["working".to_string(), "error".to_string()]
        );
        assert!(toml::from_str::<KryptonConfig>("")
            .unwrap()
            .fire
            .on
            .is_empty());
    }

    #[test]
    fn fire_look_keys_and_state_tables_reach_the_frontend() {
        // Spec 0363: `[fire]` look keys sit beside `on` (flattened) and each
        // state table overrides key by key; an integer literal is a valid float.
        let cfg: KryptonConfig = toml::from_str(
            "[fire]\non = [\"working\", \"blocked\"]\nheight = 2\nmid = \"#ff5a14\"\n\
             [fire.blocked]\nspeed = 1.5\nhot = \"var(--krypton-fire-hot)\"\n",
        )
        .unwrap();
        assert_eq!(
            cfg.fire.on,
            vec!["working".to_string(), "blocked".to_string()]
        );
        assert_eq!(cfg.fire.look.height, Some(2.0));
        assert_eq!(cfg.fire.look.mid.as_deref(), Some("#ff5a14"));
        let blocked = cfg.fire.blocked.as_ref().expect("blocked table");
        assert_eq!(blocked.speed, Some(1.5));
        assert_eq!(blocked.height, None);
        assert!(cfg.fire.working.is_none());

        // Unset keys and tables are omitted, so the frontend sees them as absent.
        let json = serde_json::to_value(&cfg.fire).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "on": ["working", "blocked"],
                "height": 2.0,
                "mid": "#ff5a14",
                "blocked": { "speed": 1.5, "hot": "var(--krypton-fire-hot)" },
            })
        );
    }

    #[test]
    fn knowledge_section_defaults_and_parses() {
        let cfg: KryptonConfig = toml::from_str("").unwrap();
        assert_eq!(cfg.knowledge.dir, "~/.config/krypton/knowledge");

        let cfg: KryptonConfig = toml::from_str(
            "[knowledge]\nbackend = \"claude\"\nmodel = \"opus\"\nmode = \"default\"\nparallel = 3\n",
        )
        .unwrap();
        assert_eq!(cfg.knowledge.backend, "claude");
        assert_eq!(cfg.knowledge.model, "opus");
        assert_eq!(cfg.knowledge.mode, "default");
        assert_eq!(cfg.knowledge.parallel, 3);
    }
}
