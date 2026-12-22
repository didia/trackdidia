//! Installs the launchd job of the scheduled evening run. The runner itself is
//! `tools/trackdidia-loop.mjs`, written next to its configuration in the app data folder. The client
//! token goes to the Keychain through `security -i`, so it is never a process argument, and nothing
//! here logs it.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const RUNNER: &str = include_str!("../../tools/trackdidia-loop.mjs");
#[cfg(target_os = "macos")]
const KEYCHAIN_ACCOUNT: &str = "loop-token";
const DIRECTORY: &str = "loop";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoopConfig {
    url: String,
    time: String,
    claude: String,
    node: String,
    keychain_service: String,
    keychain_account: String,
    mcp_config: String,
    log: String,
    directory: String,
    app: Option<String>,
    client_id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastRun {
    at: String,
    date: Option<String>,
    status: String,
    seconds: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopStatus {
    supported: bool,
    installed: bool,
    time: Option<String>,
    client_id: Option<String>,
    /// The bridge port the job calls.
    port: Option<u16>,
    /// The job runs an older script, or a program it was installed with is gone.
    stale: bool,
    last: Option<LastRun>,
}

fn label(app: &AppHandle) -> String {
    let build = if cfg!(debug_assertions) { ".dev" } else { "" };
    format!("{}{build}.evening-loop", app.config().identifier)
}

/// A development build shares the app data folder with the installed app, never the job's files.
fn directory_name() -> &'static str {
    if cfg!(debug_assertions) {
        "loop.dev"
    } else {
        DIRECTORY
    }
}

fn loop_directory(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage_paths::app_data_dir(app)?.join(directory_name()))
}

fn plist_path(app: &AppHandle) -> Result<PathBuf, String> {
    let home = app.path().home_dir().map_err(|error| error.to_string())?;
    Ok(home
        .join("Library/LaunchAgents")
        .join(format!("{}.plist", label(app))))
}

fn parse_time(time: &str) -> Option<(u8, u8)> {
    let (hour, minute) = time.split_once(':')?;
    if hour.len() != 2 || minute.len() != 2 {
        return None;
    }
    let hour = hour.parse::<u8>().ok().filter(|value| *value < 24)?;
    let minute = minute.parse::<u8>().ok().filter(|value| *value < 60)?;
    Some((hour, minute))
}

/// Only what the app generates goes into the `security -i` command line.
fn is_token(token: &str) -> bool {
    (16..=256).contains(&token.len()) && token.chars().all(|c| c.is_ascii_hexdigit())
}

#[cfg(any(target_os = "macos", test))]
fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(any(target_os = "macos", test))]
fn render_plist(label: &str, program: &[&str], path: &str, hour: u8, minute: u8) -> String {
    let arguments: String = program
        .iter()
        .map(|value| format!("    <string>{}</string>\n", escape_xml(value)))
        .collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{label}</string>
  <key>ProgramArguments</key>
  <array>
{arguments}  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>{path}</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>{hour}</integer>
    <key>Minute</key>
    <integer>{minute}</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>/dev/null</string>
  <key>StandardErrorPath</key>
  <string>/dev/null</string>
</dict>
</plist>
"#,
        label = escape_xml(label),
        path = escape_xml(path),
    )
}

fn read_config(directory: &Path) -> Option<LoopConfig> {
    let text = std::fs::read_to_string(directory.join("config.json")).ok()?;
    serde_json::from_str(&text).ok()
}

fn port_of(url: &str) -> Option<u16> {
    url.strip_prefix("http://127.0.0.1:")?
        .split('/')
        .next()?
        .parse()
        .ok()
}

fn is_stale(directory: &Path, config: &LoopConfig) -> bool {
    let script = std::fs::read_to_string(directory.join("trackdidia-loop.mjs"));
    !script.is_ok_and(|text| text == RUNNER)
        || !Path::new(&config.node).exists()
        || !Path::new(&config.claude).exists()
}

