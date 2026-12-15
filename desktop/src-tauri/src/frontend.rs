//! Frontend window — a native WebView loading the local Lumiverse server.

use crate::desktop_surface::{Backend, SurfaceMode};
use crate::profile::{configure_webview, webview_window_builder};

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tauri::{
    webview::DownloadEvent, AppHandle, Emitter, LogicalSize, Manager, State, Webview, WebviewUrl,
    WebviewWindow, WindowEvent,
};

/// Emit a native marker after the hidden webview has created its tray icon.
/// Besides being useful in terminal diagnostics, CI uses this to distinguish
/// a working tray from a startup-error dialog that merely remains open.
#[tauri::command]
pub fn desktop_startup_ready(app: AppHandle) {
    eprintln!("[desktop-startup] tray ready");
    if let Err(error) = crate::linux_smoke::start(&app) {
        eprintln!("[desktop-smoke] could not create fixture: {error}");
    }
}

#[cfg(target_os = "macos")]
fn high_refresh_webview_configuration(
) -> Option<objc2::rc::Retained<objc2_web_kit::WKWebViewConfiguration>> {
    use objc2::{msg_send, runtime::AnyObject, sel, ClassType, MainThreadMarker};
    use objc2_foundation::{NSArray, NSString};
    use objc2_web_kit::WKWebViewConfiguration;

    const FPS_LIMIT_FEATURE: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";
    const MULTIPLE_COMMIT_FEATURE: &str = "AllowMultipleCommitLayerTreePending";

    let main_thread = MainThreadMarker::new()?;

    // WebKit still enables this preference by default on macOS. Its own
    // description says that it prefers page rendering updates near 60 fps
    // instead of using the display's refresh rate. Safari overrides WebKit
    // preferences internally, but an embedded WKWebView inherits the default.
    //
    // High-refresh page updates can overlap one layer-tree commit with the
    // previous commit's CoreGraphics flush. During async scrolling that
    // pipelining can leave tile updates behind the presented scroll position,
    // blacking out parts of the page, so serialize commits while keeping the
    // display-rate rendering cadence.
    //
    // Apple does not expose either switch through public WKPreferences API. The
    // generic feature API below is declared in WKPreferencesPrivate.h. Keep the
    // lookups defensive so a future WebKit version that removes or renames a
    // feature falls back to the stock WKWebView configuration.
    unsafe {
        let configuration = WKWebViewConfiguration::new(main_thread);
        let preferences = configuration.preferences();
        let preferences_class = objc2_web_kit::WKPreferences::class();
        let has_feature_api: bool =
            msg_send![preferences_class, respondsToSelector: sel!(_features)];
        if !has_feature_api {
            return None;
        }
        let features: objc2::rc::Retained<NSArray<AnyObject>> =
            msg_send![preferences_class, _features];

        let mut fps_limit_configured = false;
        let mut multiple_commit_configured = false;
        for index in 0..features.count() {
            let feature = features.objectAtIndex(index);
            let key: objc2::rc::Retained<NSString> = msg_send![&*feature, key];
            let key = key.to_string();
            match key.as_str() {
                FPS_LIMIT_FEATURE => {
                    let _: () = msg_send![&*preferences, _setEnabled: false, forFeature: &*feature];
                    fps_limit_configured = true;
                }
                MULTIPLE_COMMIT_FEATURE => {
                    let _: () = msg_send![&*preferences, _setEnabled: false, forFeature: &*feature];
                    multiple_commit_configured = true;
                }
                _ => {}
            }
        }

        if fps_limit_configured {
            if !multiple_commit_configured {
                eprintln!(
                    "WebKit feature {MULTIPLE_COMMIT_FEATURE} was unavailable; leaving the default commit pipelining"
                );
            }
            return Some(configuration);
        }
    }

    eprintln!(
        "WebKit feature {FPS_LIMIT_FEATURE} was unavailable; using the default frame-rate policy"
    );
    None
}

/// Transparent WKWebViews can still composite a square backing layer just
/// outside the document's CSS clip. Mask the native content layer as well,
/// keeping the AppKit frame aligned with Lumiverse's 12px web corner radius.
#[cfg(target_os = "macos")]
fn enforce_frontend_content_corner_radius(window: &WebviewWindow) -> Result<(), String> {
    use objc2::{msg_send, runtime::AnyObject};

    let window = window.clone();
    let appkit_window = window.clone();
    window
        .run_on_main_thread(move || unsafe {
            let Ok(ns_window) = appkit_window.ns_window() else {
                eprintln!("[desktop-window] could not access AppKit window for corner clipping");
                return;
            };
            let ns_window = &*ns_window.cast::<AnyObject>();
            let content_view: *mut AnyObject = msg_send![ns_window, contentView];
            if content_view.is_null() {
                return;
            }
            let content_view = &*content_view;
            let _: () = msg_send![content_view, setWantsLayer: true];
            let layer: *mut AnyObject = msg_send![content_view, layer];
            if layer.is_null() {
                return;
            }
            let layer = &*layer;
            let _: () = msg_send![layer, setCornerRadius: FRONTEND_CORNER_RADIUS as f64];
            let _: () = msg_send![layer, setMasksToBounds: true];
        })
        .map_err(|error| error.to_string())?;
    Ok(())
}

const FRONTEND_LABEL: &str = "frontend";
const FRONTEND_TITLE: &str = "Lumiverse";
const DEFAULT_WIDTH: u32 = 1200;
const DEFAULT_HEIGHT: u32 = 800;
const FRONTEND_TITLEBAR_HEIGHT: u32 = 36;
const FRONTEND_CORNER_RADIUS: u32 = 12;
const FRONTEND_WINDOWS_CORNER_RADIUS: u32 = 8;
const RESTORE_MARGIN: i32 = 24;
const FRONTEND_STARTUP_APPEARANCE_FILE: &str = "frontend_startup_appearance.json";
static NEXT_FRONTEND_POPUP_ID: AtomicU64 = AtomicU64::new(1);
const CHROMELESS_WIDGET_MIN_SIZE: u32 = 24;
const CHROMED_WIDGET_MIN_WIDTH: u32 = 160;
const CHROMED_WIDGET_MIN_HEIGHT: u32 = 100;
const WIDGET_MAX_WIDTH: u32 = 7680;
const WIDGET_MAX_HEIGHT: u32 = 4320;

fn create_frontend_popup(
    app: &AppHandle,
    url: tauri::Url,
    features: tauri::webview::NewWindowFeatures,
) -> tauri::webview::NewWindowResponse<tauri::Wry> {
    // Only an empty placeholder or a web page may become a native popup.
    if !matches!(url.scheme(), "http" | "https") && url.as_str() != "about:blank" {
        return tauri::webview::NewWindowResponse::Deny;
    }

    #[cfg(target_os = "macos")]
    {
        let Some(main_thread) = objc2::MainThreadMarker::new() else {
            return tauri::webview::NewWindowResponse::Deny;
        };
        // WebKit's child configuration shares the opener's content controller.
        // Reusing it inherits the opener's non-configurable Tauri metadata and
        // IPC handler: callbacks then identify as `frontend`, and destroying a
        // child can remove its opener's IPC handler. Keep WebKit's process pool
        // and cookie store, but let Tauri install fresh scripts/IPC for this view.
        unsafe {
            let configuration = &features.opener().target_configuration;
            configuration.setUserContentController(&objc2_web_kit::WKUserContentController::new(
                main_thread,
            ));
        }
    }

    let popup_id = NEXT_FRONTEND_POPUP_ID.fetch_add(1, Ordering::Relaxed);
    let label = format!("frontend-popup-{popup_id}");
    let child_app = app.clone();
    let popup = configure_webview(webview_window_builder(
        app,
        &label,
        // The browser attaches this view to the opener and loads the original
        // request after Create returns. Loading the target here as well races
        // that handoff and can repeat one-use OAuth redirects.
        WebviewUrl::External("about:blank".parse().unwrap()),
    ))
    .title("Lumiverse Authorization")
    .window_features(features)
    .initialization_script(include_str!("frontend-popup.js"))
    .on_new_window(move |url, features| create_frontend_popup(&child_app, url, features))
    .on_document_title_changed(|window, title| {
        let _ = window.set_title(&title);
    })
    .build();

    match popup {
        Ok(window) => {
            #[cfg(target_os = "macos")]
            {
                // An about:blank reservation may never execute initialization
                // scripts. Handle its browser close through WKUIDelegate too.
                if let Err(error) = window.with_webview(|webview| unsafe {
                    extern "C" {
                        fn lumiverse_install_popup_close_handler(webview: *mut std::ffi::c_void);
                    }
                    lumiverse_install_popup_close_handler(webview.inner());
                }) {
                    eprintln!("[desktop-window] could not install popup close handler: {error}");
                    let _ = window.destroy();
                    return tauri::webview::NewWindowResponse::Deny;
                }
            }
            tauri::webview::NewWindowResponse::Create { window }
        }
        Err(error) => {
            eprintln!("[desktop-window] could not create frontend popup: {error}");
            tauri::webview::NewWindowResponse::Deny
        }
    }
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopDownloadEvent {
    phase: &'static str,
    id: String,
    file_name: String,
    success: Option<bool>,
}

fn download_file_name(url: &tauri::Url, path: Option<&std::path::Path>) -> String {
    path.and_then(|path| path.file_name())
        .and_then(|name| name.to_str())
        .or_else(|| {
            url.path_segments()
                .and_then(|mut segments| segments.next_back())
        })
        .filter(|name| !name.is_empty())
        .unwrap_or("download")
        .to_string()
}

fn report_frontend_download(webview: Webview, event: DownloadEvent<'_>) -> bool {
    let payload = match event {
        DownloadEvent::Requested { url, destination } => DesktopDownloadEvent {
            phase: "started",
            id: url.to_string(),
            file_name: download_file_name(&url, Some(destination)),
            success: None,
        },
        DownloadEvent::Finished { url, path, success } => DesktopDownloadEvent {
            phase: "finished",
            id: url.to_string(),
            file_name: download_file_name(&url, path.as_deref()),
            success: Some(success),
        },
        _ => return true,
    };
    let _ = webview.emit("desktop-download", payload);
    true
}

fn is_frontend_popup_label(label: &str) -> bool {
    label.strip_prefix("frontend-popup-").is_some_and(|suffix| {
        !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())
    })
}

