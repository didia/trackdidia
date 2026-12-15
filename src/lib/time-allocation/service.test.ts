import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAppSettings } from "../../domain/settings";
import { buildDayProposal } from "../../domain/time-allocation/engine";
import type { AppSettings } from "../../domain/types";
import { clearDebugLogs, getDebugEntries } from "../debug";
import { MemoryRepository } from "../storage/memory-repository";
import {
  confirmProposal,
  evaluateRecentDays,
  loadDay,
  MissingRescueTimeKeyError,
  periodDates,
  purgeExpiredEvidence,
} from "./service";

const API_KEY = "test-rescuetime-key-DO-NOT-LOG-42";
const DATE = "2026-11-10";
const NOW = () => new Date("2026-12-10T15:00:00.000Z");
const HEADERS = [
  "Date",
  "Time Spent (seconds)",
  "Number of People",
  "Activity",
  "Document",
  "Category",
  "Productivity",
];

const apiRow = (time: string, activity: string, document: string, seconds = 300) => [
  `${DATE}T${time}:00`,
  seconds,
  1,
  activity,
  document,
  "General Software Development",
  2,
];

const ROWS = [
  apiRow("09:00", "linear.app", "ATL-12 Sync engine"),
  apiRow("09:05", "linear.app", "ATL-12 Sync engine"),
  apiRow("09:10", "linear.app", "ATL-12 Sync engine"),
  apiRow("10:00", "docs.google.com", "Quarterly numbers"),
  apiRow("10:05", "docs.google.com", "Quarterly numbers", 250),
  apiRow("11:00", "Terminal", "zsh", 40),
];

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
  respond({ row_headers: HEADERS, rows: ROWS }),
);
const consoleSpies: ReturnType<typeof vi.spyOn>[] = [];

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  clearDebugLogs();
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    consoleSpies.push(vi.spyOn(console, method).mockImplementation(() => undefined));
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const spy of consoleSpies.splice(0)) spy.mockRestore();
});

const setup = async (overrides: Partial<AppSettings> = {}) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  const project = await repository.saveProject({
    id: "p-ic",
    title: "IC Coding",
    status: "active",
    statusChangedAt: "2026-11-01T00:00:00.000Z",
    notes: "",
    contextIds: [],
    source: "manual",
    sourceExternalId: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  });
  const settings = { ...defaultAppSettings(), rescuetimeApiKey: API_KEY, ...overrides };
  return { repository, project, settings };
};

const load = (repository: MemoryRepository, settings: AppSettings) =>
  loadDay(repository, settings, DATE, { now: NOW });

const everything = (...values: unknown[]) =>
  JSON.stringify([
    ...values,
    consoleSpies.map((spy) => spy.mock.calls.map((call) => call.map(String))),
    getDebugEntries(),
  ]);

