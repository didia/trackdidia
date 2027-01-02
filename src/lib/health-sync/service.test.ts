import { describe, expect, it } from "vitest";
import {
  HEALTH_NEEDS_RECONNECT_MESSAGE,
  HEALTH_STORAGE_ERROR_MESSAGE,
  connectHealthSource,
  disconnectHealthSource,
  setHealthSourceEnabled,
  syncHealthSources,
} from "./service";
import { emptyHealthDailyRecord } from "../../domain/health";
import { clearDebugLogs, getDebugEntries } from "../debug";
import { makeConnectedRepository, makeFakeProviders, makeRecord } from "./test-helpers";

const NOW = new Date(2026, 11, 9, 12, 0); // 2026-12-09 12:00 local
const STAMP = NOW.toISOString();
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

describe("syncHealthSources", () => {
  it("backfills 30 days on first sync, stamps one fetchedAt and updates the rows", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura, google } = makeFakeProviders();
    const summary = await syncHealthSources({ repository, providers, now: () => NOW });

    expect(oura.fetches[0]).toMatchObject({ from: "2026-11-10", to: "2026-12-09" });
    expect(google.fetches[0]).toMatchObject({ from: "2026-11-10", to: "2026-12-09" });
    expect(summary.results.map((r) => [r.source, r.status])).toEqual([
      ["oura", "synced"],
      ["google_health", "synced"],
      ["renpho", "skipped"],
    ]);
    expect(summary.changed).toBe(true);
    const stored = await repository.listHealthDailyRecords({
      from: "2026-11-10",
      to: "2026-12-09",
    });
    expect(stored.map((r) => r.fetchedAt)).toEqual([STAMP, STAMP]);
    for (const source of ["oura", "google_health"] as const) {
      expect(await repository.getHealthConnection(source)).toMatchObject({
        lastSyncStatus: "ok",
        lastSyncAt: STAMP,
        lastError: null,
        needsReconnect: false,
      });
    }
  });

  it("re-fetches only the last 7 days afterwards (forced, same day)", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    await syncHealthSources({ repository, providers, now: () => NOW });
    await syncHealthSources({ repository, providers, now: () => later(60), force: true });
    expect(oura.fetches[1]).toMatchObject({ from: "2026-12-03", to: "2026-12-09" });
  });

  it("isolates providers: one failing never blocks the other, error is mapped into the row", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura, google } = makeFakeProviders();
    oura.fetchImpl = async () => {
      throw new Error("rate_limited");
    };
    const summary = await syncHealthSources({ repository, providers, now: () => NOW });
    expect(summary.results[0]).toMatchObject({
      source: "oura",
      status: "failed",
      error: "erreur oura: rate_limited",
    });
    expect(summary.results[1]).toMatchObject({ source: "google_health", status: "synced" });
    expect(google.fetches).toHaveLength(1);
    expect(await repository.getHealthConnection("oura")).toMatchObject({
      lastSyncStatus: "error",
      lastError: "erreur oura: rate_limited",
      lastSyncAt: STAMP,
      needsReconnect: false,
    });
    expect(await repository.getHealthConnection("google_health")).toMatchObject({
      lastSyncStatus: "ok",
    });
    // A failed run is retried with the full backfill.
    oura.fetchImpl = async (range) => ({ records: [makeRecord("oura", range.to)] });
    await syncHealthSources({ repository, providers, now: () => later(31) });
    expect(oura.fetches[1].from).toBe("2026-11-10");
    expect((await repository.getHealthConnection("oura")).lastSyncStatus).toBe("ok");
  });

  it("flags needsReconnect from the provider, writes no partial record, then skips the source", async () => {
    const repository = await makeConnectedRepository();
    const { providers, google } = makeFakeProviders();
    google.fetchImpl = async (range) => ({
      records: [makeRecord("google_health", range.to)],
      needsReconnect: true,
      warnings: ["partiel"],
    });
    const first = await syncHealthSources({ repository, providers, now: () => NOW });
    expect(first.results[1]).toMatchObject({
      status: "needs_reconnect",
      recordCount: 0,
      changed: false,
      warnings: ["partiel"],
      error: HEALTH_NEEDS_RECONNECT_MESSAGE,
    });
    expect(await repository.getHealthConnection("google_health")).toMatchObject({
      needsReconnect: true,
      lastSyncStatus: "error",
      lastError: HEALTH_NEEDS_RECONNECT_MESSAGE,
    });
    expect(
      await repository.listHealthDailyRecords({
        from: "2026-12-09",
        to: "2026-12-09",
        source: "google_health",
      }),
    ).toHaveLength(0);

    const second = await syncHealthSources({
      repository,
      providers,
      now: () => later(120),
      force: true,
    });
    expect(second.results[1]).toMatchObject({ status: "skipped", skipReason: "needs_reconnect" });
    expect(google.fetches).toHaveLength(1);
  });

  it("never replaces a stored day with the partial result of a needsReconnect run", async () => {
    const repository = await makeConnectedRepository();
    const { providers, google } = makeFakeProviders();
    await syncHealthSources({ repository, providers, now: () => NOW });
    google.fetchImpl = async (range) => ({
      records: [makeRecord("google_health", range.to, { steps: null, sleepMinutes: 300 })],
      needsReconnect: true,
    });
    const summary = await syncHealthSources({
      repository,
      providers,
      now: () => later(60),
      force: true,
    });
    expect(summary.results[1]).toMatchObject({ status: "needs_reconnect", changed: false });
    const [stored] = await repository.listHealthDailyRecords({
      from: "2026-12-09",
      to: "2026-12-09",
      source: "google_health",
    });
    expect(stored).toMatchObject({ steps: 8000, sleepMinutes: 420, fetchedAt: STAMP });
  });

  it("keeps stored values of unfetched fields, and replaces the fetched ones", async () => {
    const repository = await makeConnectedRepository();
    const { providers, google } = makeFakeProviders();
    google.fetchImpl = async (range) => ({
      records: [
        makeRecord("google_health", range.to, {
          steps: 9000,
          restingHeartRate: 55,
          totalCalories: 2500,
        }),
      ],
    });
    await syncHealthSources({ repository, providers, now: () => NOW });
    google.fetchImpl = async (range) => ({
      records: [
        makeRecord("google_health", range.to, {
          steps: null,
          restingHeartRate: null,
          totalCalories: null,
          weightKg: null,
          sleepMinutes: 400,
        }),
      ],
      warnings: ["groupe refusé"],
      unfetchedFields: ["steps", "restingHeartRate"],
    });
    const summary = await syncHealthSources({
      repository,
      providers,
      now: () => later(60),
      force: true,
    });
    expect(summary.results[1]).toMatchObject({ status: "synced", changed: true });
    const [stored] = await repository.listHealthDailyRecords({
      from: "2026-12-09",
      to: "2026-12-09",
      source: "google_health",
    });
    // `totalCalories` was read and came back empty, so it is cleared.
    expect(stored).toMatchObject({
      steps: 9000,
      restingHeartRate: 55,
      totalCalories: null,
      weightKg: null,
      sleepMinutes: 400,
    });
  });

  it("skips disabled and disconnected sources without touching their rows", async () => {
    const repository = await makeConnectedRepository();
    await setHealthSourceEnabled("oura", false, { repository });
    await repository.saveHealthConnection({
      ...(await repository.getHealthConnection("google_health")),
      connected: false,
    });
    const { providers, oura, google } = makeFakeProviders();
    const summary = await syncHealthSources({ repository, providers, now: () => NOW, force: true });
    expect(summary.results.map((r) => r.skipReason)).toEqual([
      "disabled",
      "not_connected",
      "disabled",
    ]);
    expect(oura.fetches).toHaveLength(0);
    expect(google.fetches).toHaveLength(0);
    expect((await repository.getHealthConnection("oura")).lastSyncAt).toBeNull();
    expect(summary.changed).toBe(false);
  });

  it("throttles automatic runs per source by lastSyncAt; force bypasses", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura, google } = makeFakeProviders();
    await syncHealthSources({ repository, providers, now: () => NOW });

    const auto = await syncHealthSources({ repository, providers, now: () => later(10) });
    expect(auto.results.map((r) => r.skipReason)).toEqual(["throttled", "throttled", "disabled"]);
    expect(oura.fetches).toHaveLength(1);

    const forced = await syncHealthSources({
      repository,
      providers,
      now: () => later(10),
      force: true,
    });
    expect(forced.results.map((r) => r.status)).toEqual(["synced", "synced", "skipped"]);
    expect(oura.fetches).toHaveLength(2);

    // Per source: only the one whose stamp is old enough runs.
    await repository.saveHealthConnection({
      ...(await repository.getHealthConnection("oura")),
      lastSyncAt: new Date(later(10).getTime() - 31 * 60_000).toISOString(),
    });
    const mixed = await syncHealthSources({ repository, providers, now: () => later(10) });
    expect(mixed.results.map((r) => r.status)).toEqual(["synced", "skipped", "skipped"]);
    expect(google.fetches).toHaveLength(2);
  });

  it("restricts the run to the requested sources", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura, google } = makeFakeProviders();
    const summary = await syncHealthSources({
      repository,
      providers,
      now: () => NOW,
      sources: ["oura"],
    });
    expect(summary.results.map((r) => r.source)).toEqual(["oura"]);
    expect(oura.fetches).toHaveLength(1);
    expect(google.fetches).toHaveLength(0);
  });

  it("is single-flight: overlapping equivalent calls join one run", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    oura.fetchImpl = async (range) => {
      await gate;
      return { records: [makeRecord("oura", range.to)] };
    };
    const a = syncHealthSources({ repository, providers, now: () => NOW });
    const b = syncHealthSources({ repository, providers, now: () => NOW });
    const c = syncHealthSources({ repository, providers, now: () => NOW, sources: ["oura"] });
    expect(b).toBe(a);
    expect(c).toBe(a);
    release();
    await a;
    expect(oura.fetches).toHaveLength(1);
    // After it settles a new run is possible (and an automatic one is throttled, a forced one is not).
    const forced = await syncHealthSources({
      repository,
      providers,
      now: () => later(1),
      force: true,
    });
    expect(forced.results[0].status).toBe("synced");
  });

  it("never runs two syncs concurrently; a forced call behind an automatic run follows it", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    let active = 0;
    let maxActive = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    oura.fetchImpl = async (range) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (oura.fetches.length === 1) await gate;
      active -= 1;
      return { records: [makeRecord("oura", range.to)] };
    };
    const auto = syncHealthSources({ repository, providers, now: () => NOW });
    const forced = syncHealthSources({ repository, providers, now: () => NOW, force: true });
    expect(forced).not.toBe(auto);
    release();
    const [autoSummary, forcedSummary] = await Promise.all([auto, forced]);
    expect(maxActive).toBe(1);
    expect(autoSummary.forced).toBe(false);
    expect(forcedSummary.forced).toBe(true);
    expect(oura.fetches).toHaveLength(2);
  });

  it("only reports `changed` when stored values differ", async () => {
    const repository = await makeConnectedRepository();
    const { providers } = makeFakeProviders();
    const first = await syncHealthSources({ repository, providers, now: () => NOW });
    expect(first.changed).toBe(true);
    const same = await syncHealthSources({ repository, providers, now: () => later(60) });
    expect(same.changed).toBe(false);
  });

  it("maps a storage failure to a stored error without throwing", async () => {
    const repository = await makeConnectedRepository();
    const { providers } = makeFakeProviders();
    const original = repository.upsertHealthDailyRecords.bind(repository);
    repository.upsertHealthDailyRecords = async () => {
      throw new Error("disk full");
    };
    const summary = await syncHealthSources({
      repository,
      providers,
      now: () => NOW,
      sources: ["oura"],
    });
    expect(summary.results[0]).toMatchObject({
      status: "failed",
      error: HEALTH_STORAGE_ERROR_MESSAGE,
    });
    expect((await repository.getHealthConnection("oura")).lastError).toBe(
      HEALTH_STORAGE_ERROR_MESSAGE,
    );
    repository.upsertHealthDailyRecords = original;
  });

  it("forces the record source so a provider cannot write the other source's rows", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    oura.fetchImpl = async (range) => ({ records: [makeRecord("google_health", range.to)] });
    await syncHealthSources({ repository, providers, now: () => NOW, sources: ["oura"] });
    expect(
      await repository.listHealthDailyRecords({
        from: "2026-12-09",
        to: "2026-12-09",
        source: "google_health",
      }),
    ).toHaveLength(0);
    expect(
      await repository.listHealthDailyRecords({
        from: "2026-12-09",
        to: "2026-12-09",
        source: "oura",
      }),
    ).toHaveLength(1);
  });
});

