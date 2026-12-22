import { describe, expect, it } from "vitest";
import { MemoryRepository } from "../storage/memory-repository";
import { mayStartRun } from "./handler";

const setup = async (scopes: ("tasks" | "capture")[]) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.saveAssistantClient({
    id: "assistant-client:a",
    name: "Client",
    preset: "loop",
    tokenHash: "hash",
    scopes,
    readSections: [],
    createdAt: "2026-03-01T00:00:00.000Z",
    lastUsedAt: null,
    revokedAt: null,
  });
  return repository;
};

describe("mayStartRun", () => {
  it("is true only for a known client that may open a run", async () => {
    expect(await mayStartRun(await setup(["tasks"]), "assistant-client:a")).toBe(true);
    expect(await mayStartRun(await setup(["capture"]), "assistant-client:a")).toBe(false);
    expect(await mayStartRun(await setup(["tasks"]), "assistant-client:other")).toBe(false);
  });
});
