// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeArguments, eveningDate, main, runEvening, spawnClaude } from "./trackdidia-loop.mjs";

const TOKEN = "test-token";
const at = (hour, minute = 0, day = 10) => new Date(2026, 2, day, hour, minute);

let folder;
let server;
let calls;
let completed;
let listening;

const answer = (name, args) => {
  if (name === "start_run") {
    if (completed.has(args.scopeKey)) {
      return { isError: true, content: [{ type: "text", text: "Already done this evening." }] };
    }
    return { content: [{ type: "text", text: JSON.stringify({ runId: "run-1" }) }] };
  }
  const status = completed.size > 0 ? "completed" : args.status;
  return { content: [{ type: "text", text: JSON.stringify({ status }) }] };
};

const startServer = () =>
  new Promise((resolve) => {
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        if (request.headers.authorization !== `Bearer ${TOKEN}`) {
          response.writeHead(401).end();
          return;
        }
        const { id, method, params } = JSON.parse(body);
        calls.push(method === "tools/call" ? params.name : method);
        const result =
          method === "tools/call"
            ? answer(params.name, params.arguments)
            : method === "prompts/get"
              ? { messages: [{ content: { text: `run ${params.arguments.runId}` } }] }
              : method === "tools/list"
                ? {
                    tools: ["start_run", "get_day", "change_finance", "finish_run"].map((name) => ({
                      name,
                    })),
                  }
                : {};
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      listening = `http://127.0.0.1:${server.address().port}/mcp`;
      resolve();
    });
  });

const config = (overrides = {}) => ({
  url: listening,
  time: "20:30",
  claude: "/nonexistent/claude",
  mcpConfig: join(folder, "mcp.json"),
  log: join(folder, "loop.log"),
  directory: folder,
  app: null,
  appWaitMs: 20,
  appPollMs: 5,
  ...overrides,
});

const deps = (overrides = {}) => ({
  now: () => at(20, 30),
  sleep: async () => {},
  readToken: async () => TOKEN,
  openApp: vi.fn(async () => {}),
  isRunning: async () => false,
  runClaude: vi.fn(async () => {
    completed.add("2026-03-10");
    return "ok";
  }),
  ...overrides,
});

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "loop-"));
  calls = [];
  completed = new Set();
  await startServer();
});

afterEach(() => {
  server.close();
  rmSync(folder, { recursive: true, force: true });
});

describe("eveningDate", () => {
  it("is today from the planned time, yesterday until 03:00, and nothing in between", () => {
    expect(eveningDate(at(20, 29), "20:30")).toBeNull();
    expect(eveningDate(at(20, 30), "20:30")).toBe("2026-03-10");
    expect(eveningDate(at(2, 59, 11), "20:30")).toBe("2026-03-10");
    expect(eveningDate(at(3, 0, 11), "20:30")).toBeNull();
    expect(eveningDate(at(9), "20:30", true)).toBe("2026-03-10");
  });
});

describe("runEvening", () => {
  it("runs Claude with the server's tools only and the token in the environment", async () => {
    const used = deps();

    expect(await runEvening(config(), used)).toEqual({ status: "ok", date: "2026-03-10" });

    const [, args, env] = used.runClaude.mock.calls[0];
    expect(args).toEqual(claudeArguments(config(), "run run-1", ["get_day", "finish_run"]));
    expect(args.join(" ")).not.toContain(TOKEN);
    expect(env).toEqual({ TRACKDIDIA_LOOP_TOKEN: TOKEN });
    const written = readFileSync(join(folder, "mcp.json"), "utf8");
    expect(written).toContain("Bearer ${TRACKDIDIA_LOOP_TOKEN}");
    expect(written).not.toContain(TOKEN);
  });

  it("does nothing a second time for the same evening", async () => {
    completed.add("2026-03-10");
    const used = deps();

    expect((await runEvening(config(), used)).status).toBe("already_done");
    expect(used.runClaude).not.toHaveBeenCalled();
  });

  it("does nothing when fired the next day", async () => {
    const used = deps({ now: () => at(8, 0, 11) });

    expect((await runEvening(config(), used)).status).toBe("too_late");
    expect(calls).toEqual([]);
  });

  it("says when the token is wrong or missing", async () => {
    expect((await runEvening(config(), deps({ readToken: async () => "other" }))).status).toBe(
      "wrong_token",
    );
    const missing = deps({
      readToken: async () => {
        throw new Error("none");
      },
    });
    expect((await runEvening(config(), missing)).status).toBe("no_token");
  });

  it("opens a closed app and waits for it, then gives up", async () => {
    const used = deps();
    const closed = config({ url: "http://127.0.0.1:9/mcp", app: "/Applications/Test.app" });

    expect((await runEvening(closed, used)).status).toBe("app_unreachable");
    expect(used.openApp).toHaveBeenCalledWith("/Applications/Test.app");
  });

  it("does not open an app that runs without answering", async () => {
    const used = deps({ isRunning: async () => true });

    const result = await runEvening(config({ url: "http://127.0.0.1:9/mcp" }), used);

    expect(result.status).toBe("app_unreachable");
    expect(used.openApp).not.toHaveBeenCalled();
  });

  it("does nothing when the evening ended while it waited for the token", async () => {
    let now = at(20, 30);
    const used = deps({
      now: () => now,
      readToken: async () => {
        now = at(9, 0, 11);
        return TOKEN;
      },
    });

    expect((await runEvening(config(), used)).status).toBe("too_late");
    expect(used.runClaude).not.toHaveBeenCalled();
  });

  it("kills Claude when the script itself is stopped", async () => {
    const host = Object.assign(new EventEmitter(), { exit: vi.fn() });
    const running = spawnClaude(
      { claude: process.execPath, directory: folder },
      ["-e", "setTimeout(() => {}, 30000)"],
      {},
      host,
    );
    setTimeout(() => host.emit("SIGTERM"), 100);

    expect(await running).toBe("claude_failed");
    expect(host.exit).toHaveBeenCalledWith(1);
    expect(host.listenerCount("SIGTERM")).toBe(0);
  });

  it("closes the run as failed when Claude runs out of time", async () => {
    const used = deps({ runClaude: vi.fn(async () => "timeout") });

    expect((await runEvening(config(), used)).status).toBe("timeout");
    expect(calls.at(-1)).toBe("finish_run");
  });

  it("is incomplete when Claude left the run open", async () => {
    const used = deps({ runClaude: vi.fn(async () => "ok") });

    expect((await runEvening(config(), used)).status).toBe("incomplete");
  });

  it("logs the time, status and duration, never content", async () => {
    const path = join(folder, "config.json");
    writeFileSync(path, JSON.stringify(config()));

    await main([path], deps());

    expect(JSON.parse(readFileSync(join(folder, "loop.log"), "utf8"))).toEqual({
      at: at(20, 30).toISOString(),
      date: "2026-03-10",
      status: "ok",
      seconds: 0,
    });
  });
});
