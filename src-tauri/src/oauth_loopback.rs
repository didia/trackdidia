use serde::Serialize;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::State;

const LOOPBACK_TIMEOUT_SECS: u64 = 180;
const MAX_REQUEST_BYTES: usize = 16 * 1024;
const CALLBACK_PATH: &str = "/oauth/callback";
const CONNECTION_READ_TIMEOUT: Duration = Duration::from_secs(2);
const RANDOM_PORT_ATTEMPTS: usize = 8;
/// A cancelled predecessor releases its sockets within one accept-poll tick; allow a little slack
/// before reporting a fixed port as taken.
const REBIND_RETRIES: usize = 20;
const REBIND_RETRY_DELAY: Duration = Duration::from_millis(50);

/// Stable error codes returned (as the command's `Err` string) so the TypeScript side can map
/// them to a clear message. Free-form failures keep a `code: detail` shape.
pub const ERR_PORT_IN_USE: &str = "oauth_loopback_port_in_use";
pub const ERR_INVALID_HOST: &str = "oauth_loopback_invalid_host";
pub const ERR_INVALID_PORT: &str = "oauth_loopback_invalid_port";
pub const ERR_BIND_FAILED: &str = "oauth_loopback_bind_failed";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackStartResult {
    pub port: u16,
    pub redirect_uri: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackCallback {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

struct LoopbackSession {
    callback: Option<OAuthLoopbackCallback>,
    generation: u64,
    cancelled: Arc<AtomicBool>,
}

#[derive(Clone, Default)]
pub struct OAuthLoopbackState {
    session: Arc<Mutex<Option<LoopbackSession>>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RedirectHost {
    Ip,
    Localhost,
}

impl RedirectHost {
    fn parse(value: Option<&str>) -> Result<Self, String> {
        match value {
            None => Ok(Self::Ip),
            Some("127.0.0.1") => Ok(Self::Ip),
            Some("localhost") => Ok(Self::Localhost),
            Some(_) => Err(ERR_INVALID_HOST.to_string()),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Ip => "127.0.0.1",
            Self::Localhost => "localhost",
        }
    }
}

fn build_redirect_uri(host: RedirectHost, port: u16) -> String {
    format!("http://{}:{port}{CALLBACK_PATH}", host.as_str())
}

fn bind_error(error: &std::io::Error, detail: &str) -> String {
    if error.kind() == std::io::ErrorKind::AddrInUse {
        ERR_PORT_IN_USE.to_string()
    } else {
        format!("{ERR_BIND_FAILED}: {detail}: {error}")
    }
}

fn bind_nonblocking(addr: SocketAddr) -> std::io::Result<TcpListener> {
    let listener = TcpListener::bind(addr)?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

/// Binds the listener set for one session on `port` (0 = pick a free one). `localhost` binds
/// 127.0.0.1 and, when the machine has IPv6 loopback, [::1] on the same port, because browsers
/// resolve `localhost` to either. A host without IPv6 simply gets the IPv4 listener only.
fn bind_listeners(host: RedirectHost, port: u16) -> Result<(Vec<TcpListener>, u16), String> {
    let attempts = if port == 0 && host == RedirectHost::Localhost {
        RANDOM_PORT_ATTEMPTS
    } else {
        1
    };
    let mut last_error = ERR_PORT_IN_USE.to_string();
    for _ in 0..attempts {
        let v4 = bind_nonblocking(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port))
            .map_err(|error| bind_error(&error, "127.0.0.1"))?;
        let bound_port = v4
            .local_addr()
            .map_err(|error| format!("{ERR_BIND_FAILED}: local_addr: {error}"))?
            .port();
        let mut listeners = vec![v4];
        if host == RedirectHost::Localhost {
            match bind_nonblocking(SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), bound_port)) {
                Ok(v6) => listeners.push(v6),
                // No IPv6 loopback on this machine: IPv4 alone is enough.
                Err(error)
                    if error.kind() == std::io::ErrorKind::AddrNotAvailable
                        || error.raw_os_error() == Some(97) /* EAFNOSUPPORT (linux) */
                        || error.raw_os_error() == Some(47) /* EAFNOSUPPORT (macOS) */
                        || error.raw_os_error() == Some(10047) /* WSAEAFNOSUPPORT (Windows) */ => {}
                Err(error) => {
                    // Something else owns [::1]:port: browsers resolving `localhost` to ::1
                    // would reach it, so this port is not usable. A random port can retry.
                    last_error = bind_error(&error, "[::1]");
                    continue;
                }
            }
        }
        return Ok((listeners, bound_port));
    }
    Err(last_error)
}

/// Like `bind_listeners`, but a fixed port gets a few short retries when a cancelled predecessor
/// may still be releasing it.
fn bind_listeners_with_retry(
    host: RedirectHost,
    port: u16,
    retry_for_release: bool,
) -> Result<(Vec<TcpListener>, u16), String> {
    let retries = if port != 0 && retry_for_release {
        REBIND_RETRIES
    } else {
        0
    };
    let mut result = bind_listeners(host, port);
    for _ in 0..retries {
        if !matches!(&result, Err(code) if code == ERR_PORT_IN_USE) {
            break;
        }
        thread::sleep(REBIND_RETRY_DELAY);
        result = bind_listeners(host, port);
    }
    result
}

fn parse_query_value(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let mut parts = pair.splitn(2, '=');
        let name = parts.next()?;
        if name == key {
            let value = parts.next().unwrap_or("");
            return Some(
                urlencoding::decode(value)
                    .map(|decoded| decoded.into_owned())
                    .unwrap_or_else(|_| value.to_string()),
            );
        }
    }
    None
}

