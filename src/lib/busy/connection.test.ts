import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "../storage/memory-repository";
import { clearCachedAccessToken } from "../token-cache";
import {
  type BusyTimesDeps,
  connectBusyTimes,
  disconnectBusyTimes,
  ensureFreshBusyTimes,
} from "./connection";

const busy = { start: "2026-03-02T14:00:00.000Z", end: "2026-03-02T15:00:00.000Z" };

const setup = () => {
  let secret: string | null = null;
  const answer = { status: 200, body: "" };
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
    authorize: async () => ({ code: "code", redirectUri: "http://127.0.0.1", codeVerifier: "v" }),
    now: () => new Date(now),
  };
  return {
    deps,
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

    expect(await connectBusyTimes(repository, "client", deps)).toEqual({ ok: true });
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

  it("keeps the last ranges when a read fails and asks to reconnect when refused", async () => {
    const { deps, answer, later } = setup();
    await connectBusyTimes(repository, "client", deps);

    answer.status = 500;
    later(60);
    await ensureFreshBusyTimes(repository, deps);
    expect((await repository.getSettings()).busyTimes).toMatchObject({
      state: "connected",
      ranges: [busy],
      error: "request_failed",
    });

    answer.status = 403;
    await ensureFreshBusyTimes(repository, deps);
    expect((await repository.getSettings()).busyTimes.state).toBe("reconnect_required");
  });

  it("does not take an answer it could not read for free time", async () => {
    const { deps, answer } = setup();
    answer.body = JSON.stringify({ calendars: { primary: { errors: [{ reason: "notFound" }] } } });

    await connectBusyTimes(repository, "client", deps);

    expect((await repository.getSettings()).busyTimes).toMatchObject({
      fetchedAt: "",
      error: "request_failed",
    });
  });

  it("forgets everything on disconnect", async () => {
    const { deps, secret } = setup();
    await connectBusyTimes(repository, "client", deps);

    await disconnectBusyTimes(repository, deps);

    expect(secret()).toBeNull();
    expect((await repository.getSettings()).busyTimes).toMatchObject({ state: "off", ranges: [] });
  });
});
