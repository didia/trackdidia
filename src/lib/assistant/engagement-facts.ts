import type { EngagementFacts } from "../../domain/assistant/engagement";
import { addDays } from "../date";
import type { AppRepository } from "../storage/repository";

/** Written days read to find the last closed one, however long ago it was. */
const CLOSED_LOOKBACK_ENTRIES = 400;
const FOCUS_LOOKBACK_DAYS = 10;

export const loadEngagementFacts = async (
  repository: AppRepository,
  today: string,
): Promise<EngagementFacts> => {
  const [entries, events] = await Promise.all([
    repository.listDailyEntriesOnOrBefore(today, CLOSED_LOOKBACK_ENTRIES),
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
  const sessions = await repository.listPomodoroSessionsBetween(
    addDays(today, -(FOCUS_LOOKBACK_DAYS - 1)),
    today,
  );
  for (const session of sessions) {
    if (session.kind === "focus" && session.status === "completed") {
      lastActivity = later(lastActivity, session.date);
    }
  }
  return { today, lastClosed, lastActivity };
};
