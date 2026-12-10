/**
 * Removes structured identifiers from text before it can leave the machine. It does NOT recognise
 * names or other personal facts written as free words; do not describe it as anonymisation.
 */
const URL_PATTERN = /\bhttps?:\/\/[^\s)>\]"']+/gi;
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const HOME_PATTERN = /(\/(?:Users|home)\/)[^/\s]+/g;
const PHONE_PATTERN = /\(?\+?\b\d{1,3}\)?(?:[ .-]\d{2,4}){2,4}\b/g;
const LONG_TOKEN_PATTERN = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{16,}\b/g;
const LONG_NUMBER_PATTERN = /\d{5,}/g;
const MENTION_PATTERN = /(^|\s)@[\w.-]+/g;

/** Keeps origin and plain path words; drops credentials, query, fragment and id-like segments. */
const redactUrl = (raw: string): string => {
  try {
    const url = new URL(raw);
    const path = url.pathname
      .split("/")
      .map((segment) => (/\d|%|.{24,}/.test(segment) ? "[id]" : segment))
      .join("/");
    return `${url.protocol}//${url.host}${path === "/" ? "" : path}`;
  } catch {
    return "[url]";
  }
};

export const redactText = (text: string): string =>
  text
    .replace(URL_PATTERN, redactUrl)
    .replace(EMAIL_PATTERN, "[email]")
    .replace(HOME_PATTERN, "$1[user]")
    .replace(LONG_TOKEN_PATTERN, "[token]")
    .replace(PHONE_PATTERN, "[tel]")
    .replace(LONG_NUMBER_PATTERN, "[num]")
    .replace(MENTION_PATTERN, "$1[personne]");