fn close_popup_window<R: tauri::Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        // Let WebKit close the browsing context before WKUIDelegate closes the
        // native container, so the opener also observes WindowProxy.closed.
        window.eval("window.close()").or_else(|_| window.destroy())
    }
    #[cfg(not(target_os = "macos"))]
    {
        window.destroy()
    }
}

/// Close the invoking authorization popup without granting remote content generic
/// access to other native windows. Browser `window.close()` is not a reliable
/// lifecycle signal for Rust-created WebviewWindows on every platform.
#[tauri::command]
pub fn close_current_sso_popup(window: WebviewWindow) -> Result<(), String> {
    if !is_frontend_popup_label(window.label()) {
        return Err("Only a Lumiverse authorization popup may invoke this command".into());
    }
    close_popup_window(&window).map_err(|error| error.to_string())
}

/// Cmd+W belongs to the focused authorization window while one is active.
/// Hiding the main frontend instead leaves the popup stranded on macOS.
#[cfg(target_os = "macos")]
pub fn close_focused_popup<R: tauri::Runtime>(app: &AppHandle<R>) -> bool {
    let popup = app.webview_windows().into_values().find(|window| {
        is_frontend_popup_label(window.label()) && window.is_focused().unwrap_or(false)
    });
    if let Some(window) = popup {
        let _ = close_popup_window(&window);
        return true;
    }
    false
}

#[derive(Default)]
pub struct FrontendState {
    /// Persisted window bounds: (x, y, width, height) or None for defaults.
    bounds: Mutex<Option<(i32, i32, u32, u32)>>,
    surface_mode: Mutex<Option<SurfaceMode>>,
    surface_color: Mutex<Option<[u8; 3]>>,
}

/// Native window-presence snapshot consumed by the remote frontend. Browser
/// page visibility cannot distinguish a hidden-to-tray window from a window
/// that is merely covered by another app, so the desktop host owns these
/// signals and lets the frontend reduce them to its active/away status.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendPresence {
    state: &'static str,
    visible: bool,
    minimized: bool,
    focused: bool,
    active: bool,
}

fn frontend_presence_for_window<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
) -> FrontendPresence {
    let visible = window.is_visible().unwrap_or(false);
    let minimized = window.is_minimized().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(false);
    let state = if !visible {
        "hidden"
    } else if minimized {
        "minimized"
    } else if focused {
        "foreground"
    } else {
        "background"
    };

    FrontendPresence {
        state,
        visible,
        minimized,
        focused,
        active: visible && !minimized && focused,
    }
}

pub fn emit_frontend_presence<R: tauri::Runtime>(
    app: &AppHandle<R>,
    window: &tauri::WebviewWindow<R>,
) {
    let presence = frontend_presence_for_window(window);
    crate::system_audio::frontend_visible(app, presence.visible && !presence.minimized);
    let _ = app.emit_to(FRONTEND_LABEL, "desktop-presence-changed", presence);
}

/// Native window state consumed by the tray menu. The title bar's close button
/// hides the frontend to the tray instead of destroying it, so `exists` alone
/// cannot represent whether the integrated browser is open.
#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendWindowState {
    exists: bool,
    visible: bool,
    minimized: bool,
}

impl FrontendWindowState {
    const CLOSED: Self = Self {
        exists: false,
        visible: false,
        minimized: false,
    };
}

fn frontend_window_state_for<R: tauri::Runtime>(app: &AppHandle<R>) -> FrontendWindowState {
    match app.get_webview_window(FRONTEND_LABEL) {
        Some(window) => FrontendWindowState {
            exists: true,
            visible: window.is_visible().unwrap_or(false),
            minimized: window.is_minimized().unwrap_or(false),
        },
        None => FrontendWindowState::CLOSED,
    }
}

fn emit_frontend_window_state<R: tauri::Runtime>(app: &AppHandle<R>) {
    let state = frontend_window_state_for(app);
    let _ = app.emit_to("main", "desktop-frontend-window-state", state);
}

/// A small, local-only cache written by the trusted frontend after it has
/// resolved its theme. It lets a new remote WebView draw a familiar titlebar
/// and surface before the full page bundle has loaded.
#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendStartupAppearance {
    background: String,
    border: String,
    text_muted: String,
    primary: String,
    blur: bool,
    dark: bool,
    blur_intensity: String,
    native_color: [u8; 3],
    #[serde(default)]
    high_refresh: bool,
    #[serde(default)]
    surface_mode: Option<SurfaceMode>,
}

impl Default for FrontendStartupAppearance {
    fn default() -> Self {
        Self {
            background: "#0a0812".into(),
            border: "rgba(255, 255, 255, 0.08)".into(),
            text_muted: "rgba(255, 255, 255, 0.64)".into(),
            primary: "#9370db".into(),
            blur: false,
            dark: true,
            blur_intensity: "balanced".into(),
            native_color: [10, 8, 18],
            high_refresh: false,
            surface_mode: Some(SurfaceMode::Opaque),
        }
    }
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWidgetDescriptor {
    id: String,
    extension_id: String,
    index: u8,
    title: String,
    width: u32,
    height: u32,
    chromeless: bool,
}

#[derive(Default)]
pub struct DesktopWidgetCatalogState {
    widgets: Mutex<Vec<DesktopWidgetDescriptor>>,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopWidgetPopoutState {
    id: String,
    popped_out: bool,
}

fn emit_widget_popout_state(
    app: &AppHandle,
    widget_id: String,
    popped_out: bool,
) -> Result<(), String> {
    let state = DesktopWidgetPopoutState {
        id: widget_id,
        popped_out,
    };
    app.emit_to("main", "desktop-widget-popout-state", state.clone())
        .map_err(|error| error.to_string())?;
    app.emit_to(FRONTEND_LABEL, "desktop-widget-popout-state", state)
        .map_err(|error| error.to_string())
}

fn extension_widget_label(widget: &DesktopWidgetDescriptor) -> String {
    // Tauri window labels deliberately permit only a small character set. Use
    // a deterministic FNV-1a hash so untrusted extension IDs never enter it.
    let hash = widget
        .id
        .bytes()
        .chain(widget.extension_id.bytes())
        .fold(0xcbf29ce484222325_u64, |value, byte| {
            (value ^ u64::from(byte)).wrapping_mul(0x100000001b3)
        });
    format!("widget-{hash:016x}")
}

/// A pop-out is a second frontend instance whose placement IDs never match the
/// primary frontend's catalog, so its window label identifies its entry.
fn widget_for_window_label<'a>(
    widgets: &'a [DesktopWidgetDescriptor],
    label: &str,
) -> Option<&'a DesktopWidgetDescriptor> {
    widgets
        .iter()
        .find(|widget| extension_widget_label(widget) == label)
}

#[cfg(test)]
mod widget_label_tests {
    use super::{extension_widget_label, widget_for_window_label, DesktopWidgetDescriptor};
    #[test]
    fn finds_only_the_calling_widget_window() {
        let widgets = ["a", "b"].map(|id| DesktopWidgetDescriptor {
            id: format!("spindle:demo:float:{id}"),
            extension_id: "demo".into(),
            index: 0,
            title: "Demo".into(),
            width: 320,
            height: 240,
            chromeless: false,
        });
        let label = extension_widget_label(&widgets[1]);
        let found = widget_for_window_label(&widgets, &label).map(|widget| widget.id.as_str());
        assert_eq!(found, Some("spindle:demo:float:b"));
        assert!(widget_for_window_label(&widgets, "main").is_none());
    }

