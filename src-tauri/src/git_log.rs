//! Read-only listing of the user's own commits, used to attribute time spent in generic tools
//! (see docs/time-allocation.md).
//!
//! Only the `git` binary is run, with a fixed argument list and no shell. The repository paths come
//! from the app's settings; each must be an absolute directory containing `.git`. Because a
//! repository's own config can name programs, the invocations switch off the ones `log` and
//! `config` could reach (signature verification, fsmonitor, pager, lazy fetch).

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

const MAX_REPOS: usize = 30;
const MAX_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
const MAX_COMMITS_PER_REPO: usize = 500;
const MAX_SUBJECT_CHARS: usize = 200;
const TIMEOUT: Duration = Duration::from_secs(10);
const FIELD: char = '\u{1f}';

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    pub repo: String,
    /// `owner/name` when `origin` is on GitHub. Never carries the remote URL or its credentials.
    pub slug: Option<String>,
    /// Author time, seconds since the Unix epoch.
    pub authored_at: i64,
    pub subject: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLogResult {
    pub commits: Vec<GitCommit>,
    /// Directory names of the repositories that could not be read.
    pub failed: Vec<String>,
}

fn git(repo: &Path, args: &[&str]) -> Result<String, String> {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args([
            "-c",
            "log.showSignature=false",
            "-c",
            "core.fsmonitor=false",
            "--no-pager",
        ])
        .args(args)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_COMMON_DIR")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "git unavailable".to_string())?;

    let mut stdout = child.stdout.take().ok_or_else(|| "git unavailable".to_string())?;
    // Drained on its own thread so a large log cannot fill the pipe and stall the child. One byte
    // past the limit is read to tell "too large" from "exactly at the limit".
    let reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = (&mut stdout)
            .take(MAX_OUTPUT_BYTES as u64 + 1)
            .read_to_end(&mut buffer);
        buffer
    });

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < TIMEOUT => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("git timed out".to_string());
            }
        }
    };
    let buffer = reader.join().map_err(|_| "git output unreadable".to_string())?;
    if buffer.len() > MAX_OUTPUT_BYTES {
        return Err("git output too large".to_string());
    }
    if !status.success() {
        return Err("git failed".to_string());
    }
    Ok(String::from_utf8_lossy(&buffer).into_owned())
}

fn is_repository(path: &Path) -> bool {
    path.is_absolute() && path.is_dir() && path.join(".git").exists()
}

/// `owner/name` from a GitHub remote in any of its URL forms.
fn github_slug(remote: &str) -> Option<String> {
    let remote = remote.trim();
    let path = if let Some(rest) = remote.strip_prefix("git@github.com:") {
        rest
    } else {
        let rest = remote
            .strip_prefix("https://")
            .or_else(|| remote.strip_prefix("ssh://"))
            .or_else(|| remote.strip_prefix("git://"))?;
        let (authority, path) = rest.split_once('/')?;
        let host = authority.rsplit('@').next()?.split(':').next()?;
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        path
    };
    let path = path.trim_end_matches('/').trim_end_matches(".git");
    let (owner, name) = path.split_once('/')?;
    let valid = |part: &str| {
        !part.is_empty()
            && part
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    };
    (valid(owner) && valid(name)).then(|| format!("{owner}/{name}"))
}

/// The user's commits in one repository with `since <= author time <= until`.
fn repository_commits(repo: &Path, since: i64, until: i64) -> Result<Vec<GitCommit>, String> {
    if !is_repository(repo) {
        return Err("not a git repository".to_string());
    }
    let email = git(repo, &["config", "--get", "user.email"])?;
    let email = email.trim();
    if email.is_empty() {
        return Err("no user.email".to_string());
    }
    let slug = git(repo, &["config", "--get", "remote.origin.url"])
        .ok()
        .and_then(|url| github_slug(&url));
    let name = slug
        .as_deref()
        .and_then(|slug| slug.split_once('/').map(|(_, name)| name.to_string()))
        .unwrap_or_else(|| directory_name(repo));

    // `--since` filters on committer time, which is never before author time in normal history, so
    // it only narrows the walk. The window itself is applied to author time below; no `--until`,
    // which would drop commits rebased after the day.
    let since_arg = format!("--since=@{since}");
    let author_arg = format!("--author={email}");
    let log = git(
        repo,
        &[
            "log",
            "--all",
            "--no-show-signature",
            "--fixed-strings",
            "--regexp-ignore-case",
            &author_arg,
            &since_arg,
            "--format=%ae%x1f%at%x1f%s",
        ],
    )?;

    Ok(log
        .lines()
        .filter_map(|line| {
            let mut fields = line.splitn(3, FIELD);
            let author = fields.next()?;
            let authored_at = fields.next()?.parse::<i64>().ok()?;
            let subject = fields.next()?;
            // `--author` is a substring match: keep exactly this address.
            (author.eq_ignore_ascii_case(email) && authored_at >= since && authored_at <= until)
                .then(|| GitCommit {
                    repo: name.clone(),
                    slug: slug.clone(),
                    authored_at,
                    subject: subject.chars().take(MAX_SUBJECT_CHARS).collect(),
                })
        })
        .take(MAX_COMMITS_PER_REPO)
        .collect())
}

