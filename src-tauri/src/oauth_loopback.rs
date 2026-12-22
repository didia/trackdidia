use serde::Serialize;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::State;

const LOOPBACK_TIMEOUT_SECS: u64 = 180;
const MAX_REQUEST_BYTES: usize = 16 * 1024;
const CALLBACK_PATH: &str = "/oauth/callback";
/// Total time one connection may take to deliver its request line.
const CONNECTION_READ_TIMEOUT: Duration = Duration::from_secs(2);
/// Granularity at which a connection read re-checks cancellation.
const CONNECTION_READ_POLL: Duration = Duration::from_millis(100);
/// Upper bound on waiting for a cancelled worker to drop its sockets.
const RELEASE_WAIT: Duration = Duration::from_secs(5);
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
pub const ERR_TIMEOUT: &str = "oauth_loopback_timeout";
/// The session id passed to wait was replaced, cancelled, or already consumed.
pub const ERR_SUPERSEDED: &str = "oauth_loopback_superseded";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackStartResult {
    /// Unique per start; required by `oauth_loopback_wait` / `oauth_loopback_cancel`.
    pub session_id: u64,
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
    id: u64,
    callback: Option<OAuthLoopbackCallback>,
    cancelled: Arc<AtomicBool>,
    /// Set by the worker once it has dropped every listening socket.
    released: Arc<AtomicBool>,
}

#[derive(Clone, Default)]
pub struct OAuthLoopbackState {
    session: Arc<Mutex<Option<LoopbackSession>>>,
    next_id: Arc<AtomicU64>,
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

/// Reads until the request line is complete (through `\n`, i.e. CRLF), under a byte limit and a
/// connection deadline, so a callback split across TCP reads is neither truncated nor rejected.
/// Returns the request target of a `GET`, or `None` for anything incomplete, oversized, cancelled
/// or not a `GET`.
fn read_request_target(stream: &mut TcpStream, cancelled: &AtomicBool) -> Option<String> {
    // Sockets accepted from a nonblocking listener can inherit O_NONBLOCK (BSD/macOS): read
    // blockingly, but in short slices so a silent preconnect can neither stall the listener thread
    // for long nor outlive a cancellation.
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(CONNECTION_READ_POLL)).ok()?;
    let deadline = Instant::now() + CONNECTION_READ_TIMEOUT;
    let mut buffer: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0_u8; 1024];
    let line_end = loop {
        if let Some(position) = buffer.iter().position(|byte| *byte == b'\n') {
            break position;
        }
        if buffer.len() >= MAX_REQUEST_BYTES
            || cancelled.load(Ordering::SeqCst)
            || Instant::now() >= deadline
        {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) => return None,
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) => {}
            Err(_) => return None,
        }
    };
    let first_line = String::from_utf8_lossy(&buffer[..line_end]);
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