    #[test]
    fn widget_capabilities_allow_return_without_catalog_or_tray_access() {
        use tauri::ipc::Origin;
        use tauri::utils::{acl::resolved::Resolved, platform::Target};

        // Use Tauri's generated manifests and resolver so permissions are checked
        // with the same window/origin matching as an actual IPC request.
        for platform in [Target::MacOS, Target::Windows, Target::Linux] {
            let manifests =
                serde_json::from_str(include_str!("../gen/schemas/acl-manifests.json")).unwrap();
            let capabilities =
                serde_json::from_str(include_str!("../gen/schemas/capabilities.json")).unwrap();
            let resolved = Resolved::resolve(&manifests, capabilities, platform).unwrap();
            let authority = tauri::runtime_authority!(manifests, resolved);
            for url in [
                "http://127.0.0.1:7860/widget.html",
                "https://example.com/widget.html",
            ] {
                let origin = Origin::Remote {
                    url: url.parse().unwrap(),
                };
                for command in ["return_extension_widget", "sync_desktop_widget_size"] {
                    assert!(
                        authority
                            .resolve_access(command, "widget-1234", "widget-1234", &origin)
                            .is_some(),
                        "{command} is blocked on {platform:?}"
                    );
                    assert!(authority
                        .resolve_access(command, "unrelated", "unrelated", &origin)
                        .is_none());
                }
                for command in [
                    "set_desktop_widget_catalog",
                    "resize_extension_widget",
                    "return_extension_widget_from_tray",
                    "show_extension_widget",
                ] {
                    assert!(
                        authority
                            .resolve_access(command, "widget-1234", "widget-1234", &origin)
                            .is_none(),
                        "{command} must remain unavailable to widgets"
                    );
                }
            }
        }
    }
}

fn valid_widget_descriptor(widget: &DesktopWidgetDescriptor) -> bool {
    !widget.id.is_empty()
        && widget.id.len() <= 256
        && !widget.extension_id.is_empty()
        && widget.extension_id.len() <= 200
        && !widget.title.is_empty()
        && widget.title.len() <= 120
        && widget.index <= 3
        && valid_widget_size(widget.chromeless, widget.width, widget.height)
}

fn valid_widget_size(chromeless: bool, width: u32, height: u32) -> bool {
    let (min_width, min_height) = if chromeless {
        (CHROMELESS_WIDGET_MIN_SIZE, CHROMELESS_WIDGET_MIN_SIZE)
    } else {
        (CHROMED_WIDGET_MIN_WIDTH, CHROMED_WIDGET_MIN_HEIGHT)
    };
    (min_width..=WIDGET_MAX_WIDTH).contains(&width)
        && (min_height..=WIDGET_MAX_HEIGHT).contains(&height)
}

fn bounds_file<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("frontend_bounds.json"))
}

fn frontend_startup_appearance_file<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join(FRONTEND_STARTUP_APPEARANCE_FILE))
}

fn valid_startup_appearance(appearance: &FrontendStartupAppearance) -> bool {
    let valid_css_value = |value: &str| {
        !value.is_empty()
            && value.len() <= 160
            && !value.contains('\0')
            && !value.contains('<')
            && !value.contains('>')
    };
    valid_css_value(&appearance.background)
        && valid_css_value(&appearance.border)
        && valid_css_value(&appearance.text_muted)
        && valid_css_value(&appearance.primary)
        && matches!(
            appearance.blur_intensity.as_str(),
            "subtle" | "balanced" | "strong"
        )
}

fn load_frontend_startup_appearance<R: tauri::Runtime>(
    app: &AppHandle<R>,
) -> FrontendStartupAppearance {
    frontend_startup_appearance_file(app)
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|json| serde_json::from_str::<FrontendStartupAppearance>(&json).ok())
        .filter(valid_startup_appearance)
        .unwrap_or_default()
}

fn save_frontend_startup_appearance<R: tauri::Runtime>(
    app: &AppHandle<R>,
    appearance: &FrontendStartupAppearance,
) -> Result<(), String> {
    let file = frontend_startup_appearance_file(app)
        .ok_or("Unable to access the desktop configuration directory")?;
    let json = serde_json::to_string(appearance).map_err(|error| error.to_string())?;
    std::fs::write(file, json).map_err(|error| error.to_string())
}

fn frontend_startup_shell_script(
    appearance: &FrontendStartupAppearance,
    windows_corners: &str,
    frontend_origin: &str,
) -> String {
    let snapshot = serde_json::to_string(appearance).unwrap_or_else(|_| "{}".into());
    let frontend_origin = serde_json::to_string(frontend_origin).unwrap();
    let titlebar_height = FRONTEND_TITLEBAR_HEIGHT;
    let corner_radius = match windows_corners {
        "rounded" => FRONTEND_WINDOWS_CORNER_RADIUS,
        "square" => 0,
        _ => FRONTEND_CORNER_RADIUS,
    };
    let native_corners = cfg!(target_os = "macos");
    format!(
        r#"(() => {{
  // WKWebView popup configurations inherit the opener's user scripts. Keep
  // the app's custom chrome out of native popups and external provider pages.
  const windowLabel = window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
  if (window.opener || (windowLabel && windowLabel !== 'frontend') ||
      (!windowLabel && window.location.origin !== {frontend_origin})) return;
  const snapshot = {snapshot};
  const root = document.documentElement;
  const set = (name, value) => {{ if (typeof value === 'string') root.style.setProperty(name, value); }};
  set('--lumiverse-startup-background', snapshot.background);
  set('--lumiverse-startup-border', snapshot.border);
  set('--lumiverse-startup-text-muted', snapshot.textMuted);
  set('--lumiverse-startup-primary', snapshot.primary);
  root.setAttribute('data-tauri-desktop', '');
  if (snapshot.surfaceMode) root.setAttribute('data-desktop-surface', snapshot.surfaceMode);
  if ({native_corners}) root.setAttribute('data-desktop-native-corners', '');
  if (snapshot.surfaceMode === 'opaque') {{
    const rgb = snapshot.nativeColor || [10, 8, 18];
    const color = `rgb(${{rgb.join(',')}})`;
    set('--lumiverse-native-background', color);
    set('--lumiverse-startup-background', color);
    const surfaceStyle = document.createElement('style');
    surfaceStyle.id = 'lumiverse-native-surface';
    surfaceStyle.textContent = `
      html[data-desktop-surface="opaque"] {{
        background: var(--lumiverse-native-background) !important;
        --desktop-window-corner-radius: 0px !important;
        border-radius: 0 !important;
      }}
      html[data-desktop-surface="opaque"] body {{
        background: var(--lumiverse-native-background);
      }}
      /* Older frontends use the app root itself as the wallpaper surface. */
      html[data-desktop-surface="opaque"] [data-app-frame],
      html[data-desktop-surface="opaque"] [data-app-root]:not([data-app-frame] *) {{
        background-color: var(--lumiverse-native-background) !important;
        border-radius: 0 !important;
        clip-path: none !important;
      }}
    `;
    (document.head || root).appendChild(surfaceStyle);
  }}
  if ('{windows_corners}') root.setAttribute('data-desktop-windows-corners', '{windows_corners}');
  root.setAttribute('data-lumiverse-startup-shell', '');

  const mount = () => {{
    if (document.getElementById('lumiverse-startup-shell')) return;
    const shell = document.createElement('div');
    shell.id = 'lumiverse-startup-shell';
    shell.setAttribute('aria-hidden', 'true');
    shell.innerHTML = '<div class="lumiverse-startup-titlebar"><div class="lumiverse-startup-drag" data-tauri-drag-region="deep"><span class="lumiverse-startup-dot"></span><span>Lumiverse</span></div><span class="lumiverse-startup-controls"><i></i><i></i><i></i></span></div><div class="lumiverse-startup-pulse"></div>';
    const style = document.createElement('style');
    style.textContent = '#lumiverse-startup-shell{{position:fixed;inset:0;z-index:2147483647;pointer-events:none;background:var(--lumiverse-startup-background,#0a0812);color:var(--lumiverse-startup-text-muted,rgba(255,255,255,.64));font:600 12px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;letter-spacing:.02em}}.lumiverse-startup-titlebar{{position:relative;height:{titlebar_height}px;box-sizing:border-box;border-radius:{corner_radius}px {corner_radius}px 0 0;overflow:hidden;border-bottom:1px solid var(--lumiverse-startup-border,rgba(255,255,255,.08));background:color-mix(in srgb,var(--lumiverse-startup-background,#0a0812) 86%,transparent)}}.lumiverse-startup-drag{{position:absolute;inset:1px 1px 0;display:flex;align-items:center;justify-content:center;gap:8px;pointer-events:auto;cursor:grab;user-select:none;-webkit-user-select:none}}.lumiverse-startup-dot{{width:8px;height:8px;border-radius:999px;background:var(--lumiverse-startup-primary,#9370db);box-shadow:0 0 0 3px color-mix(in srgb,var(--lumiverse-startup-primary,#9370db) 12%,transparent)}}.lumiverse-startup-controls{{position:absolute;top:50%;right:12px;display:flex;gap:7px;transform:translateY(-50%)}}.lumiverse-startup-controls i{{display:block;width:11px;height:11px;border-radius:999px;border:1px solid var(--lumiverse-startup-border,rgba(255,255,255,.12))}}.lumiverse-startup-pulse{{position:absolute;top:50%;left:50%;width:42px;height:42px;margin:-21px;border-radius:50%;border:2px solid var(--lumiverse-startup-primary,#9370db);border-left-color:transparent;opacity:.55;animation:lumiverse-startup-spin .9s linear infinite}}@keyframes lumiverse-startup-spin{{to{{transform:rotate(360deg)}}}}';
    document.head.appendChild(style);
    document.body.appendChild(shell);
    // React routes are ready after their first commit. Plain HTML callbacks
    // and other documents without a React root are ready once parsed.
    const mounted = () =>
      !!document.querySelector('[data-app-root]') ||
      (document.getElementById('root')?.childElementCount ?? 0) > 0 ||
      (!document.getElementById('root') && document.readyState !== 'loading');
    let timeout;
    const dismiss = () => {{
      shell.remove(); style.remove(); root.removeAttribute('data-lumiverse-startup-shell'); observer.disconnect();
      document.removeEventListener('DOMContentLoaded', remove);
      clearTimeout(timeout);
    }};
    const remove = () => {{
      if (!mounted()) return false;
      dismiss(); return true;
    }};
    const observer = new MutationObserver(remove);
    observer.observe(document.documentElement, {{ childList: true, subtree: true }});
    document.addEventListener('DOMContentLoaded', remove, {{ once: true }});
    requestAnimationFrame(remove);
    // Only a failsafe for a broken page; normal dismissal follows readiness.
    timeout = setTimeout(dismiss, 15000);
  }};
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount, {{ once: true }});
}})();"#
    )
}

