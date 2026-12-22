//! Restoring a backup, in two steps so the live database is never touched while it is open.
//!
//! 1. `db_restore_backup` checks the chosen file, copies it beside the database as `<db>.restore`
//!    with multi-device sync switched off, and restarts the app.
//! 2. `apply_pending_restore` runs before the first connection: it renames the current database (and
//!    its `-wal`/`-shm`) to `<db>.before-restore-<time>`, then moves the pending copy into place.
//!    Nothing is deleted.

use crate::storage_paths;
use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions, Connection, Row};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

const SIDE_FILES: [&str; 3] = ["", "-wal", "-shm"];

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn pending_path(database: &Path) -> PathBuf {
    with_suffix(database, ".restore")
}

/// A development backup never goes over production, or the reverse.
fn check_environment(source: &Path, environment: &str) -> Result<(), String> {
    let folder = source.parent().and_then(Path::file_name).and_then(|name| name.to_str());
    let other = if environment == "production" { "backups-dev" } else { "backups" };
    if folder == Some(other) {
        return Err("Cette sauvegarde vient de l'autre environnement.".to_string());
    }
    Ok(())
}

/// Validates `source` and stages it as the pending restore of `database`.
async fn stage(source: &Path, database: &Path, latest_schema: i64) -> Result<(), String> {
    let staging = with_suffix(database, ".restore-staging");
    let invalid = |error: sqlx::Error| format!("Sauvegarde illisible: {error}");
    std::fs::copy(source, &staging).map_err(|error| format!("Copie impossible: {error}"))?;

    let checked = async {
        let mut connection = SqliteConnectOptions::new()
            .filename(&staging)
            .connect()
            .await
            .map_err(invalid)?;
        let integrity: String = sqlx::query("PRAGMA integrity_check")
            .fetch_one(&mut connection)
            .await
            .map_err(invalid)?
            .get(0);
        if integrity != "ok" {
            return Err("La sauvegarde est endommagee.".to_string());
        }
        let schema: i64 = sqlx::query("SELECT COALESCE(MAX(id), 0) FROM schema_migrations")
            .fetch_one(&mut connection)
            .await
            .map_err(|_| "Ce fichier n'est pas une sauvegarde Trackdidia.".to_string())?
            .get(0);
        if schema == 0 || schema > latest_schema {
            return Err("Cette sauvegarde demande une version plus recente de l'application.".to_string());
        }
        // Old data must not be published to another laptop as if it were current.
        sqlx::query(
            "UPDATE app_settings SET value = json_set(value, '$.multiDeviceSyncEnabled', json('false')) WHERE id = 1",
        )
        .execute(&mut connection)
        .await
        .map_err(|_| "Ce fichier n'est pas une sauvegarde Trackdidia.".to_string())?;
        connection.close().await.map_err(invalid)
    }
    .await;

    if let Err(error) = checked {
        let _ = std::fs::remove_file(&staging);
        return Err(error);
    }
    std::fs::rename(&staging, pending_path(database))
        .map_err(|error| format!("Preparation de la restauration impossible: {error}"))
}

/// Puts a staged backup in place. Returns whether one was applied.
pub fn apply_pending_restore(database: &Path) -> Result<bool, String> {
    let pending = pending_path(database);
    if !pending.exists() {
        return Ok(false);
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default();
    let kept = with_suffix(database, &format!(".before-restore-{stamp}"));
    for suffix in SIDE_FILES {
        let current = with_suffix(database, suffix);
        if current.exists() {
            std::fs::rename(&current, with_suffix(&kept, suffix))
                .map_err(|error| format!("Mise de cote de la base impossible: {error}"))?;
        }
    }
    std::fs::rename(&pending, database)
        .map_err(|error| format!("Restauration impossible: {error}"))?;
    Ok(true)
}

/// Stages the chosen backup and restarts the app; returns only when the backup is refused.
#[tauri::command]
pub async fn db_restore_backup(app: AppHandle, source: String, latest_schema: i64) -> Result<(), String> {
    let (file_name, environment) = storage_paths::database_file_name();
    let source = PathBuf::from(source);
    check_environment(&source, environment)?;
    let database = storage_paths::app_data_dir(&app)?.join(file_name);
    stage(&source, &database, latest_schema).await?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn database(path: &Path, schema: i64, title: &str) {
        let mut connection = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .connect()
            .await
            .unwrap();
        for statement in [
            "CREATE TABLE schema_migrations (id INTEGER)".to_string(),
            "CREATE TABLE app_settings (id INTEGER, value TEXT)".to_string(),
            format!("INSERT INTO schema_migrations VALUES ({schema})"),
            format!(
                "INSERT INTO app_settings VALUES (1, '{{\"title\":\"{title}\",\"multiDeviceSyncEnabled\":true}}')"
            ),
        ] {
            sqlx::query(&statement).execute(&mut connection).await.unwrap();
        }
        connection.close().await.unwrap();
    }

    async fn settings(path: &Path) -> String {
        let mut connection = SqliteConnectOptions::new().filename(path).connect().await.unwrap();
        let value: String = sqlx::query("SELECT value FROM app_settings")
            .fetch_one(&mut connection)
            .await
            .unwrap()
            .get(0);
        connection.close().await.unwrap();
        value
    }

    #[tokio::test]
    async fn restores_over_the_current_database_and_keeps_it() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("trackdidia.db");
        let backup = dir.path().join("backup.db");
        database(&live, 5, "current").await;
        database(&backup, 4, "older").await;

        stage(&backup, &live, 5).await.unwrap();
        assert!(settings(&live).await.contains("current"));
        assert!(apply_pending_restore(&live).unwrap());

        let restored = settings(&live).await;
        assert!(restored.contains("older"));
        assert!(restored.contains("\"multiDeviceSyncEnabled\":false"));
        let kept = std::fs::read_dir(dir.path())
            .unwrap()
            .filter(|entry| {
                entry.as_ref().unwrap().file_name().to_string_lossy().contains("before-restore")
            })
            .count();
        assert_eq!(kept, 1);
        assert!(!apply_pending_restore(&live).unwrap());
    }

    #[tokio::test]
    async fn refuses_a_newer_schema_and_a_file_that_is_not_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("trackdidia.db");
        let newer = dir.path().join("newer.db");
        let text = dir.path().join("notes.db");
        database(&newer, 9, "newer").await;
        std::fs::write(&text, "pas une base").unwrap();

        assert!(stage(&newer, &live, 5).await.is_err());
        assert!(stage(&text, &live, 5).await.is_err());
        assert!(!pending_path(&live).exists());
    }

    #[test]
    fn never_crosses_environments() {
        assert!(check_environment(Path::new("/x/backups-dev/a.db"), "production").is_err());
        assert!(check_environment(Path::new("/x/backups/a.db"), "development").is_err());
        assert!(check_environment(Path::new("/x/backups/a.db"), "production").is_ok());
    }
}
