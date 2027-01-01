use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION};
use reqwest::redirect::Policy;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const DEFAULT_TIMEOUT_MS: u64 = 20_000;
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_RESCUETIME_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

const RENPHO_HOST: &str = "cloud.renpho.com";

const ALLOWED_HOSTS: &[&str] = &[
    "oauth2.googleapis.com",
    "www.googleapis.com",
    "accounts.google.com",
    "openrouter.ai",
    "api.openrouter.ai",
    "www.rescuetime.com",
    "api.ouraring.com",
    "health.googleapis.com",
    RENPHO_HOST,
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderHttpRequest {
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderHttpResponse {
    pub status: u16,
    pub body: String,
    /// Integer seconds from a `Retry-After` response header, when present and numeric.
    pub retry_after_seconds: Option<u64>,
}

fn sanitize_error_message(message: String) -> String {
    message
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.to_ascii_lowercase().contains("authorization")
                && !line.to_ascii_lowercase().contains("bearer ")
        })
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(400)
        .collect()
}

fn validate_request_url(url: &str) -> Result<(), String> {
    let parsed = reqwest::Url::parse(url).map_err(|error| format!("Invalid URL: {error}"))?;
    if parsed.scheme() != "https" {
        return Err("Only HTTPS URLs are allowed".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL host required".to_string())?
        .to_ascii_lowercase();
    if !ALLOWED_HOSTS.iter().any(|allowed| host == *allowed) {
        return Err("HTTP host not allowed".to_string());
    }
    Ok(())
}

/// A redirect could leave the allowlist. RENPHO sends its session in a `token` header, which the
/// HTTP client would forward to another host, and the password in the login body.
fn may_follow_redirects(url: &str, headers: &HeaderMap) -> bool {
    let is_renpho = reqwest::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(|host| host.eq_ignore_ascii_case(RENPHO_HOST)))
        .unwrap_or(false);
    !is_renpho && !headers.contains_key(AUTHORIZATION)
}

fn redirect_policy(url: &str, headers: &HeaderMap) -> Policy {
    if !may_follow_redirects(url, headers) {
        Policy::none()
    } else {
        Policy::limited(3)
    }
}

#[tauri::command]
pub async fn provider_http_request(request: ProviderHttpRequest) -> Result<ProviderHttpResponse, String> {
    validate_request_url(&request.url)?;
    let is_rescuetime = reqwest::Url::parse(&request.url)
        .ok()
        .and_then(|url| url.host_str().map(|host| host.eq_ignore_ascii_case("www.rescuetime.com")))
        .unwrap_or(false);
    let max_response_bytes = if is_rescuetime {
        MAX_RESCUETIME_RESPONSE_BYTES
    } else {
        MAX_RESPONSE_BYTES
    };

    let method = Method::from_bytes(request.method.as_bytes())
        .map_err(|error| format!("Invalid HTTP method: {error}"))?;
    let timeout_ms = request.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(1_000, 120_000);

    let mut headers = HeaderMap::new();
    for (name, value) in request.headers {
        let header_name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|error| format!("Invalid header name: {error}"))?;
        let header_value = HeaderValue::from_str(&value)
            .map_err(|error| format!("Invalid header value: {error}"))?;
        headers.insert(header_name, header_value);
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(timeout_ms))
        .redirect(redirect_policy(&request.url, &headers))
        .build()
        .map_err(|error| sanitize_error_message(format!("HTTP client failed: {error}")))?;

    let mut builder = client.request(method, &request.url).headers(headers);
    if let Some(body) = request.body {
        builder = builder.body(body);
    }

    let response = builder
        .send()
        .await
        .map_err(|error| sanitize_error_message(format!("HTTP request failed: {error}")))?;

    let status = response.status().as_u16();
    let retry_after_seconds = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok());
    let mut stream = response.bytes_stream();
    let mut body = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk =
            chunk.map_err(|error| sanitize_error_message(format!("HTTP response unreadable: {error}")))?;
        if body.len() + chunk.len() > max_response_bytes {
            return Err("HTTP response too large".to_string());
        }
        body.extend_from_slice(&chunk);
    }

    let body = String::from_utf8(body).map_err(|_| "HTTP response is not valid UTF-8".to_string())?;

    Ok(ProviderHttpResponse {
        status,
        body,
        retry_after_seconds,
    })
}

