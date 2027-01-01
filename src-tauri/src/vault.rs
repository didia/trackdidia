use keyring::Entry;
use serde::Serialize;

const VAULT_SERVICE: &str = "trackdidia";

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

fn entry_for(key: &str) -> Result<Entry, String> {
    Entry::new(VAULT_SERVICE, key).map_err(|error| format!("Vault entry unavailable: {error}"))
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
