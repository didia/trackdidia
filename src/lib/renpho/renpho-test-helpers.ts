/** A scripted RENPHO server for tests. Every person, id and weight in these tests is invented. */
import type { ProviderHttpClient, ProviderHttpRequest } from "../provider-http";
import { RENPHO_API_BASE } from "./constants";
import { decryptRenphoPayload, encryptRenphoText } from "./crypto";

export const TEST_CLIENT = {
  email: "scale@example.com",
  password: " fake pass word ",
  readAccount: null,
};
/** 19 digits, like real ids: past what a JavaScript number holds exactly. */
export const OWN_ID = "1000000000000000001";
export const OTHER_ID = "1000000000000000002";

export interface RenphoCall {
  path: string;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
  rawBody: string;
}

/** What the server answers: decrypted `data`, or a whole envelope through `envelope`. */
export type RenphoReply = { data?: unknown } | { envelope: unknown; status?: number };

export const makeRenphoServer = (
  reply: (call: RenphoCall, index: number) => RenphoReply | Promise<RenphoReply>,
) => {
  const calls: RenphoCall[] = [];
  const http: ProviderHttpClient = {
    request: async (request: ProviderHttpRequest) => {
      const rawBody = request.body ?? "";
      const call: RenphoCall = {
        path: request.url.replace(`${RENPHO_API_BASE}/`, ""),
        payload: (await decryptRenphoPayload(JSON.parse(rawBody).encryptData)) as Record<
          string,
          unknown
        >,
        headers: request.headers ?? {},
        rawBody,
      };
      calls.push(call);
      const answer = await reply(call, calls.length - 1);
      if ("envelope" in answer) {
        return {
          status: answer.status ?? 200,
          headers: {},
          body: JSON.stringify(answer.envelope),
        } as never;
      }
      const data =
        answer.data === undefined
          ? null
          : await encryptRenphoText(
              typeof answer.data === "string" ? answer.data : JSON.stringify(answer.data),
            );
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({ code: 101, msg: "success", data }),
      } as never;
    },
  };
  return { http, calls };
};

let rowId = 0;
/** One weigh-in of the scale table, at local noon unless `time` says otherwise. */
export const scaleRow = (date: string, weight: number, overrides: Record<string, unknown> = {}) => {
  rowId += 1;
  return {
    id: String(rowId),
    bUserId: OWN_ID,
    timeStamp: new Date(`${date}T12:00:00`).getTime() / 1000,
    timeZone: "-5",
    weight,
    bmi: weight / 1.75 ** 2,
    ...overrides,
  };
};