describe("time allocation service", () => {
  it("fetches the documented interval query with the key in the header only", async () => {
    const { repository, settings } = await setup();
    await load(repository, settings);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://www.rescuetime.com/anapi/data?format=json&perspective=interval&resolution_time=minute&restrict_kind=document&restrict_begin=2026-11-10&restrict_end=2026-11-10",
    );
    expect(url).not.toContain(API_KEY);
    expect(init?.method ?? "GET").toBe("GET");
    expect(init?.headers).toEqual({ Authorization: `Bearer ${API_KEY}` });
  });

  it("converts wall time, reconciles totals and is idempotent", async () => {
    const { repository, project, settings } = await setup();
    await repository.saveTimeAllocationRule({
      field: "domain",
      pattern: "linear.app",
      action: "assign",
      projectId: project.id,
    });
    const first = buildDayProposal((await load(repository, settings)).input);
    const second = buildDayProposal((await load(repository, settings)).input);

    expect(second).toEqual(first);
    expect(first.blocks.map((block) => [block.startAt, block.endAt, block.projectId])).toEqual([
      ["2026-11-10T14:00:00.000Z", "2026-11-10T14:15:00.000Z", "p-ic"],
    ]);
    const { importedSeconds, ...buckets } = first.reconciliation;
    expect(importedSeconds).toBe(ROWS.reduce((sum, row) => sum + (row[1] as number), 0));
    expect(Object.values(buckets).reduce((sum, value) => sum + value, 0)).toBe(importedSeconds);
    expect(first.totals).toEqual([
      expect.objectContaining({ projectId: "p-ic", minutes: 15, trackedSeconds: 900 }),
    ]);
    // Nothing is stored until the user confirms.
    await expect(repository.listTimeEntries({ from: DATE, to: DATE })).resolves.toEqual([]);
  });

  it("applies a rule made from a correction when the same day is replayed", async () => {
    const { repository, project, settings } = await setup();
    const before = buildDayProposal((await load(repository, settings)).input);
    expect(before.blocks).toEqual([]);

    await repository.saveTimeAllocationRule({
      field: "domain",
      pattern: "docs.google.com",
      action: "assign",
      projectId: project.id,
    });
    const after = buildDayProposal((await load(repository, settings)).input);
    expect(after.blocks).toEqual([
      expect.objectContaining({ projectId: "p-ic", reason: "rule", minutes: 10 }),
    ]);
  });

  it("never touches confirmed entries when run again, and can be undone", async () => {
    const { repository, project, settings } = await setup();
    await repository.saveTimeAllocationRule({
      field: "domain",
      pattern: "linear.app",
      action: "assign",
      projectId: project.id,
    });
    const proposal = buildDayProposal((await load(repository, settings)).input);
    const saved = await confirmProposal(repository, settings, proposal, NOW());
    expect(saved).toHaveLength(1);

    const again = buildDayProposal((await load(repository, settings)).input);
    expect(again.blocks).toEqual([]);
    expect(again.reconciliation.confirmedSeconds).toBe(900);
    await expect(confirmProposal(repository, settings, proposal, NOW())).rejects.toThrow(
      "time_entry_overlap",
    );
    await expect(repository.listTimeEntries({ from: DATE, to: DATE })).resolves.toEqual(saved);

    await repository.deleteTimeEntryBatch(saved[0].batchId);
    expect(buildDayProposal((await load(repository, settings)).input)).toEqual(proposal);
  });

  it("keeps titles only within the retention period", async () => {
    const run = async (retention: number) => {
      const { repository, project, settings } = await setup({
        timeAllocationEvidenceRetentionDays: retention,
      });
      await repository.saveTimeAllocationRule({
        field: "domain",
        pattern: "linear.app",
        action: "assign",
        projectId: project.id,
      });
      const proposal = buildDayProposal((await load(repository, settings)).input);
      const [saved] = await confirmProposal(repository, settings, proposal, NOW());
      return { repository, settings, saved };
    };

    expect((await run(0)).saved.evidence).toBeNull();
    // 30 days before today (2026-12-10) the day is just inside the window.
    const kept = await run(30);
    expect(kept.saved.evidence?.titles).toEqual(["ATL-12 Sync engine"]);
    await purgeExpiredEvidence(
      kept.repository,
      kept.settings,
      new Date("2026-12-11T15:00:00.000Z"),
    );
    const [after] = await kept.repository.listTimeEntries({ from: DATE, to: DATE });
    expect(after.evidence).toBeNull();
    expect((await run(7)).saved.evidence).toBeNull();
  });

  it("asks for the key before doing anything", async () => {
    const { repository, settings } = await setup({ rescuetimeApiKey: "  " });
    await expect(load(repository, settings)).rejects.toBeInstanceOf(MissingRescueTimeKeyError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["an HTTP error echoing the key", () => respond(`bad key ${API_KEY} Secret title`, 401)],
    ["a server error", () => respond(`boom ${API_KEY}`, 500)],
    ["a 200 error body", () => respond({ error: "# key not found", messages: API_KEY })],
    ["unreadable JSON", () => new Response(`<html>${API_KEY}</html>`, { status: 200 })],
  ])("never leaks the key on %s", async (_label, response) => {
    fetchMock.mockImplementationOnce(async () => response());
    const { repository, settings } = await setup();
    const error = await load(repository, settings).catch((value: Error) => value);
    expect(error).toBeInstanceOf(Error);
    const dumped = everything(String(error), (error as Error).stack, (error as Error).message);
    expect(dumped).not.toContain(API_KEY);
    expect(dumped).not.toContain("Secret title");
  });

  it("never puts the key in logs, inputs, proposals or stored rows", async () => {
    const { repository, project, settings } = await setup();
    await repository.saveTimeAllocationRule({
      field: "domain",
      pattern: "linear.app",
      action: "assign",
      projectId: project.id,
    });
    const { input } = await loadDay(repository, settings, DATE, {
      now: NOW,
      listCommits: async () => {
        throw new Error("git is missing");
      },
    });
    const proposal = buildDayProposal(input);
    await confirmProposal(repository, settings, proposal, NOW());
    const stored = await repository.listTimeEntries({ from: DATE, to: DATE });
    const rules = await repository.listTimeAllocationRules();
    expect(everything(input, proposal, stored, rules)).not.toContain(API_KEY);
  });

  it("reports unreadable repositories without losing the day", async () => {
    const { repository, settings } = await setup({ timeAllocationGitRepos: ["/work/gone"] });
    const result = await loadDay(repository, settings, DATE, {
      now: NOW,
      listCommits: async () => ({ commits: [], failed: ["gone"] }),
    });
    expect(result.failedRepos).toEqual(["gone"]);
    expect(result.input.rows).toHaveLength(ROWS.length);
  });

  it("evaluates the engine on confirmed days", async () => {
    const { repository, project, settings } = await setup();
    await repository.saveTimeAllocationRule({
      field: "domain",
      pattern: "linear.app",
      action: "assign",
      projectId: project.id,
    });
    await expect(evaluateRecentDays(repository, settings, { now: NOW })).resolves.toMatchObject({
      days: [],
      agreement: null,
    });

    const proposal = buildDayProposal((await load(repository, settings)).input);
    await confirmProposal(repository, settings, proposal, NOW());
    await expect(evaluateRecentDays(repository, settings, { now: NOW })).resolves.toEqual({
      days: [{ date: DATE, agreeingSlots: 3, totalSlots: 3 }],
      failedDates: [],
      agreement: 1,
    });
  });

  it("lists the days of a period and caps it", () => {
    expect(periodDates("2026-11-30", "2026-12-02")).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
    expect(periodDates("2026-12-02", "2026-12-01")).toEqual([]);
    expect(periodDates("2026-01-01", "2026-12-31")).toHaveLength(31);
  });
});
