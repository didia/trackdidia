import type { HealthDailyRecord, HealthSource } from "../../domain/health";
import { MemoryRepository } from "../storage/memory-repository";
import type {
  HealthProvider,
  HealthProviderConnectResult,
  HealthProviderFetchResult,
  HealthProviders,
} from "./providers";

export const makeRecord = (
  source: HealthSource,
  date: string,
  overrides: Partial<HealthDailyRecord> = {},
): HealthDailyRecord => ({
  source,
  date,
  sleepMinutes: 420,
  sleepStart: null,
  sleepEnd: null,
  sleepStages: null,
  sleepEfficiency: null,
  sleepScore: null,
  readinessScore: null,
  hrvMs: null,
  restingHeartRate: null,
  steps: 8000,
  activeCalories: null,
  totalCalories: null,
  weightKg: null,
  sourceUpdatedAt: null,
  fetchedAt: "2000-01-01T00:00:00.000Z",
  ...overrides,
});

export interface FakeProvider extends HealthProvider {
  fetches: Array<{ from: string; to: string; now: Date }>;
  saved: Array<{ clientId: string; clientSecret: string }>;
  disconnects: Array<{ forgetClient?: boolean } | undefined>;
  fetchImpl: (range: { from: string; to: string }, now: Date) => Promise<HealthProviderFetchResult>;
  connectImpl: () => Promise<HealthProviderConnectResult>;
  disconnectImpl: () => Promise<unknown>;
}

export const makeFakeProvider = (source: HealthSource): FakeProvider => {
  const provider: FakeProvider = {
    source,
    fetches: [],
    saved: [],
    disconnects: [],
    fetchImpl: async (range) => ({ records: [makeRecord(source, range.to)] }),
    connectImpl: async () => ({
      accountLabel: `${source} account`,
      connectedAt: "2026-12-09T10:00:00.000Z",
      warnings: [],
    }),
    disconnectImpl: async () => ({ revoked: true }),
    saveClientCredentials: async (client) => {
      provider.saved.push(client);
    },
    connect: () => provider.connectImpl(),
    disconnect: async (options) => {
      provider.disconnects.push(options);
      return provider.disconnectImpl();
    },
    fetchDailyRecords: async (range, now) => {
      provider.fetches.push({ ...range, now });
      return provider.fetchImpl(range, now);
    },
    describeError: (error) => `erreur ${source}: ${error instanceof Error ? error.message : "?"}`,
    errorCode: (error) => (error instanceof Error ? error.message : null),
  };
  return provider;
};

export const makeFakeProviders = () => {
  const oura = makeFakeProvider("oura");
  const google = makeFakeProvider("google_health");
  const renpho = makeFakeProvider("renpho");
  const providers: HealthProviders = { oura, google_health: google, renpho };
  return { oura, google, renpho, providers };
};

/** A repository with Oura and Google Health enabled and connected. */
export const makeConnectedRepository = async (): Promise<MemoryRepository> => {
  const repository = new MemoryRepository();
  await repository.initialize();
  for (const source of ["oura", "google_health"] as const) {
    await repository.saveHealthConnection({
      ...(await repository.getHealthConnection(source)),
      enabled: true,
      connected: true,
      accountLabel: source,
      connectedAt: "2026-12-01T00:00:00.000Z",
    });
  }
  return repository;
};