fn directory_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn collect_commits(repos: &[String], since: i64, until: i64) -> GitLogResult {
    let mut result = GitLogResult {
        commits: Vec::new(),
        failed: Vec::new(),
    };
    for repo in repos.iter().take(MAX_REPOS) {
        let path = Path::new(repo);
        match repository_commits(path, since, until) {
            Ok(commits) => result.commits.extend(commits),
            Err(_) => result.failed.push(directory_name(path)),
        }
    }
    result
        .commits
        .sort_by(|a, b| (a.authored_at, &a.repo, &a.subject).cmp(&(b.authored_at, &b.repo, &b.subject)));
    result
}

#[tauri::command]
pub async fn git_log_commits(repos: Vec<String>, since: i64, until: i64) -> Result<GitLogResult, String> {
    if since < 0 || until < since {
        return Err("invalid time range".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || collect_commits(&repos, since, until))
        .await
        .map_err(|_| "git log failed".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(repo: &Path, args: &[&str], envs: &[(&str, &str)]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(repo)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .envs(envs.iter().copied())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("git must be installed to run these tests");
        assert!(status.success(), "git {args:?} failed");
    }

    fn commit(repo: &Path, email: &str, date: &str, subject: &str) {
        run(
            repo,
            &["commit", "--allow-empty", "--no-verify", "-m", subject],
            &[
                ("GIT_AUTHOR_NAME", "Test"),
                ("GIT_AUTHOR_EMAIL", email),
                ("GIT_AUTHOR_DATE", date),
                ("GIT_COMMITTER_NAME", "Test"),
                ("GIT_COMMITTER_EMAIL", email),
            ],
        );
    }

    fn repository() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        run(dir.path(), &["init", "--quiet"], &[]);
        run(dir.path(), &["config", "user.email", "me@example.test"], &[]);
        run(dir.path(), &["config", "commit.gpgsign", "false"], &[]);
        dir
    }

    // 2026-11-10T14:00:00Z
    const NOON: i64 = 1_794_319_200;

    #[test]
    fn lists_only_my_commits_authored_inside_the_window() {
        let _spawning = crate::SPAWN_LOCK
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let dir = repository();
        run(
            dir.path(),
            &[
                "remote",
                "add",
                "origin",
                "https://user:secret-token@github.com/demo-org/atlas-app.git",
            ],
            &[],
        );
        commit(dir.path(), "me@example.test", "2026-11-01T14:00:00Z", "too old");
        commit(dir.path(), "me@example.test", "2026-11-10T14:10:00Z", "inside");
        commit(dir.path(), "notme@example.test", "2026-11-10T14:11:00Z", "someone else");
        commit(dir.path(), "me@example.test.evil", "2026-11-10T14:12:00Z", "look-alike");
        commit(dir.path(), "me@example.test", "2026-11-12T14:00:00Z", "too late");

        let result = collect_commits(
            &[dir.path().to_string_lossy().into_owned()],
            NOON - 3_600,
            NOON + 3_600,
        );

        assert!(result.failed.is_empty());
        assert_eq!(
            result.commits,
            vec![GitCommit {
                repo: "atlas-app".to_string(),
                slug: Some("demo-org/atlas-app".to_string()),
                authored_at: NOON + 600,
                subject: "inside".to_string(),
            }]
        );
        assert!(!serde_json::to_string(&result).unwrap().contains("secret-token"));
    }

    #[test]
    fn reports_relative_paths_and_non_repositories_as_failed() {
        let _spawning = crate::SPAWN_LOCK
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let plain = tempfile::tempdir().unwrap();
        let result = collect_commits(
            &[
                "relative/repo".to_string(),
                plain.path().to_string_lossy().into_owned(),
            ],
            0,
            NOON,
        );
        assert!(result.commits.is_empty());
        assert_eq!(result.failed.len(), 2);
        assert_eq!(result.failed[0], "repo");
    }

    #[test]
    fn parses_github_remotes_without_credentials() {
        for remote in [
            "git@github.com:demo-org/atlas.git",
            "https://github.com/demo-org/atlas",
            "ssh://git@github.com:22/demo-org/atlas.git",
            "https://x-access-token:abc@github.com/demo-org/atlas.git\n",
        ] {
            assert_eq!(github_slug(remote).as_deref(), Some("demo-org/atlas"), "{remote}");
        }
        assert_eq!(github_slug("https://gitlab.example/demo-org/atlas.git"), None);
        assert_eq!(github_slug("https://github.com.evil.example/demo-org/atlas"), None);
        assert_eq!(github_slug("/srv/git/atlas.git"), None);
    }
}
