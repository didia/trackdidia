import { addDays, atLocalNoon } from "../lib/date";

export interface CaptureRef {
  id: string;
  name: string;
}

export interface ParsedCapture {
  title: string;
  project: CaptureRef | null;
  contexts: CaptureRef[];
  /** Local `YYYY-MM-DD`, read from the end of the line. */
  date: string | null;
}

const fold = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();

const squash = (value: string): string => fold(value).replace(/[\s_-]+/g, "");

/** The one item whose name is, or uniquely starts with, what was typed. */
const resolve = (typed: string, items: readonly CaptureRef[]): CaptureRef | null => {
  const wanted = squash(typed.replace(/^@/, ""));
  if (!wanted) return null;
  const names = items.map((item) => ({ item, name: squash(item.name.replace(/^@/, "")) }));
  const exact = names.filter((entry) => entry.name === wanted);
  const found = exact.length > 0 ? exact : names.filter((entry) => entry.name.startsWith(wanted));
  return found.length === 1 ? found[0].item : null;
};

const weekdays = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];

const toDate = (year: number, month: number, day: number): string | null => {
  const value = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const check = atLocalNoon(value);
  return check.getMonth() + 1 === month && check.getDate() === day ? value : null;
};

/** A date written at the end of the line. */
const trailingDate = (text: string, today: string): { date: string; rest: string } | null => {
  const match =
    /(?:^|\s)(aujourd['’]hui|apr[eè]s[- ]demain|demain|dimanche|lundi|mardi|mercredi|jeudi|vendredi|samedi|dans (\d{1,3}) jours?|le (\d{1,2})\/(\d{1,2}))$/i.exec(
      text,
    );
  if (!match) return null;
  const word = fold(match[1]).replace("’", "'");
  let date: string | null = null;
  if (word === "aujourd'hui") {
    date = today;
  } else if (word === "demain") {
    date = addDays(today, 1);
  } else if (word.startsWith("apres")) {
    date = addDays(today, 2);
  } else if (match[2]) {
    date = addDays(today, Number(match[2]));
  } else if (match[3]) {
    const year = Number(today.slice(0, 4));
    const inYear = toDate(year, Number(match[4]), Number(match[3]));
    // A day already past means next year's.
    date =
      inYear && inYear >= today ? inYear : toDate(year + 1, Number(match[4]), Number(match[3]));
  } else {
    const delta = (weekdays.indexOf(word) - atLocalNoon(today).getDay() + 7) % 7;
    date = addDays(today, delta === 0 ? 7 : delta);
  }
  return date ? { date, rest: text.slice(0, match.index).trim() } : null;
};

/**
 * Reads `#projet`, `@contexte` and a trailing date out of a captured line. Anything that does not
 * resolve to exactly one project or context stays in the title, so nothing typed is ever lost.
 */
export const parseCapture = (
  line: string,
  today: string,
  projects: readonly CaptureRef[],
  contexts: readonly CaptureRef[],
): ParsedCapture => {
  let project: CaptureRef | null = null;
  const found: CaptureRef[] = [];
  const words = line
    .trim()
    .split(/\s+/)
    .filter((word) => {
      if (word.startsWith("#") && !project) {
        project = resolve(word.slice(1), projects);
        return !project;
      }
      if (word.startsWith("@")) {
        const context = resolve(word.slice(1), contexts);
        if (context && !found.some((item) => item.id === context.id)) found.push(context);
        return !context;
      }
      return true;
    });

  const text = words.join(" ");
  const dated = trailingDate(text, today);
  // A line that is only a date keeps it as its title.
  return dated?.rest
    ? { title: dated.rest, project, contexts: found, date: dated.date }
    : { title: text || line.trim(), project, contexts: found, date: null };
};
