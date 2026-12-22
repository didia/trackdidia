#!/usr/bin/env node
// The scheduled runs (the evening, the morning, the Sunday and monthly reviews): asks TrackDidia for a run, then
// lets Claude Code work with TrackDidia's tools and nothing else. Started by the launchd job
// TrackDidia installs, which only says "now": what is due is worked out here. No dependencies.
//
//   node trackdidia-loop.mjs <config.json> [--now | --morning]
//
// The client token is read from the macOS Keychain and handed over in an environment variable, never
// as an argument. The log keeps the time, the status and the duration of a run, never its content.
import { execFile, spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const TOKEN_VARIABLE = "TRACKDIDIA_LOOP_TOKEN";
const SERVER = "trackdidia";
/** A run started after this hour is too late to be about the evening before. */
const LAST_HOUR = 3;
const APP_WAIT_MS = 60_000;
const APP_POLL_MS = 2_000;
const CALL_TIMEOUT_MS = 40_000;
const RUN_TIMEOUT_MS = 5 * 60_000;
/** Days a review run can still be caught up after its own, when the Mac was off. */
const CATCH_UP_DAYS = 2;
/** For the Keychain and `open`: a prompt nobody answers must not hold the job for days. */
const SYSTEM_TIMEOUT_MS = 30_000;
/** What each kind of run is allowed to call: what its prompt uses, whatever else the client may. */
const ALLOWED_TOOLS = {
  // Asked for by the app at the first opening of a day, never by the clock.
  morning: ["get_assistant_context", "get_day", "list_tasks", "propose_day_plan", "finish_run"],
  evening: [
    "get_assistant_context",
    "get_day",
    "list_tasks",
    "change_tasks",
    "set_day_priorities",
    "propose_notes",
    "ask_user",
    "get_finance",
    "list_finance_transactions",
    "change_finance",
    "finish_run",
  ],
  weekly: [
    "get_assistant_context",
    "get_week",
    "propose_notes",
    "propose_review_items",
    "get_finance",
    "list_finance_transactions",
    "change_finance",
    "finish_run",
  ],
  monthly: [
    "get_assistant_context",
    "get_goals",
    "get_week",
    "propose_notes",
    "get_finance",
    "finish_run",
  ],
};

const pad = (value) => String(value).padStart(2, "0");
const localDate = (date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/**
 * The evening a run started now is about: today from the planned time on, yesterday until 03:00,
 * and none otherwise (a job missed during sleep and fired the next day does nothing). `forced` is
 * the "Relancer" button: today, or yesterday before 03:00.
 */
export const eveningDate = (now, time, forced = false) => {
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (minutes < LAST_HOUR * 60) {
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    return localDate(yesterday);
  }
  return forced || reached(now, time) ? localDate(now) : null;
};

const reached = (now, time) => {
  const [hour, minute] = time.split(":").map(Number);
  return now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute;
};

/** The week that ended on the last Saturday: due from Sunday at `time` through Tuesday. */
export const weeklyDue = (now, time) => {
  const day = now.getDay();
  if (day > CATCH_UP_DAYS || (day === 0 && !reached(now, time))) return null;
  const start = new Date(now);
  start.setDate(start.getDate() - day - 7);
  return localDate(start);
};

/** The month before this one: due from the first Saturday at `time` through Monday. */
export const monthlyDue = (now, time) => {
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const saturday = 1 + ((6 - first.getDay()) % 7);
  const days = now.getDate() - saturday;
  if (days < 0 || days > CATCH_UP_DAYS || (days === 0 && !reached(now, time))) return null;
  const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return localDate(previous).slice(0, 7);
};

/** The prompt of each kind of run, and how it is told what it is about. */
const JOBS = {
  morning: (date, runId) => ({ name: "morning_run", arguments: { date, runId } }),
  evening: (date, runId) => ({ name: "evening_run", arguments: { date, runId } }),
  weekly: (weekStart, runId) => ({ name: "weekly_run", arguments: { weekStart, runId } }),
  monthly: (month, runId) => ({ name: "monthly_run", arguments: { month, runId } }),
};

class LoopError extends Error {
  constructor(status) {
    super(status);
    this.status = status;
  }
}

let nextId = 0;
const rpc = async (url, token, method, params) => {
  nextId += 1;
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId, method, params }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    throw new LoopError("app_unreachable");
  }
  if (response.status === 401) throw new LoopError("wrong_token");
  if (!response.ok) throw new LoopError("app_unreachable");
  const body = await response.json();
  if (body.error) throw new LoopError("refused");
  return body.result;
};