describe("connectHealthSource", () => {
  it("saves credentials, connects, writes the row, then backfills", async () => {
    const repository = await makeConnectedRepository();
    await repository.saveHealthConnection({
      ...(await repository.getHealthConnection("oura")),
      connected: false,
      enabled: false,
      needsReconnect: true,
      lastSyncStatus: "error",
      lastError: "old",
    });
    const { providers, oura } = makeFakeProviders();
    const result = await connectHealthSource(
      "oura",
      { clientId: " id ", clientSecret: " secret " },
      { repository, providers, now: () => NOW },
    );
    expect(oura.saved).toEqual([{ clientId: "id", clientSecret: "secret" }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.connection).toMatchObject({
      enabled: true,
      connected: true,
      accountLabel: "oura account",
      connectedAt: "2026-12-09T10:00:00.000Z",
      needsReconnect: false,
      lastError: null,
      lastSyncStatus: "ok",
    });
    expect(result.sync?.results).toHaveLength(1);
    expect(oura.fetches[0]).toMatchObject({ from: "2026-11-10", to: "2026-12-09" });
    expect(
      await repository.listHealthDailyRecords({
        from: "2026-12-09",
        to: "2026-12-09",
        source: "oura",
      }),
    ).toHaveLength(1);
  });

  it("reuses stored credentials when none are given and surfaces provider warnings", async () => {
    const repository = await makeConnectedRepository();
    const { providers, google } = makeFakeProviders();
    google.connectImpl = async () => ({
      accountLabel: "Google Health (…1234)",
      connectedAt: "2026-12-09T10:00:00.000Z",
      warnings: [{ code: "partial_scopes", message: "incomplet", missingScopes: ["s"] }],
    });
    const result = await connectHealthSource(
      "google_health",
      {},
      {
        repository,
        providers,
        now: () => NOW,
        syncAfterConnect: false,
      },
    );
    expect(google.saved).toHaveLength(0);
    expect(result).toMatchObject({
      ok: true,
      sync: null,
      warnings: [{ code: "partial_scopes", message: "incomplet", missingScopes: ["s"] }],
    });
  });

  it("returns a typed failure and leaves the row untouched (account_not_linked)", async () => {
    const repository = await makeConnectedRepository();
    const before = await repository.getHealthConnection("google_health");
    const { providers, google } = makeFakeProviders();
    google.connectImpl = async () => {
      throw new Error("account_not_linked");
    };
    const result = await connectHealthSource(
      "google_health",
      {},
      { repository, providers, now: () => NOW },
    );
    expect(result).toEqual({
      ok: false,
      code: "account_not_linked",
      message: "erreur google_health: account_not_linked",
    });
    expect(await repository.getHealthConnection("google_health")).toEqual(before);
  });

  it("logs a failed connect with its source and code, without the credentials", async () => {
    const repository = await makeConnectedRepository();
    const { providers, renpho } = makeFakeProviders();
    renpho.connectImpl = async () => {
      throw new Error("not_configured");
    };
    clearDebugLogs();
    await connectHealthSource(
      "renpho",
      { clientId: "scale@example.com", clientSecret: "fake-password", readAccount: null },
      { repository, providers, now: () => NOW },
    );
    const entry = getDebugEntries().find(({ scope }) => scope === "health.connect");
    expect(entry).toMatchObject({ level: "error" });
    expect(entry?.details).toContain("not_configured");
    expect(JSON.stringify(getDebugEntries())).not.toMatch(/fake-password|scale@example/);
  });

  it("rejects half-filled credentials without calling the provider", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    const result = await connectHealthSource("oura", { clientId: "id" }, { repository, providers });
    expect(result).toMatchObject({ ok: false, code: "not_configured" });
    expect(oura.saved).toHaveLength(0);
  });

  it("revokes the fresh grant when the row cannot be written", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    repository.saveHealthConnection = async () => {
      throw new Error("disk full");
    };
    const result = await connectHealthSource("oura", {}, { repository, providers, now: () => NOW });
    expect(result.ok).toBe(false);
    expect(oura.disconnects).toHaveLength(1);
  });
});