fn last_run(directory: &Path) -> Option<LastRun> {
    let text = std::fs::read_to_string(directory.join("loop.log")).ok()?;
    serde_json::from_str(text.lines().rev().find(|line| !line.trim().is_empty())?).ok()
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use std::io::Write;
    use std::os::unix::fs::MetadataExt;
    use std::process::{Command, Stdio};

    /// Finder gives the app a bare PATH: the user's shell knows where these are.
    pub fn find_programs() -> Result<(String, String), String> {
        let output = Command::new("/bin/zsh")
            // The path only: an alias or a shell function is not something launchd can start.
            .args(["-ilc", "whence -p node; whence -p claude"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|error| error.to_string())?;
        let text = String::from_utf8_lossy(&output.stdout);
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
        let usual = [
            home.join(".claude/local"),
            home.join(".local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ];
        let find = |name: &str| {
            text.lines()
                .map(str::trim)
                .find(|line| line.starts_with('/') && line.ends_with(&format!("/{name}")))
                .map(str::to_owned)
                .or_else(|| {
                    usual
                        .iter()
                        .map(|directory| directory.join(name))
                        .find(|path| path.is_file())
                        .map(|path| path.to_string_lossy().into_owned())
                })
        };
        Ok((
            find("node").ok_or("node_missing")?,
            find("claude").ok_or("claude_missing")?,
        ))
    }

    pub fn store_token(service: &str, token: &str) -> Result<(), String> {
        let mut child = Command::new("/usr/bin/security")
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "keychain_failed".to_string())?;
        let command = format!(
            "add-generic-password -U -s \"{service}\" -a \"{KEYCHAIN_ACCOUNT}\" -w \"{token}\"\n"
        );
        child
            .stdin
            .take()
            .ok_or("keychain_failed")?
            .write_all(command.as_bytes())
            .map_err(|_| "keychain_failed".to_string())?;
        let status = child.wait().map_err(|_| "keychain_failed".to_string())?;
        // `security -i` succeeds even when its command does not: read it back.
        let stored = Command::new("/usr/bin/security")
            .args([
                "find-generic-password",
                "-s",
                service,
                "-a",
                KEYCHAIN_ACCOUNT,
                "-w",
            ])
            .output()
            .map_err(|_| "keychain_failed".to_string())?;
        if status.success() && String::from_utf8_lossy(&stored.stdout).trim() == token {
            Ok(())
        } else {
            Err("keychain_failed".into())
        }
    }

    pub fn delete_token(service: &str) {
        let _ = Command::new("/usr/bin/security")
            .args([
                "delete-generic-password",
                "-s",
                service,
                "-a",
                KEYCHAIN_ACCOUNT,
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    fn domain(home: &Path) -> Result<String, String> {
        let uid = std::fs::metadata(home)
            .map_err(|error| error.to_string())?
            .uid();
        Ok(format!("gui/{uid}"))
    }

    fn launchctl(arguments: &[&str]) -> bool {
        Command::new("/bin/launchctl")
            .args(arguments)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    pub fn unload(home: &Path, label: &str) -> Result<(), String> {
        launchctl(&["bootout", &format!("{}/{label}", domain(home)?)]);
        Ok(())
    }

    pub fn load(home: &Path, plist: &Path) -> Result<(), String> {
        let plist = plist.to_string_lossy();
        let domain = domain(home)?;
        // Right after `bootout`, the old job can still be stopping.
        for _ in 0..5 {
            if launchctl(&["bootstrap", &domain, &plist]) {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        Err("launchd_failed".into())
    }

    pub fn spawn_now(config: &LoopConfig, directory: &Path, path: &str) -> Result<(), String> {
        let mut child = Command::new(&config.node)
            .arg(directory.join("trackdidia-loop.mjs"))
            .arg(directory.join("config.json"))
            .arg("--now")
            .env("PATH", path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "node_missing".to_string())?;
        std::thread::spawn(move || child.wait());
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn search_path(node: &str, claude: &str) -> String {
    let parent = |program: &str| {
        Path::new(program)
            .parent()
            .map(|dir| dir.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    format!(
        "{}:{}:/usr/bin:/bin:/usr/sbin:/sbin",
        parent(node),
        parent(claude)
    )
}

/// The `.app` bundle this process runs from; none in development.
#[cfg(target_os = "macos")]
fn app_bundle() -> Option<String> {
    let executable = std::env::current_exe().ok()?;
    executable
        .ancestors()
        .find(|path| path.extension().is_some_and(|extension| extension == "app"))
        .map(|path| path.to_string_lossy().into_owned())
}

fn status(app: &AppHandle) -> Result<LoopStatus, String> {
    let directory = loop_directory(app)?;
    let installed = plist_path(app)?.exists();
    // Read without the job too: its client must be found to be revoked.
    let config = read_config(&directory);
    let running = config.as_ref().filter(|_| installed);
    Ok(LoopStatus {
        supported: cfg!(target_os = "macos"),
        installed,
        time: running.map(|config| config.time.clone()),
        port: running.and_then(|config| port_of(&config.url)),
        stale: running.is_some_and(|config| is_stale(&directory, config)),
        client_id: config.map(|config| config.client_id),
        last: last_run(&directory),
    })
}

#[tauri::command]
pub fn evening_loop_status(app: AppHandle) -> Result<LoopStatus, String> {
    status(&app)
}

/// Checked before the app creates a client for it.
#[tauri::command]
pub async fn evening_loop_check() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        system::find_programs().map(|_| ())
    }
    #[cfg(not(target_os = "macos"))]
    Err("unsupported".into())
}

#[tauri::command]
pub async fn evening_loop_install(
    app: AppHandle,
    time: String,
    port: u16,
    token: String,
    client_id: String,
) -> Result<LoopStatus, String> {
    let (hour, minute) = parse_time(&time).ok_or("invalid_time")?;
    if !is_token(&token) {
        return Err("invalid_token".into());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, port, client_id, hour, minute);
        Err("unsupported".into())
    }
    #[cfg(target_os = "macos")]
    {
        let (node, claude) = system::find_programs()?;
        let label = label(&app);
        let directory = loop_directory(&app)?;
        let plist = plist_path(&app)?;
        let home = app.path().home_dir().map_err(|error| error.to_string())?;
        let write = |path: PathBuf, text: &str| {
            std::fs::write(path, text).map_err(|_| "write_failed".to_string())
        };
        std::fs::create_dir_all(&directory).map_err(|_| "write_failed")?;
        if let Some(parent) = plist.parent() {
            std::fs::create_dir_all(parent).map_err(|_| "write_failed")?;
        }
        let text = |path: PathBuf| path.to_string_lossy().into_owned();
        let script = directory.join("trackdidia-loop.mjs");
        let config_path = directory.join("config.json");
        let config = LoopConfig {
            url: format!("http://127.0.0.1:{port}/mcp"),
            time,
            claude: claude.clone(),
            node: node.clone(),
            keychain_service: label.clone(),
            keychain_account: KEYCHAIN_ACCOUNT.into(),
            mcp_config: text(directory.join("mcp.json")),
            log: text(directory.join("loop.log")),
            directory: text(directory.clone()),
            app: app_bundle(),
            client_id,
        };
        system::store_token(&label, &token)?;
        write(script.clone(), RUNNER)?;
        write(
            config_path.clone(),
            &serde_json::to_string_pretty(&config).map_err(|_| "write_failed")?,
        )?;
        let program = [node.as_str(), &text(script), &text(config_path)];
        system::unload(&home, &label)?;
        write(
            plist.clone(),
            &render_plist(&label, &program, &search_path(&node, &claude), hour, minute),
        )?;
        if let Err(error) = system::load(&home, &plist) {
            let _ = std::fs::remove_file(&plist);
            system::delete_token(&label);
            return Err(error);
        }
        status(&app)
    }
}

#[tauri::command]
pub async fn evening_loop_uninstall(app: AppHandle) -> Result<LoopStatus, String> {
    #[cfg(target_os = "macos")]
    {
        let label = label(&app);
        let home = app.path().home_dir().map_err(|error| error.to_string())?;
        system::unload(&home, &label)?;
        system::delete_token(&label);
        let plist = plist_path(&app)?;
        if plist.exists() {
            std::fs::remove_file(plist).map_err(|_| "write_failed")?;
        }
        let directory = loop_directory(&app)?;
        if directory.exists() {
            std::fs::remove_dir_all(directory).map_err(|_| "write_failed")?;
        }
    }
    status(&app)
}

/// "Relancer": one run now, the same script outside its schedule.
#[tauri::command]
pub fn evening_loop_run_now(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let directory = loop_directory(&app)?;
        let config = read_config(&directory)
            .filter(|_| plist_path(&app).is_ok_and(|plist| plist.exists()))
            .ok_or("not_installed")?;
        let path = search_path(&config.node, &config.claude);
        system::spawn_now(&config, &directory, &path)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("unsupported".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_clock_times_only() {
        assert_eq!(parse_time("20:30"), Some((20, 30)));
        assert_eq!(parse_time("00:00"), Some((0, 0)));
        for wrong in ["24:00", "20:60", "8:30", "2030", ""] {
            assert_eq!(parse_time(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn reads_the_port_of_the_job() {
        assert_eq!(port_of("http://127.0.0.1:4545/mcp"), Some(4545));
        assert_eq!(port_of("http://example.org:4545/mcp"), None);
    }

    #[test]
    fn keeps_development_files_apart() {
        // Tests build in debug.
        assert_eq!(directory_name(), "loop.dev");
    }

    #[test]
    fn accepts_generated_tokens_only() {
        assert!(is_token(&"a1".repeat(32)));
        assert!(!is_token("short"));
        assert!(!is_token(&format!("{}\" -w x", "a1".repeat(32))));
    }

    #[test]
    fn writes_a_job_with_escaped_paths_and_the_time() {
        let plist = render_plist(
            "com.example.evening-loop",
            &["/usr/local/bin/node", "/Users/a & b/loop.mjs"],
            "/usr/bin:/bin",
            20,
            5,
        );
        assert!(plist.contains("<string>/Users/a &amp; b/loop.mjs</string>"));
        assert!(plist.contains("<integer>20</integer>"));
        assert!(plist.contains("<integer>5</integer>"));
        assert!(!plist.contains("RunAtLoad"));
    }
}