fn load_bounds<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<(i32, i32, u32, u32)> {
    let file = bounds_file(app)?;
    let data = std::fs::read_to_string(file).ok()?;
    let v: serde_json::Value = serde_json::from_str(&data).ok()?;
    let w = v.get("width")?.as_u64()? as u32;
    let h = v.get("height")?.as_u64()? as u32;
    if w == 0 || h == 0 {
        return None;
    }
    Some((
        v.get("x")?.as_i64()? as i32,
        v.get("y")?.as_i64()? as i32,
        w,
        h,
    ))
}

fn save_bounds_to_file<R: tauri::Runtime>(app: &AppHandle<R>, x: i32, y: i32, w: u32, h: u32) {
    if let Some(path) = bounds_file(app) {
        let json = serde_json::json!({ "x": x, "y": y, "width": w, "height": h });
        let _ = std::fs::write(
            path,
            serde_json::to_string_pretty(&json).unwrap_or_default(),
        );
    }
}

/// Clamp persisted physical-pixel bounds to a currently connected display's
/// work area. This avoids lost/off-screen windows after monitor or DPI changes.
fn sane_bounds(
    app: &AppHandle,
    (x, y, w, h): (i32, i32, u32, u32),
) -> Option<(i32, i32, u32, u32, f64)> {
    if w == 0 || h == 0 {
        return None;
    }

    let saved_left = i64::from(x);
    let saved_top = i64::from(y);
    let saved_right = saved_left + i64::from(w);
    let saved_bottom = saved_top + i64::from(h);
    let monitors = app.available_monitors().ok()?;
    let monitor = monitors
        .iter()
        .filter_map(|monitor| {
            let area = monitor.work_area();
            let left = i64::from(area.position.x);
            let top = i64::from(area.position.y);
            let right = left + i64::from(area.size.width);
            let bottom = top + i64::from(area.size.height);
            let overlap = (saved_right.min(right) - saved_left.max(left)).max(0)
                * (saved_bottom.min(bottom) - saved_top.max(top)).max(0);
            (overlap > 0).then_some((overlap, monitor))
        })
        .max_by_key(|(overlap, _)| *overlap)
        .map(|(_, monitor)| monitor)?;

    let area = monitor.work_area();
    let usable_width = area
        .size
        .width
        .saturating_sub((RESTORE_MARGIN * 2) as u32)
        .max(1);
    let usable_height = area
        .size
        .height
        .saturating_sub((RESTORE_MARGIN * 2) as u32)
        .max(1);
    let width = w.clamp(DEFAULT_WIDTH.min(usable_width), usable_width);
    let height = h.clamp(DEFAULT_HEIGHT.min(usable_height), usable_height);
    let min_x = area.position.x.saturating_add(RESTORE_MARGIN);
    let min_y = area.position.y.saturating_add(RESTORE_MARGIN);
    let max_x = area
        .position
        .x
        .saturating_add(area.size.width.min(i32::MAX as u32) as i32)
        .saturating_sub(width.min(i32::MAX as u32) as i32)
        .saturating_sub(RESTORE_MARGIN)
        .max(min_x);
    let max_y = area
        .position
        .y
        .saturating_add(area.size.height.min(i32::MAX as u32) as i32)
        .saturating_sub(height.min(i32::MAX as u32) as i32)
        .saturating_sub(RESTORE_MARGIN)
        .max(min_y);

    Some((
        x.clamp(min_x, max_x),
        y.clamp(min_y, max_y),
        width,
        height,
        monitor.scale_factor(),
    ))
}

fn persist_bounds<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &FrontendState,
    window: &tauri::WebviewWindow<R>,
) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    if let (Ok(pos), Ok(size)) = (window.inner_position(), window.inner_size()) {
        let bounds = (pos.x, pos.y, size.width, size.height);
        *state.bounds.lock().unwrap() = Some(bounds);
        save_bounds_to_file(app, bounds.0, bounds.1, bounds.2, bounds.3);
    }
}

/// Give the visible frontend its normal task-switcher presence, without
/// making the always-running tray host appear as a separate desktop app.
fn set_frontend_task_switcher_visible<R: tauri::Runtime>(
    app: &AppHandle<R>,
    window: &tauri::WebviewWindow<R>,
    visible: bool,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    app.set_dock_visibility(visible)
        .map_err(|error| error.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let _ = app;

    window
        .set_skip_taskbar(!visible)
        .map_err(|error| error.to_string())
}

fn reveal_frontend_window<R: tauri::Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    set_frontend_task_switcher_visible(app, window, true)?;
    #[cfg(target_os = "macos")]
    app.show().map_err(|error| error.to_string())?;
    if window.is_minimized().map_err(|error| error.to_string())? {
        window.unminimize().map_err(|error| error.to_string())?;
    }
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    emit_frontend_presence(app, window);
    emit_frontend_window_state(app);
    Ok(())
}

pub fn hide_frontend_window<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(FRONTEND_LABEL) {
        let state = app.state::<FrontendState>();
        persist_bounds(app, &state, &window);
        let _ = window.hide();
        let _ = set_frontend_task_switcher_visible(app, &window, false);
        emit_frontend_presence(app, &window);
        emit_frontend_window_state(app);
    }
}