fn read_request_path(stream: &mut TcpStream) -> Option<String> {
    // Sockets accepted from a nonblocking listener can inherit O_NONBLOCK (BSD/macOS): read
    // blockingly, but bounded so a silent preconnect cannot stall the listener thread.
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(CONNECTION_READ_TIMEOUT)).ok()?;
    let mut buffer = [0_u8; MAX_REQUEST_BYTES];
    let read = stream.read(&mut buffer).ok()?;
    let request = String::from_utf8_lossy(&buffer[..read]);
    let first_line = request.lines().next()?;
    let mut parts = first_line.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    if method != "GET" {
        return None;
    }
    Some(target.to_string())
}

fn write_http_response(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes());
}

fn write_callback_response(stream: &mut TcpStream, success: bool) {
    let title = if success {
        "Connexion réussie"
    } else {
        "Connexion échouée"
    };
    let body = format!(
        "<!DOCTYPE html><html lang=\"fr\"><head><meta charset=\"utf-8\"><title>{title}</title></head><body><p>{title}. Vous pouvez fermer cette fenêtre et revenir à TrackDidia.</p></body></html>"
    );
    write_http_response(stream, "200 OK", &body);
}

/// Handles one connection. Returns `None` for anything that is not a `GET` of the callback path
/// (browser preconnects, `/favicon.ico`, scans): those get a 404 and the session keeps waiting.
fn handle_connection(
    mut stream: TcpStream,
    expected_state: &str,
) -> Option<OAuthLoopbackCallback> {
    let target = read_request_path(&mut stream).unwrap_or_default();
    let (path, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
    if path != CALLBACK_PATH {
        write_http_response(&mut stream, "404 Not Found", "");
        return None;
    }
    let code = parse_query_value(query, "code");
    let state = parse_query_value(query, "state");
    let error = parse_query_value(query, "error");
    let error_description = parse_query_value(query, "error_description");

    let success = error.is_none() && code.is_some() && state.as_deref() == Some(expected_state);
    write_callback_response(&mut stream, success);

    Some(OAuthLoopbackCallback {
        code,
        state,
        error,
        error_description,
    })
}

/// Accepts connections on every listener until a callback arrives, `cancelled` is set, or the
/// deadline passes. Only loopback peers are served.
fn run_accept_loop(
    listeners: &[TcpListener],
    expected_state: &str,
    cancelled: &AtomicBool,
    deadline: Instant,
) -> Option<OAuthLoopbackCallback> {
    while Instant::now() < deadline {
        if cancelled.load(Ordering::SeqCst) {
            return None;
        }
        let mut accepted_any = false;
        for listener in listeners {
            match listener.accept() {
                Ok((stream, peer)) => {
                    accepted_any = true;
                    if !peer.ip().is_loopback() {
                        continue;
                    }
                    if let Some(callback) = handle_connection(stream, expected_state) {
                        return Some(callback);
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(_) => return None,
            }
        }
        if !accepted_any {
            thread::sleep(Duration::from_millis(50));
        }
    }
    None
}

#[tauri::command]
pub fn oauth_loopback_start(
    state: State<'_, OAuthLoopbackState>,
    expected_state: String,
    fixed_port: Option<u16>,
    redirect_host: Option<String>,
) -> Result<OAuthLoopbackStartResult, String> {
    if expected_state.trim().is_empty() {
        return Err("expected_state required".to_string());
    }
    let host = RedirectHost::parse(redirect_host.as_deref())?;
    if fixed_port == Some(0) {
        return Err(ERR_INVALID_PORT.to_string());
    }

    let cancelled = Arc::new(AtomicBool::new(false));
    let (generation, replaced_active) = {
        let mut session = state
            .session
            .lock()
            .map_err(|_| "Loopback state lock poisoned".to_string())?;
        let replaced_active = session.is_some();
        if let Some(active) = session.as_ref() {
            active.cancelled.store(true, Ordering::SeqCst);
        }
        let next_generation = session.as_ref().map(|active| active.generation + 1).unwrap_or(1);
        *session = Some(LoopbackSession {
            callback: None,
            generation: next_generation,
            cancelled: cancelled.clone(),
        });
        (next_generation, replaced_active)
    };

    let (listeners, port) =
        match bind_listeners_with_retry(host, fixed_port.unwrap_or(0), replaced_active) {
            Ok(bound) => bound,
            Err(error) => {
                // No listener will ever feed this session: drop it (unless a newer start
                // already replaced it).
                if let Ok(mut session) = state.session.lock() {
                    if session.as_ref().map(|active| active.generation) == Some(generation) {
                        *session = None;
                    }
                }
                return Err(error);
            }
        };
    let redirect_uri = build_redirect_uri(host, port);

    let state_handle = state.inner().clone();
    let expected = expected_state.clone();
    thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(LOOPBACK_TIMEOUT_SECS);
        let callback = run_accept_loop(&listeners, &expected, &cancelled, deadline);
        // Release the sockets before publishing so a follow-up flow can rebind the fixed port.
        drop(listeners);
        if let Some(callback) = callback {
            if cancelled.load(Ordering::SeqCst) {
                return;
            }
            if let Ok(mut session) = state_handle.session.lock() {
                if let Some(active) = session.as_mut() {
                    if active.generation == generation {
                        active.callback = Some(callback);
                    }
                }
            }
        }
    });

    Ok(OAuthLoopbackStartResult { port, redirect_uri })
}

/// Stops the pending session's listener thread (so it releases its sockets, and with them a fixed
/// port, within one poll tick) and forgets the session.
fn cancel_and_clear(state: &OAuthLoopbackState) {
    if let Ok(mut session) = state.session.lock() {
        if let Some(active) = session.as_ref() {
            active.cancelled.store(true, Ordering::SeqCst);
        }
        *session = None;
    }
}

#[tauri::command]
pub async fn oauth_loopback_wait(
    state: State<'_, OAuthLoopbackState>,
    timeout_ms: u32,
) -> Result<OAuthLoopbackCallback, String> {
    let timeout = Duration::from_millis(timeout_ms.clamp(1_000, 180_000) as u64);
    let started = Instant::now();

    loop {
        let callback = {
            let session = state
                .session
                .lock()
                .map_err(|_| "Loopback state lock poisoned".to_string())?;
            session.as_ref().and_then(|active| active.callback.clone())
        };
        if let Some(result) = callback {
            if let Ok(mut session) = state.session.lock() {
                *session = None;
            }
            return Ok(result);
        }
        if started.elapsed() >= timeout {
            cancel_and_clear(state.inner());
            return Err("oauth_loopback_timeout".to_string());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn free_port() -> u16 {
        let probe = TcpListener::bind("127.0.0.1:0").unwrap();
        probe.local_addr().unwrap().port()
    }

    fn ipv6_available() -> bool {
        TcpListener::bind("[::1]:0").is_ok()
    }

    fn get(addr: SocketAddr, target: &str) -> String {
        let mut stream = TcpStream::connect(addr).unwrap();
        write!(stream, "GET {target} HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    fn serve(
        listeners: Vec<TcpListener>,
        expected: &'static str,
    ) -> thread::JoinHandle<Option<OAuthLoopbackCallback>> {
        thread::spawn(move || {
            let cancelled = AtomicBool::new(false);
            run_accept_loop(
                &listeners,
                expected,
                &cancelled,
                Instant::now() + Duration::from_secs(10),
            )
        })
    }

    #[test]
    fn redirect_host_defaults_to_ip_and_rejects_unknown_hosts() {
        assert_eq!(RedirectHost::parse(None), Ok(RedirectHost::Ip));
        assert_eq!(RedirectHost::parse(Some("127.0.0.1")), Ok(RedirectHost::Ip));
        assert_eq!(RedirectHost::parse(Some("localhost")), Ok(RedirectHost::Localhost));
        for bad in ["", "0.0.0.0", "::1", "example.com", "LOCALHOST"] {
            assert_eq!(
                RedirectHost::parse(Some(bad)),
                Err(ERR_INVALID_HOST.to_string()),
                "{bad}"
            );
        }
    }

    #[test]
    fn redirect_uri_uses_the_requested_host() {
        assert_eq!(
            build_redirect_uri(RedirectHost::Ip, 4242),
            "http://127.0.0.1:4242/oauth/callback"
        );
        assert_eq!(
            build_redirect_uri(RedirectHost::Localhost, 47822),
            "http://localhost:47822/oauth/callback"
        );
    }

    #[test]
    fn ip_host_with_random_port_binds_ipv4_only() {
        let (listeners, port) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        assert_eq!(listeners.len(), 1);
        assert_ne!(port, 0);
        assert!(listeners[0].local_addr().unwrap().is_ipv4());
    }

    #[test]
    fn localhost_host_binds_both_loopback_families_on_one_port() {
        let (listeners, port) = bind_listeners(RedirectHost::Localhost, 0).unwrap();
        assert_ne!(port, 0);
        if ipv6_available() {
            assert_eq!(listeners.len(), 2);
            assert!(listeners[1].local_addr().unwrap().is_ipv6());
        } else {
            assert_eq!(listeners.len(), 1);
        }
        for listener in &listeners {
            assert_eq!(listener.local_addr().unwrap().port(), port);
        }
    }

    #[test]
    fn fixed_port_in_use_is_a_typed_error() {
        let held = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = held.local_addr().unwrap().port();
        for host in [RedirectHost::Ip, RedirectHost::Localhost] {
            assert_eq!(
                bind_listeners(host, port).err(),
                Some(ERR_PORT_IN_USE.to_string())
            );
        }
        // Retry-for-release gives up with the same typed error when nobody lets go.
        assert_eq!(
            bind_listeners_with_retry(RedirectHost::Ip, port, true).err(),
            Some(ERR_PORT_IN_USE.to_string())
        );
    }

    #[test]
    fn fixed_port_is_reusable_after_the_previous_listener_drops() {
        let port = free_port();
        let (first, _) = bind_listeners(RedirectHost::Localhost, port).unwrap();
        drop(first);
        let (second, bound) = bind_listeners_with_retry(RedirectHost::Localhost, port, true).unwrap();
        assert_eq!(bound, port);
        assert!(!second.is_empty());
    }

    #[test]
    fn localhost_listener_accepts_callbacks_over_ipv4() {
        let (listeners, port) = bind_listeners(RedirectHost::Localhost, 0).unwrap();
        let handle = serve(listeners, "good-state");
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        let response = get(addr, "/oauth/callback?code=abc%20def&state=good-state");
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.contains("Connexion réussie"));
        let callback = handle.join().unwrap().unwrap();
        assert_eq!(callback.code.as_deref(), Some("abc def"));
        assert_eq!(callback.state.as_deref(), Some("good-state"));
        assert!(callback.error.is_none());
    }

    #[test]
    fn localhost_listener_accepts_callbacks_over_ipv6_when_available() {
        if !ipv6_available() {
            return;
        }
        let (listeners, port) = bind_listeners(RedirectHost::Localhost, 0).unwrap();
        let handle = serve(listeners, "s");
        let addr = SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), port);
        let response = get(addr, "/oauth/callback?code=c&state=s");
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert_eq!(handle.join().unwrap().unwrap().code.as_deref(), Some("c"));
    }

    #[test]
    fn state_mismatch_is_reported_as_failed_but_still_returned_for_ts_validation() {
        let (listeners, port) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        let handle = serve(listeners, "expected");
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        let response = get(addr, "/oauth/callback?code=c&state=other");
        assert!(response.contains("Connexion échouée"));
        let callback = handle.join().unwrap().unwrap();
        assert_eq!(callback.state.as_deref(), Some("other"));
    }

    #[test]
    fn provider_errors_are_forwarded() {
        let (listeners, port) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        let handle = serve(listeners, "s");
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        get(addr, "/oauth/callback?error=access_denied&error_description=No%20thanks&state=s");
        let callback = handle.join().unwrap().unwrap();
        assert_eq!(callback.error.as_deref(), Some("access_denied"));
        assert_eq!(callback.error_description.as_deref(), Some("No thanks"));
        assert!(callback.code.is_none());
    }

    #[test]
    fn non_callback_requests_get_404_and_do_not_end_the_session() {
        let (listeners, port) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        let handle = serve(listeners, "s");
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        assert!(get(addr, "/favicon.ico").starts_with("HTTP/1.1 404"));
        assert!(get(addr, "/").starts_with("HTTP/1.1 404"));
        get(addr, "/oauth/callback?code=c&state=s");
        assert_eq!(handle.join().unwrap().unwrap().code.as_deref(), Some("c"));
    }

    #[test]
    fn cancelled_session_stops_without_a_callback() {
        let (listeners, _) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        let cancelled = AtomicBool::new(true);
        let result = run_accept_loop(
            &listeners,
            "s",
            &cancelled,
            Instant::now() + Duration::from_secs(5),
        );
        assert!(result.is_none());
    }

    #[test]
    fn expired_deadline_stops_without_a_callback() {
        let (listeners, _) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        let cancelled = AtomicBool::new(false);
        let result = run_accept_loop(&listeners, "s", &cancelled, Instant::now());
        assert!(result.is_none());
    }

    #[test]
    fn wait_timeout_releases_the_fixed_port_for_an_immediate_retry() {
        let port = free_port();
        let state = OAuthLoopbackState::default();
        let cancelled = Arc::new(AtomicBool::new(false));
        *state.session.lock().unwrap() = Some(LoopbackSession {
            callback: None,
            generation: 1,
            cancelled: cancelled.clone(),
        });
        let (listeners, _) = bind_listeners(RedirectHost::Localhost, port).unwrap();
        let worker_cancelled = cancelled.clone();
        let worker = thread::spawn(move || {
            let result = run_accept_loop(
                &listeners,
                "s",
                &worker_cancelled,
                Instant::now() + Duration::from_secs(30),
            );
            drop(listeners);
            result
        });

        cancel_and_clear(&state);

        assert!(state.session.lock().unwrap().is_none());
        assert!(worker.join().unwrap().is_none());
        let (again, bound) = bind_listeners(RedirectHost::Localhost, port).unwrap();
        assert_eq!(bound, port);
        assert!(!again.is_empty());
    }

    #[test]
    fn query_values_are_url_decoded() {
        assert_eq!(parse_query_value("a=1&b=x%2By", "b").as_deref(), Some("x+y"));
        assert_eq!(parse_query_value("a=1", "missing"), None);
    }
}
