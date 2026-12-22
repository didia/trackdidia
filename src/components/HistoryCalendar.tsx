import { computeAnsweredDisciplineScore, deriveStatusLabel } from "../domain/daily-entry";
import type { DailyEntry } from "../domain/types";
import { addDays, formatDateShort, getWeekStartSunday } from "../lib/date";

/** 0 = nothing answered, 1 to 4 = share of answered principles that were kept. */
const level = (entry: DailyEntry): number => {
  const score = computeAnsweredDisciplineScore(entry);
  return score === null ? 0 : Math.max(1, Math.ceil(score * 4));
};

interface HistoryCalendarProps {
  entries: DailyEntry[];
  selectedDate: string;
  onSelect: (date: string) => void;
}

/** The saved days as a calendar, one column per weekday, coloured by discipline. */
export const HistoryCalendar = ({ entries, selectedDate, onSelect }: HistoryCalendarProps) => {
  if (entries.length === 0) {
    return null;
  }
  const byDate = new Map(entries.map((entry) => [entry.date, entry]));
  const sorted = [...byDate.keys()].sort();
  const last = sorted[sorted.length - 1];
  const cells: string[] = [];
  for (let date = getWeekStartSunday(sorted[0]); date <= last; date = addDays(date, 1)) {
    cells.push(date);
  }

  return (
    <div className="history-calendar">
      {cells.map((date) => {
        const entry = byDate.get(date);
        if (!entry) {
          return <span key={date} aria-hidden="true" />;
        }
        const label = `${formatDateShort(date)}, ${deriveStatusLabel(entry.status)}`;
        return (
          <button
            key={date}
            type="button"
            className="history-day"
            data-level={level(entry)}
            aria-pressed={selectedDate === date}
            aria-label={label}
            title={label}
            onClick={() => onSelect(date)}
          >
            {Number(date.slice(8))}
          </button>
        );
      })}
    </div>
  );
};