// WebView2 creation deadlocks inside a synchronous Windows IPC callback.
// Dispatch on Tauri's worker pool there; macOS's WebKit configuration below
// requires the main thread. Use the same dispatch for every window creator.
#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
pub fn show_frontend(
    app: AppHandle,
    port: u16,
    custom_url: Option<String>,
    state: State<'_, FrontendState>,
) -> Result<(), String> {
    // BetterAuth's default callback origin is localhost. Keep the embedded
    // frontend on that exact host so its host-scoped SSO cookie survives the
    // provider callback (127.0.0.1 is a distinct cookie origin).
    let target = custom_url.unwrap_or_else(|| format!("http://localhost:{port}"));
    let url: tauri::Url = target
        .parse()
        .map_err(|e| format!("Invalid Lumiverse frontend URL: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Frontend URL must start with http:// or https://".into());
    }

    #[cfg(target_os = "windows")]
    let rounded_windows =
        supports_windows_rounded_corners(windows_version::OsVersion::current().build);
    #[cfg(not(target_os = "windows"))]
    let rounded_windows = false;
    let windows_corners = if cfg!(target_os = "windows") {
        if rounded_windows {
            "rounded"
        } else {
            "square"
        }
    } else {
        ""
    };

    // Keep the current URL and in-memory frontend state when the frontend is
    // hidden and reopened. Only reset to the frontend root if its server port
    // has genuinely changed.
    if let Some(window) = app.get_webview_window(FRONTEND_LABEL) {
        // Apply this on the reuse path too. The tray normally hides rather
        // than destroys the frontend window, so a newly changed shadow policy
        // must not wait for a full desktop-process restart.
        window
            .set_shadow(rounded_windows)
            .map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        if *state.surface_mode.lock().unwrap() != Some(SurfaceMode::Opaque) {
            enforce_frontend_content_corner_radius(&window)?;
        }
        let target_changed = window
            .url()
            .map(|current| {
                current.scheme() != url.scheme()
                    || current.host_str() != url.host_str()
                    || current.port_or_known_default() != url.port_or_known_default()
            })
            .unwrap_or(true);
        if target_changed {
            window.navigate(url).map_err(|e| e.to_string())?;
        }
        return reveal_frontend_window(&app, &window);
    }

    let mut startup_appearance = load_frontend_startup_appearance(&app);
    let surface_mode = resolved_surface_mode(startup_appearance.surface_mode);
    // The page receives the actual creation-time mode, including a Linux
    // compatibility override or a debug-only profiling override.
    startup_appearance.surface_mode = Some(surface_mode);
    let webview_background =
        surface_mode.webview_background(Backend::current(), startup_appearance.native_color);
    let popup_app = app.clone();
    let frontend_origin = url.origin().ascii_serialization();
    let mut builder = webview_window_builder(&app, FRONTEND_LABEL, WebviewUrl::External(url))
        .title(FRONTEND_TITLE)
        .disable_drag_drop_handler()
        .inner_size(DEFAULT_WIDTH as f64, DEFAULT_HEIGHT as f64)
        .min_inner_size(800.0, 600.0)
        // The frontend renders the title bar and window controls so it can
        // inherit the active Lumiverse theme on every desktop platform.
        .decorations(false)
        // The titlebar is rendered inside the WebView. On macOS an inactive
        // WebView otherwise consumes the first click only to activate the
        // window, so its drag region does not see that gesture.
        .accept_first_mouse(true)
        .shadow(rounded_windows)
        // The tray host starts without a Dock/taskbar entry. Enable the
        // frontend's entry immediately before its first show below.
        .skip_taskbar(true)
        // Surface opacity is a creation-time contract on all three backends.
        .transparent(surface_mode == SurfaceMode::Translucent)
        // Install a lightweight titlebar/surface before the remote frontend's
        // bundle executes. It removes itself as soon as the app root mounts.
        .initialization_script(frontend_startup_shell_script(
            &startup_appearance,
            windows_corners,
            &frontend_origin,
        ))
        // Embedded WebViews do not provide a browser download shelf. Publish
        // the native lifecycle so the frontend can show immediate feedback.
        .on_download(report_frontend_download)
        // Wry denies window.open by default. SSO relies on a user-initiated
        // about:blank popup so the provider does not replace the companion's
        // main frontend. Reuse the opener's WebView configuration/environment;
        // that keeps cookies and window.opener available for the completion
        // page's authenticated handoff on macOS, Windows, and Linux.
        .on_new_window(move |url, features| create_frontend_popup(&popup_app, url, features))
        .visible(false);
    if let Some([red, green, blue, alpha]) = webview_background {
        builder = builder.background_color(tauri::webview::Color(red, green, blue, alpha));
    }
    builder = configure_webview(builder);

    // Quality mode opts into the high-refresh WebView configuration where
    // macOS supports it. Balanced and efficiency retain WebKit's stock policy.
    #[cfg(target_os = "macos")]
    {
        if startup_appearance.high_refresh {
            if let Some(configuration) = high_refresh_webview_configuration() {
                builder = builder.with_webview_configuration(configuration);
            }
        }
    }

    let saved_bounds = state
        .bounds
        .lock()
        .unwrap()
        .clone()
        .or_else(|| load_bounds(&app));
    if let Some((x, y, w, h, scale)) = saved_bounds.and_then(|bounds| sane_bounds(&app, bounds)) {
        builder = builder
            .position(x as f64 / scale, y as f64 / scale)
            .inner_size(w as f64 / scale, h as f64 / scale);
        *state.bounds.lock().unwrap() = Some((x, y, w, h));
    } else {
        *state.bounds.lock().unwrap() = None;
        builder = builder.center();
    }

    let window = builder.build().map_err(|e| e.to_string())?;
    *state.surface_mode.lock().unwrap() = Some(surface_mode);
    *state.surface_color.lock().unwrap() = None;
    if surface_mode == SurfaceMode::Opaque {
        update_opaque_surface(&window, &state, startup_appearance.native_color)?;
    }
    eprintln!("[desktop-surface] created {surface_mode:?} frontend");
    #[cfg(all(debug_assertions, target_os = "macos"))]
    if std::env::var_os("LUMIVERSE_NATIVE_SURFACE").is_some() {
        window
            .with_webview(|webview| unsafe {
                use objc2::{msg_send, runtime::AnyObject};
                use objc2_foundation::ns_string;
                let ns_window = &*webview.ns_window().cast::<AnyObject>();
                let wk_view = &*webview.inner().cast::<AnyObject>();
                let opaque: bool = msg_send![ns_window, isOpaque];
                let draws: objc2::rc::Retained<AnyObject> =
                    msg_send![wk_view, valueForKey: ns_string!("drawsBackground")];
                let draws: bool = msg_send![&*draws, boolValue];
                eprintln!(
                    "[desktop-surface] AppKit opaque={opaque}, WebKit drawsBackground={draws}"
                );
            })
            .map_err(|error| error.to_string())?;
    }

    #[cfg(target_os = "linux")]
    crate::webview_media::configure_frontend_microphone(&window)?;
    // Applying this again after construction keeps a hot-reloaded frontend
    // from inheriting caption buttons from a previously decorated platform
    // window. A full desktop-process restart is still required to replace an
    // already-created native window.
    window.set_decorations(false).map_err(|e| e.to_string())?;
    window
        .set_shadow(rounded_windows)
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    if surface_mode == SurfaceMode::Translucent {
        enforce_frontend_content_corner_radius(&window)?;
    }
    // A newly-created hidden GTK window does not have a wl_surface yet. Apply
    // the Wayland effect after `show` below; the other platforms can install
    // their native material before the first visible frame.
    #[cfg(not(target_os = "linux"))]
    apply_frontend_native_appearance(
        &window,
        surface_mode.allows_blur(startup_appearance.blur),
        startup_appearance.dark,
        &startup_appearance.blur_intensity,
    )?;
    // Keep the frontend available from the tray after the user clicks the
    // native close button.
    let close_window = window.clone();
    let close_app = app.clone();
    window.on_window_event(move |event| {
        match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                hide_frontend_window(&close_app);
            }
            // Tauri exposes focus directly. Minimize/restore is represented by
            // a resize event on the desktop runtimes, so re-query all native
            // flags after either transition instead of guessing from web APIs.
            WindowEvent::Focused(_) => {
                crate::keybindings::frontend_focus_changed(&close_app);
                emit_frontend_presence(&close_app, &close_window);
            }
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                emit_frontend_presence(&close_app, &close_window);
                #[cfg(target_os = "linux")]
                if let Err(error) =
                    crate::wayland_background_effect::refresh_background_effect(&close_window)
                {
                    eprintln!(
                        "[desktop-appearance] failed to resize Wayland background effect: {error}"
                    );
                }
            }
            WindowEvent::Destroyed => {
                crate::system_audio::frontend_gone(&close_app);
                crate::keybindings::frontend_gone(&close_app);
                #[cfg(target_os = "linux")]
                if let Err(error) =
                    crate::wayland_background_effect::clear_background_effects(&close_window)
                {
                    eprintln!(
                        "[desktop-appearance] failed to clear Wayland background effect: {error}"
                    );
                }
                let _ = close_app.emit_to(
                    "main",
                    "desktop-frontend-window-state",
                    FrontendWindowState::CLOSED,
                );
            }
            _ => {}
        }
    });
    // `tauri dev` runs a debug build, where the inspector is available.
    #[cfg(debug_assertions)]
    if std::env::var_os("LUMIVERSE_PERF_NO_INSPECTOR").is_none() {
        window.open_devtools();
    }
    set_frontend_task_switcher_visible(&app, &window, true)?;
    // On macOS `show` unhides the NSApplication. Calling it before focusing
    // ensures the active app (and therefore the menu bar) becomes Lumiverse.
    #[cfg(target_os = "macos")]
    app.show().map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    apply_frontend_native_appearance(
        &window,
        surface_mode.allows_blur(startup_appearance.blur),
        startup_appearance.dark,
        &startup_appearance.blur_intensity,
    )?;
    window.set_focus().map_err(|e| e.to_string())?;
    emit_frontend_presence(&app, &window);
    emit_frontend_window_state(&app);
    Ok(())
}

