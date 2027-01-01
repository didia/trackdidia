import { describe, expect, it } from "vitest";
import { createMemoryGoogleHealthStore } from "../google-health/credentials";
import { createMemoryOuraCredentialStore } from "../oura";
import { createMemoryRenphoCredentialStore } from "../renpho";
import { readHealthClientIds } from "./client-ids";

describe("readHealthClientIds", () => {
  it("returns saved client ids only, never a secret", async () => {
    const result = await readHealthClientIds({
      ouraStore: createMemoryOuraCredentialStore({
        client: { clientId: "oura-id", clientSecret: "oura-secret-value" },
      }),
      googleHealth: {
        store: createMemoryGoogleHealthStore({
          client: { clientId: "g-id", clientSecret: "g-secret-value" },
        }),
      },
      renphoStore: createMemoryRenphoCredentialStore({
        client: { email: "a@example.com", password: "r-secret-value", readAccount: "main" },
      }),
    });
    expect(result).toEqual({
      oura: "oura-id",
      google_health: "g-id",
      renpho: "a@example.com",
      renphoReadAccount: "main",
    });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("returns empty ids when nothing is saved or a store fails", async () => {
    const failing = {
      ...createMemoryOuraCredentialStore(),
      loadClient: async () => {
        throw new Error("vault down");
      },
    };
    const result = await readHealthClientIds({
      ouraStore: failing,
      googleHealth: { store: createMemoryGoogleHealthStore() },
    });
    expect(result).toEqual({
      oura: "",
      google_health: "",
      renpho: "",
      renphoReadAccount: null,
    });
  });
});
