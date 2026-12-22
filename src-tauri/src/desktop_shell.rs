use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{IsMenuItem, Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, Wry};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

const TRAY_ID: &str = "desktop-tray";
/// Opens quick capture from any app, while the menu-bar icon is enabled.
const CAPTURE_SHORTCUT: &str = "CmdOrCtrl+Shift+K";
const CAPTURE_EVENT: &str = "desktop-capture";
const FOCUS_EVENT: &str = "desktop-open-focus";
/// The argument the launch-at-login entry passes: start in the tray, window hidden.
pub const HIDDEN_ARG: &str = "--hidden";
/// Emitted to the webview for a tray entry it has to carry out.
const TRAY_ACTION_EVENT: &str = "desktop-tray-action";
/// Emitted to the webview when the tray's Quit is chosen while the webview has asked to publish first.
const QUIT_REQUESTED_EVENT: &str = "desktop-quit-requested";
/// How long the host waits for the webview to answer with `desktop_exit` before it exits anyway. A bit
/// above the 3 s cap of the webview's own last publish (SYNC_QUIT_PUBLISH_CAP_MS), so a stuck or
/// missing webview can never keep the app from quitting.
const QUIT_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(4);

/// What the tray menu says about the assistant, as the webview last told it.
#[derive(Clone, Default)]
pub struct Presence {
    /// One line of state; empty hides the line.
    pub status: String,
    /// `None` hides the pause entry.
    pub paused: Option<bool>,
    pub evening: bool,
}

pub struct DesktopShellState {
    pub run_in_tray: Mutex<bool>,
    presence: Mutex<Presence>,
    /// True while the webview listens for `QUIT_REQUESTED_EVENT` and promises to call `desktop_exit`.
    pub exit_handshake: AtomicBool,
    /// True once a tray Quit is waiting for that answer.
    pub exit_pending: AtomicBool,
    /// True once the webview has started up normally.
    webview_ready: AtomicBool,
}

impl Default for DesktopShellState {
    fn default() -> Self {
        Self {
            run_in_tray: Mutex::new(false),
            presence: Mutex::new(Presence::default()),
            exit_handshake: AtomicBool::new(false),
            exit_pending: AtomicBool::new(false),
            webview_ready: AtomicBool::new(false),
        }
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Brings the window forward and asks the webview to open something.
fn open_from_menu(app: &AppHandle, event: &str) {
    show_main_window(app);
    let _ = app.emit(event, ());
}

pub fn open_capture(app: &AppHandle) {
    open_from_menu(app, CAPTURE_EVENT);
}

/// Exits the app from the main thread (the tray menu already runs there; the timer thread does not).
fn exit_app(app: &AppHandle) {
    let handle = app.clone();
    if app.run_on_main_thread(move || handle.exit(0)).is_err() {
        app.exit(0);
    }
}

/// The tray's Quit. Without the handshake the app exits at once, as it always did. With it, the webview
/// is asked to publish first (event) and answers with `desktop_exit`; a timer exits anyway if it never
/// does. A second Quit while one is waiting exits at once.
fn request_quit(app: &AppHandle) {
    let state = app.state::<DesktopShellState>();
    let handshake = state.exit_handshake.load(Ordering::SeqCst);
    let already_pending = state.exit_pending.swap(true, Ordering::SeqCst);
    if !handshake || already_pending || app.emit(QUIT_REQUESTED_EVENT, ()).is_err() {
        exit_app(app);
        return;
    }
    let app_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_HANDSHAKE_TIMEOUT);
        exit_app(&app_handle);
    });
}

fn build_menu(app: &AppHandle) -> Result<Menu<Wry>, String> {
    let presence = app
        .state::<DesktopShellState>()
        .presence
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let item = |id: &str, label: &str, enabled: bool| {
        MenuItem::with_id(app, id, label, enabled, None::<&str>)
            .map_err(|error| format!("Impossible de creer le menu {label}: {error}"))
    };
    let mut items = Vec::new();
    if !presence.status.is_empty() {
        items.push(item("status", &presence.status, false)?);
    }
    if presence.evening {
        items.push(item("evening", "Préparer ma soirée", true)?);
    }
    if let Some(paused) = presence.paused {
        let label = if paused {
            "Reprendre l'assistant"
        } else {
            "Suspendre l'assistant"
        };
        items.push(item("toggle-pause", label, true)?);
    }
    items.push(item("capture", "Capture rapide", true)?);
    items.push(item("focus", "Pomodoro", true)?);
    items.push(item("show", "Afficher", true)?);
    items.push(item("quit", "Quitter", true)?);
    let refs: Vec<&dyn IsMenuItem<Wry>> = items
        .iter()
        .map(|entry| entry as &dyn IsMenuItem<Wry>)
        .collect();
    Menu::with_items(app, &refs)
        .map_err(|error| format!("Impossible de creer le menu barre systeme: {error}"))
}

fn build_tray(app: &AppHandle) -> Result<(), String> {
    if app.tray_by_id(TRAY_ID).is_some() {
        return Ok(());
    }
    let menu = build_menu(app)?;
    let icon = app
        .default_window_icon()
        .ok_or_else(|| "Icone application introuvable".to_string())?
        .clone();
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "capture" => open_capture(app),
            "focus" => open_from_menu(app, FOCUS_EVENT),
            "quit" => request_quit(app),
            "evening" => {
                show_main_window(app);
                let _ = app.emit(TRAY_ACTION_EVENT, "evening");
            }
            "toggle-pause" => {
                let _ = app.emit(TRAY_ACTION_EVENT, "toggle-pause");
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)
        .map_err(|error| format!("Impossible de creer la barre systeme: {error}"))?;
    Ok(())
}