/// Destroy the integrated browser and every extension widget hosted by it.
/// The catalog belongs to the browser's live page, so discard it as part of
/// the same operation; a newly opened browser will publish a fresh catalog.
#[tauri::command]
pub fn close_frontend(
    app: AppHandle,
    widget_state: State<'_, DesktopWidgetCatalogState>,
) -> Result<(), String> {
    let widgets = std::mem::take(&mut *widget_state.widgets.lock().unwrap());
    let mut failures = Vec::new();

    for widget in &widgets {
        if let Some(window) = app.get_webview_window(&extension_widget_label(widget)) {
            if let Err(error) = window.destroy() {
                failures.push(format!("{}: {error}", widget.title));
            }
        }
    }

    if let Some(window) = app.get_webview_window(FRONTEND_LABEL) {
        let state = app.state::<FrontendState>();
        persist_bounds(&app, &state, &window);
        let _ = set_frontend_task_switcher_visible(&app, &window, false);
        // Queue protocol-object cleanup before GTK destroys the wl_surface.
        // The Destroyed handler remains as a defensive fallback for native
        // destruction paths that do not pass through this command.
        #[cfg(target_os = "linux")]
        let _ = crate::wayland_background_effect::clear_background_effects(&window);
        if let Err(error) = window.destroy() {
            failures.push(format!("integrated browser: {error}"));
        }
    }

    emit_frontend_window_state(&app);
    app.emit_to(
        "main",
        "desktop-widget-catalog",
        Vec::<DesktopWidgetDescriptor>::new(),
    )
    .map_err(|error| error.to_string())?;

    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "Unable to close every desktop window: {}",
            failures.join(", ")
        ))
    }
}

/// Reload the current frontend URL and bring its window forward.
/// This preserves the user's route (and its query/hash) while reconnecting to
/// a restarted server or refreshing frontend assets.
#[tauri::command]
pub fn reload_frontend(app: AppHandle) -> Result<(), String> {
    reload_frontend_window(&app)
}

pub fn reload_frontend_window<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(FRONTEND_LABEL) {
        window.reload().map_err(|error| error.to_string())?;
        reveal_frontend_window(app, &window)?;
    }
    Ok(())
}

#[tauri::command]
pub fn save_frontend_bounds(
    app: AppHandle,
    state: State<'_, FrontendState>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) {
    *state.bounds.lock().unwrap() = Some((x, y, width, height));
    save_bounds_to_file(&app, x, y, width, height);
}

#[tauri::command]
pub fn frontend_visible(app: AppHandle) -> bool {
    app.get_webview_window(FRONTEND_LABEL)
        .map(|w| w.is_visible().unwrap_or(false))
        .unwrap_or(false)
}

/// Return a point-in-time native presence snapshot. The frontend calls this
/// after registering its event listener so reconnects and WebView reloads do
/// not depend on having observed every earlier window event.
#[tauri::command]
pub fn frontend_presence(app: AppHandle) -> Option<FrontendPresence> {
    app.get_webview_window(FRONTEND_LABEL)
        .map(|window| frontend_presence_for_window(&window))
}

#[tauri::command]
pub fn frontend_window_state(app: AppHandle) -> FrontendWindowState {
    frontend_window_state_for(&app)
}

/// The frontend owns the live Spindle placement registry. It publishes only
/// serializable metadata here; the desktop host validates and reflects it in
/// the tray instead of granting the frontend arbitrary window creation.
#[tauri::command]
pub fn set_desktop_widget_catalog(
    app: AppHandle,
    state: State<'_, DesktopWidgetCatalogState>,
    widgets: Vec<DesktopWidgetDescriptor>,
) -> Result<(), String> {
    if widgets.len() > 32
        || widgets
            .iter()
            .any(|widget| !valid_widget_descriptor(widget))
    {
        return Err("Invalid floating-widget catalog".into());
    }
    let mut ids = std::collections::HashSet::new();
    if widgets.iter().any(|widget| !ids.insert(widget.id.as_str())) {
        return Err("Floating-widget catalog has duplicate IDs".into());
    }
    let removed_widgets = {
        let mut catalog = state.widgets.lock().unwrap();
        let removed = catalog
            .iter()
            .filter(|widget| !ids.contains(widget.id.as_str()))
            .cloned()
            .collect::<Vec<_>>();
        *catalog = widgets.clone();
        removed
    };
    // A disabled extension disappears from the frontend-owned catalog. Close
    // any already-open native widget at the same time so stale Suite UI cannot
    // remain usable in a child WebView.
    for widget in &removed_widgets {
        if let Some(window) = app.get_webview_window(&extension_widget_label(widget)) {
            window.close().map_err(|error| error.to_string())?;
        }
    }
    // Widget state can change in the primary frontend (for example when an
    // extension expands its own UI). Reflect that change into an already open
    // child window rather than leaving it at the size it had when it opened.
    for widget in &widgets {
        if let Some(window) = app.get_webview_window(&extension_widget_label(widget)) {
            let height = widget
                .height
                .saturating_add(if widget.chromeless { 0 } else { 30 });
            window
                .set_size(LogicalSize::new(f64::from(widget.width), f64::from(height)))
                .map_err(|error| error.to_string())?;
        }
    }
    app.emit_to("main", "desktop-widget-catalog", widgets)
        .map_err(|error| error.to_string())
}

/// Accept a size reported by a native widget child. The label check prevents
/// one extension window from changing another extension's catalog entry.
#[tauri::command]
pub fn sync_desktop_widget_size(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, DesktopWidgetCatalogState>,
    widget_id: String,
    width: u32,
    height: u32,
) -> Result<(), String> {
    // `widget_id` is local to the pop-out's frontend instance; see
    // `widget_for_window_label`. Matching on the label also limits a widget
    // window to resizing itself.
    let _ = widget_id;
    let updated = {
        let mut widgets = state.widgets.lock().unwrap();
        let widget = widgets
            .iter_mut()
            .find(|entry| extension_widget_label(entry) == window.label())
            .ok_or("That floating widget is no longer registered")?;
        if !valid_widget_size(widget.chromeless, width, height) {
            return Err("Invalid floating-widget size".into());
        }
        widget.width = width;
        widget.height = height;
        widget.clone()
    };
    app.emit_to(FRONTEND_LABEL, "desktop-widget-size", updated)
        .map_err(|error| error.to_string())
}

/// The primary frontend sends this immediately after an extension calls
/// FloatWidgetHandle.setSize. It closes the timing gap between the in-memory
/// placement change and the next tray-catalog publication.
#[tauri::command]
pub fn resize_extension_widget(
    app: AppHandle,
    state: State<'_, DesktopWidgetCatalogState>,
    widget_id: String,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let widget = {
        let mut widgets = state.widgets.lock().unwrap();
        let widget = widgets
            .iter_mut()
            .find(|entry| entry.id == widget_id)
            .ok_or("That floating widget is no longer registered")?;
        if !valid_widget_size(widget.chromeless, width, height) {
            return Err("Invalid floating-widget size".into());
        }
        widget.width = width;
        widget.height = height;
        widget.clone()
    };
    eprintln!(
        "[desktop-widget] received primary resize request id={} width={} height={}",
        widget.id, widget.width, widget.height
    );
    if let Some(window) = app.get_webview_window(&extension_widget_label(&widget)) {
        let height = widget
            .height
            .saturating_add(if widget.chromeless { 0 } else { 30 });
        window
            .set_size(LogicalSize::new(f64::from(widget.width), f64::from(height)))
            .map_err(|error| error.to_string())?;
        eprintln!(
            "[desktop-widget] applied primary resize request id={}",
            widget.id
        );
    } else {
        eprintln!(
            "[desktop-widget] no open pop-out for resize request id={}",
            widget.id
        );
    }
    Ok(())
}

