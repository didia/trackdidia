# Desktop builds log

Back to [Documentation Log](../log.md). Canonical page:
[desktop-builds.md](../desktop-builds.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2026-12-22 | New `evening_loop_status`, `_check`, `_install`, `_uninstall` and `_run_now` commands managing a launchd job; no capability change. | [assistant.md](../assistant.md#the-scheduled-evening-run) | `src-tauri/src/evening_loop.rs`, `main.rs` |
| 2026-12-22 | Started hidden at login (`--hidden`), tray menu carries the assistant state, background throttling disabled, new `desktop_set_presence` command; no capability change. | [desktop-builds.md](../desktop-builds.md), [llm-bridge.md](../llm-bridge.md) | `src-tauri/src/desktop_shell.rs`, `main.rs`, `tauri.conf.json`, `src/lib/desktop-shell.test.ts` |
| 2026-12-22 | Menu-bar capture, Pomodoro and countdown; Mac-wide capture shortcut | `docs/desktop-builds.md` | `src-tauri/src/desktop_shell.rs` |
| 2026-12-22 | Tauri file drop disabled so in-page drag and drop works | `docs/desktop-builds.md` | `tauri.conf.json` |
| 2026-12-09 | Added the `oauth_loopback_cancel` command; `oauth_loopback_start` now returns a `sessionId` that `oauth_loopback_wait` requires; no capability change. | [desktop-builds.md](../desktop-builds.md), [calendar-sync.md](../calendar-sync.md) | `src-tauri/src/oauth_loopback.rs`, `src-tauri/src/main.rs` |
| 2026-12-09 | `oauth_loopback_start` gained optional `fixed_port` and `redirect_host` parameters (defaults unchanged); no capability change. | [desktop-builds.md](../desktop-builds.md), [calendar-sync.md](../calendar-sync.md) | `src-tauri/src/oauth_loopback.rs` |
| 2026-11-02 | The tray's Quitter waits (at most 4 s) for the webview's last sync publish when multi-device sync automation is on: new `desktop_set_exit_handshake` and `desktop_exit` commands and the `desktop-quit-requested` event; unchanged (immediate exit) otherwise. | `docs/desktop-builds.md`, `docs/multi-device-sync.md` | `src-tauri/src/desktop_shell.rs`, `main.rs`, `src/lib/sync/quit-publish.test.ts` |
| 2026-10-12 | Dropped the IMAP/mail-parsing crates and the Microsoft/Gmail HTTP hosts from the native allowlist; tray and autostart are now configured from Settings → Application de bureau and serve the LLM bridge. | `docs/desktop-builds.md` | `src-tauri/Cargo.toml`, `src-tauri/src/provider_http.rs` |
| 2026-10-02 | Removed the separate RescueTime HTTP command; RescueTime now uses the allowlisted native provider HTTP command | `docs/desktop-builds.md` | `main.rs`, `provider_http.rs` |
| 2026-09-08 | Email triage tray (`tray-icon`), autostart plugin, and `email_triage_set_desktop_prefs` command | `docs/desktop-builds.md`, `docs/email-triage.md` | `email_triage_desktop.rs`, `capabilities/default.json` |
| 2026-09-08 | Added `tauri-plugin-opener` plus Gmail OAuth loopback and provider HTTP Tauri commands | `docs/desktop-builds.md`, `docs/email-triage.md` | `oauth_loopback.rs`, `provider_http.rs`, `capabilities/default.json` |
| 2026-09-04 | `Tasks.json` is no longer a local build prerequisite | `docs/desktop-builds.md` | removed static imports |
| 2026-08-13 | Added `npm run mac-install` to copy the release `Trackdidia.app` into `/Applications` | `docs/desktop-builds.md` | `scripts/mac-install.sh`, `package.json` |

## Entry template

```text
YYYY-MM-DD | <concise behavior/documentation change> | <canonical docs> | <code, test, issue, or plan evidence>
```
