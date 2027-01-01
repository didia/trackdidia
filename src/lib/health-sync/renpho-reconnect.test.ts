// @vitest-environment node
/** Connecting RENPHO again, end to end: real client and orchestrator, invented server and people. */
import { describe, expect, it } from "vitest";
import { createEmptyAnnualGoal } from "../../domain/annual-goals";
import { addDays } from "../date";
import { RENPHO_PATHS } from "../renpho/constants";
import { createMemoryRenphoCredentialStore } from "../renpho/credential-store";
import {
  makeRenphoServer,
  type RenphoCall,
  type RenphoReply,
  scaleRow,
} from "../renpho/renpho-test-helpers";
import { MemoryRepository } from "../storage/memory-repository";
import { createRenphoHealthProvider } from "./providers";
import { connectHealthSource, syncHealthSources } from "./service";
import { makeFakeProviders } from "./test-helpers";

const NOW = new Date(2026, 11, 31, 9);
const now = () => NOW;

// Both e-mails are masked alike, so a label cannot tell these two accounts apart.
const ANNA = { email: "anna@example.com", id: "1000000000000000001" };
const ALEX = { email: "alex@example.com", id: "1000000000000000002" };
const HELPER = { email: "helper@example.com", id: "1000000000000000009" };
const ACCOUNTS = [ANNA, ALEX, HELPER];

type Weights = [date: string, weight: number][] | "error";

const setup = async () => {
  const data = new Map<string, Weights>([
    [ANNA.id, [["2026-12-01", 81]]],
    [ALEX.id, []],
  ]);
  const gate: { held: Promise<void> | null } = { held: null };
  const trend = { ignoresEndDate: false };
  const reply = async ({ path, payload, headers }: RenphoCall): Promise<RenphoReply> => {
    if (path === RENPHO_PATHS.login) {
      const { email } = payload.login as { email: string };
      const account = ACCOUNTS.find((candidate) => candidate.email === email);
      return { data: { login: { id: account?.id, token: `token-${account?.id}` } } };
    }
    if (path === RENPHO_PATHS.friends) {
      return { data: { list: [{ userId: ANNA.id, email: ANNA.email }] } };
    }
    if (path === RENPHO_PATHS.friendTrend) {
      const weights = data.get(String(payload.rhFriendId)) as [string, number][];
      const end = (!trend.ignoresEndDate && Number(payload.endTime)) || Number.POSITIVE_INFINITY;
      return {
        data: weights
          .map(([date, value]) => ({
            groupDay: date,
            timeStamp: new Date(`${date}T07:00:00`).getTime() / 1000,
            value,
          }))
          .filter(({ timeStamp }) => timeStamp <= end)
          .sort((a, b) => b.timeStamp - a.timeStamp)
          .slice(0, 28),
      };
    }
    if (path === RENPHO_PATHS.tables) return { data: { scale: [], compositionScale: [] } };
    const id = headers.userId;
    // Held after the session was read, as a slow network would.
    await gate.held;
    const weights = data.get(id) ?? [];
    if (weights === "error") return { envelope: { code: 500 }, status: 500 };
    return {
      data:
        path === RENPHO_PATHS.compositionRows
          ? weights.map(([date, weight]) => scaleRow(date, weight, { bUserId: id }))
          : [],
    };
  };
  const server = makeRenphoServer(reply);
  const store = createMemoryRenphoCredentialStore();
  const providers = {
    ...makeFakeProviders().providers,
    renpho: createRenphoHealthProvider({ store, http: server.http, now }),
  };
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.saveAnnualGoal(
    createEmptyAnnualGoal({ id: "weight", title: "Poids", sourceId: "health_weight_trend" }),
  );

  const connect = (email: string, readAccount: string | null = null) =>
    connectHealthSource(
      "renpho",
      { clientId: email, clientSecret: "fake", readAccount },
      { repository, providers, now },
    );
  const sync = () =>
    syncHealthSources({ repository, providers, now, force: true, sources: ["renpho"] });
  const stored = async () =>
    (await repository.listHealthDailyRecords({ from: "2000-01-01", to: "2030-01-01" })).map(
      ({ date, weightKg }) => [date, weightKg],
    );
  const goalValue = async () =>
    (await repository.computeAnnualGoalSnapshots(2026, "2026-12-31"))[0].currentValue;
  return { repository, store, data, gate, trend, connect, sync, stored, goalValue };
};