#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
pub fn show_extension_widget(
    app: AppHandle,
    state: State<'_, DesktopWidgetCatalogState>,
    widget_id: String,
) -> Result<(), String> {
    let widget = state
        .widgets
        .lock()
        .unwrap()
        .iter()
        .find(|entry| entry.id == widget_id)
        .cloned()
        .ok_or("That floating widget is no longer registered")?;
    let frontend = app
        .get_webview_window(FRONTEND_LABEL)
        .ok_or("Open the integrated browser before popping out an extension widget")?;
    let mut url = frontend.url().map_err(|error| error.to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("The current Lumiverse frontend cannot host extension widgets".into());
    }
    url.set_path("/widget.html");
    url.set_fragment(None);
    {
        let mut query = url.query_pairs_mut();
        query.clear();
        query.append_pair("desktopWidgetExtension", &widget.extension_id);
        query.append_pair("desktopWidgetIndex", &widget.index.to_string());
        query.append_pair("desktopWidgetTitle", &widget.title);
        query.append_pair(
            "desktopWidgetChromeless",
            if widget.chromeless { "1" } else { "0" },
        );
        query.append_pair("desktopWidgetWidth", &widget.width.to_string());
        query.append_pair("desktopWidgetHeight", &widget.height.to_string());
    }

    let label = extension_widget_label(&widget);
    if let Some(window) = app.get_webview_window(&label) {
        window
            .set_ignore_cursor_events(false)
            .map_err(|error| error.to_string())?;
        // A non-focusable macOS window activates the application's last
        // focusable window when clicked. That can restore the minimized main
        // frontend; let the pop-out become key instead.
        window
            .set_focusable(true)
            .map_err(|error| error.to_string())?;
        window
            .set_shadow(false)
            .map_err(|error| error.to_string())?;
        window.show().map_err(|error| error.to_string())?;
    } else {
        let builder = configure_webview(webview_window_builder(
            &app,
            &label,
            WebviewUrl::External(url),
        ))
        .title(&widget.title)
        .inner_size(
            f64::from(widget.width),
            f64::from(
                widget
                    .height
                    .saturating_add(if widget.chromeless { 0 } else { 30 }),
            ),
        )
        .min_inner_size(
            if widget.chromeless {
                f64::from(CHROMELESS_WIDGET_MIN_SIZE)
            } else {
                f64::from(CHROMED_WIDGET_MIN_WIDTH)
            },
            if widget.chromeless {
                f64::from(CHROMELESS_WIDGET_MIN_SIZE)
            } else {
                f64::from(CHROMED_WIDGET_MIN_HEIGHT + 30)
            },
        )
        .decorations(false)
        // Widgets already draw their own visual edge. A native shadow
        // becomes a conspicuous border around transparent content.
        .shadow(false)
        .transparent(!crate::linux_runtime::opaque())
        .background_color(if crate::linux_runtime::opaque() {
            tauri::webview::Color(17, 16, 23, 255)
        } else {
            tauri::webview::Color(0, 0, 0, 0)
        })
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        // Keep creation non-activating while still delivering the user's
        // first deliberate click to the WebView's controls/drag regions.
        .accept_first_mouse(true)
        // Do not take focus when it opens, but accept focus from a click
        // so the operating system does not redirect that activation to
        // the minimized main frontend window.
        .focusable(true)
        .resizable(true)
        .visible(false);
        let window = builder.build().map_err(|error| error.to_string())?;
        window
            .set_shadow(false)
            .map_err(|error| error.to_string())?;
        let close_app = app.clone();
        let close_widget_id = widget.id.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { .. } = event {
                let _ = emit_widget_popout_state(&close_app, close_widget_id.clone(), false);
            }
        });
        window.show().map_err(|error| error.to_string())?;
    }
    emit_widget_popout_state(&app, widget.id, true)?;
    Ok(())
}

/// Close a native widget and mount its registered root back in the main
/// frontend. The calling child is checked so a pop-out cannot return some
/// other extension's widget.
#[tauri::command]
pub fn return_extension_widget(
    window: WebviewWindow,
    state: State<'_, DesktopWidgetCatalogState>,
    widget_id: String,
) -> Result<(), String> {
    // `widget_id` is local to the pop-out's frontend instance; see
    // `widget_for_window_label`.
    let _ = widget_id;
    if widget_for_window_label(&state.widgets.lock().unwrap(), window.label()).is_none() {
        return Err("That floating widget is no longer registered".into());
    }
    window.close().map_err(|error| error.to_string())
}

/// Tray equivalent of `return_extension_widget`. The tray is part of the
/// trusted native host, so it can return any registered widget on the user's
/// behalf without pretending to be a widget WebView.
#[tauri::command]
pub fn return_extension_widget_from_tray(
    app: AppHandle,
    state: State<'_, DesktopWidgetCatalogState>,
    widget_id: String,
) -> Result<(), String> {
    let widget = state
        .widgets
        .lock()
        .unwrap()
        .iter()
        .find(|entry| entry.id == widget_id)
        .cloned()
        .ok_or("That floating widget is no longer registered")?;
    if let Some(window) = app.get_webview_window(&extension_widget_label(&widget)) {
        window.close().map_err(|error| error.to_string())?;
        return Ok(());
    }
    emit_widget_popout_state(&app, widget.id, false)
}

fn resolved_surface_mode(requested: Option<SurfaceMode>) -> SurfaceMode {
    #[cfg(debug_assertions)]
    let debug_override = match std::env::var("LUMIVERSE_NATIVE_SURFACE").as_deref() {
        Ok("opaque") => Some(SurfaceMode::Opaque),
        Ok("translucent") => Some(SurfaceMode::Translucent),
        _ => None,
    };
    #[cfg(not(debug_assertions))]
    let debug_override = None;
    SurfaceMode::resolve(requested, crate::linux_runtime::opaque(), debug_override)
}

fn update_opaque_surface(
    window: &WebviewWindow,
    state: &FrontendState,
    color: [u8; 3],
) -> Result<(), String> {
    if *state.surface_color.lock().unwrap() == Some(color) {
        return Ok(());
    }
    let [red, green, blue] = color;
    let background = Some(tauri::webview::Color(red, green, blue, 255));
    // The combined WebviewWindow setter would turn off WK drawsBackground.
    // Window-only preserves it. WebView2/GTK accept a fully opaque WebView color.
    #[cfg(target_os = "macos")]
    AsRef::<Webview>::as_ref(window)
        .window()
        .set_background_color(background)
        .map_err(|error| error.to_string())?;
    #[cfg(not(target_os = "macos"))]
    window
        .set_background_color(background)
        .map_err(|error| error.to_string())?;
    window.eval(&format!(
        "document.documentElement.style.setProperty('--lumiverse-native-background', 'rgb({red}, {green}, {blue})')"
    )).map_err(|error| error.to_string())?;
    *state.surface_color.lock().unwrap() = Some(color);
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendSurfaceStatus {
    surface_mode: SurfaceMode,
    restart_required: bool,
}

/// Apply the native material behind an opt-in translucent frontend theme.
/// The document provides the color/tint itself, while the native effect
/// supplies the platform blur. This is shared by the launch snapshot and the
/// live frontend command, so their first and steady-state frames agree.
#[cfg(any(target_os = "windows", test))]
fn supports_windows_rounded_corners(build: u32) -> bool {
    build >= 22_000
}

#[cfg(any(target_os = "windows", test))]
fn supports_windows_system_backdrop(build: u32) -> bool {
    // This is the same cutoff used by window-vibrancy 0.6 before it selects
    // DWMWA_SYSTEMBACKDROP_TYPE instead of SetWindowCompositionAttribute.
    build >= 22_523
}

fn apply_frontend_native_appearance(
    window: &WebviewWindow,
    blur: bool,
    dark: bool,
    blur_intensity: &str,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{
            apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial, NSVisualEffectState,
        };

        // The semantic macOS material follows the system appearance itself.
        let _ = dark;
        // Tauri 2.11 does not clear macOS vibrancy when `set_effects(None)` is
        // called. Manage the tagged NSVisualEffectView directly so blur can be
        // disabled while retaining a translucent document tint.
        let material = blur.then(|| match blur_intensity {
            "subtle" => NSVisualEffectMaterial::WindowBackground,
            "strong" => NSVisualEffectMaterial::HudWindow,
            _ => NSVisualEffectMaterial::Sidebar,
        });
        let window_for_effect = window.clone();

        window
            .run_on_main_thread(move || {
                if let Err(error) = clear_vibrancy(&window_for_effect) {
                    eprintln!("[desktop-appearance] failed to clear macOS material: {error}");
                    return;
                }
                if let Some(material) = material {
                    if let Err(error) = apply_vibrancy(
                        &window_for_effect,
                        material,
                        Some(NSVisualEffectState::Active),
                        None,
                    ) {
                        eprintln!("[desktop-appearance] failed to apply macOS material: {error}");
                    }
                }
            })
            .map_err(|error| error.to_string())?;
    }

    #[cfg(target_os = "windows")]
    {
        use tauri::window::{Effect, EffectsBuilder};

        // Windows system backdrops do not expose a blur-radius selection.
        let _ = (dark, blur_intensity);
        if blur {
            let windows_build = windows_version::OsVersion::current().build;
            let effect = if supports_windows_system_backdrop(windows_build) {
                // On current Windows 11, Acrylic maps to the supported
                // DWMSBT_TRANSIENTWINDOW backdrop. The previous Blur effect
                // uses the legacy ACCENT_ENABLE_BLURBEHIND path, which flickers
                // badly while a window is dragged or resized on build 22621+.
                Effect::Acrylic
            } else {
                // Older Windows releases do not have the system-backdrop API.
                // Keep the existing frosted blur there; Acrylic would also use
                // a legacy accent policy and performs worse on Windows 10.
                Effect::Blur
            };
            window
                .set_effects(EffectsBuilder::new().effect(effect).build())
                .map_err(|error| error.to_string())?;
        } else {
            window
                .set_effects(None)
                .map_err(|error| error.to_string())?;
        }
    }

    #[cfg(target_os = "linux")]
    {
        // The protocol deliberately leaves the blur algorithm/intensity to the
        // compositor. The page continues to provide Lumiverse's tint.
        let _ = (dark, blur_intensity);
        crate::wayland_background_effect::set_background_effect(
            window,
            blur && !crate::linux_runtime::opaque(),
        )?;
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (window, blur, dark, blur_intensity);
    }

    Ok(())
}

