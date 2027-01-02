import { RenphoError } from "./errors";

/** Whole tokens, so digits inside a string or after a decimal point are never taken for an id. */
const STRING_OR_NUMBER = /"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/g;
const LONG_INTEGER = /^-?\d{16,}$/;

/**
 * `JSON.parse`, except that long integers become strings. RENPHO ids have 19 digits, sometimes as
 * JSON numbers; a JavaScript number would silently round them, so the wrong person's id could be
 * sent or a row of the user's own could look like someone else's.
 */
export const parseRenphoJson = (text: string): unknown => {
  try {
    return JSON.parse(
      text.replace(STRING_OR_NUMBER, (token) => (LONG_INTEGER.test(token) ? `"${token}"` : token)),
    );
  } catch {
    throw new RenphoError("invalid_response");
  }
};