/// Handles one connection. Returns `Some` only for a `GET` of the callback path that presents the
/// CURRENT `state`. Everything else (browser preconnects, `/favicon.ico`, scans, and callbacks with
/// a different or missing `state`, e.g. a tab from an earlier attempt that now hits the same fixed
/// port) gets an error page and `None`, so the session keeps waiting for the real callback and a
/// stale provider denial is never mistaken for the current one.
fn handle_connection(
    mut stream: TcpStream,
    expected_state: &str,
    cancelled: &AtomicBool,
) -> Option<OAuthLoopbackCallback> {
    let Some(target) = read_request_target(&mut stream, cancelled) else {
        write_http_response(&mut stream, "400 Bad Request", "");
        return None;
    };
    let (path, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
    if path != CALLBACK_PATH {
        write_http_response(&mut stream, "404 Not Found", "");
        return None;
    }
    let state = parse_query_value(query, "state");
    if state.as_deref() != Some(expected_state) {
        write_callback_response(&mut stream, false);
        return None;
    }
    let code = parse_query_value(query, "code");
    let error = parse_query_value(query, "error");
    let error_description = parse_query_value(query, "error_description");

    write_callback_response(&mut stream, error.is_none() && code.is_some());

    Some(OAuthLoopbackCallback {
        code,
        state,
        error,
        error_description,
    })
}

/// Accepts connections on every listener until a callback with the current state arrives,
/// `cancelled` is set, or the deadline passes. Only loopback peers are served.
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
                    if let Some(callback) = handle_connection(stream, expected_state, cancelled) {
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

/// Starts a session: cancels (and waits out) any predecessor, binds, and spawns the worker.
fn start_session(
    state: &OAuthLoopbackState,
    expected_state: &str,
    fixed_port: Option<u16>,
    host: RedirectHost,
    timeout: Duration,
) -> Result<OAuthLoopbackStartResult, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    let released = Arc::new(AtomicBool::new(false));
    let session_id = state.next_id.fetch_add(1, Ordering::SeqCst) + 1;
    let predecessor_released = {
        let mut session = state
            .session
            .lock()
            .map_err(|_| "Loopback state lock poisoned".to_string())?;
        let predecessor = session.take().map(|active| {
            active.cancelled.store(true, Ordering::SeqCst);
            active.released
        });
        *session = Some(LoopbackSession {
            id: session_id,
            callback: None,
            cancelled: cancelled.clone(),
            released: released.clone(),
        });
        predecessor
    };
    let replaced_active = predecessor_released.is_some();
    if let Some(predecessor) = predecessor_released {
        let give_up = Instant::now() + RELEASE_WAIT;
        while !predecessor.load(Ordering::SeqCst) && Instant::now() < give_up {
            thread::sleep(Duration::from_millis(10));
        }
    }

    let (listeners, port) =
        match bind_listeners_with_retry(host, fixed_port.unwrap_or(0), replaced_active) {
            Ok(bound) => bound,
            Err(error) => {
                // No listener will ever feed this session: drop it (unless a newer start
                // already replaced it, which must not wait for it to release anything).
                released.store(true, Ordering::SeqCst);
                if let Ok(mut session) = state.session.lock() {
                    if session.as_ref().map(|active| active.id) == Some(session_id) {
                        *session = None;
                    }
                }
                return Err(error);
            }
        };
    let redirect_uri = build_redirect_uri(host, port);

    let state_handle = state.clone();
    let expected = expected_state.to_string();
    thread::spawn(move || {
        let deadline = Instant::now() + timeout;
        let callback = run_accept_loop(&listeners, &expected, &cancelled, deadline);
        // Release the sockets before announcing it (and before publishing) so a follow-up flow
        // can rebind the fixed port.
        drop(listeners);
        released.store(true, Ordering::SeqCst);
        if let Some(callback) = callback {
            if cancelled.load(Ordering::SeqCst) {
                return;
            }
            if let Ok(mut session) = state_handle.session.lock() {
                if let Some(active) = session.as_mut() {
                    if active.id == session_id {
                        active.callback = Some(callback);
                    }
                }
            }
        }
    });

    Ok(OAuthLoopbackStartResult {
        session_id,
        port,
        redirect_uri,
    })
}

async fn wait_until_released(released: &AtomicBool) {
    let give_up = Instant::now() + RELEASE_WAIT;
    while !released.load(Ordering::SeqCst) && Instant::now() < give_up {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Cancels session `session_id` (a no-op when it is not the current one, so a stale caller can
/// never cancel its replacement) and returns only once the worker has dropped its sockets.
async fn cancel_session(state: &OAuthLoopbackState, session_id: u64) {
    let released = {
        let Ok(mut session) = state.session.lock() else {
            return;
        };
        match session.as_ref() {
            Some(active) if active.id == session_id => {
                active.cancelled.store(true, Ordering::SeqCst);
                let released = active.released.clone();
                *session = None;
                Some(released)
            }
            _ => None,
        }
    };
    if let Some(released) = released {
        wait_until_released(&released).await;
    }
}

/// Waits for the callback of session `session_id`. A session that is no longer current (replaced,
/// cancelled or already consumed) fails with `oauth_loopback_superseded` without touching the
/// replacement. A timeout cancels this session and returns only after its port is released.
async fn wait_session(
    state: &OAuthLoopbackState,
    session_id: u64,
    timeout: Duration,
) -> Result<OAuthLoopbackCallback, String> {
    let started = Instant::now();
    loop {
        {
            let mut session = state
                .session
                .lock()
                .map_err(|_| "Loopback state lock poisoned".to_string())?;
            match session.as_mut() {
                Some(active) if active.id == session_id => {
                    if let Some(callback) = active.callback.take() {
                        *session = None;
                        return Ok(callback);
                    }
                }
                _ => return Err(ERR_SUPERSEDED.to_string()),
            }
        }
        if started.elapsed() >= timeout {
            cancel_session(state, session_id).await;
            return Err(ERR_TIMEOUT.to_string());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// `async`: replacing a stuck session waits for its sockets (up to a few seconds), which must not
/// run on the main thread.
#[tauri::command(async)]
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
    start_session(
        state.inner(),
        &expected_state,
        fixed_port,
        host,
        Duration::from_secs(LOOPBACK_TIMEOUT_SECS),
    )
}

#[tauri::command]
pub async fn oauth_loopback_wait(
    state: State<'_, OAuthLoopbackState>,
    session_id: u64,
    timeout_ms: u32,
) -> Result<OAuthLoopbackCallback, String> {
    let timeout = Duration::from_millis(timeout_ms.clamp(1_000, 180_000) as u64);
    wait_session(state.inner(), session_id, timeout).await
}

#[tauri::command]
pub async fn oauth_loopback_cancel(
    state: State<'_, OAuthLoopbackState>,
    session_id: u64,
) -> Result<(), String> {
    cancel_session(state.inner(), session_id).await;
    Ok(())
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

    fn get_chunked(addr: SocketAddr, chunks: &[&str]) -> String {
        let mut stream = TcpStream::connect(addr).unwrap();
        for chunk in chunks {
            stream.write_all(chunk.as_bytes()).unwrap();
            stream.flush().unwrap();
            thread::sleep(Duration::from_millis(150));
        }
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

    /// `start` can wait seconds for a stuck predecessor: as a plain command it would do so on the
    /// main thread and freeze the window.
    #[test]
    fn start_command_is_declared_async() {
        let source = include_str!("oauth_loopback.rs").replace("\r\n", "\n");
        assert!(source.contains("#[tauri::command(async)]\npub fn oauth_loopback_start("));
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
        let _no_spawn = crate::SPAWN_LOCK
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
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
    fn stale_callback_is_rejected_and_the_listener_keeps_waiting_for_the_current_state() {
        let (listeners, port) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        let handle = serve(listeners, "expected");
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        let stale = get(addr, "/oauth/callback?code=old&state=other");
        assert!(stale.contains("Connexion échouée"));
        let missing = get(addr, "/oauth/callback?code=old");
        assert!(missing.contains("Connexion échouée"));
        // The listener is still serving: the valid callback on the same listener succeeds.
        let valid = get(addr, "/oauth/callback?code=fresh&state=expected");
        assert!(valid.contains("Connexion réussie"));
        let callback = handle.join().unwrap().unwrap();
        assert_eq!(callback.code.as_deref(), Some("fresh"));
        assert_eq!(callback.state.as_deref(), Some("expected"));
    }

    #[test]
    fn stale_provider_denial_does_not_end_the_session() {
        let (listeners, port) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        let handle = serve(listeners, "current");
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        get(addr, "/oauth/callback?error=access_denied&state=previous");
        get(addr, "/oauth/callback?error=access_denied");
        get(addr, "/oauth/callback?code=c&state=current");
        let callback = handle.join().unwrap().unwrap();
        assert!(callback.error.is_none());
        assert_eq!(callback.code.as_deref(), Some("c"));
    }

    #[test]
    fn callback_split_across_several_writes_is_parsed_whole() {
        let (listeners, port) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        let handle = serve(listeners, "s1");
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        // Split inside the path, inside the query, and before the CRLF.
        let response = get_chunked(
            addr,
            &[
                "GET /oauth/ca",
                "llback?code=ab",
                "c%20d&sta",
                "te=s1 HTTP/1.1",
                "\r\nHost: localhost\r\n\r\n",
            ],
        );
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        let callback = handle.join().unwrap().unwrap();
        assert_eq!(callback.code.as_deref(), Some("abc d"));
        assert_eq!(callback.state.as_deref(), Some("s1"));
    }

    #[test]
    fn oversized_or_incomplete_request_lines_do_not_end_the_session() {
        let (listeners, port) = bind_listeners(RedirectHost::Ip, 0).unwrap();
        let handle = serve(listeners, "s");
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        let huge = format!("GET /{} HTTP/1.1\r\n", "a".repeat(MAX_REQUEST_BYTES + 10));
        let mut stream = TcpStream::connect(addr).unwrap();
        let _ = stream.write_all(huge.as_bytes());
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response);
        assert!(response.starts_with("HTTP/1.1 400"));
        get(addr, "/oauth/callback?code=c&state=s");
        assert_eq!(handle.join().unwrap().unwrap().code.as_deref(), Some("c"));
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

    const TEST_TIMEOUT: Duration = Duration::from_secs(30);

    fn start(
        state: &OAuthLoopbackState,
        expected: &str,
        port: u16,
    ) -> Result<OAuthLoopbackStartResult, String> {
        start_session(state, expected, Some(port), RedirectHost::Localhost, TEST_TIMEOUT)
    }

    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    #[test]
    fn immediate_restart_after_a_wait_timeout_never_reports_port_in_use() {
        let _no_spawn = crate::SPAWN_LOCK
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let port = free_port();
        let state = OAuthLoopbackState::default();
        let first = start(&state, "s1", port).unwrap();
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        // A browser preconnect that never sends anything keeps the worker inside a connection
        // read at the moment of the timeout (the case a plain accept-poll test misses).
        let _preconnect = TcpStream::connect(addr).unwrap();
        thread::sleep(Duration::from_millis(120));

        let result = block_on(wait_session(&state, first.session_id, Duration::from_millis(100)));
        assert_eq!(result.err(), Some(ERR_TIMEOUT.to_string()));
        assert!(state.session.lock().unwrap().is_none());

        // The worker is NOT joined: the timeout itself must have waited for the port release.
        let second = start(&state, "s2", port).expect("immediate restart binds the fixed port");
        assert_eq!(second.port, port);
        assert_ne!(second.session_id, first.session_id);
        get(addr, "/oauth/callback?code=c&state=s2");
        let callback = block_on(wait_session(&state, second.session_id, Duration::from_secs(5)));
        assert_eq!(callback.unwrap().code.as_deref(), Some("c"));
    }

    #[test]
    fn immediate_restart_after_cancel_never_reports_port_in_use() {
        let _no_spawn = crate::SPAWN_LOCK
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let port = free_port();
        let state = OAuthLoopbackState::default();
        let first = start(&state, "s1", port).unwrap();
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        let _preconnect = TcpStream::connect(addr).unwrap();
        thread::sleep(Duration::from_millis(120));

        // Browser launch failed: the helper cancels the native session before releasing its lease.
        block_on(cancel_session(&state, first.session_id));
        assert!(state.session.lock().unwrap().is_none());

        let second = start(&state, "s2", port).expect("immediate restart binds the fixed port");
        assert_eq!(second.port, port);
        // Cancelling an already-cancelled (stale) id is a harmless no-op for the replacement.
        block_on(cancel_session(&state, first.session_id));
        assert_eq!(
            state.session.lock().unwrap().as_ref().map(|active| active.id),
            Some(second.session_id)
        );
    }

    #[test]
    fn superseded_waiter_cannot_consume_or_cancel_the_replacement_session() {
        let _no_spawn = crate::SPAWN_LOCK
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let port = free_port();
        let state = OAuthLoopbackState::default();
        let old = start(&state, "old", port).unwrap();
        let old_state = state.clone();
        let old_wait = thread::spawn(move || {
            block_on(wait_session(&old_state, old.session_id, Duration::from_millis(400)))
        });
        thread::sleep(Duration::from_millis(100));

        // A replacement start (as after a webview reload) supersedes the pending wait.
        let new = start(&state, "new", port).unwrap();
        assert_ne!(new.session_id, old.session_id);
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        get(addr, "/oauth/callback?code=for-new&state=new");

        // The old waiter fails as superseded (never takes the new callback, and its timeout
        // never cancels the new worker).
        assert_eq!(old_wait.join().unwrap().err(), Some(ERR_SUPERSEDED.to_string()));
        thread::sleep(Duration::from_millis(500));
        let callback = block_on(wait_session(&state, new.session_id, Duration::from_secs(5)));
        assert_eq!(callback.unwrap().code.as_deref(), Some("for-new"));
        // A consumed session cannot be waited again.
        assert_eq!(
            block_on(wait_session(&state, new.session_id, Duration::from_millis(100))).err(),
            Some(ERR_SUPERSEDED.to_string())
        );
    }

    #[test]
    fn replacement_start_waits_for_the_predecessor_to_release_the_port() {
        let _no_spawn = crate::SPAWN_LOCK
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let port = free_port();
        let state = OAuthLoopbackState::default();
        let first = start(&state, "s1", port).unwrap();
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        let _preconnect = TcpStream::connect(addr).unwrap();
        thread::sleep(Duration::from_millis(120));
        let second = start(&state, "s2", port).expect("replacement binds once released");
        assert_ne!(second.session_id, first.session_id);
        // The cancelled predecessor cannot publish into the replacement.
        assert!(state.session.lock().unwrap().as_ref().unwrap().callback.is_none());
    }

    #[test]
    fn query_values_are_url_decoded() {
        assert_eq!(parse_query_value("a=1&b=x%2By", "b").as_deref(), Some("x+y"));
        assert_eq!(parse_query_value("a=1", "missing"), None);
    }
}