/// Apply the native material behind an opt-in translucent frontend theme.
///
/// The document provides the color/tint itself, while the native effect
/// supplies the platform blur. Unsupported platforms deliberately no-op so
/// the same theme remains usable as a regular translucent CSS surface.
#[tauri::command]
pub fn configure_frontend_appearance(
    app: AppHandle,
    blur: bool,
    dark: bool,
    blur_intensity: Option<String>,
    surface_mode: Option<SurfaceMode>,
) -> Result<FrontendSurfaceStatus, String> {
    #[cfg(debug_assertions)]
    eprintln!(
        "[desktop-appearance] native-effect request: blur={blur}, dark={dark}, intensity={blur_intensity:?}"
    );

    let window = app
        .get_webview_window(FRONTEND_LABEL)
        .ok_or("Frontend is not open")?;
    let state = app.state::<FrontendState>();
    let actual = state
        .surface_mode
        .lock()
        .unwrap()
        .unwrap_or(SurfaceMode::Translucent);
    apply_frontend_native_appearance(
        &window,
        actual.allows_blur(blur),
        dark,
        blur_intensity.as_deref().unwrap_or("balanced"),
    )?;
    Ok(FrontendSurfaceStatus {
        surface_mode: actual,
        restart_required: resolved_surface_mode(surface_mode) != actual,
    })
}

/// Persist the last resolved page surface and titlebar palette. It is limited
/// to simple CSS token values and is only used as a non-interactive launch
/// shell before the actual frontend is ready.
#[tauri::command]
pub fn cache_frontend_startup_appearance(
    app: AppHandle,
    appearance: FrontendStartupAppearance,
) -> Result<(), String> {
    if !valid_startup_appearance(&appearance) {
        return Err("Invalid frontend startup appearance".into());
    }
    save_frontend_startup_appearance(&app, &appearance)?;
    let state = app.state::<FrontendState>();
    let opaque = *state.surface_mode.lock().unwrap() == Some(SurfaceMode::Opaque);
    if opaque {
        if let Some(window) = app.get_webview_window(FRONTEND_LABEL) {
            update_opaque_surface(&window, &state, appearance.native_color)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{
        download_file_name, frontend_startup_shell_script, is_frontend_popup_label,
        supports_windows_rounded_corners, supports_windows_system_backdrop, valid_widget_size,
        FrontendStartupAppearance, WIDGET_MAX_HEIGHT, WIDGET_MAX_WIDTH,
    };

    #[test]
    fn old_startup_caches_preserve_translucency_and_new_caches_roundtrip_the_mode() {
        let mut cache = serde_json::to_value(FrontendStartupAppearance::default()).unwrap();
        cache.as_object_mut().unwrap().remove("surfaceMode");
        let old: FrontendStartupAppearance = serde_json::from_value(cache).unwrap();
        assert_eq!(old.surface_mode, None);
        let new = FrontendStartupAppearance::default();
        let new: FrontendStartupAppearance =
            serde_json::from_slice(&serde_json::to_vec(&new).unwrap()).unwrap();
        assert_eq!(
            new.surface_mode,
            Some(crate::desktop_surface::SurfaceMode::Opaque)
        );
    }

    #[test]
    fn rounds_only_supported_windows_frames() {
        assert!(!supports_windows_rounded_corners(19_045));
        assert!(!supports_windows_rounded_corners(21_999));
        assert!(supports_windows_rounded_corners(22_000));

        let appearance = FrontendStartupAppearance::default();
        let rounded =
            frontend_startup_shell_script(&appearance, "rounded", "http://localhost:3000");
        let square = frontend_startup_shell_script(&appearance, "square", "http://localhost:3000");
        assert!(rounded.contains("border-radius:8px 8px 0 0;overflow:hidden"));
        assert!(square.contains("border-radius:0px 0px 0 0;overflow:hidden"));
    }

    #[test]
    fn selects_system_backdrops_at_window_vibrancy_cutoff() {
        assert!(!supports_windows_system_backdrop(22_522));
        assert!(supports_windows_system_backdrop(22_523));
        assert!(supports_windows_system_backdrop(26_200));
    }

    #[test]
    fn recognizes_only_generated_frontend_popup_labels() {
        assert!(is_frontend_popup_label("frontend-popup-1"));
        assert!(is_frontend_popup_label("frontend-popup-2048"));
        assert!(!is_frontend_popup_label("frontend"));
        assert!(!is_frontend_popup_label("frontend-popup-"));
        assert!(!is_frontend_popup_label("frontend-popup-settings"));
        assert!(!is_frontend_popup_label("frontend-popup-1-other"));
    }

    #[test]
    fn download_name_prefers_the_native_destination() {
        let url = "http://localhost:3000/characters/123/export"
            .parse()
            .unwrap();
        assert_eq!(
            download_file_name(&url, Some(Path::new("/tmp/Alice.charx"))),
            "Alice.charx"
        );
        assert_eq!(download_file_name(&url, None), "export");
    }

    #[test]
    fn chromeless_widgets_can_contract_to_their_visible_surface() {
        assert!(valid_widget_size(true, 48, 48));
        assert!(!valid_widget_size(false, 48, 48));
        assert!(valid_widget_size(false, 160, 100));
        assert!(!valid_widget_size(true, 23, 48));
    }

    #[test]
    fn widgets_can_grow_to_large_display_sizes() {
        assert!(valid_widget_size(false, 1720, 1362));
        assert!(valid_widget_size(
            false,
            WIDGET_MAX_WIDTH,
            WIDGET_MAX_HEIGHT
        ));
        assert!(!valid_widget_size(false, WIDGET_MAX_WIDTH + 1, 100));
        assert!(!valid_widget_size(true, 48, WIDGET_MAX_HEIGHT + 1));
    }
}

/// Show the small native settings window used to configure a cloud frontend.
#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
pub fn show_frontend_url_settings(app: AppHandle) -> Result<(), String> {
    const LABEL: &str = "frontend-url-settings";
    if let Some(window) = app.get_webview_window(LABEL) {
        fit_connection_dialog(&window);
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }

    let monitor = app
        .get_webview_window(FRONTEND_LABEL)
        .and_then(|window| window.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let (width, height, min_width, min_height) = monitor
        .as_ref()
        .map(|monitor| {
            let work = monitor.work_area();
            connection_dialog_size(work.size.width, work.size.height, monitor.scale_factor())
        })
        .unwrap_or((620.0, 680.0, 320.0, 240.0));
    let mut builder = configure_webview(webview_window_builder(
        &app,
        LABEL,
        WebviewUrl::App("custom-url.html".into()),
    ))
    .title("Instance Connection")
    .inner_size(width, height)
    .min_inner_size(min_width, min_height)
    .resizable(true);
    if let Some(monitor) = monitor {
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        builder = builder.position(
            f64::from(area.position.x) / scale + (f64::from(area.size.width) / scale - width) / 2.0,
            f64::from(area.position.y) / scale
                + (f64::from(area.size.height) / scale - height) / 2.0,
        );
    } else {
        builder = builder.center();
    }
    let window = builder.build().map_err(|e| e.to_string())?;
    let resized = window.clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. }
        ) {
            fit_connection_dialog(&resized);
        }
    });
    window.set_focus().map_err(|e| e.to_string())
}

fn fit_connection_dialog(window: &WebviewWindow) {
    let Some(monitor) = window.current_monitor().ok().flatten() else {
        return;
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (w, h, min_w, min_h) = connection_dialog_size(area.size.width, area.size.height, scale);
    let _ = window.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
    if let Ok(size) = window.inner_size() {
        let current = size.to_logical::<f64>(scale);
        let available_w = (f64::from(area.size.width) / scale - 32.0).max(w);
        let available_h = (f64::from(area.size.height) / scale - 72.0).max(h);
        if current.width > available_w || current.height > available_h {
            let _ = window.set_size(tauri::LogicalSize::new(
                current.width.min(available_w),
                current.height.min(available_h),
            ));
        }
    }
}

// Tauri monitor work areas are physical; window-builder dimensions are logical.
fn connection_dialog_size(width: u32, height: u32, scale: f64) -> (f64, f64, f64, f64) {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let width = (f64::from(width) / scale - 32.0).max(1.0).min(620.0);
    // Reserve titlebar space as well as a margin on small scaled displays.
    let height = (f64::from(height) / scale - 72.0).max(1.0).min(680.0);
    (width, height, width.min(320.0), height.min(240.0))
}

#[cfg(test)]
mod connection_geometry_tests {
    use super::connection_dialog_size;
    #[test]
    fn fits_scaled_work_areas_without_an_oversized_minimum() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let (w, h, mw, mh) = connection_dialog_size(1024, 768, scale);
            assert!(w < 1024.0 / scale && h < 768.0 / scale);
            assert!(mw <= w && mh <= h);
        }
        assert_eq!(
            connection_dialog_size(2560, 1440, 1.0),
            (620.0, 680.0, 320.0, 240.0)
        );
    }
}
