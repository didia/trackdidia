//! Runs one command-line tool with a cleared environment, a private folder and hard limits.

use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use super::AiCliError;

pub const MAX_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
const MAX_STDERR_BYTES: u64 = 64 * 1024;
const POLL: Duration = Duration::from_millis(50);
/// After the tool exits, how long its remaining output is still read.
const DRAIN: Duration = Duration::from_millis(500);

/// Running children and private folders, so quitting the app leaves neither behind. A folder is
/// created and filled, and a child started, only under this lock and only before the shutdown.
#[derive(Debug, Default)]
pub struct Registry(Mutex<Live>);

#[derive(Debug, Default)]
struct Live {
    /// Set when the app quits: nothing new may be created or started.
    closed: bool,
    children: HashSet<u32>,
    folders: HashSet<PathBuf>,
}

impl Registry {
    pub fn app() -> &'static Registry {
        static APP: OnceLock<Registry> = OnceLock::new();
        APP.get_or_init(Default::default)
    }

    fn lock(&self) -> MutexGuard<'_, Live> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Refused once the app is quitting. A shutdown waits while the guard is held.
    fn open(&self) -> Result<MutexGuard<'_, Live>, AiCliError> {
        let live = self.lock();
        if live.closed {
            Err(AiCliError::Failed)
        } else {
            Ok(live)
        }
    }

    pub fn shut_down(&self) {
        let mut live = self.lock();
        live.closed = true;
        for pid in live.children.drain() {
            kill_group(pid);
        }
        for folder in live.folders.drain() {
            let _ = std::fs::remove_dir_all(folder);
        }
    }
}

fn kill_group(pid: u32) {
    #[cfg(unix)]
    // SAFETY: a plain signal to the process group this module created for `pid`.
    unsafe {
        libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
    }
    #[cfg(not(unix))]
    let _ = pid;
}

/// Called when the app quits.
pub fn kill_all() {
    Registry::app().shut_down();
}

/// A folder only the current user can read, removed when dropped.
pub struct Scratch {
    root: PathBuf,
    registry: &'static Registry,
}

impl Scratch {
    pub fn new(registry: &'static Registry) -> Result<Self, AiCliError> {
        let root = std::env::temp_dir().join(format!("trackdidia-ai-{}", uuid::Uuid::new_v4()));
        {
            let mut live = registry.open()?;
            private_dir(&root)?;
            live.folders.insert(root.clone());
        }
        let scratch = Self { root, registry };
        private_dir(&scratch.cwd())?;
        Ok(scratch)
    }

    #[cfg(test)]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The tool's working folder: always empty.
    pub fn cwd(&self) -> PathBuf {
        self.root.join("cwd")
    }

    pub fn write(&self, name: &str, bytes: &[u8]) -> Result<PathBuf, AiCliError> {
        let _live = self.registry.open()?;
        let path = self.root.join(name);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options
            .open(&path)
            .and_then(|mut file| file.write_all(bytes))
            .map_err(|_| AiCliError::Failed)?;
        Ok(path)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let mut live = self.registry.lock();
        let _ = std::fs::remove_dir_all(&self.root);
        live.folders.remove(&self.root);
    }
}

fn private_dir(path: &Path) -> Result<(), AiCliError> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(path).map_err(|_| AiCliError::Failed)
}

/// One installed tool and the only environment it is given.
#[derive(Debug, Clone)]
pub struct Tool {
    pub path: PathBuf,
    pub env: Vec<(String, String)>,
    pub registry: &'static Registry,
    /// An administrator's configuration: when one of these exists, no request is sent to a model.
    pub managed: Vec<PathBuf>,
}

pub struct Invocation<'a> {
    pub args: Vec<String>,
    pub cwd: &'a Path,
    pub stdin: Vec<u8>,
    pub timeout: Duration,
    pub max_output: usize,
    /// For a tool that answers and keeps running: its input stays open until a line satisfies this,
    /// and the tool is then stopped.
    pub answered: Option<fn(&str) -> bool>,
}