describe("disconnectHealthSource", () => {
  it("disconnects the provider, deletes that source's records only and resets the row", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    await syncHealthSources({ repository, providers, now: () => NOW });
    const result = await disconnectHealthSource("oura", {
      repository,
      providers,
      now: () => NOW,
      forgetClient: true,
    });
    expect(result).toEqual({ ok: true });
    expect(oura.disconnects).toEqual([{ forgetClient: true }]);
    const range = { from: "2026-11-10", to: "2026-12-09" };
    expect(await repository.listHealthDailyRecords({ ...range, source: "oura" })).toHaveLength(0);
    expect(
      await repository.listHealthDailyRecords({ ...range, source: "google_health" }),
    ).toHaveLength(1);
    expect(await repository.getHealthConnection("oura")).toMatchObject({
      enabled: false,
      connected: false,
      accountLabel: "",
      lastSyncStatus: "never",
      lastSyncAt: null,
      needsReconnect: false,
    });
  });

  it("waits for a running sync so its upsert cannot resurrect records", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    oura.fetchImpl = async (range) => {
      await gate;
      return { records: [makeRecord("oura", range.to)] };
    };
    const sync = syncHealthSources({ repository, providers, now: () => NOW, sources: ["oura"] });
    const disconnect = disconnectHealthSource("oura", { repository, providers, now: () => NOW });
    release();
    await Promise.all([sync, disconnect]);
    expect(
      await repository.listHealthDailyRecords({
        from: "2026-11-10",
        to: "2026-12-09",
        source: "oura",
      }),
    ).toHaveLength(0);
    expect((await repository.getHealthConnection("oura")).connected).toBe(false);
  });

  it("keeps records and row when the provider cannot disconnect", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    await syncHealthSources({ repository, providers, now: () => NOW, sources: ["oura"] });
    oura.disconnectImpl = async () => {
      throw new Error("vault_unavailable");
    };
    const result = await disconnectHealthSource("oura", { repository, providers });
    expect(result).toEqual({ ok: false, message: "erreur oura: vault_unavailable" });
    expect(
      await repository.listHealthDailyRecords({
        from: "2026-11-10",
        to: "2026-12-09",
        source: "oura",
      }),
    ).toHaveLength(1);
    expect((await repository.getHealthConnection("oura")).connected).toBe(true);
  });
});

