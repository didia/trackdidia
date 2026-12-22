/** Answers stay readable by a model: past the cap, the longest lists are halved, and it is said. */
export const MAX_ANSWER_BYTES = 60_000;

const size = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value, null, 2)).length;

const longestList = (value: unknown, path: string): { list: unknown[]; path: string } | null => {
  let best: { list: unknown[]; path: string } | null = null;
  const consider = (candidate: { list: unknown[]; path: string } | null) => {
    if (candidate && candidate.list.length > (best?.list.length ?? 1)) best = candidate;
  };
  if (Array.isArray(value)) {
    consider({ list: value, path });
    for (const [index, item] of value.entries()) consider(longestList(item, `${path}[${index}]`));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      consider(longestList(item, path ? `${path}.${key}` : key));
    }
  }
  return best;
};

export const capAnswer = <T extends object>(answer: T): T & { cut?: string[] } => {
  if (size(answer) <= MAX_ANSWER_BYTES) return answer;
  const copy = structuredClone(answer) as T & { cut?: string[] };
  const cut = new Set<string>();
  while (size(copy) > MAX_ANSWER_BYTES) {
    const longest = longestList(copy, "");
    if (!longest) break;
    longest.list.length = Math.ceil(longest.list.length / 2);
    cut.add(longest.path);
    copy.cut = [...cut];
  }
  return copy;
};
