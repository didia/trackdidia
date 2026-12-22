import { type DragEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RecurringPreviewOccurrence, Task } from "../domain/types";
import { formatDateShort, toLocalTimeInputValue } from "../lib/date";

export interface CalendarDay {
  date: string;
  planned: Task[];
  deadlines: Task[];
  previews: RecurringPreviewOccurrence[];
}

interface WeekCalendarProps {
  days: CalendarDay[];
  today: string;
  onOpenDay: (date: string) => void;
  onReschedule: (task: Task, date: string) => void;
}

/** Seven columns. A scheduled task can be dragged to another day; a click opens its day. */
export const WeekCalendar = ({ days, today, onOpenDay, onReschedule }: WeekCalendarProps) => {
  const { t } = useTranslation("gtd");
  const [dragged, setDragged] = useState<Task | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const drop = (event: DragEvent, date: string) => {
    event.preventDefault();
    setOver(null);
    if (dragged) {
      onReschedule(dragged, date);
    }
    setDragged(null);
  };

  return (
    <div className="week-calendar">
      {days.map((day) => (
        <section
          key={day.date}
          className={`week-calendar__day${day.date === today ? " week-calendar__day--today" : ""}${over === day.date ? " week-calendar__day--over" : ""}`}
          aria-label={formatDateShort(day.date)}
          onDragOver={(event) => {
            if (dragged) {
              event.preventDefault();
              setOver(day.date);
            }
          }}
          onDragLeave={() => setOver(null)}
          onDrop={(event) => drop(event, day.date)}
        >
          <button type="button" className="week-calendar__date" onClick={() => onOpenDay(day.date)}>
            {formatDateShort(day.date)}
          </button>
          {day.planned.map((task) => (
            <button
              key={task.id}
              type="button"
              className="week-calendar__item"
              draggable
              onDragStart={(event) => {
                event.dataTransfer?.setData("text/plain", task.id);
                setDragged(task);
              }}
              onDragEnd={() => setDragged(null)}
              onClick={() => onOpenDay(day.date)}
            >
              <small>{toLocalTimeInputValue(task.scheduledFor)}</small> {task.title}
            </button>
          ))}
          {day.deadlines.map((task) => (
            <button
              key={`d-${task.id}`}
              type="button"
              className="week-calendar__item week-calendar__item--deadline"
              onClick={() => onOpenDay(day.date)}
            >
              <small>{t("scheduled.section.deadlines")}</small> {task.title}
            </button>
          ))}
          {day.previews.map((preview) => (
            <div key={preview.id} className="week-calendar__item week-calendar__item--preview">
              <small>{t("scheduled.preview.badge")}</small> {preview.title}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
};
