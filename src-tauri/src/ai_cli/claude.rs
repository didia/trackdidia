//! The closed `claude -p` setup and the reading of its event stream.

use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::process::{self, Invocation, Scratch, Tool, MAX_OUTPUT_BYTES};
use super::{AiCliError, AiCliPart, AiCliReply, AiCliRunRequest, AiCliStatus, SignIn};

/// Everything but the model and the system prompt file. No tools, MCP servers, settings files,
/// customizations or saved session.
const CLOSED_ARGS: &[&str] = &[
    "-p",
    "--safe-mode",
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--no-session-persistence",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--effort",
    "low",
];

#[derive(Default)]
struct Events {
    closed: bool,
    result: Option<Value>,
    limit_resets_at: Option<u64>,
}

impl Events {
    fn read(&mut self, line: &str) -> Result<(), AiCliError> {
        let Ok(event) = serde_json::from_str::<Value>(line) else {
            return Ok(());
        };
        match event["type"].as_str() {
            Some("system") if event["subtype"] == "init" => {
                let empty = |key: &str| event[key].as_array().is_some_and(Vec::is_empty);
                // `apiKeySource` other than "none" means a paid key would answer, not the plan.
                if !empty("tools") || !empty("mcp_servers") || event["apiKeySource"] != "none" {
                    return Err(AiCliError::Unsafe);
                }
                self.closed = true;
            }
            Some("assistant") => {
                let used_a_tool = event["message"]["content"]
                    .as_array()
                    .is_some_and(|blocks| blocks.iter().any(|block| block["type"] == "tool_use"));
                if used_a_tool {
                    return Err(AiCliError::Unsafe);
                }
            }
            Some("rate_limit_event") => {
                if event["rate_limit_info"]["status"] == "rejected" {
                    self.limit_resets_at = event["rate_limit_info"]["resetsAt"].as_u64();
                }
            }
            Some("result") => self.result = Some(event),
            _ => {}
        }
        Ok(())
    }

    fn failure(&self, result: &Value) -> AiCliError {
        let text = result["result"].as_str().unwrap_or_default().to_lowercase();
        match result["api_error_status"].as_u64() {
            _ if text.contains("not logged in") || text.contains("/login") => AiCliError::SignedOut,
            _ if self.limit_resets_at.is_some() => AiCliError::LimitReached(self.limit_resets_at),
            Some(429) => AiCliError::LimitReached(None),
            Some(401 | 403) => AiCliError::SignedOut,
            Some(404) => AiCliError::ModelUnavailable,
            _ if text.contains("usage limit") || text.contains("hit your limit") => {
                AiCliError::LimitReached(None)
            }
            _ => AiCliError::Failed,
        }
    }
}

fn content(part: &AiCliPart) -> Value {
    match part {
        AiCliPart::Text { text } => json!({ "type": "text", "text": text }),
        AiCliPart::Image { media_type, data } => json!({
            "type": "image",
            "source": { "type": "base64", "media_type": media_type, "data": data },
        }),
    }
}

pub(super) fn run(
    tool: &Tool,
    request: &AiCliRunRequest,
    deadline: Instant,
) -> Result<AiCliReply, AiCliError> {
    let scratch = Scratch::new(tool.registry)?;
    let system = scratch.write("system.txt", request.system.as_bytes())?;
    let mut args: Vec<String> = CLOSED_ARGS.iter().map(|arg| arg.to_string()).collect();
    args.extend([
        "--model".to_string(),
        request.model.clone(),
        "--system-prompt-file".to_string(),
        system.to_string_lossy().into_owned(),
    ]);
    let message = json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": request.user.iter().map(content).collect::<Vec<_>>(),
        },
    });

    let probe_time = super::time_left(deadline)?.min(super::PROBE_TIMEOUT);
    super::require_subscription(sign_in(tool, probe_time))?;

    let mut events = Events::default();
    let cwd = scratch.cwd();
    let finished = process::run(
        tool,
        Invocation {
            args,
            cwd: &cwd,
            stdin: format!("{message}\n").into_bytes(),
            timeout: super::time_left(deadline)?,
            max_output: MAX_OUTPUT_BYTES,
            answered: None,
        },
        |line| events.read(line),
    )?;

    let Some(result) = events.result.clone() else {
        return Err(if finished.stderr.contains("unknown option") {
            AiCliError::Unsafe
        } else {
            AiCliError::Failed
        });
    };
    if result["is_error"] != false {
        return Err(events.failure(&result));
    }
    if !events.closed {
        return Err(AiCliError::Unsafe);
    }
    // A call that fails after its answer is not a successful call.
    if !finished.success {
        return Err(AiCliError::Failed);
    }
    let text = result["result"]
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or(AiCliError::InvalidOutput)?;
    let count = |key: &str| result["usage"][key].as_u64().unwrap_or(0);
    Ok(AiCliReply {
        text: text.to_string(),
        model: request.model.clone(),
        tokens_prompt: count("input_tokens")
            + count("cache_creation_input_tokens")
            + count("cache_read_input_tokens"),
        tokens_completion: count("output_tokens"),
    })
}

/// Makes no model call. A Console sign-in bills per token, and an organization's plan can carry
/// settings the organization controls: neither is used.
fn sign_in(tool: &Tool, timeout: Duration) -> Result<SignIn, AiCliError> {
    let finished = super::capture(tool, &["auth", "status"], MAX_OUTPUT_BYTES, timeout)?;
    let report: Value = serde_json::from_str(finished.stdout.trim()).unwrap_or_default();
    if report["loggedIn"] != true {
        return Ok(SignIn::SignedOut);
    }
    let personal = finished.success
        && report["authMethod"] == "claude.ai"
        && report["apiProvider"] == "firstParty"
        && matches!(report["subscriptionType"].as_str(), Some("pro" | "max"));
    Ok(if personal {
        SignIn::Subscription
    } else {
        SignIn::Unsupported
    })
}

/// Makes no model call.
pub(super) fn status(tool: &Tool) -> AiCliStatus {
    let version = super::version(tool, super::PROBE_TIMEOUT).ok().flatten();
    let sign_in = sign_in(tool, super::PROBE_TIMEOUT).unwrap_or(SignIn::SignedOut);
    AiCliStatus::installed(version, sign_in)
}
