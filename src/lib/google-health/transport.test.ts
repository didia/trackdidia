import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderHttpRequest, ProviderHttpResponse } from "../provider-http";
import { GoogleHealthError } from "./errors";
import { sendWithRetry } from "./transport";

const REQUEST: ProviderHttpRequest = {
  method: "GET",
  url: "https://health.googleapis.com/v4/x",
  headers: {},
};

const scripted = (responses: ProviderHttpResponse[]) => {
  const times: number[] = [];
  const queue = [...responses];
  const http = {
    request: async (): Promise<ProviderHttpResponse> => {
      times.push(Date.now());
      return queue.shift() ?? { status: 200, body: "{}" };
    },
  };
  return { http, times };
};

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

afterEach(() => vi.useRealTimers());

describe("sendWithRetry retry deadlines", () => {
  it("waits for the server's Retry-After before retrying (fake timers)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { http, times } = scripted([
      { status: 429, body: "", retryAfterSeconds: 10 },
      { status: 200, body: "{}" },
    ]);
    const pending = sendWithRetry({ http, requestTimeoutMs: 60_000, sleep: realSleep }, REQUEST);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(times).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).status).toBe(200);
    expect(times).toEqual([0, 10_000]);
  });

  it("falls back to exponential backoff without a hint", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { http, times } = scripted([
      { status: 503, body: "" },
      { status: 429, body: "", retryAfterSeconds: null },
      { status: 200, body: "{}" },
    ]);
    const pending = sendWithRetry({ http, requestTimeoutMs: 60_000, sleep: realSleep }, REQUEST);
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await pending).status).toBe(200);
    expect(times).toEqual([0, 1_000, 3_000]);
  });

  it("surfaces rate_limited at once when the requested delay exceeds the single-wait cap", async () => {
    const sleeps: number[] = [];
    const { http } = scripted([{ status: 429, body: "", retryAfterSeconds: 31 }]);
    const error = await sendWithRetry(
      { http, requestTimeoutMs: 1_000, sleep: async (ms) => void sleeps.push(ms) },
      REQUEST,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GoogleHealthError);
    expect(error).toMatchObject({ code: "rate_limited", status: 429, retryAfterSeconds: 31 });
    expect(sleeps).toEqual([]);
  });

  it("honors a hint at the cap, but stops when the total wait budget would be exceeded", async () => {
    const sleeps: number[] = [];
    const { http } = scripted([
      { status: 429, body: "", retryAfterSeconds: 30 },
      { status: 429, body: "", retryAfterSeconds: 30 },
    ]);
    // 30 s + 30 s exactly fills the budget; the third attempt (default 200) succeeds.
    await expect(
      sendWithRetry(
        { http, requestTimeoutMs: 1_000, sleep: async (ms) => void sleeps.push(ms) },
        REQUEST,
      ),
    ).resolves.toMatchObject({ status: 200 });
    expect(sleeps).toEqual([30_000, 30_000]);

    const over: number[] = [];
    const next = scripted([
      { status: 503, body: "", retryAfterSeconds: 30 },
      { status: 503, body: "", retryAfterSeconds: 30 },
      { status: 503, body: "", retryAfterSeconds: 5 },
    ]);
    await expect(
      sendWithRetry(
        { http: next.http, requestTimeoutMs: 1_000, sleep: async (ms) => void over.push(ms) },
        REQUEST,
      ),
    ).rejects.toMatchObject({ code: "server_error", status: 503, retryAfterSeconds: 5 });
    expect(over).toEqual([30_000, 30_000]);
  });

  it("keeps retries bounded even when every response carries a small hint", async () => {
    const sleeps: number[] = [];
    const always = {
      request: async (): Promise<ProviderHttpResponse> => ({
        status: 429,
        body: "",
        retryAfterSeconds: 1,
      }),
    };
    await expect(
      sendWithRetry(
        { http: always, requestTimeoutMs: 1_000, sleep: async (ms) => void sleeps.push(ms) },
        REQUEST,
      ),
    ).rejects.toMatchObject({ code: "rate_limited" });
    expect(sleeps).toEqual([1_000, 1_000, 1_000]);
  });
});
