/** Answers stay readable by a model: past the cap, the largest parts are shortened, and it is said. */
export const MAX_ANSWER_BYTES = 60_000;

/** A string this long is shortened before any list is: one pasted text must not empty every list. */
const LONG_STRING = 10_000;
const SHORT_STRING = 200;
/** What the answer says about itself is never cut: that would hide what was left out. */
const KEPT = new Set(["cut", "withheld"]);

const size = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value, null, 2)).length;

interface Part {
  length: number;
  path: string;
  halve(): void;
}

const parts = (value: object, path: string, strings: number | null): Part[] =>
  Object.entries(value).flatMap(([key, item]) => {
    if (!path && KEPT.has(key)) return [];
    const at = Array.isArray(value) ? `${path}[${key}]` : path ? `${path}.${key}` : key;
    const holder = value as Record<string, unknown>;
    if (typeof item === "string") {
      if (strings === null || item.length <= strings) return [];
      const halve = () => {
        holder[key] = `${item.slice(0, Math.floor(item.length / 2))}…`;
      };
      return [{ length: item.length, path: at, halve }];
    }
    if (!item || typeof item !== "object") return [];
    const nested = parts(item, at, strings);
    if (strings !== null || !Array.isArray(item) || item.length < 2) return nested;
    const halve = () => {
      item.length = Math.ceil(item.length / 2);
    };
    return [...nested, { length: item.length, path: at, halve }];
  });

export const capAnswer = <T extends object>(answer: T): T & { cut?: string[] } => {
  if (size(answer) <= MAX_ANSWER_BYTES) return answer;
  const copy = structuredClone(answer) as T & { cut?: string[] };
  const cut = new Set<string>();
  // Long texts first, then lists, then any text left. Every step shortens something: it ends.
  for (const strings of [LONG_STRING, null, SHORT_STRING]) {
    while (size(copy) > MAX_ANSWER_BYTES) {
      const [largest] = parts(copy, "", strings).sort((a, b) => b.length - a.length);
      if (!largest) break;
      largest.halve();
      cut.add(largest.path);
      copy.cut = [...cut];
    }
  }
  return copy;
};