describe("setHealthSourceEnabled", () => {
  it("toggles only the enabled flag on the freshest row", async () => {
    const repository = await makeConnectedRepository();
    const saved = await setHealthSourceEnabled("oura", false, { repository, now: () => NOW });
    expect(saved).toMatchObject({
      enabled: false,
      connected: true,
      accountLabel: "oura",
      updatedAt: STAMP,
    });
    expect((await setHealthSourceEnabled("oura", true, { repository })).enabled).toBe(true);
  });
});

describe("connect and disconnect edge cases", () => {
  it("rejects an emptied client id and secret instead of reusing the saved pair", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    const result = await connectHealthSource(
      "oura",
      { clientId: "", clientSecret: "" },
      { repository, providers },
    );
    expect(result).toMatchObject({ ok: false, code: "not_configured" });
    expect(oura.saved).toEqual([]);
  });

  it("does not mark connected when a disconnect was requested while connect was pending", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura, google } = makeFakeProviders();
    let finishFetch!: () => void;
    const fetching = new Promise<void>((resolve) => {
      finishFetch = resolve;
    });
    // A running sync holds the queue, so the disconnect is only queued when connect returns.
    oura.fetchImpl = async () => {
      await fetching;
      return { records: [] };
    };
    const sync = syncHealthSources({ repository, providers, now: () => NOW, sources: ["oura"] });
    let consent!: () => void;
    google.connectImpl = () =>
      new Promise((resolve) => {
        consent = () => resolve({ accountLabel: "late", connectedAt: STAMP, warnings: [] });
      });
    const connect = connectHealthSource("google_health", {}, { repository, providers });
    const disconnect = disconnectHealthSource("google_health", { repository, providers });
    consent();
    finishFetch();

    await expect(disconnect).resolves.toEqual({ ok: true });
    await expect(connect).resolves.toMatchObject({ ok: false, code: "connection_changed" });
    await sync;
    expect(await repository.getHealthConnection("google_health")).toMatchObject({
      connected: false,
    });
  });
});

