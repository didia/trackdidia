/**
 * RENPHO operations for the health sync orchestrator and Settings. Every dependency is injectable;
 * the defaults are the OS vault, the native HTTP command and the system clock.
 *
 * RENPHO allows ONE session per account: a login ends the phone app's, and a login on the phone ends
 * ours. So only `connectRenpho` (the user's click) ever logs in; a fetch reuses the stored session,
 * and when that has ended it asks the user to reconnect. Reading through a secondary account that is
 * a friend of the main one leaves the phone alone.
 */
import type { HealthDailyRecord } from "../../domain/health";
import { maskEmailAddress } from "../oauth/shared";
import type { ProviderHttpClient } from "../provider-http";
import { createRenphoHttpClient, requestRenpho } from "./api";
import {
  RENPHO_APP_VERSION,
  RENPHO_MAX_PAGES,
  RENPHO_PAGE_SIZE,
  RENPHO_PATHS,
  RENPHO_PLATFORM,
  RENPHO_TABLE_COUNT,
} from "./constants";
import {
  createVaultRenphoCredentialStore,
  type RenphoClientCredentials,
  type RenphoCredentialStore,
  type RenphoSession,
} from "./credential-store";
import { RenphoError, renphoErrorNeedsReconnect } from "./errors";
import {
  mapRenphoRows,
  mapRenphoToDailyRecords,
  mapRenphoTrendPoints,
  readRenphoList,
  type RenphoWeighIn,
} from "./mappers";

export interface RenphoDeps {
  store?: RenphoCredentialStore;
  http?: ProviderHttpClient;
  now?: () => Date;
}

const resolve = (deps: RenphoDeps) => ({
  store: deps.store ?? createVaultRenphoCredentialStore(),
  http: deps.http ?? createRenphoHttpClient(),
  now: deps.now ?? (() => new Date()),
});

/**
 * Bumped by each connect and disconnect: whatever started before (a slow login, a running fetch)
 * then belongs to another connection and is discarded.
 */
let connectionEpoch = 0;
const assertEpoch = (epoch: number): void => {
  if (epoch !== connectionEpoch) throw new RenphoError("connection_changed");
};

type Row = Record<string, unknown>;
const asRow = (value: unknown): Row =>
  typeof value === "object" && value !== null ? (value as Row) : {};

/** Expiry of the JWT session token, when it can be read. */
const tokenExpiry = (token: string): string | null => {
  try {
    const claims = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const seconds = (JSON.parse(atob(claims)) as { exp?: unknown }).exp;
    return typeof seconds === "number" ? new Date(seconds * 1000).toISOString() : null;
  } catch {
    return null;
  }
};

/** Signed whole-hour UTC offset, as the friend endpoints want it. */
const utcOffsetHours = (now: Date): number => Math.floor(-now.getTimezoneOffset() / 60);
const friendHeaders = (now: Date): Record<string, string> => {
  const offset = utcOffsetHours(now);
  return { timeZone: offset < 0 ? String(offset) : `+${offset}` };
};

const normalizeName = (value: unknown): string =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

/** The one friend whose e-mail or name was typed in Settings. Never a guess. */
const findFriend = async (
  http: ProviderHttpClient,
  session: Pick<RenphoSession, "token" | "userId">,
  wanted: string,
  now: Date,
): Promise<string> => {
  const friends = readRenphoList(
    await requestRenpho(http, {
      path: RENPHO_PATHS.friends,
      payload: { userId: session.userId, pageNum: 1, pageSize: RENPHO_PAGE_SIZE },
      session,
      headers: friendHeaders(now),
    }),
  );
  const name = normalizeName(wanted);
  const byEmail = friends.filter((friend) => normalizeName(friend.email) === name);
  const matches =
    byEmail.length > 0
      ? byEmail
      : friends.filter((friend) => normalizeName(friend.accountName) === name);
  const ids = new Set(matches.map((friend) => String(friend.userId ?? "")).filter(Boolean));
  if (ids.size === 0) throw new RenphoError("friend_not_found");
  if (ids.size > 1) throw new RenphoError("friend_ambiguous");
  return [...ids][0];
};

