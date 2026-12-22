import { describe, expect, it } from "vitest";
import { MemoryRepository } from "../storage/memory-repository";
import {
  adoptLegacyToken,
  createAssistantClient,
  hashAssistantToken,
  rotateAssistantToken,
} from "./clients";

const repositoryWith = async (llmBridgeToken = "") => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.updateSettings((current) => ({ ...current, llmBridgeToken }));
  return repository;
};

describe("assistant clients", () => {
  it("hashes like the listener", async () => {
    expect(await hashAssistantToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("returns a token once and stores only its hash", async () => {
    const repository = await repositoryWith();

    const { token } = await createAssistantClient(repository, {
      name: "  Mail  ",
      preset: "capture",
    });

    const [client] = await repository.listAssistantClients();
    expect(client).toMatchObject({ name: "Mail", preset: "capture", readSections: ["names"] });
    expect(client.tokenHash).toBe(await hashAssistantToken(token));
    expect(JSON.stringify(client)).not.toContain(token);

    const next = await rotateAssistantToken(repository, client.id);
    const [rotated] = await repository.listAssistantClients();
    expect(next).not.toBe(token);
    expect(rotated.tokenHash).toBe(await hashAssistantToken(next));
  });

  it("turns the token that existed before into a legacy client, once", async () => {
    const token = "f".repeat(64);
    const repository = await repositoryWith(token);

    expect(await adoptLegacyToken(repository)).toBe(true);
    expect(await adoptLegacyToken(repository)).toBe(false);

    expect((await repository.getSettings()).llmBridgeToken).toBe("");
    expect(await repository.listAssistantClients()).toMatchObject([
      {
        preset: "legacy",
        tokenHash: await hashAssistantToken(token),
        scopes: ["capture", "organize"],
        readSections: ["names", "tasks"],
      },
    ]);
  });

  it("only clears the setting when the client already exists", async () => {
    const token = "f".repeat(64);
    const repository = await repositoryWith(token);
    await adoptLegacyToken(repository);
    // As after a crash between the two writes.
    await repository.updateSettings((current) => ({ ...current, llmBridgeToken: token }));

    await adoptLegacyToken(repository);

    expect(await repository.listAssistantClients()).toHaveLength(1);
    expect((await repository.getSettings()).llmBridgeToken).toBe("");
  });

  it("never brings back a token that was renewed", async () => {
    const token = "f".repeat(64);
    const repository = await repositoryWith(token);
    await adoptLegacyToken(repository);
    await repository.updateSettings((current) => ({ ...current, llmBridgeToken: token }));
    const [client] = await repository.listAssistantClients();

    await rotateAssistantToken(repository, client.id);
    await adoptLegacyToken(repository);

    expect(await repository.listAssistantClients()).toHaveLength(1);
  });

  it("does nothing without a token", async () => {
    const repository = await repositoryWith();
    expect(await adoptLegacyToken(repository)).toBe(false);
    expect(await repository.listAssistantClients()).toEqual([]);
  });
});
