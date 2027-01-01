// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  decryptRenphoPayload,
  decryptRenphoText,
  encryptRenphoPayload,
  encryptRenphoText,
} from "./crypto";
import { parseRenphoJson } from "./json";

describe("RENPHO payload encryption", () => {
  // openssl enc -aes-128-ecb -K <key> -base64, on an invented payload.
  const plain = '{"note":"pesée inventée","pageNum":1}';
  const cipher = "PBADU/gm5QZt5+rGiAB6APv1AZcF5/TFYIACKA89KdXWwdClBiJ3FVb1mFfD9tCo";

  it("matches OpenSSL's AES-128-ECB in both directions", async () => {
    expect(await encryptRenphoText(plain)).toBe(cipher);
    expect(await decryptRenphoText(cipher)).toBe(plain);
  });

  it.each([0, 1, 15, 16, 17, 32, 5000])("round-trips %i characters", async (length) => {
    const text = "é".repeat(length % 3) + "x".repeat(length);
    expect(await decryptRenphoText(await encryptRenphoText(text))).toBe(text);
  });

  it("is block by block: equal blocks give equal blocks", async () => {
    const bytes = atob(await encryptRenphoText("0123456789abcdef".repeat(2)));
    expect(bytes.slice(0, 16)).toBe(bytes.slice(16, 32));
  });

  it("wraps and unwraps JSON", async () => {
    const payload = { userIds: ["1000000000000000001"], pageNum: 2 };
    expect(await decryptRenphoPayload(await encryptRenphoPayload(payload))).toEqual(payload);
  });

  it.each(["", "not base64 !", "AAAA", btoa("x".repeat(32))])(
    "refuses a malformed payload (%j)",
    async (encoded) => {
      await expect(decryptRenphoText(encoded)).rejects.toMatchObject({ code: "invalid_response" });
    },
  );
});

describe("parseRenphoJson", () => {
  it("keeps every digit of a long id and leaves the other numbers alone", () => {
    expect(
      parseRenphoJson(
        '{"id":1000000000000000001,"ids":[1000000000000000002],"weight":80.12345678901234,"at":1767225600,"text":"n° 1000000000000000003, \\"1000000000000000004\\"","negative":-5,"exp":1e3}',
      ),
    ).toEqual({
      id: "1000000000000000001",
      ids: ["1000000000000000002"],
      weight: 80.12345678901234,
      at: 1767225600,
      text: 'n° 1000000000000000003, "1000000000000000004"',
      negative: -5,
      exp: 1000,
    });
  });

  it("refuses anything that is not JSON", () => {
    expect(() => parseRenphoJson("<html>")).toThrow(
      expect.objectContaining({ code: "invalid_response" }),
    );
  });
});