const logIn = async (
  http: ProviderHttpClient,
  client: RenphoClientCredentials,
): Promise<Pick<RenphoSession, "token" | "userId">> => {
  const data = asRow(
    await requestRenpho(http, {
      path: RENPHO_PATHS.login,
      payload: {
        questionnaire: {},
        login: {
          email: client.email,
          password: client.password,
          areaCode: "US",
          appRevision: RENPHO_APP_VERSION,
          cellphoneType: "TrackDidia",
          systemType: "11",
          platform: RENPHO_PLATFORM,
        },
        // Required by the server; the devices it would list are not used.
        bindingList: { deviceTypes: ["00001"] },
      },
    }),
  );
  const { token, id } = asRow(data.login);
  if (typeof token !== "string" || token === "" || id === null || id === undefined) {
    throw new RenphoError("invalid_response");
  }
  return { token, userId: String(id) };
};

export interface RenphoConnectionInfo {
  accountLabel: string;
  connectedAt: string;
}

const maskAccount = (account: string): string =>
  account.includes("@") ? maskEmailAddress(account) : account;

/** Logs in with the saved account and keeps the session. Ends that account's other session. */
export const connectRenpho = async (deps: RenphoDeps = {}): Promise<RenphoConnectionInfo> => {
  const { store, http, now } = resolve(deps);
  const epoch = connectionEpoch;
  const client = await store.loadClient();
  if (!client) throw new RenphoError("not_configured");

  const login = await logIn(http, client);
  const friendId = client.readAccount
    ? await findFriend(http, login, client.readAccount, now())
    : null;
  assertEpoch(epoch);
  connectionEpoch += 1;
  await store.saveSession({ ...login, friendId, expiresAt: tokenExpiry(login.token) });
  return {
    accountLabel: client.readAccount
      ? `${maskAccount(client.readAccount)} (via ${maskEmailAddress(client.email)})`
      : maskEmailAddress(client.email),
    connectedAt: now().toISOString(),
  };
};

/**
 * Forgets the stored session. RENPHO documents no way to revoke it, so it lapses on its own (90 days)
 * or at the account's next login.
 */
export const disconnectRenpho = async (
  options: RenphoDeps & { forgetClient?: boolean } = {},
): Promise<void> => {
  const { store } = resolve(options);
  connectionEpoch += 1;
  await store.clearSession();
  if (options.forgetClient) await store.clearClient();
};

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

interface ReadContext {
  http: ProviderHttpClient;
  session: RenphoSession;
  /** First local day wanted; older pages are not requested. */
  from: string;
  /** Throws once the connection changed, so a stale fetch stops asking. */
  check: () => void;
}

interface StoreToRead {
  path: string;
  table: string;
}

/** Where the account's own rows are: each listed table that has rows, else the table of its id. */
const findStores = async ({ http, session }: ReadContext): Promise<StoreToRead[]> => {
  const data = asRow(
    await requestRenpho(http, {
      path: RENPHO_PATHS.tables,
      payload: { names: ["scale", "compositionScale"] },
      session,
    }),
  );
  const owned = (key: "scale" | "compositionScale", path: string) =>
    readRenphoList(data[key] ?? null).flatMap((entry) => {
      const ids = Array.isArray(entry.userIds) ? entry.userIds : [entry.userIds];
      return typeof entry.tableName === "string" && ids.some((id) => String(id) === session.userId)
        ? [{ path, table: entry.tableName, filled: Number(entry.count) > 0 }]
        : [];
    });
  const listed = [
    ...owned("compositionScale", RENPHO_PATHS.compositionRows),
    ...owned("scale", RENPHO_PATHS.scaleRows),
  ];
  const tables = new Set(listed.map(({ table }) => table));
  if (tables.size === 0) {
    tables.add(`measurements_info_${BigInt(session.userId) % BigInt(RENPHO_TABLE_COUNT)}`);
  }
  // Counts are known to read 0 for tables that do have rows: then both stores are tried.
  return [...tables].flatMap((table) => {
    const filled = listed.filter((entry) => entry.table === table && entry.filled);
    return filled.length > 0
      ? filled.map(({ path }) => ({ path, table }))
      : [RENPHO_PATHS.compositionRows, RENPHO_PATHS.scaleRows].map((path) => ({ path, table }));
  });
};

const rowKey = (row: Row): string => JSON.stringify(row.id ?? row);