const callTool = async (url, token, name, args) => {
  const result = await rpc(url, token, "tools/call", { name, arguments: args });
  const text = result?.content?.[0]?.text ?? "";
  if (result?.isError) return { ok: false, text };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: true, value: {} };
  }
};

/** Answers as soon as the bridge does, opening the app hidden when nothing listens. */
const reachApp = async (config, token, deps) => {
  const hello = () =>
    rpc(config.url, token, "initialize", { protocolVersion: "2025-03-26", capabilities: {} });
  try {
    await hello();
    return;
  } catch (error) {
    if (error.status !== "app_unreachable" || !config.app) throw error;
    // Opening an app that runs would bring its window up: it is running and does not answer.
    if (await deps.isRunning(config.app)) throw error;
  }
  await deps.openApp(config.app);
  const waited = config.appWaitMs ?? APP_WAIT_MS;
  const poll = config.appPollMs ?? APP_POLL_MS;
  for (let elapsed = 0; ; elapsed += poll) {
    await deps.sleep(poll);
    try {
      await hello();
      return;
    } catch (error) {
      if (error.status !== "app_unreachable" || elapsed + poll >= waited) throw error;
    }
  }
};

export const claudeArguments = (config, prompt, tools) => [
  "-p",
  prompt,
  "--strict-mcp-config",
  "--mcp-config",
  config.mcpConfig,
  "--setting-sources",
  "",
  "--tools",
  "",
  "--allowedTools",
  tools.map((tool) => `mcp__${SERVER}__${tool}`).join(","),
  "--permission-mode",
  "dontAsk",
  "--no-session-persistence",
];

/** One run of a kind. Returns its status; never throws and never returns content. */
export const runJob = async (config, deps, kind, date, stillDue = () => true) => {
  let token = "";
  try {
    try {
      token = await deps.readToken(config);
    } catch {
      throw new LoopError("no_token");
    }
    await reachApp(config, token, deps);
    // Waiting can take long (a locked Keychain, a Mac asleep): the time may have passed.
    if (!stillDue()) return { status: "too_late", date };

    // The app opens the run, so that it can refuse a second one for the same period.
    const started = await callTool(config.url, token, "start_run", { kind, scopeKey: date });
    if (!started.ok) {
      return { status: /already/i.test(started.text) ? "already_done" : "refused", date };
    }
    const runId = started.value.runId;
    const finish = (status) =>
      callTool(config.url, token, "finish_run", { runId, status }).catch(() => ({ ok: false }));

    let outcome;
    try {
      const prompt = await rpc(config.url, token, "prompts/get", JOBS[kind](date, runId));
      const listed = await rpc(config.url, token, "tools/list", {});
      const tools = listed.tools
        .map((tool) => tool.name)
        .filter((name) => ALLOWED_TOOLS[kind].includes(name));
      writeFileSync(
        config.mcpConfig,
        JSON.stringify({
          mcpServers: {
            [SERVER]: {
              type: "http",
              url: config.url,
              headers: { Authorization: `Bearer \${${TOKEN_VARIABLE}}` },
            },
          },
        }),
      );
      outcome = await deps.runClaude(
        config,
        claudeArguments(config, prompt.messages[0].content.text, tools),
        { [TOKEN_VARIABLE]: token },
      );
    } catch (error) {
      await finish("failed");
      throw error;
    }

    // Closes a run the model left open, and says how one it closed itself ended.
    const closed = await finish("failed");
    if (outcome !== "ok") return { status: outcome, date };
    return { status: closed.value?.status === "completed" ? "ok" : "incomplete", date };
  } catch (error) {
    return { status: error instanceof LoopError ? error.status : "failed", date };
  }
};

export const runEvening = async (config, deps, forced = false) => {
  const date = eveningDate(deps.now(), config.time, forced);
  if (!date) return { status: "too_late", date: null };
  const stillDue = () => eveningDate(deps.now(), config.time, forced) === date;
  return runJob(config, deps, "evening", date, stillDue);
};

/** What is due now, oldest ritual first. "Relancer" is about the evening only. */
export const dueJobs = (now, config, forced = false, morning = false) => {
  // The morning run is the app's ask: nothing else is due with it.
  if (morning) return now.getHours() >= LAST_HOUR ? [["morning", localDate(now)]] : [];
  const reviewTime = config.weeklyTime ?? "08:00";
  return [
    ["monthly", forced ? null : monthlyDue(now, reviewTime)],
    ["weekly", forced ? null : weeklyDue(now, reviewTime)],
    ["evening", eveningDate(now, config.time, forced)],
  ].filter(([, date]) => date !== null);
};