#[derive(Debug)]
pub struct Finished {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

fn stop(child: &mut Child) {
    kill_group(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

/// Runs the tool to completion. `on_line` sees each output line as it arrives and can stop the
/// process by returning an error.
pub fn run(
    tool: &Tool,
    invocation: Invocation<'_>,
    mut on_line: impl FnMut(&str) -> Result<(), AiCliError>,
) -> Result<Finished, AiCliError> {
    let mut command = Command::new(&tool.path);
    command
        .args(&invocation.args)
        .current_dir(invocation.cwd)
        .env_clear()
        .envs(tool.env.iter().cloned())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);

    let mut child = {
        let mut live = tool.registry.open()?;
        let child = command.spawn().map_err(|_| AiCliError::Failed)?;
        live.children.insert(child.id());
        child
    };
    let pid = child.id();
    let result = drive(&mut child, invocation, &mut on_line);
    // Anything the tool left running in its group goes with it.
    kill_group(pid);
    tool.registry.lock().children.remove(&pid);
    result
}

fn drive(
    child: &mut Child,
    invocation: Invocation<'_>,
    on_line: &mut impl FnMut(&str) -> Result<(), AiCliError>,
) -> Result<Finished, AiCliError> {
    let (Some(mut stdin), Some(stdout), Some(mut stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        stop(child);
        return Err(AiCliError::Failed);
    };

    let input = invocation.stdin;
    let answered = invocation.answered;
    // Input that must stay open is handed back here, and closed when this function returns.
    let (input_tx, _input_rx) = mpsc::channel();
    // Its own thread: a tool that writes before reading would otherwise deadlock on full pipes.
    std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
        if answered.is_some() {
            let _ = input_tx.send(stdin);
        }
    });

    let (errors_tx, errors_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let _ = (&mut stderr).take(MAX_STDERR_BYTES).read_to_end(&mut kept);
        let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        let _ = errors_tx.send(String::from_utf8_lossy(&kept).into_owned());
    });

    let (lines_tx, lines_rx) = mpsc::channel();
    let max_output = invocation.max_output;
    std::thread::spawn(move || {
        // One byte past the limit is read to tell "too large" from "exactly at the limit".
        let mut reader = BufReader::new(stdout.take(max_output as u64 + 1));
        loop {
            let mut line = Vec::new();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if lines_tx.send(line).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let deadline = Instant::now() + invocation.timeout;
    let mut output = String::new();
    let mut received = 0usize;
    let mut exited: Option<(bool, Instant)> = None;
    loop {
        if Instant::now() >= deadline {
            stop(child);
            return Err(AiCliError::Timeout);
        }
        match lines_rx.recv_timeout(POLL) {
            Ok(bytes) => {
                received += bytes.len();
                if received > max_output {
                    stop(child);
                    return Err(AiCliError::OutputTooLarge);
                }
                let line = String::from_utf8_lossy(&bytes);
                if let Err(error) = on_line(line.trim_end()) {
                    stop(child);
                    return Err(error);
                }
                output.push_str(&line);
                if answered.is_some_and(|answered| answered(line.trim_end())) {
                    stop(child);
                    // An answer that arrives late is a timeout, like any other.
                    if Instant::now() >= deadline {
                        return Err(AiCliError::Timeout);
                    }
                    return Ok(Finished {
                        success: true,
                        stdout: output,
                        stderr: String::new(),
                    });
                }
            }
            Err(RecvTimeoutError::Disconnected) if exited.is_some() => break,
            Err(error) => {
                if let Some((_, at)) = exited {
                    if at.elapsed() >= DRAIN {
                        break;
                    }
                } else if let Ok(Some(status)) = child.try_wait() {
                    exited = Some((status.success(), Instant::now()));
                } else if matches!(error, RecvTimeoutError::Disconnected) {
                    // Output closed but the tool still runs: wait without spinning.
                    std::thread::sleep(POLL);
                }
            }
        }
    }

    let success = exited.is_some_and(|(success, _)| success);
    let stderr = errors_rx.recv_timeout(DRAIN).unwrap_or_default();
    Ok(Finished {
        success,
        stdout: output,
        stderr,
    })
}
