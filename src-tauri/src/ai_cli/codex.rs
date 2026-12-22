//! The closed `codex exec` setup and the reading of its event stream.
//!
//! Codex's read-only sandbox still lets the model read local files, so every feature that reads,
//! runs or fetches is switched off, the switches are verified, and any such event stops the call.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::Value;

use super::process::{self, Invocation, Scratch, Tool, MAX_OUTPUT_BYTES};
use super::{AiCliError, AiCliPart, AiCliReply, AiCliRunRequest, AiCliStatus, SignIn};

/// Where the sign-in is read from. `exec` ignores the user's configuration, so the sign-in check is
/// told the same, or the two could read different logins.
const CREDENTIALS_STORE: &str = "cli_auth_credentials_store=\"file\"";

const DISABLED_FEATURES: &[&str] = &[
    "shell_tool",
    "unified_exec",
    "apps",
    "plugins",
    "goals",
    "sleep_tool",
    "browser_use",
    "browser_use_external",
    "computer_use",
    "image_generation",
    "view_image",
    "code_mode_host",
];

/// Reports `true` even when disabled, so it cannot serve as a check.
const UNVERIFIABLE_FEATURES: &[&str] = &["unified_exec"];

/// The only item kinds that cannot read, write, run or fetch anything by themselves. A bare
/// `tool_call` wraps the real action, which would arrive as its own item and stop the call.
const HARMLESS_ITEMS: &[&str] = &[
    "agent_message",
    "reasoning",
    "error",
    "todo_list",
    "tool_call",
];

fn disable_args() -> impl Iterator<Item = String> {
    DISABLED_FEATURES
        .iter()
        .flat_map(|feature| ["--disable".to_string(), feature.to_string()])
}

fn closed_args() -> Vec<String> {
    let mut args: Vec<String> = [
        "exec",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "-s",
        "read-only",
        "--json",
        "--no-subagents",
    ]
    .iter()
    .map(|arg| arg.to_string())
    .collect();
    args.extend(disable_args());
    for setting in [
        "web_search=\"disabled\"",
        "approval_policy=\"never\"",
        "model_reasoning_effort=\"low\"",
        CREDENTIALS_STORE,
    ] {
        args.extend(["-c".to_string(), setting.to_string()]);
    }
    args
}

/// Checks once per installed version that the switches really are off.
fn verify_features(tool: &Tool, deadline: Instant) -> Result<(), AiCliError> {
    let probe_time = || super::time_left(deadline).map(|left| left.min(super::PROBE_TIMEOUT));
    static VERIFIED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let verified = VERIFIED.get_or_init(Default::default);
    let key = format!(
        "{}\u{1f}{}",
        tool.path.display(),
        super::version(tool, probe_time()?)?.ok_or(AiCliError::Unsafe)?
    );
    if verified.lock().is_ok_and(|seen| seen.contains(&key)) {
        return Ok(());
    }

    let mut args = vec!["features".to_string(), "list".to_string()];
    args.extend(disable_args());
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let listed = super::capture(tool, &args, MAX_OUTPUT_BYTES, probe_time()?)?;
    if !listed.success {
        return Err(AiCliError::Unsafe);
    }
    let all_off = DISABLED_FEATURES
        .iter()
        .filter(|feature| !UNVERIFIABLE_FEATURES.contains(feature))
        .all(|feature| {
            listed.stdout.lines().any(|line| {
                let mut columns = line.split_whitespace();
                columns.next() == Some(*feature) && columns.last() == Some("false")
            })
        });
    if !all_off {
        return Err(AiCliError::Unsafe);
    }
    if let Ok(mut seen) = verified.lock() {
        seen.insert(key);
    }
    Ok(())
}

#[derive(Default)]
struct Events {
    answer: Option<String>,
    usage: Option<Value>,
    failure: Option<String>,
}

impl Events {
    fn read(&mut self, line: &str) -> Result<(), AiCliError> {
        let Ok(event) = serde_json::from_str::<Value>(line) else {
            return Ok(());
        };
        let kind = event["type"].as_str().unwrap_or_default();
        match kind {
            "turn.completed" => self.usage = Some(event["usage"].clone()),
            "turn.failed" => {
                self.failure = event["error"]["message"].as_str().map(str::to_string);
            }
            "error" => self.failure = event["message"].as_str().map(str::to_string),
            _ if kind.starts_with("item.") => {
                let item = &event["item"];
                let item_kind = item["type"].as_str().unwrap_or_default();
                if !HARMLESS_ITEMS.contains(&item_kind) {
                    return Err(AiCliError::Unsafe);
                }
                if kind == "item.completed" && item_kind == "agent_message" {
                    self.answer = item["text"].as_str().map(str::to_string);
                }
            }
            _ => {}
        }
        Ok(())
    }
}

fn classify(message: &str) -> AiCliError {
    let message = message.to_lowercase();
    let has = |needle: &str| message.contains(needle);
    if has("usage limit") || has("rate limit") || has("429") {
        AiCliError::LimitReached(None)
    } else if has("model") && (has("not supported") || has("not found") || has("does not exist")) {
        AiCliError::ModelUnavailable
    } else if has("401") || has("not logged in") || has("log in") || has("sign in") {
        AiCliError::SignedOut
    } else {
        AiCliError::Failed
    }
}

