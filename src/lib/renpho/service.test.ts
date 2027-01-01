// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { addDays } from "../date";
import { RENPHO_API_BASE, RENPHO_PAGE_SIZE, RENPHO_PATHS } from "./constants";
import { createMemoryRenphoCredentialStore, type RenphoSession } from "./credential-store";
import { describeRenphoError, RenphoError } from "./errors";
import {
  makeRenphoServer,
  OTHER_ID,
  OWN_ID,
  type RenphoCall,
  type RenphoReply,
  scaleRow,
  TEST_CLIENT,
} from "./renpho-test-helpers";
import {
  connectRenpho,
  disconnectRenpho,
  fetchRenphoDailyRecords,
  type RenphoDeps,
} from "./service";

const NOW = new Date(2026, 11, 31, 9);
const now = () => NOW;
const SESSION: RenphoSession = {
  token: "fake-token",
  userId: OWN_ID,
  friendId: null,
  expiresAt: "2027-03-31T00:00:00.000Z",
};
const RANGE = { from: "2000-01-01", to: "2026-12-31" };

const jwt = (claims: object) => `h.${btoa(JSON.stringify(claims))}.s`;
/** As the server sends it: the id is a bare 19-digit number. */
const loginData = (token: string) => `{"login":{"id":${OWN_ID},"token":"${token}"}}`;

/** A login, then keeping its session, as the orchestrator does. */
const connectAndKeep = async (deps: RenphoDeps) => {
  const pending = await connectRenpho(deps);
  await pending.commit(async () => {});
  return pending;
};

const fetchWith = async (
  reply: (call: RenphoCall, index: number) => RenphoReply,
  options: { session?: Partial<RenphoSession>; from?: string } = {},
) => {
  const server = makeRenphoServer(reply);
  const store = createMemoryRenphoCredentialStore({
    client: TEST_CLIENT,
    session: { ...SESSION, ...options.session },
  });
  const result = await fetchRenphoDailyRecords({
    ...RANGE,
    ...(options.from ? { from: options.from } : {}),
    store,
    http: server.http,
    now,
  });
  return {
    ...server,
    result,
    store,
    weights: result.records.map(({ date, weightKg }) => [date, weightKg]),
  };
};

const TABLE = "measurements_info_7";
const ownTables = {
  data: { scale: [], compositionScale: [{ userIds: [OWN_ID], tableName: TABLE, count: 3 }] },
};
/** Answers the table list, then pages of `rows`. */
const serveRows =
  (rows: Record<string, unknown>[]) =>
  ({ path, payload }: RenphoCall): RenphoReply => {
    if (path === RENPHO_PATHS.tables) return ownTables;
    const start = ((payload.pageNum as number) - 1) * RENPHO_PAGE_SIZE;
    return { data: rows.slice(start, start + RENPHO_PAGE_SIZE) };
  };

