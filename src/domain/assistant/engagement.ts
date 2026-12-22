/** How present you have been lately, and so how much the assistant should ask of you. Pure. */
import { atLocalNoon } from "../../lib/date";

export type EngagementState = "active" | "not_logging" | "away" | "returning";

export const ACTIVE_WITHIN_DAYS = 2;
export const AWAY_AFTER_DAYS = 3;
/** Days without closing a day, while still working, after which a restart is offered. */
export const RESTART_AFTER_DAYS_NOT_LOGGING = 10;
export const REMINDER_DAYS = [3, 7] as const;

export interface EngagementFacts {
  today: string;
  /** The latest closed day, or null. */
  lastClosed: string | null;
  /** The latest day with a completed task or focus session, or null. */
  lastActivity: string | null;
}

export interface Engagement {
  state: EngagementState;
  /** Days since anything was done or closed; 0 on a new installation. */
  idleDays: number;
  /** The latest day something was done, closed or restarted. */
  lastSeen: string | null;
  /** What names the absence: stays the same while it lasts. */
  since: string | null;
}

const daysBetween = (from: string, to: string): number =>
  Math.round((atLocalNoon(to).getTime() - atLocalNoon(from).getTime()) / 86_400_000);

export const computeEngagement = (
  facts: EngagementFacts,
  /** `opening`: you are looking at the app now; `repriseDoneOn`: the last restart done. */
  input: { opening?: boolean; repriseDoneOn?: string } = {},
): Engagement => {
  const { today, lastClosed, lastActivity } = facts;
  const done = input.repriseDoneOn ?? "";
  // Restarting is showing up: it ends the absence it was about.
  const lastSeen = [lastClosed, lastActivity, done || null].reduce<string | null>(
    (latest, date) => (date && (!latest || date > latest) ? date : latest),
    null,
  );
  // Nothing done yet is a beginning, not an absence.
  if (!lastSeen) return { state: "active", idleDays: 0, lastSeen, since: null };
  const idleDays = Math.max(0, daysBetween(lastSeen, today));
  const unclosedDays = lastClosed ? daysBetween(lastClosed, today) : Number.POSITIVE_INFINITY;
  const away = idleDays >= AWAY_AFTER_DAYS;
  const seen = { idleDays, lastSeen, since: away ? lastSeen : (lastClosed ?? lastSeen) };
  if (unclosedDays <= ACTIVE_WITHIN_DAYS) return { state: "active", ...seen };

  // Someone who never closed a day has no habit to restart.
  const lapsed = lastClosed !== null && unclosedDays >= RESTART_AFTER_DAYS_NOT_LOGGING;
  // A lapse in closing days is offered once; a new absence always is.
  const restarted = !away && done > (lastClosed ?? "");
  if (input.opening && (away || lapsed) && !restarted) return { state: "returning", ...seen };
  if (away) return { state: "away", ...seen };
  return { state: lastClosed ? "not_logging" : "active", ...seen };
};

/** How long after its day a reminder can still be sent; past that, silence. */
const REMINDER_WINDOW_DAYS = 3;

/** The reminder due now, if any: one on day 3, one on day 7, then nothing. */
export const reminderStep = (engagement: Engagement): number | null => {
  if (engagement.state !== "away") return null;
  const { idleDays } = engagement;
  const last = REMINDER_DAYS[REMINDER_DAYS.length - 1];
  if (idleDays >= last + REMINDER_WINDOW_DAYS) return null;
  return [...REMINDER_DAYS].reverse().find((day) => idleDays >= day) ?? null;
};