fn extension(media_type: &str) -> &'static str {
    match media_type {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => "png",
    }
}

pub(super) fn run(
    tool: &Tool,
    request: &AiCliRunRequest,
    deadline: Instant,
) -> Result<AiCliReply, AiCliError> {
    verify_features(tool, deadline)?;
    let scratch = Scratch::new(tool.registry)?;
    let mut args = closed_args();
    if !request.model.is_empty() {
        args.extend(["-m".to_string(), request.model.clone()]);
    }
    let mut prompt = format!(
        "{}\n\n--- Données fournies par l'application ---\n",
        request.system
    );
    for (index, part) in request.user.iter().enumerate() {
        match part {
            AiCliPart::Text { text } => {
                prompt.push_str(text);
                prompt.push('\n');
            }
            AiCliPart::Image { media_type, data } => {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(data)
                    .map_err(|_| AiCliError::InvalidRequest)?;
                let name = format!("image-{index}.{}", extension(media_type));
                let path = scratch.write(&name, &bytes)?;
                args.extend(["-i".to_string(), path.to_string_lossy().into_owned()]);
            }
        }
    }
    args.push("-".to_string());

    // Last before the call. `forced_login_method` is not used: Codex signs out a login that does
    // not match it.
    let probe_time = super::time_left(deadline)?.min(super::PROBE_TIMEOUT);
    super::require_subscription(sign_in(tool, probe_time))?;

    let mut events = Events::default();
    let cwd = scratch.cwd();
    let finished = process::run(
        tool,
        Invocation {
            args,
            cwd: &cwd,
            stdin: prompt.into_bytes(),
            timeout: super::time_left(deadline)?,
            max_output: MAX_OUTPUT_BYTES,
        },
        |line| events.read(line),
    )?;

    if events.usage.is_none() {
        if let Some(message) = &events.failure {
            return Err(classify(message));
        }
        // An option this version does not know means the setup cannot be guaranteed.
        let stderr = finished.stderr.to_lowercase();
        return Err(
            if stderr.contains("unknown feature") || stderr.contains("unexpected argument") {
                AiCliError::Unsafe
            } else if finished.success {
                AiCliError::InvalidOutput
            } else {
                classify(&finished.stderr)
            },
        );
    }
    // A call that fails after its answer is not a successful call.
    if !finished.success {
        let failure = events.failure.as_deref();
        return Err(failure.map_or(AiCliError::Failed, classify));
    }
    let text = events
        .answer
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or(AiCliError::InvalidOutput)?;
    let usage = events.usage.clone().unwrap_or_default();
    let count = |key: &str| usage[key].as_u64().unwrap_or(0);
    Ok(AiCliReply {
        text: text.to_string(),
        model: if request.model.is_empty() {
            "default".to_string()
        } else {
            request.model.clone()
        },
        tokens_prompt: count("input_tokens"),
        tokens_completion: count("output_tokens"),
    })
}

/// Makes no model call.
fn sign_in(tool: &Tool, timeout: Duration) -> Result<SignIn, AiCliError> {
    let args = ["login", "status", "-c", CREDENTIALS_STORE];
    let finished = super::capture(tool, &args, MAX_OUTPUT_BYTES, timeout)?;
    if !finished.success {
        return Ok(SignIn::SignedOut);
    }
    let report = format!("{}\n{}", finished.stdout, finished.stderr);
    let says = |wanted: fn(&str) -> bool| report.lines().any(|line| wanted(line.trim()));
    Ok(if says(|line| line == "Logged in using ChatGPT") {
        SignIn::Subscription
    } else if says(|line| line.starts_with("Logged in")) {
        SignIn::Unsupported
    } else {
        SignIn::SignedOut
    })
}

/// Makes no model call.
pub(super) fn status(tool: &Tool) -> AiCliStatus {
    let version = super::version(tool, super::PROBE_TIMEOUT).ok().flatten();
    let sign_in = sign_in(tool, super::PROBE_TIMEOUT).unwrap_or(SignIn::SignedOut);
    AiCliStatus::installed(version, sign_in)
}

/// The models this account is offered, from the installed tool's catalog.
pub(super) fn models(tool: &Tool) -> Result<Vec<String>, AiCliError> {
    let listed = super::capture(
        tool,
        &["debug", "models"],
        4 * MAX_OUTPUT_BYTES,
        super::PROBE_TIMEOUT,
    )?;
    let catalog: Value =
        serde_json::from_str(listed.stdout.trim()).map_err(|_| AiCliError::InvalidOutput)?;
    let entries = catalog["models"]
        .as_array()
        .or_else(|| catalog.as_array())
        .ok_or(AiCliError::InvalidOutput)?;
    Ok(entries
        .iter()
        .filter(|entry| entry["visibility"] == "list")
        .filter_map(|entry| entry["slug"].as_str())
        .filter(|slug| super::is_model_id(slug))
        .map(str::to_string)
        .collect())
}
