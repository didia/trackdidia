/**
 * RENPHO payload wrapping: JSON, AES-128-ECB with PKCS#7 padding, base64.
 *
 * WebCrypto has no ECB mode, so both directions are built from its AES-CBC:
 * - encrypting one block under a zero IV is exactly ECB for that block;
 * - decrypting the whole text as CBC gives `D(Ci) xor C(i-1)`, and the extra `xor C(i-1)` is undone
 *   here. CBC decryption insists on valid padding at the end, so a block made to satisfy it is
 *   appended first.
 */
import { RENPHO_PAYLOAD_KEY } from "./constants";
import { RenphoError } from "./errors";
import { parseRenphoJson } from "./json";

const BLOCK = 16;
const ZERO_IV = new Uint8Array(BLOCK);

let keyPromise: Promise<CryptoKey> | null = null;
const payloadKey = (): Promise<CryptoKey> => {
  keyPromise ??= crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(RENPHO_PAYLOAD_KEY),
    "AES-CBC",
    false,
    ["encrypt", "decrypt"],
  );
  return keyPromise;
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

export const encryptRenphoText = async (text: string): Promise<string> => {
  const plain = new TextEncoder().encode(text);
  const padding = BLOCK - (plain.length % BLOCK);
  const padded = new Uint8Array(plain.length + padding).fill(padding);
  padded.set(plain);
  const key = await payloadKey();
  const output = new Uint8Array(padded.length);
  await Promise.all(
    Array.from({ length: padded.length / BLOCK }, async (_, index) => {
      const start = index * BLOCK;
      const block = await crypto.subtle.encrypt(
        { name: "AES-CBC", iv: ZERO_IV },
        key,
        padded.slice(start, start + BLOCK),
      );
      // The second block WebCrypto adds is its own padding.
      output.set(new Uint8Array(block, 0, BLOCK), start);
    }),
  );
  return toBase64(output);
};

/** Rejects with a `RenphoError` for anything that is not a well-formed RENPHO payload. */
export const decryptRenphoText = async (encoded: string): Promise<string> => {
  try {
    const cipher = fromBase64(encoded);
    if (cipher.length === 0 || cipher.length % BLOCK !== 0) throw new Error("length");
    const key = await payloadKey();
    const closing = await crypto.subtle.encrypt(
      { name: "AES-CBC", iv: cipher.slice(-BLOCK) },
      key,
      new Uint8Array(0),
    );
    const closed = new Uint8Array(cipher.length + BLOCK);
    closed.set(cipher);
    closed.set(new Uint8Array(closing), cipher.length);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-CBC", iv: ZERO_IV }, key, closed),
    );
    for (let index = BLOCK; index < plain.length; index += 1) {
      plain[index] ^= cipher[index - BLOCK];
    }
    const padding = plain[plain.length - 1];
    if (padding < 1 || padding > BLOCK || plain.slice(-padding).some((byte) => byte !== padding)) {
      throw new Error("padding");
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(plain.slice(0, -padding));
  } catch {
    throw new RenphoError("invalid_response");
  }
};

export const encryptRenphoPayload = async (payload: unknown): Promise<string> =>
  encryptRenphoText(JSON.stringify(payload));

export const decryptRenphoPayload = async (encoded: string): Promise<unknown> =>
  parseRenphoJson(await decryptRenphoText(encoded));
