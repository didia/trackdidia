/** The assistant client the bridge tool tests write as. */
import { defaultScopes } from "../../domain/assistant/rights";
import type { AssistantPreset } from "../../domain/assistant/types";
import type { AssistantSection } from "../../domain/assistant/rights";
import type { AppRepository } from "../storage/repository";

export const TEST_CLIENT_ID = "assistant-client:test";

export const seedTestClient = (
  repository: AppRepository,
  preset: AssistantPreset = "interactive",
  readSections: AssistantSection[] = ["names", "tasks"],
  id: string = TEST_CLIENT_ID,
) =>
  repository.saveAssistantClient({
    id,
    name: "Test",
    preset,
    tokenHash: id.padEnd(64, "0"),
    scopes: defaultScopes(preset),
    readSections,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revokedAt: null,
  });
