import { getZonedDayRange, resolveWallTime } from "./timezone";
import type { ActivityRow } from "./types";

export const SLOT_SECONDS = 300;
export const SLOT_MS = SLOT_SECONDS * 1000;
/** A slot with less tracked time than this is idle. */
export const ACTIVE_SLOT_SECONDS = 60;

export interface Slot {
  startMs: number;
  /** Total tracked seconds. */
  seconds: number;
  rows: ActivityRow[];
}

const compareRows = (a: ActivityRow, b: ActivityRow): number =>
  a.wallTime.localeCompare(b.wallTime) ||
  b.seconds - a.seconds ||
  a.activity.localeCompare(b.activity) ||
  a.document.localeCompare(b.document);

/**
 * Lays one day's rows on a 5-minute grid of real instants.
 *
 * On a fall-back day RescueTime reports both passes through the repeated hour under the same wall
 * time. Rows go to the earlier pass; anything above one slot's 300 seconds goes to the later one.
 */
export const buildDaySlots = (
  rows: readonly ActivityRow[],
  date: string,
  timeZone: string,
): Slot[] => {
  const { startMs, endMs } = getZonedDayRange(date, timeZone);
  const count = Math.round((endMs - startMs) / SLOT_MS);
  const slots: Slot[] = Array.from({ length: count }, (_, index) => ({
    startMs: startMs + index * SLOT_MS,
    seconds: 0,
    rows: [],
  }));

  const add = (instant: number, row: ActivityRow) => {
    const index = Math.floor((instant - startMs) / SLOT_MS);
    const slot = slots[index];
    if (!slot || row.seconds <= 0) return;
    slot.rows.push(row);
    slot.seconds += row.seconds;
  };

  const sorted = rows
    .filter((row) => row.wallTime.startsWith(date) && row.seconds > 0)
    .slice()
    .sort(compareRows);

  const earlierUsed = new Map<string, number>();
  for (const row of sorted) {
    const { earlier, later } = resolveWallTime(row.wallTime, timeZone);
    if (later === null) {
      add(earlier, row);
      continue;
    }
    const used = earlierUsed.get(row.wallTime) ?? 0;
    const first = Math.min(row.seconds, Math.max(0, SLOT_SECONDS - used));
    earlierUsed.set(row.wallTime, used + first);
    if (first > 0) add(earlier, { ...row, seconds: first });
    if (row.seconds > first) add(later, { ...row, seconds: row.seconds - first });
  }

  return slots;
};