describe("connectRenpho", () => {
  it("logs in once with the saved account and keeps the session", async () => {
    const token = jwt({ exp: Date.UTC(2027, 2, 31) / 1000 });
    const { http, calls } = makeRenphoServer(() => ({ data: loginData(token) }));
    const store = createMemoryRenphoCredentialStore({ client: TEST_CLIENT });
    const info = await connectAndKeep({ store, http, now });

    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe(RENPHO_PATHS.login);
    expect(calls[0].payload.login).toMatchObject({
      email: TEST_CLIENT.email,
      password: TEST_CLIENT.password,
    });
    expect(calls[0].headers).toMatchObject({ appVersion: "6.6.0" });
    expect(calls[0].headers).not.toHaveProperty("token");
    expect(await store.loadSession()).toEqual({
      token,
      userId: OWN_ID,
      friendId: null,
      expiresAt: "2027-03-31T00:00:00.000Z",
    });
    expect(info.accountLabel).not.toContain(TEST_CLIENT.email);
    expect(info.connectedAt).toBe(NOW.toISOString());
  });

  it("accepts a token whose expiry cannot be read", async () => {
    const { http } = makeRenphoServer(() => ({ data: loginData("opaque") }));
    const store = createMemoryRenphoCredentialStore({ client: TEST_CLIENT });
    await connectAndKeep({ store, http, now });
    expect(await store.loadSession()).toMatchObject({ token: "opaque", expiresAt: null });
  });

  it.each([104, 106, 20001])("explains refused credentials (%i)", async (code) => {
    const { http } = makeRenphoServer(() => ({
      envelope: { code, msg: `bad ${TEST_CLIENT.password}`, data: null },
    }));
    const store = createMemoryRenphoCredentialStore({ client: TEST_CLIENT });
    const error = await connectRenpho({ store, http, now }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "invalid_credentials", message: "invalid_credentials" });
    expect(await store.loadSession()).toBeNull();
  });

  it("needs an account and an answer with a token", async () => {
    const { http, calls } = makeRenphoServer(() => ({ data: { login: {} } }));
    await expect(
      connectRenpho({ store: createMemoryRenphoCredentialStore(), http, now }),
    ).rejects.toMatchObject({ code: "not_configured" });
    expect(calls).toHaveLength(0);
    await expect(
      connectRenpho({ store: createMemoryRenphoCredentialStore({ client: TEST_CLIENT }), http }),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("does not bring back a connection removed while the login was pending", async () => {
    const store = createMemoryRenphoCredentialStore({ client: TEST_CLIENT });
    const { http } = makeRenphoServer(async () => {
      await disconnectRenpho({ store });
      return { data: loginData("late") };
    });
    await expect(connectRenpho({ store, http, now })).rejects.toMatchObject({
      code: "connection_changed",
    });
    expect(await store.loadSession()).toBeNull();
  });

  it("stores no session until commit, and none once disconnected in between", async () => {
    const { http } = makeRenphoServer(() => ({ data: loginData("t") }));
    const store = createMemoryRenphoCredentialStore({ client: TEST_CLIENT });
    const pending = await connectRenpho({ store, http, now });
    expect(await store.loadSession()).toBeNull();
    await disconnectRenpho({ store });
    const forget = vi.fn(async () => {});
    await expect(pending.commit(forget)).rejects.toMatchObject({ code: "connection_changed" });
    expect(forget).not.toHaveBeenCalled();
    expect(await store.loadSession()).toBeNull();
  });

  it.each([
    ["the same account", { userId: OWN_ID, friendId: null }, 0],
    ["a friend who is that account", { userId: OTHER_ID, friendId: OWN_ID }, 0],
    ["another account", { userId: OTHER_ID, friendId: null }, 1],
    ["a friend of the same login", { userId: OWN_ID, friendId: OTHER_ID }, 1],
    ["no session", null, 1],
  ])("forgets the stored weights or not, after %s", async (_, previous, times) => {
    const { http } = makeRenphoServer(() => ({ data: loginData("t") }));
    const store = createMemoryRenphoCredentialStore({
      client: TEST_CLIENT,
      session: previous && { ...SESSION, ...previous },
    });
    const forget = vi.fn(async () => {});
    await (await connectRenpho({ store, http, now })).commit(forget);
    expect(forget).toHaveBeenCalledTimes(times);
  });
});

describe("connectRenpho with a secondary account", () => {
  const friends = [
    { userId: "2000000000000000001", email: "main@example.com", accountName: "Alex" },
    { userId: "2000000000000000002", email: "b@example.com", accountName: "Sam" },
    { userId: "2000000000000000003", email: "c@example.com", accountName: "Sam" },
  ];
  const connect = async (readAccount: string) => {
    const { http, calls } = makeRenphoServer(({ path }) => ({
      data: path === RENPHO_PATHS.login ? loginData("t") : { list: friends },
    }));
    const store = createMemoryRenphoCredentialStore({ client: { ...TEST_CLIENT, readAccount } });
    const info = await connectAndKeep({ store, http, now });
    return { calls, info, session: await store.loadSession() };
  };

  it("finds the friend by e-mail or name, and sends the time zone that call needs", async () => {
    const byEmail = await connect(" MAIN@example.com ");
    expect(byEmail.session).toMatchObject({ userId: OWN_ID, friendId: friends[0].userId });
    expect(byEmail.info.accountLabel).not.toContain("main@example.com");
    expect(byEmail.calls[1].path).toBe(RENPHO_PATHS.friends);
    expect(byEmail.calls[1].headers).toMatchObject({ token: "t", userId: OWN_ID, timeZone: "-5" });
    expect((await connect("alex")).session).toMatchObject({ friendId: friends[0].userId });
  });

  it("never guesses between friends", async () => {
    await expect(connect("sam")).rejects.toMatchObject({ code: "friend_ambiguous" });
    await expect(connect("someone@example.com")).rejects.toMatchObject({
      code: "friend_not_found",
    });
  });
});

describe("fetchRenphoDailyRecords", () => {
  it("reads every page of the user's table and never logs in", async () => {
    const rows = Array.from({ length: 120 }, (_, index) =>
      scaleRow(addDays("2026-12-30", -index), 80 + index / 100),
    );
    const { result, calls } = await fetchWith(serveRows(rows));
    expect(result.records).toHaveLength(120);
    expect(result.records[0].date).toBe(addDays("2026-12-30", -119));
    expect(result.needsReconnect).toBeUndefined();
    expect(calls.map(({ path, payload }) => [path, payload.pageNum])).toEqual([
      [RENPHO_PATHS.tables, undefined],
      [RENPHO_PATHS.compositionRows, 1],
      [RENPHO_PATHS.compositionRows, 2],
      [RENPHO_PATHS.compositionRows, 3],
    ]);
    expect(calls[1].payload).toMatchObject({ userIds: [OWN_ID], tableName: TABLE });
    expect(calls[1].headers).toMatchObject({ token: "fake-token", userId: OWN_ID });
  });

  it("returns nobody else's weight, even when the server mixes them in", async () => {
    const { weights, result } = await fetchWith(
      serveRows([
        scaleRow("2026-12-30", 55.55, { bUserId: OTHER_ID }),
        scaleRow("2026-12-30", 80),
        scaleRow("2026-12-29", 54.44, { bUserId: OTHER_ID }),
      ]),
    );
    expect(weights).toEqual([["2026-12-30", 80]]);
    expect(JSON.stringify(result)).not.toMatch(/55\.55|54\.44/);
  });

  it("reads past a page in order that is older than the first wanted day", async () => {
    // Order holds inside the first page only: the newest weigh-in comes after it.
    const rows = Array.from({ length: RENPHO_PAGE_SIZE }, (_, index) =>
      scaleRow(addDays("2026-11-30", -index), 80),
    );
    rows.push(scaleRow("2026-12-30", 79));
    const { weights, calls } = await fetchWith(serveRows(rows), { from: "2026-12-25" });
    expect(weights).toEqual([["2026-12-30", 79]]);
    expect(calls.map(({ payload }) => payload.pageNum)).toEqual([undefined, 1, 2]);
  });

  it("reads an oldest-first table to its end, so the newest weigh-ins are not missed", async () => {
    const rows = Array.from({ length: 120 }, (_, index) =>
      scaleRow(addDays("2026-12-30", -index), 80),
    ).reverse();
    const { weights, calls } = await fetchWith(serveRows(rows), { from: "2026-12-25" });
    expect(weights).toHaveLength(6);
    expect(calls).toHaveLength(4);
  });

  it("ends when the server repeats a page instead of sending an empty one", async () => {
    const rows = Array.from({ length: RENPHO_PAGE_SIZE }, (_, index) =>
      scaleRow(addDays("2026-12-30", -index), 80),
    );
    const { weights, calls } = await fetchWith(({ path }) =>
      path === RENPHO_PATHS.tables ? ownTables : { data: rows },
    );
    expect(weights).toHaveLength(RENPHO_PAGE_SIZE);
    expect(calls).toHaveLength(3);
  });

  it("tries both stores of the id's table when the list names none", async () => {
    const { calls } = await fetchWith(({ path }) => ({
      data: path === RENPHO_PATHS.tables ? { scale: [], compositionScale: [] } : [],
    }));
    const table = `measurements_info_${BigInt(OWN_ID) % 24n}`;
    expect(calls.slice(1).map(({ path, payload }) => [path, payload.tableName])).toEqual([
      [RENPHO_PATHS.compositionRows, table],
      [RENPHO_PATHS.scaleRows, table],
    ]);
  });

  it.each([
    ["composition", 1, 0],
    ["scale", 0, 1],
  ])("reads both listed stores when only %s counts its rows", async (_, composition, scale) => {
    const listed = (count: number) => [{ userIds: [OWN_ID], tableName: TABLE, count }];
    const { weights } = await fetchWith(({ path }) => {
      if (path === RENPHO_PATHS.tables) {
        return { data: { compositionScale: listed(composition), scale: listed(scale) } };
      }
      return {
        data: [
          path === RENPHO_PATHS.compositionRows
            ? scaleRow("2026-12-29", 81)
            : scaleRow("2026-12-30", 80),
        ],
      };
    });
    expect(weights).toEqual([
      ["2026-12-29", 81],
      ["2026-12-30", 80],
    ]);
  });

  it("leaves out a store that does not list a table another one counts rows in", async () => {
    const { calls } = await fetchWith(serveRows([scaleRow("2026-12-30", 80)]));
    expect(calls.map(({ path }) => path)).toEqual([
      RENPHO_PATHS.tables,
      RENPHO_PATHS.compositionRows,
    ]);
  });

  it("ignores a table listed for someone else", async () => {
    const { calls } = await fetchWith(({ path }) => ({
      data:
        path === RENPHO_PATHS.tables
          ? { scale: [{ userIds: [OTHER_ID], tableName: "measurements_info_3", count: 9 }] }
          : [],
    }));
    expect(calls.some(({ payload }) => payload.tableName === "measurements_info_3")).toBe(false);
  });

  it.each([401, 403])("asks to reconnect when the session was replaced (%i)", async (code) => {
    const { result, calls } = await fetchWith(() => ({ envelope: { code, msg: "no" } }));
    expect(result).toEqual({ records: [], needsReconnect: true });
    // No login behind the user's back: that would sign their phone out.
    expect(calls.map(({ path }) => path)).toEqual([RENPHO_PATHS.tables]);
  });

  it("keeps nothing of a fetch whose session ends between two pages", async () => {
    const rows = Array.from({ length: 80 }, (_, index) =>
      scaleRow(addDays("2026-12-30", -index), 80),
    );
    const { result } = await fetchWith((call, index) =>
      index === 2 ? { envelope: { code: 401 }, status: 401 } : serveRows(rows)(call),
    );
    expect(result).toEqual({ records: [], needsReconnect: true });
  });

  it("does not call RENPHO with an expired or missing session", async () => {
    const { result, calls } = await fetchWith(() => ({ data: null }), {
      session: { expiresAt: "2026-12-30T00:00:00.000Z" },
    });
    expect(result.needsReconnect).toBe(true);
    expect(calls).toHaveLength(0);
    const { http } = makeRenphoServer(() => ({ data: null }));
    expect(
      await fetchRenphoDailyRecords({ ...RANGE, store: createMemoryRenphoCredentialStore(), http }),
    ).toEqual({ records: [], needsReconnect: true });
  });

  it.each([
    [{ envelope: { code: -114, msg: "version" } }, "protocol_changed"],
    [{ envelope: { code: 429 } }, "rate_limited"],
    [{ envelope: { code: 429 }, status: 429 }, "rate_limited"],
    [{ envelope: {}, status: 500 }, "api_error"],
    [{ envelope: { code: 500, msg: "secret detail" } }, "api_error"],
    [{ envelope: { code: 101, data: { plain: true } } }, "invalid_response"],
    [{ envelope: { code: 101, data: "AAAA" } }, "invalid_response"],
    [{ envelope: null }, "invalid_response"],
  ] as [RenphoReply, string][])("reports %j as %s", async (reply, code) => {
    await expect(fetchWith(() => reply)).rejects.toMatchObject({ code, message: code });
  });

  it("tells a timeout from an unreachable server, and repeats neither's text", async () => {
    const store = createMemoryRenphoCredentialStore({ session: SESSION });
    const failing = (message: string) =>
      fetchRenphoDailyRecords({
        ...RANGE,
        store,
        now,
        http: { request: () => Promise.reject(new Error(message)) },
      }).catch((error: unknown) => error);
    expect(await failing("dns failure for host")).toMatchObject({
      code: "network",
      message: "network",
    });
    const timeout = new DOMException("The operation timed out.", "TimeoutError");
    await expect(
      fetchRenphoDailyRecords({
        ...RANGE,
        store,
        now,
        http: { request: () => Promise.reject(timeout) },
      }),
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("discards a fetch whose connection was removed meanwhile", async () => {
    const store = createMemoryRenphoCredentialStore({ session: SESSION });
    const { http, calls } = makeRenphoServer(async (call) => {
      await disconnectRenpho({ store });
      return serveRows([scaleRow("2026-12-30", 80)])(call);
    });
    await expect(fetchRenphoDailyRecords({ ...RANGE, store, http, now })).rejects.toMatchObject({
      code: "connection_changed",
    });
    expect(calls).toHaveLength(1);
  });
});

describe("fetchRenphoDailyRecords through a secondary account", () => {
  const friendId = "2000000000000000001";
  /** A server that answers at most 28 points ending at `endTime`, as RENPHO does. */
  const serveTrend = (days: number) => {
    const points = Array.from({ length: days }, (_, index) => {
      const date = addDays("2026-12-30", -index);
      return {
        groupDay: date,
        timeStamp: new Date(`${date}T07:00:00`).getTime() / 1000,
        value: 80 + index / 100,
      };
    });
    return ({ payload }: RenphoCall): RenphoReply => {
      const end = (payload.endTime as number) || Number.POSITIVE_INFINITY;
      return {
        data: points
          .filter(({ timeStamp }) => timeStamp <= end)
          .slice(0, 28)
          .map((point) =>
            payload.param === "bmi" ? { ...point, value: point.value / 1.75 ** 2 } : point,
          ),
      };
    };
  };

  it("pages back through the friend's whole history", async () => {
    const { weights, calls } = await fetchWith(serveTrend(70), { session: { friendId } });
    expect(weights).toHaveLength(70);
    expect(weights[69]).toEqual(["2026-12-30", 80]);
    expect(calls.every(({ path }) => path === RENPHO_PATHS.friendTrend)).toBe(true);
    expect(calls.every(({ payload }) => payload.rhFriendId === friendId)).toBe(true);
    expect(calls[0].headers).toMatchObject({ timeZone: "-5" });
  });

  it("asks only for the recent points afterwards", async () => {
    const { weights, calls } = await fetchWith(serveTrend(70), {
      session: { friendId },
      from: "2026-12-25",
    });
    expect(weights).toHaveLength(6);
    expect(calls).toHaveLength(2);
  });

  /** As `serveTrend`, but always the newest page, whatever end date is asked. */
  const ignoringEndDate = (days: number) => {
    const serve = serveTrend(days);
    return (call: RenphoCall) => serve({ ...call, payload: { ...call.payload, endTime: 0 } });
  };

  it("fails when a repeated page leaves older days unread", async () => {
    await expect(fetchWith(ignoringEndDate(70), { session: { friendId } })).rejects.toMatchObject({
      code: "history_stalled",
    });
  });

  it("needs no older page when the first one reaches past the wanted days", async () => {
    const { weights, calls } = await fetchWith(ignoringEndDate(70), {
      session: { friendId },
      from: "2026-12-25",
    });
    expect(weights).toHaveLength(6);
    expect(calls).toHaveLength(2);
  });

  it("does not take a page without a readable weight for an empty history", async () => {
    await expect(
      fetchWith(() => ({ data: [{ groupDay: "2026-12-30", value: 80 }] }), {
        session: { friendId },
      }),
    ).rejects.toMatchObject({ code: "history_stalled" });
  });

  it("returns nothing for a friend without weigh-ins", async () => {
    const { result } = await fetchWith(() => ({ data: [] }), { session: { friendId } });
    expect(result).toEqual({ records: [] });
  });
});

describe("disconnectRenpho", () => {
  it("forgets the session, and the account only when asked", async () => {
    const store = createMemoryRenphoCredentialStore({ client: TEST_CLIENT, session: SESSION });
    await disconnectRenpho({ store });
    expect(await store.loadSession()).toBeNull();
    expect(await store.loadClient()).toEqual(TEST_CLIENT);
    await disconnectRenpho({ store, forgetClient: true });
    expect(await store.loadClient()).toBeNull();
  });
});

describe("RENPHO and the native transport", () => {
  it("is in the allowlist of provider_http.rs, which the fake server bypasses", () => {
    const rust = readFileSync(resolve(process.cwd(), "src-tauri/src/provider_http.rs"), "utf8");
    const host = new URL(RENPHO_API_BASE).hostname;
    expect(RENPHO_API_BASE.startsWith("https://")).toBe(true);
    expect(rust).toContain(`RENPHO_HOST: &str = "${host}"`);
    expect(/const ALLOWED_HOSTS: &\[&str\] = &\[([\s\S]*?)\];/.exec(rust)?.[1]).toContain(
      "RENPHO_HOST",
    );
  });
});

describe("describeRenphoError", () => {
  it("has a French message for known errors and hides unknown ones", () => {
    expect(describeRenphoError(new RenphoError("session_ended"))).toMatch(/Reconnecte/);
    expect(describeRenphoError(new Error("raw detail"))).not.toContain("raw detail");
  });
});