fn remove_tray(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_visible(false);
    }
    let _ = app.remove_tray_by_id(TRAY_ID);
}

pub fn sync_tray_visibility(app: &AppHandle, run_in_tray: bool) -> Result<(), String> {
    if run_in_tray {
        build_tray(app)?;
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_visible(true);
        }
    } else {
        remove_tray(app);
    }
    Ok(())
}

#[tauri::command]
pub fn desktop_set_run_in_tray(
    app: AppHandle,
    state: State<DesktopShellState>,
    run_in_tray: bool,
) -> Result<(), String> {
    if run_in_tray {
        sync_tray_visibility(&app, true)?;
        *state
            .run_in_tray
            .lock()
            .map_err(|_| "Etat bureau verrouille".to_string())? = true;
        // Another app may hold the shortcut; the menu item still works without it.
        if !app.global_shortcut().is_registered(CAPTURE_SHORTCUT) {
            let _ = app.global_shortcut().register(CAPTURE_SHORTCUT);
        }
    } else {
        let _ = app.global_shortcut().unregister(CAPTURE_SHORTCUT);
        *state
            .run_in_tray
            .lock()
            .map_err(|_| "Etat bureau verrouille".to_string())? = false;
        sync_tray_visibility(&app, false)?;
        // Started hidden but without a tray to stay in: the window is the only way back.
        if app
            .get_webview_window("main")
            .is_some_and(|window| !window.is_visible().unwrap_or(true))
        {
            show_main_window(&app);
        }
    }
    Ok(())
}

/// Text beside the menu-bar icon (the running countdown); empty clears it.
#[tauri::command]
pub fn desktop_set_tray_title(app: AppHandle, title: String) -> Result<(), String> {
    match app.tray_by_id(TRAY_ID) {
        Some(tray) => tray
            .set_title(Some(title))
            .map_err(|error| format!("Impossible de modifier la barre systeme: {error}")),
        None => Ok(()),
    }
}

/// What the tray menu shows about the assistant.
#[tauri::command]
pub fn desktop_set_presence(
    app: AppHandle,
    state: State<DesktopShellState>,
    status: String,
    paused: Option<bool>,
    evening: bool,
) -> Result<(), String> {
    *state
        .presence
        .lock()
        .map_err(|_| "Etat bureau verrouille".to_string())? = Presence {
        status,
        paused,
        evening,
    };
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(build_menu(&app)?))
            .map_err(|error| format!("Impossible de mettre a jour le menu: {error}"))?;
    }
    Ok(())
}

/// How long a hidden start waits for the webview before it shows the window anyway.
const HIDDEN_START_DEADLINE: Duration = Duration::from_secs(60);

fn starts_hidden<I: IntoIterator<Item = String>>(arguments: I) -> bool {
    arguments.into_iter().any(|argument| argument == HIDDEN_ARG)
}

/// Shows the window at launch, unless the login entry asked for a start in the tray. The tray is
/// built at once so a hidden app is never out of reach; the saved preference then decides.
pub fn open_at_launch(app: &AppHandle) {
    if !starts_hidden(std::env::args()) || sync_tray_visibility(app, true).is_err() {
        show_main_window(app);
        return;
    }
    if let Ok(mut run_in_tray) = app.state::<DesktopShellState>().run_in_tray.lock() {
        *run_in_tray = true;
    }
    // A page that never loads could not ask to be shown.
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(HIDDEN_START_DEADLINE);
        if !app
            .state::<DesktopShellState>()
            .webview_ready
            .load(Ordering::SeqCst)
        {
            show_main_window(&app);
        }
    });
}

/// The webview's word on its startup. Anything that needs the user (the in-memory fallback, the
/// first-run profile choice) shows the window, even after a hidden start.
#[tauri::command]
pub fn desktop_report_startup(
    app: AppHandle,
    state: State<DesktopShellState>,
    needs_attention: bool,
) {
    state.webview_ready.store(true, Ordering::SeqCst);
    if needs_attention {
        show_main_window(&app);
    }
}

/// Whether the tray icon exists, which the saved preference alone does not say.
#[tauri::command]
pub fn desktop_tray_exists(app: AppHandle) -> bool {
    app.tray_by_id(TRAY_ID).is_some()
}

/// The webview calls this when it starts listening for `QUIT_REQUESTED_EVENT` (sync automation on) and
/// when it stops. While false the tray's Quit exits immediately.
#[tauri::command]
pub fn desktop_set_exit_handshake(state: State<DesktopShellState>, enabled: bool) {
    state.exit_handshake.store(enabled, Ordering::SeqCst);
}

/// The webview's answer to `QUIT_REQUESTED_EVENT`, after its last publish. Safe to call repeatedly.
#[tauri::command]
pub fn desktop_exit(app: AppHandle) {
    exit_app(&app);
}

pub fn register_close_handler(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let app_handle = app.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let run_in_tray = *app_handle
                    .state::<DesktopShellState>()
                    .run_in_tray
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if run_in_tray {
                    api.prevent_close();
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let _ = window.hide();
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_login_entry_argument_hides_the_window() {
        assert!(starts_hidden(["app".into(), HIDDEN_ARG.into()]));
        assert!(!starts_hidden(["app".to_string()]));
        assert!(!starts_hidden(["app".into(), "--hidden-thing".into()]));
    }
}