#[cfg(test)]
mod tests {
    use super::{may_follow_redirects, validate_request_url, ALLOWED_HOSTS};
    use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};

    #[test]
    fn rescuetime_is_allowlisted_only_on_https() {
        assert!(validate_request_url("https://www.rescuetime.com/anapi/data").is_ok());
        assert!(validate_request_url("http://www.rescuetime.com/anapi/data").is_err());
        assert!(validate_request_url("https://rescuetime.com/anapi/data").is_err());
        assert!(validate_request_url("https://www.rescuetime.com.evil.example/anapi/data").is_err());
    }

    #[test]
    fn oura_api_is_allowlisted_only_on_https() {
        assert!(validate_request_url("https://api.ouraring.com/v2/usercollection/sleep").is_ok());
        assert!(validate_request_url("https://api.ouraring.com/oauth/token").is_ok());
        assert!(validate_request_url("http://api.ouraring.com/oauth/token").is_err());
        assert!(validate_request_url("https://api.ouraring.com.evil.example/oauth/token").is_err());
    }

    #[test]
    fn renpho_is_allowlisted_only_on_https() {
        assert!(validate_request_url("https://cloud.renpho.com/renpho-aggregation/user/login").is_ok());
        assert!(validate_request_url("http://cloud.renpho.com/renpho-aggregation/user/login").is_err());
        assert!(validate_request_url("https://renpho.com/login").is_err());
        assert!(validate_request_url("https://cloud.renpho.com.evil.example/login").is_err());
    }

    #[test]
    fn redirects_are_refused_for_renpho_and_for_authorized_requests() {
        let mut authorized = HeaderMap::new();
        authorized.insert(AUTHORIZATION, HeaderValue::from_static("Bearer test"));
        assert!(!may_follow_redirects("https://cloud.renpho.com/x", &HeaderMap::new()));
        assert!(!may_follow_redirects("https://api.ouraring.com/x", &authorized));
        assert!(may_follow_redirects("https://api.ouraring.com/x", &HeaderMap::new()));
    }

    #[test]
    fn google_health_hosts_are_allowlisted_only_on_https() {
        assert!(validate_request_url("https://health.googleapis.com/v4/users/me/identity").is_ok());
        assert!(validate_request_url(
            "https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints:reconcile?pageSize=25"
        )
        .is_ok());
        assert!(validate_request_url("https://oauth2.googleapis.com/token").is_ok());
        assert!(validate_request_url("https://oauth2.googleapis.com/revoke").is_ok());
        assert!(validate_request_url("https://accounts.google.com/o/oauth2/v2/auth").is_ok());
        assert!(validate_request_url("http://health.googleapis.com/v4/users/me/identity").is_err());
        assert!(validate_request_url("https://googleapis.com/v4/users/me/identity").is_err());
        assert!(validate_request_url("https://fitness.googleapis.com/v4/users/me/identity").is_err());
        assert!(
            validate_request_url("https://health.googleapis.com.evil.example/v4/users/me/identity")
                .is_err()
        );
        assert!(
            validate_request_url("https://evil.example/health.googleapis.com/v4/users/me/identity")
                .is_err()
        );
        assert!(validate_request_url("https://health.googleapis.com@evil.example/v4").is_err());
    }

    #[test]
    fn allowlist_holds_exact_hostnames_only() {
        assert!(ALLOWED_HOSTS.contains(&"health.googleapis.com"));
        for host in ALLOWED_HOSTS {
            assert!(!host.is_empty());
            assert!(!host.contains('*') && !host.contains('/') && !host.contains(':'));
            assert_eq!(*host, host.to_ascii_lowercase());
        }
    }
}
