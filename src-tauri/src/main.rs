#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai_cli;
mod app_nap;
mod backup;
mod db;
mod desktop_shell;
mod device_id;
mod evening_loop;
mod git_log;
mod llm_bridge;
mod oauth_loopback;
mod pomodoro_alarm;
mod provider_http;
mod restore;
mod storage_paths;
mod sync_folder;
mod vault;

/// Tests that spawn processes take this for reading, tests that bind, release and rebind a fixed
/// port for writing: until it execs, a forked child holds a copy of every open listener.
#[cfg(test)]
pub(crate) static SPAWN_LOCK: std::sync::RwLock<()> = std::sync::RwLock::new(());

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StoragePaths {
    database_path: String,
    connection_string: String,
    environment: String,
}

#[tauri::command]
fn resolve_storage_paths(app: tauri::AppHandle) -> Result<StoragePaths, String> {
    let app_data_dir = storage_paths::app_data_dir(&app)?;
    let (database_file_name, environment) = storage_paths::database_file_name();

    let database_path = app_data_dir.join(database_file_name);
    let connection_string = format!("sqlite:{database_file_name}");

    Ok(StoragePaths {
        database_path: database_path.to_string_lossy().into_owned(),
        connection_string,
        environment: environment.to_string(),
    })
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![desktop_shell::HIDDEN_ARG]),
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        desktop_shell::open_capture(app);
                    }
                })
                .build(),
        )
        .manage(ai_cli::AiCliState::default())
        .manage(db::DbState::default())
        .manage(oauth_loopback::OAuthLoopbackState::default())
        .manage(desktop_shell::DesktopShellState::default())
        .manage(llm_bridge::LlmBridgeState::default())
        .manage(pomodoro_alarm::PomodoroAlarmState::default())
        .setup(|app| {
            desktop_shell::register_close_handler(app.handle());
            desktop_shell::open_at_launch(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            resolve_storage_paths,
            device_id::sync_device_id,
            backup::ensure_backup_dir,
            backup::prune_backups,
            sync_folder::sync_prepare_folder,
            sync_folder::sync_publish,
            sync_folder::sync_list_peers,
            sync_folder::sync_read_bundle,
            db::db_connect,
            restore::db_restore_backup,
            db::db_execute,
            db::db_select,
            vault::vault_check_availability,
            vault::vault_store_secret,
            vault::vault_load_secret,
            vault::vault_delete_secret,
            oauth_loopback::oauth_loopback_start,
            oauth_loopback::oauth_loopback_wait,
            oauth_loopback::oauth_loopback_cancel,
            provider_http::provider_http_request,
            git_log::git_log_commits,
            desktop_shell::desktop_set_run_in_tray,
            desktop_shell::desktop_set_tray_title,
            desktop_shell::desktop_set_exit_handshake,
            desktop_shell::desktop_exit,
            desktop_shell::desktop_set_presence,
            evening_loop::evening_loop_status,
            evening_loop::evening_loop_check,
            evening_loop::evening_loop_install,
            evening_loop::evening_loop_uninstall,
            evening_loop::evening_loop_run_now,
            desktop_shell::desktop_report_startup,
            desktop_shell::desktop_tray_exists,
            pomodoro_alarm::pomodoro_alarm_set,
            pomodoro_alarm::pomodoro_alarm_clear,
            llm_bridge::llm_bridge_configure,
            llm_bridge::llm_bridge_respond,
            ai_cli::ai_cli_status,
            ai_cli::ai_cli_models,
            ai_cli::ai_cli_run
        ])
        .build(tauri::generate_context!())
        .expect("error while running Trackdidia")
        .run(|_app, event| {
            // Running AI tools must not outlive the app.
            if let tauri::RunEvent::Exit = event {
                ai_cli::kill_all();
            }
            // A click on the Dock icon brings back a window that is hidden.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                desktop_shell::show_main_window(_app);
            }
        });
}
