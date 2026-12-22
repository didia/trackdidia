/** Creating, rotating and revoking the clients of the local bridge. Tokens are never stored. */
import { defaultScopes, defaultSections } from "../../domain/assistant/rights";
import type { AssistantClient, AssistantPreset } from "../../domain/assistant/types";
import { createEntityId, nowIso } from "../gtd/shared";
import { generateLlmBridgeToken } from "../llm-bridge/connection";
import type { AppRepository } from "../storage/repository";

export const MAX_CLIENT_NAME_LENGTH = 60;
export const LEGACY_CLIENT_NAME = "Jeton d'origine";

/** SHA-256 in hex, the form the listener compares against. */
export const hashAssistantToken = async (token: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const buildClient = (
  name: string,
  preset: AssistantPreset,
  tokenHash: string,
): AssistantClient => ({
  id: createEntityId("assistant-client"),
  name: name.trim().slice(0, MAX_CLIENT_NAME_LENGTH),
  preset,
  tokenHash,
  scopes: defaultScopes(preset),
  readSections: defaultSections(preset),
  createdAt: nowIso(),
  lastUsedAt: null,
  revokedAt: null,
});

/** The token is returned once, to be copied now. */
export const createAssistantClient = async (
  repository: AppRepository,
  input: { name: string; preset: Exclude<AssistantPreset, "legacy"> },
): Promise<{ client: AssistantClient; token: string }> => {
  const token = generateLlmBridgeToken();
  const client = buildClient(input.name, input.preset, await hashAssistantToken(token));
  await repository.saveAssistantClient(client);
  return { client, token };
};

/** A new token for the same client; the old one stops working when the listener restarts. */
export const rotateAssistantToken = async (
  repository: AppRepository,
  id: string,
): Promise<string> => {
  // A pre-client token still waiting in the settings would otherwise be adopted again.
  await repository.updateSettings((current) =>
    current.llmBridgeToken ? { ...current, llmBridgeToken: "" } : current,
  );
  const token = generateLlmBridgeToken();
  const updated = await repository.updateAssistantClient(id, {
    tokenHash: await hashAssistantToken(token),
  });
  if (!updated) throw new Error("Unknown assistant client");
  return token;
};

/**
 * The single token that existed before clients becomes a `legacy` client with the same rights, and
 * leaves the settings row. Safe to repeat: a crash between the two writes only clears it later.
 */
export const adoptLegacyToken = async (repository: AppRepository): Promise<boolean> => {
  const token = (await repository.getSettings()).llmBridgeToken;
  if (!token) return false;
  const tokenHash = await hashAssistantToken(token);
  const clients = await repository.listAssistantClients();
  if (!clients.some((client) => client.tokenHash === tokenHash)) {
    await repository.saveAssistantClient(buildClient(LEGACY_CLIENT_NAME, "legacy", tokenHash));
  }
  await repository.updateSettings((current) =>
    current.llmBridgeToken === token ? { ...current, llmBridgeToken: "" } : current,
  );
  return true;
};