describe("connecting RENPHO again", () => {
  it("shows nothing of the previous account when the new one has no weigh-in", async () => {
    const { connect, data, sync, stored, goalValue } = await setup();
    await connect(ANNA.email);
    expect(await goalValue()).toBe(81);

    const again = await connect(ALEX.email);
    expect(again).toMatchObject({ ok: true });
    expect(await stored()).toEqual([]);
    expect(await goalValue()).toBeNull();

    data.set(ALEX.id, [["2019-03-01", 90]]);
    const next = await sync();
    expect(next.results[0]).toMatchObject({ from: "2000-01-01" });
    expect(await stored()).toEqual([["2019-03-01", 90]]);
  });

  it("drops the previous account even when the new first import fails, then takes all", async () => {
    const { connect, data, sync, stored, goalValue } = await setup();
    await connect(ANNA.email);
    data.set(ALEX.id, "error");

    const again = await connect(ALEX.email);
    expect(again).toMatchObject({ ok: true, sync: { results: [{ status: "failed" }] } });
    expect(await stored()).toEqual([]);
    expect(await goalValue()).toBeNull();

    data.set(ALEX.id, [["2019-03-01", 90]]);
    expect((await sync()).results[0]).toMatchObject({ status: "synced", from: "2000-01-01" });
    expect(await stored()).toEqual([["2019-03-01", 90]]);
  });

  it("drops the days when the friend to read changes, not the login", async () => {
    const { connect, data, stored } = await setup();
    data.set(HELPER.id, []);
    await connect(HELPER.email, ANNA.email);
    expect(await stored()).toEqual([["2026-12-01", 81]]);

    await connect(HELPER.email);
    expect(await stored()).toEqual([]);
  });

  it("keeps the days of the same person, whichever account reads them", async () => {
    const { connect, data, stored } = await setup();
    await connect(ANNA.email);
    // Same account again, its import failing: what is stored stays.
    data.set(ANNA.id, "error");
    await connect(ANNA.email);
    expect(await stored()).toEqual([["2026-12-01", 81]]);

    // Through a secondary account that is their friend: still the same person.
    data.set(ANNA.id, []);
    await connect(HELPER.email, ANNA.email);
    expect(await stored()).toEqual([["2026-12-01", 81]]);
  });

  it("keeps a friend's older days when the history can no longer be paged", async () => {
    const { connect, data, trend, stored } = await setup();
    data.set(HELPER.id, []);
    data.set(
      ANNA.id,
      Array.from({ length: 70 }, (_, index) => [addDays("2026-12-30", -index), 80]),
    );
    await connect(HELPER.email, ANNA.email);
    const imported = await stored();
    expect(imported.filter(([, weight]) => weight !== null)).toHaveLength(70);

    trend.ignoresEndDate = true;
    expect(await connect(HELPER.email, ANNA.email)).toMatchObject({
      ok: true,
      sync: { results: [{ status: "failed", from: "2000-01-01" }] },
    });
    expect(await stored()).toEqual(imported);
  });

  it("does not let a sync in flight write the previous account back", async () => {
    const { connect, data, gate, sync, stored, store } = await setup();
    await connect(ANNA.email);
    data.set(ANNA.id, [["2026-12-02", 82]]);
    let release = () => {};
    gate.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = sync();
    const reconnecting = connect(ALEX.email);
    // The login is done, but the session is only replaced once the sync is over.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await store.loadSession())?.userId).toBe(ANNA.id);
    release();
    await running;
    expect(await reconnecting).toMatchObject({ ok: true });
    expect((await store.loadSession())?.userId).toBe(ALEX.id);
    expect(await stored()).toEqual([]);
  });

  it("keeps the previous session when its days cannot be deleted", async () => {
    const { repository, connect, stored, store } = await setup();
    await connect(ANNA.email);
    repository.deleteHealthDailyRecords = () => Promise.reject(new Error("disk"));
    expect(await connect(ALEX.email)).toMatchObject({ ok: false });
    expect((await store.loadSession())?.userId).toBe(ANNA.id);
    expect(await stored()).toEqual([["2026-12-01", 81]]);
  });

  it("leaves no days of the previous account when the new session cannot be stored", async () => {
    const { connect, data, sync, stored, store } = await setup();
    await connect(ANNA.email);
    const save = store.saveSession;
    store.saveSession = () => Promise.reject(new Error("vault"));
    expect(await connect(ALEX.email)).toMatchObject({ ok: false });
    expect(await stored()).toEqual([]);

    // The previous session is still the stored one: its whole history comes back.
    store.saveSession = save;
    data.set(ANNA.id, [["2019-03-01", 83]]);
    expect((await sync()).results[0]).toMatchObject({ from: "2000-01-01" });
    expect(await stored()).toEqual([["2019-03-01", 83]]);
  });
});
