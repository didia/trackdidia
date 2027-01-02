import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "../storage/memory-repository";
import { clearCachedAccessToken } from "../token-cache";
import {
  type BusyTimesDeps,
  connectBusyTimes,
  disconnectBusyTimes,
  ensureFreshBusyTimes,
  refreshBusyTimes,
} from "./connection";

const busy = { start: "2026-03-02T14:00:00.000Z", end: "2026-03-02T15:00:00.000Z" };

const client = { clientId: "client", clientSecret: "shh" };

const setup = () => {
  let secret: string | null = null;
  const answer = { status: 200, body: "" };
  const asked: { scope: string | null } = { scope: null };
  answer.body = JSON.stringify({ calendars: { primary: { busy: [busy] } } });
  const request = vi.fn(async ({ url }: { url: string }) =>
    url.includes("freeBusy")
      ? { ...answer }
      : {
          status: 200,
          body: JSON.stringify({
            access_token: "access",
            refresh_token: "refresh",
            expires_in: 3600,
            token_type: "Bearer",
            scope: "freebusy",
          }),
        },
  );
  let now = new Date("2026-03-02T12:00:00.000Z");
  const deps: BusyTimesDeps = {
    http: { request },
    loadSecret: async () => secret,
    storeSecret: async (value) => {
      secret = value;
    },
    deleteSecret: async () => {
      secret = null;
    },
    authorize: async ({ buildAuthorizeUrl }) => {
      const url = buildAuthorizeUrl({
        redirectUri: "http://127.0.0.1",
        state: "s",
        codeChallenge: "c",
      });
      asked.scope = new URL(url).searchParams.get("scope");
      return { code: "code", redirectUri: "http://127.0.0.1", codeVerifier: "v" };
    },
    now: () => new Date(now),
  };
  return {
    deps,
    asked,
    answer,
    request,
    later: (minutes: number) => {
      now = new Date(now.getTime() + minutes * 60_000);
    },
    secret: () => secret,
  };
};

const queries = (request: ReturnType<typeof setup>["request"]) =>
  request.mock.calls.filter(([input]) => input.url.includes("freeBusy")).length;

describe("busy times connection", () => {
  let repository: MemoryRepository;

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    clearCachedAccessToken("busy-times");
  });

  it("connects, reads the ranges, and reads again only once they are old", async () => {
    const { deps, request, later } = setup();

    expect(await connectBusyTimes(repository, client, deps)).toEqual({ ok: true });
    expect((await repository.getSettings()).busyTimes).toMatchObject({
      state: "connected",
      ranges: [busy],
      error: "",
    });

    later(10);
    await ensureFreshBusyTimes(repository, deps);
    expect(queries(request)).toBe(1);
    later(30);
    await ensureFreshBusyTimes(repository, deps);
    expect(queries(request)).toBe(2);
  });

  it("sends the client secret to sign in and to renew, and keeps it out of the settings", async () => {
    const { deps, request, secret } = setup();
    await connectBusyTimes(repository, client, deps);
    clearCachedAccessToken("busy-times");
    await refreshBusyTimes(repository, deps);

    const bodies = request.mock.calls
      .map(([input]) => input as { url: string; body?: string })
      .filter((input) => input.url.includes("/token"))
      .map((input) => new URLSearchParams(input.body));
    expect(bodies.map((body) => body.get("grant_type"))).toEqual([
      "authorization_code",
      "refresh_token",
    ]);
    expect(bodies.map((body) => body.get("client_secret"))).toEqual(["shh", "shh"]);
    expect(JSON.parse(secret() ?? "{}")).toMatchObject({ clientSecret: "shh" });
    expect(JSON.stringify(await repository.getSettings())).not.toContain("shh");

    // Reconnecting with the field left empty reuses the kept one; another client does not.
    expect(await connectBusyTimes(repository, { ...client, clientSecret: "" }, deps)).toEqual({
      ok: true,
    });
    expect(
      await connectBusyTimes(repository, { clientId: "other", clientSecret: "" }, deps),
    ).toEqual({ ok: false, error: "missing_client_secret" });
  });

  it("keeps the last ranges when a read fails and asks to reconnect when refused", async () => {
    const { deps, answer, later } = setup();
    await connectBusyTimes(repository, client, deps);

    answer.status = 500;
    later(60);
    await ensureFreshBusyTimes(repository, deps);
    expect((await repository.getSettings()).busyTimes).toMatchObject({
      state: "connected",
      ranges: [busy],
      error: "request_failed",
    });

    // A rate limit is not a lost permission.
    answer.status = 403;
    answer.body = JSON.stringify({ error: { errors: [{ reason: "rateLimitExceeded" }] } });
    await ensureFreshBusyTimes(repository, deps);
    expect((await repository.getSettings()).busyTimes.state).toBe("connected");

    answer.status = 401;
    await ensureFreshBusyTimes(repository, deps);
    expect((await repository.getSettings()).busyTimes.state).toBe("reconnect_required");
  });

  it("asks for the free/busy permission only, and never reads the sync's own calendar", async () => {
    const { deps, asked, request } = setup();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      calendarId: "own@example.com",
    });
    await repository.updateSettings((current) => ({
      ...current,
      busyTimes: {
        ...current.busyTimes,
        calendarIds: ["own@example.com", "team@example.com"],
      },
    }));

    await connectBusyTimes(repository, client, deps);

    expect(asked.scope).toBe("https://www.googleapis.com/auth/calendar.freebusy");
    const sent = request.mock.calls.find(([input]) => input.url.includes("freeBusy"))?.[0];
    expect(JSON.parse(String((sent as { body?: string }).body)).items).toEqual([
      { id: "primary" },
      { id: "team@example.com" },
    ]);
  });

  it("keeps the last ranges when your own calendar is missing from the answer", async () => {
    const { deps, answer, later } = setup();
    await connectBusyTimes(repository, client, deps);

    answer.body = JSON.stringify({ calendars: { "team@example.com": { busy: [] } } });
    later(60);
    await ensureFreshBusyTimes(repository, deps);

    expect((await repository.getSettings()).busyTimes).toMatchObject({
      ranges: [busy],
      error: "request_failed",
    });
  });

  it("reads nothing on a work profile", async () => {
    const { deps, request } = setup();
    await repository.updateSettings((current) => ({ ...current, syncProfile: "work" }));

    await connectBusyTimes(repository, client, deps);

    expect(queries(request)).toBe(0);
  });

  it("keeps a way to remove the token when the vault refuses", async () => {
    const { deps, secret } = setup();
    await connectBusyTimes(repository, client, deps);

    const result = await disconnectBusyTimes(repository, {
      ...deps,
      deleteSecret: async () => {
        throw new Error("locked");
      },
    });

    expect(result).toEqual({ ok: false, error: "disconnect_failed" });
    expect(secret()).not.toBeNull();
    expect((await repository.getSettings()).busyTimes.state).toBe("reconnect_required");
  });

  it("does not take an answer it could not read for free time", async () => {
    const { deps, answer } = setup();
    answer.body = JSON.stringify({ calendars: { primary: { errors: [{ reason: "notFound" }] } } });

    await connectBusyTimes(repository, client, deps);

    expect((await repository.getSettings()).busyTimes).toMatchObject({
      fetchedAt: "",
      error: "request_failed",
    });
  });

  it("forgets everything on disconnect", async () => {
    const { deps, secret } = setup();
    await connectBusyTimes(repository, client, deps);

    await disconnectBusyTimes(repository, deps);

    expect(secret()).toBeNull();
    expect((await repository.getSettings()).busyTimes).toMatchObject({ state: "off", ranges: [] });
  });
});
