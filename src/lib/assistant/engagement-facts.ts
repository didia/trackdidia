import type { EngagementFacts } from "../../domain/assistant/engagement";
import { addDays } from "../date";
import type { AppRepository } from "../storage/repository";

/** Far enough back to tell an absence from a beginning. */
const CLOSED_LOOKBACK_DAYS = 60;
const FOCUS_LOOKBACK_DAYS = 10;

export const loadEngagementFacts = async (
  repository: AppRepository,
  today: string,
): Promise<EngagementFacts> => {
  const [entries, events] = await Promise.all([
    repository.listDailyEntriesInRange(addDays(today, -CLOSED_LOOKBACK_DAYS), today),
    repository.listTaskEvents(),
  ]);
  const later = (latest: string | null, date: string) =>
    date <= today && (!latest || date > latest) ? date : latest;
  const lastClosed = entries.reduce<string | null>(
    (latest, entry) => (entry.status === "closed" ? later(latest, entry.date) : latest),
    null,
  );
  let lastActivity = events.reduce<string | null>(
    (latest, event) => (event.type === "task_completed" ? later(latest, event.eventDate) : latest),
    null,
  );
  // Focus sessions count too; only the recent days can change the answer.
  for (let back = 0; back < FOCUS_LOOKBACK_DAYS; back += 1) {
    const date = addDays(today, -back);
    if (lastActivity && lastActivity >= date) break;
    const sessions = await repository.listPomodoroSessions(date);
    if (sessions.some((session) => session.kind === "focus" && session.status === "completed")) {
      lastActivity = date;
      break;
    }
  }
  return { today, lastClosed, lastActivity };
};
