# Desktop Development and Builds

See also: [changelog](logs/desktop-builds.md).

TrackDidia has two useful development modes:

- Vite/browser preview for fast UI work;
- Tauri desktop for durable storage and native behavior.

## Prerequisites

- Node.js/npm compatible with the committed lockfile;
- Rust toolchain for Tauri development/builds;
- platform-specific Tauri build prerequisites.

## Install

```bash
npm install
```

Dependencies are locked by `package-lock.json`.

## Browser preview

```bash
npm run dev
```

Vite listens on `0.0.0.0:1420` with a strict port. Browser preview uses
`MemoryRepository`.

Appropriate checks:

- layout and responsive styling;
- route navigation;
- deterministic domain/UI interactions;
- unit/integration tests.

Not validated by preview:

- persistence across reload;
- SQLite migrations;
- manual/automatic backups;
- Tauri storage paths;
- native notifications;
- release/debug database separation.

## Tauri development

```bash
npm run tauri dev
```

Tauri runs `npm run dev`, then opens `http://localhost:1420` in the main desktop
window. Debug builds use:

- `trackdidia.dev.db`;
- backups under the chosen destination's `backups-dev/` subdirectory;
- their own Keychain entries (service `trackdidia.dev`), so accounts are connected separately;
- debug logging enabled by `import.meta.env.DEV`.

The configured main window is 1440×960, resizable, with minimum 1100×760.

## Tests and production frontend

```bash
npm run test
npm run build
```

The frontend build runs TypeScript checking and writes Vite assets to `dist/`.
Treat locally built artifacts as potentially sensitive if the working tree contains
personal data.

## Native production bundle

```bash
npm run tauri build
```

Tauri runs `npm run build`, consumes `dist/`, and targets all configured platform
bundle formats. Icons and metadata come from `src-tauri/tauri.conf.json`.

Release builds use:

- product name `TrackDidia`;
- version `0.1.0`;
- identifier `com.trackdidia.desktop`;
- production `trackdidia.db` and `{destination}/backups/`.

The Rust crate version and Tauri configuration version should stay aligned when
preparing a release.

## Install the macOS app locally

After a native production bundle exists, copy it into `/Applications`:

```bash
npm run tauri build
npm run mac-install
```

`npm run mac-install` runs `scripts/mac-install.sh`. That script:

- locates `Trackdidia.app` in `src-tauri/target/release/bundle/macos/`, or in
  `$CARGO_TARGET_DIR` / an explicit path argument when those are set;
- quits a running Trackdidia process if present;
- replaces `/Applications/Trackdidia.app`;
- clears quarantine attributes with `xattr -cr`.

It does not build the app, delete user data, or touch the production SQLite
database. The installed app continues to use
`~/Library/Application Support/com.trackdidia.desktop/`.

## Native plugins and permissions

The Rust host registers:

- `tauri-plugin-notification`;
- `tauri-plugin-dialog`;
- `tauri-plugin-opener` (system browser for the Google Calendar OAuth consent and task source links);
- `tauri-plugin-autostart` (optional launch-at-login, Settings → Application de bureau; the LaunchAgent
  passes `--hidden`, see [Keeping the app running](llm-bridge.md#keeping-the-app-running));
- a global shortcut plugin (⌘⇧K, registered only while the tray is on)
- system tray (`tray-icon` feature) for the optional hide-on-close tray, so the [LLM bridge](llm-bridge.md#keeping-the-app-running) keeps answering;
- the custom `resolve_storage_paths` command;
- the custom `ensure_backup_dir` and `prune_backups` commands, and the `sync_*` folder commands
  (`sync_folder.rs`, not called by the app yet);
- the custom `provider_http_request`, `oauth_loopback_start`, `oauth_loopback_wait`, and
  `oauth_loopback_cancel` commands (the latter two take the session id returned by start) (Google Calendar OAuth and provider HTTP, including OpenRouter and RescueTime, from the Rust host).
  `oauth_loopback_start` optionally takes a fixed port and a `localhost` redirect host for providers
  that need an exact registered redirect URI; see [calendar-sync.md](calendar-sync.md#oauth-vault-and-scopes);
- the custom `db_connect`, `db_execute`, and `db_select` commands (`src-tauri/src/db.rs`),
  a hand-rolled single-connection sqlx pool that replaces `tauri-plugin-sql`.

The default main-window capability grants:

- `core:default`;
- `notification:default`;
- `dialog:default`;
- `opener:default`;
- `autostart:default`.

The tray icon is created at runtime when **Réduire dans la barre système à la fermeture** is enabled;
closing the main window hides it until **Afficher** in the tray menu (or a click on the Dock icon), or
**Quitter**. The menu also carries the assistant's state and two entries
([Keeping the app running](llm-bridge.md#keeping-the-app-running)), **Capture rapide** and **Pomodoro**;
the running countdown shows beside the icon (`desktop_set_tray_title`), and ⌘⇧K opens capture from any
app. Another app holding that shortcut only disables the shortcut. **Quitter** exits the
process at once, unless multi-device sync automation is on: then the host asks the webview to publish first
(`desktop-quit-requested` event, answered by the `desktop_exit` command) and exits after at most 4 s whatever
happens ([Automatic triggers](multi-device-sync.md#automatic-triggers)). `desktop_set_exit_handshake` and
`desktop_exit` are app commands registered in `main.rs` and need no capability entry (`core:default` already
covers the event listener).

`desktop_set_presence` and the `evening_loop_*` commands (the [scheduled evening
run](assistant.md#the-scheduled-evening-run)'s launchd job) are also app commands. The main window is created hidden (`"visible": false`) and
shown at setup unless the app was started with `--hidden`; `backgroundThrottling` is disabled so a hidden
window keeps answering (macOS 14 and later). `desktop_report_startup` and `desktop_tray_exists` are app
commands too: the first shows the window after a hidden start when startup needs the user.

New native APIs require both plugin initialization and capability review.

## Release safety checklist

Before distributing a build:

1. Run `npm run test`.
2. Run `npm run build`.
3. Run `cargo check --manifest-path src-tauri/Cargo.toml`.
4. Exercise the app through `npm run tauri dev` against the development database.
5. Verify a fresh database applies all migrations.
6. Verify an existing database upgrades without losing entries/tasks/settings.
7. Create and inspect a manual backup.
8. Check Pomodoro sound and notification permission behavior.
9. Confirm no real API key is in committed files.
10. Build the native bundle and smoke-test the installed artifact.

## Data continuity

Application updates should preserve the app-data directory as long as the identifier
remains stable and the installer does not remove user data. Release and development
databases are deliberately distinct, so testing cannot silently mutate production
data.

Before changing any of these, document and test migration behavior:

- Tauri identifier;
- product name/path behavior;
- SQLite filenames;
- backup destination setting and environment subdirectory names;
- schema migration IDs;
- application settings serialization.

There is currently no automated updater or documented signing/notarization pipeline
in the repository. Do not imply that a generated bundle is ready for public
distribution without completing the relevant platform release requirements.

## Related documentation

- [Architecture](architecture.md)
- [Storage and backups](storage-and-backups.md)
- [Conventions](conventions.md)

The main window sets `dragDropEnabled: false`: with Tauri's own file drop handling on, the web
view never receives HTML5 drag and drop, which the week calendar uses. No feature takes files
dropped on the window.