const readKeychain = (config) =>
  new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-s", config.keychainService, "-a", config.keychainAccount, "-w"],
      { timeout: SYSTEM_TIMEOUT_MS },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
  });

const STOP_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];

/** "ok", "timeout" or "claude_failed". What Claude prints is thrown away. */
export const spawnClaude = (config, args, env, host = process) =>
  new Promise((resolve) => {
    const child = spawn(config.claude, args, {
      cwd: config.directory,
      env: { ...process.env, ...env },
      stdio: "ignore",
      detached: true,
    });
    let timedOut = false;
    // The whole group: nothing it started stays behind.
    const killAll = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    // Removing or reinstalling the job stops this script: its limit must not die with it.
    const stopped = () => {
      killAll();
      host.exit(1);
    };
    for (const signal of STOP_SIGNALS) host.once(signal, stopped);
    const timer = setTimeout(() => {
      timedOut = true;
      killAll();
    }, config.runTimeoutMs ?? RUN_TIMEOUT_MS);
    const done = (status) => {
      clearTimeout(timer);
      for (const signal of STOP_SIGNALS) host.removeListener(signal, stopped);
      resolve(status);
    };
    child.on("error", () => done("claude_missing"));
    child.on("exit", (code) => done(timedOut ? "timeout" : code === 0 ? "ok" : "claude_failed"));
  });

export const systemDeps = {
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  readToken: readKeychain,
  openApp: (app) =>
    new Promise((resolve) => {
      execFile(
        "/usr/bin/open",
        ["-g", "-j", app, "--args", "--hidden"],
        { timeout: SYSTEM_TIMEOUT_MS },
        () => resolve(),
      );
    }),
  isRunning: (app) =>
    new Promise((resolve) => {
      execFile("/usr/bin/pgrep", ["-f", `${app}/Contents/MacOS/`], (error) => resolve(!error));
    }),
  runClaude: spawnClaude,
};

const LOG_LINES = 100;

export const appendLog = (path, entry) => {
  appendFileSync(path, `${JSON.stringify(entry)}\n`);
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  if (lines.length > LOG_LINES) writeFileSync(path, `${lines.slice(-LOG_LINES).join("\n")}\n`);
};

const FINE = ["ok", "already_done", "too_late"];

/** Runs what is due, one log line each. Returns the first status that needs attention. */
export const main = async (argv, deps = systemDeps) => {
  const config = JSON.parse(readFileSync(argv[0], "utf8"));
  const forced = argv.includes("--now");
  const morning = argv.includes("--morning");
  let jobs = dueJobs(deps.now(), config, forced, morning);
  if (jobs.length === 0) {
    // A Saturday morning fire that is not the month's: nothing was missed, so nothing is logged.
    const now = deps.now();
    const reviewFire =
      now.getDay() === 6 &&
      reached(now, config.weeklyTime ?? "08:00") &&
      !reached(now, config.time);
    if (!reviewFire && !morning) {
      const at = now.toISOString();
      appendLog(config.log, { at, kind: "evening", date: null, status: "too_late", seconds: 0 });
    }
    return "too_late";
  }
  const statuses = [];
  const tried = new Set();
  // A long catch-up can run past the evening's time, and launchd starts no second copy meanwhile:
  // what fell due during a run is run after it.
  while (jobs.length > 0) {
    for (const [kind, date] of jobs) {
      tried.add(`${kind}:${date}`);
      const started = deps.now();
      const stillDue = () =>
        dueJobs(deps.now(), config, forced, morning).some(
          ([due, about]) => due === kind && about === date,
        );
      const { status } = await runJob(config, deps, kind, date, stillDue);
      const seconds = Math.round((deps.now() - started) / 1000);
      appendLog(config.log, { at: started.toISOString(), kind, date, status, seconds });
      statuses.push(status);
    }
    jobs = dueJobs(deps.now(), config, forced, morning).filter(
      ([kind, date]) => !tried.has(`${kind}:${date}`),
    );
  }
  return statuses.find((status) => !FINE.includes(status)) ?? statuses.at(-1);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const status = await main(process.argv.slice(2));
  process.exitCode = FINE.includes(status) ? 0 : 1;
}
