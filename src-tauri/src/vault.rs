use keyring::credential::CredentialPersistence;
use keyring::Entry;
use serde::Serialize;

const VAULT_SERVICE: &str = "trackdidia";
const DEV_VAULT_SERVICE: &str = "trackdidia.dev";

/// Debug builds have their own database, so they need their own secrets too: a session opened in
/// one build must never feed the other's data. Same discriminator as `storage_paths.rs`.
fn vault_service(debug_build: bool) -> &'static str {
    if debug_build {
        DEV_VAULT_SERVICE
    } else {
        VAULT_SERVICE
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultAvailability {
    pub available: bool,
    pub reason: Option<String>,
}

fn resolve_key(kind: &str) -> Result<&'static str, String> {
    match kind {
        "calendar_credentials" => Ok("calendar-sync-google-credentials"),
        // Busy times (free/busy reading): its own permission, so its own refresh token.
        "calendar_freebusy" => Ok("calendar-freebusy-google-credentials"),
        "oura_client" => Ok("health-oura-client"),
        "oura_tokens" => Ok("health-oura-tokens"),
        // Google Health (health sources): the user's OAuth client id/secret JSON and the
        // refresh-token JSON. See `src/lib/google-health/credentials.ts`.
        "google_health_client" => Ok("health-google-client"),
        "google_health_credentials" => Ok("health-google-credentials"),
        // RENPHO (health sources): the account JSON and the reusable session JSON.
        // See `src/lib/renpho/credential-store.ts`.
        "renpho_client" => Ok("health-renpho-client"),
        "renpho_session" => Ok("health-renpho-session"),
        _ => Err("unsupported vault key kind".to_string()),
    }
}

/// Built without a native backend, keyring falls back to a mock store: writes succeed and the next
/// read finds nothing. Refusing it turns that silent loss into an error.
fn has_native_store() -> bool {
    !matches!(
        keyring::default::default_credential_builder().persistence(),
        CredentialPersistence::EntryOnly
    )
}

fn entry_for(key: &str) -> Result<Entry, String> {
    if !has_native_store() {
        return Err("No native credential store in this build".to_string());
    }
    Entry::new(vault_service(cfg!(debug_assertions)), key)
        .map_err(|error| format!("Vault entry unavailable: {error}"))
}

#[tauri::command]
pub fn vault_check_availability() -> VaultAvailability {
    match entry_for("availability-probe") {
        Ok(entry) => match entry.get_password() {
            Ok(_) | Err(keyring::Error::NoEntry) => VaultAvailability {
                available: true,
                reason: None,
            },
            Err(error) => VaultAvailability {
                available: false,
                reason: Some(format!("vault_read_failed:{error}")),
            },
        },
        Err(reason) => VaultAvailability {
            available: false,
            reason: Some(reason),
        },
    }
}

#[tauri::command]
pub fn vault_store_secret(kind: String, secret: String) -> Result<(), String> {
    let key = resolve_key(&kind)?;
    let entry = entry_for(key)?;
    entry
        .set_password(&secret)
        .map_err(|error| format!("Vault store failed: {error}"))
}

#[tauri::command]
pub fn vault_load_secret(kind: String) -> Result<Option<String>, String> {
    let key = resolve_key(&kind)?;
    let entry = entry_for(key)?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(format!("Vault load failed: {error}")),
    }
}

#[tauri::command]
pub fn vault_delete_secret(kind: String) -> Result<(), String> {
    let key = resolve_key(&kind)?;
    let entry = entry_for(key)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!("Vault delete failed: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn development_and_release_secrets_are_separate() {
        // The release name is fixed: changing it would lose every stored secret.
        assert_eq!(vault_service(false), "trackdidia");
        assert_ne!(vault_service(true), vault_service(false));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn secrets_go_to_the_native_store_not_to_the_mock() {
        assert!(has_native_store());
    }

    /// Writes to the real store of this machine: `cargo test vault -- --ignored`.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn a_secret_is_read_back_by_another_entry() {
        let key = format!("vault-test-{}", uuid::Uuid::new_v4());
        entry_for(&key).unwrap().set_password("fake").unwrap();
        let read = entry_for(&key).unwrap().get_password();
        entry_for(&key).unwrap().delete_credential().unwrap();
        assert_eq!(read.unwrap(), "fake");
    }

    #[test]
    fn resolve_key_maps_calendar_credentials_to_a_fixed_key() {
        assert_eq!(
            resolve_key("calendar_credentials").unwrap(),
            "calendar-sync-google-credentials"
        );
        assert_eq!(
            resolve_key("calendar_freebusy").unwrap(),
            "calendar-freebusy-google-credentials"
        );
    }

    #[test]
    fn resolve_key_maps_oura_kinds_to_fixed_keys() {
        assert_eq!(resolve_key("oura_client").unwrap(), "health-oura-client");
        assert_eq!(resolve_key("oura_tokens").unwrap(), "health-oura-tokens");
    }

    #[test]
    fn resolve_key_maps_google_health_kinds_to_fixed_keys() {
        assert_eq!(
            resolve_key("google_health_client").unwrap(),
            "health-google-client"
        );
        assert_eq!(
            resolve_key("google_health_credentials").unwrap(),
            "health-google-credentials"
        );
    }

    #[test]
    fn resolve_key_maps_renpho_kinds_to_fixed_keys() {
        assert_eq!(resolve_key("renpho_client").unwrap(), "health-renpho-client");
        assert_eq!(resolve_key("renpho_session").unwrap(), "health-renpho-session");
    }

    #[test]
    fn resolve_key_rejects_unsupported_kinds() {
        assert!(resolve_key("unknown_kind").is_err());
        assert!(resolve_key("triage_api_key").is_err());
        assert!(resolve_key("provider_credentials").is_err());
    }
}
