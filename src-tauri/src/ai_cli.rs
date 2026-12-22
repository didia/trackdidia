//! Calls the `claude` and `codex` command-line tools the user is signed in to, so a request can use
//! their subscription (see specs/todo/ai-provider-switching.md).
//!
//! The web view chooses a provider, a model and the prompt, never a program, an argument or a path.
//! TrackDidia never reads or stores the tools' tokens. Errors are stable codes: the tools' own
//! messages are not forwarded, because they can quote the prompt.

mod claude;
mod codex;
mod process;
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

pub use process::kill_all;
use process::{Finished, Invocation, Registry, Scratch, Tool};

const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_INPUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_MODEL_ID: usize = 100;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum AiCliProvider {
    Claude,
    Chatgpt,
}

impl AiCliProvider {
    fn program(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Chatgpt => "codex",
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AiCliPart {
    Text {
        text: String,
    },
    Image {
        #[serde(rename = "mediaType")]
        media_type: String,
        /// Base64.
        data: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCliRunRequest {
    pub provider: AiCliProvider,
    /// Empty for Codex's own default.
    pub model: String,
    pub system: String,
    pub user: Vec<AiCliPart>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiCliReply {
    pub text: String,
    pub model: String,
    pub tokens_prompt: u64,
    pub tokens_completion: u64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiCliStatus {
    pub installed: bool,
    pub version: Option<String>,
    /// Signed in with a personal subscription.
    pub signed_in: bool,
    /// Signed in with something that is not used: a paid API login or an organization's plan.
    pub unsupported_sign_in: bool,
}

impl AiCliStatus {
    fn installed(version: Option<String>, sign_in: SignIn) -> Self {
        Self {
            installed: true,
            version,
            signed_in: sign_in == SignIn::Subscription,
            unsupported_sign_in: sign_in == SignIn::Unsupported,
        }
    }

    fn missing() -> Self {
        Self {
            installed: false,
            version: None,
            signed_in: false,
            unsupported_sign_in: false,
        }
    }
}

/// How a tool says it is signed in. Only a personal subscription is ever used.
#[derive(Debug, Clone, Copy, PartialEq)]
enum SignIn {
    Subscription,
    Unsupported,
    SignedOut,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AiCliError {
    NotInstalled,
    SignedOut,
    /// With the reset time in seconds since the Unix epoch, when the tool gives one.
    LimitReached(Option<u64>),
    ModelUnavailable,
    /// The closed setup cannot be guaranteed with this version of the tool.
    Unsafe,
    Timeout,
    InvalidRequest,
    OutputTooLarge,
    InvalidOutput,
    Failed,
}

impl AiCliError {
    pub fn code(&self) -> String {
        match self {
            Self::NotInstalled => "ai_cli_not_installed".into(),
            Self::SignedOut => "ai_cli_signed_out".into(),
            Self::LimitReached(None) => "ai_cli_limit_reached".into(),
            Self::LimitReached(Some(at)) => format!("ai_cli_limit_reached:{at}"),
            Self::ModelUnavailable => "ai_cli_model_unavailable".into(),
            Self::Unsafe => "ai_cli_unsafe".into(),
            Self::Timeout => "ai_cli_timeout".into(),
            Self::InvalidRequest => "ai_cli_invalid_request".into(),
            Self::OutputTooLarge => "ai_cli_output_too_large".into(),
            Self::InvalidOutput => "ai_cli_invalid_output".into(),
            Self::Failed => "ai_cli_failed".into(),
        }
    }
}

fn is_model_id(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= MAX_MODEL_ID
        && !model.starts_with('-')
        && model
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
}

fn validate(request: &AiCliRunRequest) -> Result<(), AiCliError> {
    let default_model = request.provider == AiCliProvider::Chatgpt && request.model.is_empty();
    if !default_model && !is_model_id(&request.model) {
        return Err(AiCliError::InvalidRequest);
    }
    if request.user.is_empty() {
        return Err(AiCliError::InvalidRequest);
    }
    let mut size = request.system.len();
    for part in &request.user {
        match part {
            AiCliPart::Text { text } => size += text.len(),
            AiCliPart::Image { media_type, data } => {
                if !matches!(
                    media_type.as_str(),
                    "image/png" | "image/jpeg" | "image/webp" | "image/gif"
                ) {
                    return Err(AiCliError::InvalidRequest);
                }
                size += data.len();
            }
        }
    }
    if size > MAX_INPUT_BYTES {
        return Err(AiCliError::InvalidRequest);
    }
    Ok(())
}

/// Where the tools' installers put them. An app opened from the Finder has a minimal `PATH`.
fn find_program(program: &str, home: &Path) -> Option<PathBuf> {
    [
        home.join(".local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]
    .iter()
    .map(|folder| folder.join(program))
    .find(|path| path.is_file())
}

/// Only these variables reach the tool, so no API key or base URL can redirect the call.
/// `claude` reports "Not logged in" on macOS without `USER`.
fn tool_environment(program: &Path, home: &Path) -> Vec<(String, String)> {
    let own_folder = program
        .parent()
        .map(|folder| format!("{}:", folder.display()))
        .unwrap_or_default();
    let mut env = vec![
        ("HOME".to_string(), home.to_string_lossy().into_owned()),
        (
            "PATH".to_string(),
            format!("{own_folder}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"),
        ),
    ];
    for name in ["USER", "TMPDIR"] {
        if let Ok(value) = std::env::var(name) {
            env.push((name.to_string(), value));
        }
    }
    env
}

fn tool_for(provider: AiCliProvider) -> Result<Tool, AiCliError> {
    if !cfg!(unix) {
        return Err(AiCliError::NotInstalled);
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or(AiCliError::NotInstalled)?;
    let path = find_program(provider.program(), &home).ok_or(AiCliError::NotInstalled)?;
    let env = tool_environment(&path, &home);
    Ok(Tool {
        path,
        env,
        registry: Registry::app(),
        managed: managed_paths(provider, &std::env::var("USER").unwrap_or_default()),
    })
}

/// Where an administrator installs configuration. It applies whatever the options say, and can add
/// hooks or send calls elsewhere, so such a computer cannot be vouched for.
fn managed_paths(provider: AiCliProvider, user: &str) -> Vec<PathBuf> {
    let (folders, files, preferences): (&[&str], &[&str], &str) = match provider {
        AiCliProvider::Claude => (
            &[
                "/Library/Application Support/ClaudeCode",
                "/etc/claude-code",
            ],
            &[
                "managed-settings.json",
                "managed-settings.d",
                "managed-mcp.json",
            ],
            "com.anthropic.claudecode.plist",
        ),
        AiCliProvider::Chatgpt => (
            &["/etc/codex"],
            &["config.toml", "managed_config.toml", "requirements.toml"],
            "com.openai.codex.plist",
        ),
    };
    let managed = Path::new("/Library/Managed Preferences");
    folders
        .iter()
        .flat_map(|folder| files.iter().map(|file| Path::new(folder).join(file)))
        .chain([
            managed.join(preferences),
            managed.join(user).join(preferences),
        ])
        .collect()
}

/// Checked before every call, so a changed login cannot turn it into a paid one.
fn require_subscription(sign_in: Result<SignIn, AiCliError>) -> Result<(), AiCliError> {
    match sign_in? {
        SignIn::Subscription => Ok(()),
        SignIn::Unsupported | SignIn::SignedOut => Err(AiCliError::SignedOut),
    }
}

/// A short command that makes no model call, in an empty private folder like a real one.
fn capture(
    tool: &Tool,
    args: &[&str],
    max_output: usize,
    timeout: Duration,
) -> Result<Finished, AiCliError> {
    probe(tool, args, Vec::new(), None, max_output, timeout)
}

fn probe(
    tool: &Tool,
    args: &[&str],
    stdin: Vec<u8>,
    answered: Option<fn(&str) -> bool>,
    max_output: usize,
    timeout: Duration,
) -> Result<Finished, AiCliError> {
    let scratch = Scratch::new(tool.registry)?;
    let folder = scratch.cwd();
    process::run(
        tool,
        Invocation {
            args: args.iter().map(|arg| arg.to_string()).collect(),
            cwd: &folder,
            stdin,
            timeout,
            max_output,
            answered,
        },
        |_| Ok(()),
    )
}

fn version(tool: &Tool, timeout: Duration) -> Result<Option<String>, AiCliError> {
    let finished = capture(tool, &["--version"], 4 * 1024, timeout)?;
    let line = finished.stdout.lines().next().unwrap_or_default().trim();
    Ok((finished.success && !line.is_empty()).then(|| line.to_string()))
}

/// What is left of a request's time, so no step gets a budget of its own.
fn time_left(deadline: Instant) -> Result<Duration, AiCliError> {
    Some(deadline.saturating_duration_since(Instant::now()))
        .filter(|left| !left.is_zero())
        .ok_or(AiCliError::Timeout)
}

fn run_with(tool: &Tool, request: &AiCliRunRequest) -> Result<AiCliReply, AiCliError> {
    validate(request)?;
    let managed = |path: &PathBuf| !matches!(path.try_exists(), Ok(false));
    if tool.managed.iter().any(managed) {
        return Err(AiCliError::Unsafe);
    }
    let timeout = Duration::from_millis(
        request
            .timeout_ms
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(1_000, MAX_TIMEOUT_MS),
    );
    let deadline = Instant::now() + timeout;
    match request.provider {
        AiCliProvider::Claude => claude::run(tool, request, deadline),
        AiCliProvider::Chatgpt => codex::run(tool, request, deadline),
    }
}

/// One call at a time per provider; the others wait their turn.
#[derive(Default)]
pub struct AiCliState {
    claude: tokio::sync::Mutex<()>,
    chatgpt: tokio::sync::Mutex<()>,
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, AiCliError> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| AiCliError::Failed.code())?
        .map_err(|error| error.code())
}

#[tauri::command]
pub async fn ai_cli_status(provider: AiCliProvider) -> Result<AiCliStatus, String> {
    blocking(move || match tool_for(provider) {
        Ok(tool) => Ok(match provider {
            AiCliProvider::Claude => claude::status(&tool),
            AiCliProvider::Chatgpt => codex::status(&tool),
        }),
        Err(AiCliError::NotInstalled) => Ok(AiCliStatus::missing()),
        Err(error) => Err(error),
    })
    .await
}

/// Codex lists its models itself. Claude's short list lives in the app.
#[tauri::command]
pub async fn ai_cli_models(provider: AiCliProvider) -> Result<Vec<String>, String> {
    blocking(move || match provider {
        AiCliProvider::Claude => Ok(Vec::new()),
        AiCliProvider::Chatgpt => codex::models(&tool_for(provider)?),
    })
    .await
}

#[tauri::command]
pub async fn ai_cli_run(
    state: tauri::State<'_, AiCliState>,
    request: AiCliRunRequest,
) -> Result<AiCliReply, String> {
    let _turn = match request.provider {
        AiCliProvider::Claude => state.claude.lock().await,
        AiCliProvider::Chatgpt => state.chatgpt.lock().await,
    };
    blocking(move || run_with(&tool_for(request.provider)?, &request)).await
}