describe("a source that imports its whole history", () => {
  const weighed = (date: string, weightKg: number) => ({
    ...emptyHealthDailyRecord("renpho", date, STAMP),
    weightKg,
  });
  const setup = async () => {
    const repository = await makeConnectedRepository();
    const fakes = makeFakeProviders();
    Object.assign(fakes.renpho, { importsFullHistory: true });
    const connected = await connectHealthSource(
      "renpho",
      { clientId: " scale@example.com ", clientSecret: " pass ", readAccount: " main " },
      { repository, providers: fakes.providers, now: () => NOW, syncAfterConnect: false },
    );
    expect(connected.ok).toBe(true);
    const sync = (at: Date) =>
      syncHealthSources({
        repository,
        providers: fakes.providers,
        now: () => at,
        force: true,
        sources: ["renpho"],
      });
    const stored = async () =>
      (await repository.listHealthDailyRecords({ from: "2000-01-01", to: "2030-01-01" }))
        .filter(({ source }) => source === "renpho")
        .map(({ date, weightKg }) => [date, weightKg]);
    return { repository, ...fakes, sync, stored };
  };

  it("keeps the spaces of a password and passes on the account to read", async () => {
    const { renpho } = await setup();
    expect(renpho.saved).toEqual([
      { clientId: "scale@example.com", clientSecret: " pass ", readAccount: "main" },
    ]);
  });

  it("takes everything once, then only what is new", async () => {
    const { renpho, sync, stored } = await setup();
    renpho.fetchImpl = async () => ({
      records: [weighed("2019-05-01", 82), weighed("2026-12-08", 80)],
      complete: true,
    });
    await sync(NOW);
    expect(renpho.fetches[0]).toMatchObject({ from: "2000-01-01", to: "2026-12-09" });
    expect(await stored()).toEqual([
      ["2019-05-01", 82],
      ["2026-12-08", 80],
    ]);

    renpho.fetchImpl = async () => ({ records: [weighed("2026-12-08", 80)], complete: true });
    const again = await sync(later(60));
    expect(renpho.fetches[1]).toMatchObject({ from: "2026-12-02", to: "2026-12-09" });
    expect(again.changed).toBe(false);
  });

  it("starts from everything again when the first import failed", async () => {
    const { renpho, sync } = await setup();
    renpho.fetchImpl = async () => {
      throw new Error("network");
    };
    await sync(NOW);
    await sync(later(60));
    expect(renpho.fetches.map(({ from }) => from)).toEqual(["2000-01-01", "2000-01-01"]);
  });

  it("empties a day deleted at the source, but not when nothing came back at all", async () => {
    const { renpho, sync, stored } = await setup();
    renpho.fetchImpl = async () => ({
      records: [weighed("2026-12-07", 99), weighed("2026-12-08", 80)],
      complete: true,
    });
    await sync(NOW);
    renpho.fetchImpl = async () => ({ records: [], complete: true });
    await sync(later(60));
    expect(await stored()).toEqual([
      ["2026-12-07", 99],
      ["2026-12-08", 80],
    ]);
    renpho.fetchImpl = async () => ({ records: [weighed("2026-12-08", 80)], complete: true });
    expect((await sync(later(120))).changed).toBe(true);
    expect(await stored()).toEqual([
      ["2026-12-07", null],
      ["2026-12-08", 80],
    ]);
  });
});