const readStore = async (context: ReadContext, store: StoreToRead): Promise<RenphoWeighIn[]> => {
  const { http, session, from, check } = context;
  const weighIns: RenphoWeighIn[] = [];
  const seen = new Set<string>();
  for (let pageNum = 1; pageNum <= RENPHO_MAX_PAGES; pageNum += 1) {
    check();
    const rows = readRenphoList(
      await requestRenpho(http, {
        path: store.path,
        payload: {
          pageNum,
          pageSize: RENPHO_PAGE_SIZE,
          userIds: [session.userId],
          tableName: store.table,
        },
        session,
      }),
    );
    const fresh = rows.filter((row) => !seen.has(rowKey(row)));
    for (const row of fresh) seen.add(rowKey(row));
    const page = mapRenphoRows(fresh, session.userId);
    weighIns.push(...page);
    // A short page is the last one; past the end, the server may repeat a page instead.
    if (rows.length < RENPHO_PAGE_SIZE || fresh.length === 0) return weighIns;
    // The endpoint takes no dates. Newest first is not promised either, so stop early only when this
    // page shows that order and already goes past the first wanted day.
    const newestFirst = page.every((entry, index) => index === 0 || entry.at <= page[index - 1].at);
    if (newestFirst && page.length > 1 && page[page.length - 1].date < from) return weighIns;
  }
  throw new RenphoError("invalid_response");
};

const readOwnWeighIns = async (context: ReadContext): Promise<RenphoWeighIn[]> => {
  const weighIns: RenphoWeighIn[] = [];
  for (const store of await findStores(context))
    weighIns.push(...(await readStore(context, store)));
  return weighIns;
};

/** A call returns a limited number of daily points ending at `endTime`, so older ones are paged to. */
const readFriendWeighIns = async (
  { http, session, from, check }: ReadContext,
  friendId: string,
  now: Date,
): Promise<RenphoWeighIn[]> => {
  const readTrend = async (param: "weight" | "bmi", endTime: number) =>
    mapRenphoTrendPoints(
      readRenphoList(
        await requestRenpho(http, {
          path: RENPHO_PATHS.friendTrend,
          payload: {
            rhFriendId: friendId,
            timeZone: utcOffsetHours(now),
            param,
            sourceDataType: "",
            timeType: "MONTH",
            endTime,
          },
          session,
          headers: friendHeaders(now),
        }),
      ),
    );

  const points = await readTrend("weight", 0);
  if (points.length === 0) return [];
  check();
  // Only to check the unit: one call covers the same recent days.
  const bmiByDay = new Map((await readTrend("bmi", 0)).map(({ date, weight }) => [date, weight]));

  let oldest = Math.min(...points.map(({ at }) => at));
  let complete = false;
  for (let page = 2; page <= RENPHO_MAX_PAGES && !complete; page += 1) {
    if (points.some(({ date }) => date < from)) {
      complete = true;
      break;
    }
    check();
    const limit = oldest;
    const older = (await readTrend("weight", Math.floor(limit / 1000) - 1)).filter(
      ({ at }) => at < limit,
    );
    complete = older.length === 0;
    points.push(...older);
    oldest = Math.min(limit, ...older.map(({ at }) => at));
  }
  if (!complete) throw new RenphoError("invalid_response");
  return points.map((point) => ({ ...point, bmi: bmiByDay.get(point.date) ?? null }));
};

export interface FetchRenphoDailyRecordsInput extends RenphoDeps {
  /** First and last (inclusive) local days, `YYYY-MM-DD`. */
  from: string;
  to: string;
}

export interface FetchRenphoDailyRecordsResult {
  records: HealthDailyRecord[];
  /** The session has ended: only the user can start another one. */
  needsReconnect?: boolean;
}

/** Every weighed day of the range, or a typed error: a partly read range is never returned. */
export const fetchRenphoDailyRecords = async (
  input: FetchRenphoDailyRecordsInput,
): Promise<FetchRenphoDailyRecordsResult> => {
  const { store, http, now } = resolve(input);
  const epoch = connectionEpoch;
  const check = () => assertEpoch(epoch);
  try {
    const session = await store.loadSession();
    if (!session) throw new RenphoError("not_connected");
    if (session.expiresAt !== null && Date.parse(session.expiresAt) <= now().getTime()) {
      throw new RenphoError("session_ended");
    }
    const context: ReadContext = { http, session, from: input.from, check };
    const weighIns = session.friendId
      ? await readFriendWeighIns(context, session.friendId, now())
      : await readOwnWeighIns(context);
    check();
    return {
      records: mapRenphoToDailyRecords(weighIns, {
        from: input.from,
        to: input.to,
        fetchedAt: now().toISOString(),
      }),
    };
  } catch (error) {
    // The failure of a stale connection says nothing about the current one.
    check();
    if (renphoErrorNeedsReconnect(error)) return { records: [], needsReconnect: true };
    throw error;
  }
};
