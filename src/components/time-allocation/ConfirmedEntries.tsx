import { useTranslation } from "react-i18next";
import type { TimeEntry } from "../../domain/time-allocation/types";
import { formatMinutes, formatRange, type Names, targetLabel } from "./format";

interface ConfirmedEntriesProps {
  entries: readonly TimeEntry[];
  timeZone: string;
  names: Names;
  onDelete: (id: string) => void;
  onUndoBatch: (batchId: string) => void;
}

const minutesOf = (entry: TimeEntry) =>
  (Date.parse(entry.endAt) - Date.parse(entry.startAt)) / 60_000;

/** Confirmed entries, grouped by confirmation so one confirmation can be undone as a whole. */
export const ConfirmedEntries = ({
  entries,
  timeZone,
  names,
  onDelete,
  onUndoBatch,
}: ConfirmedEntriesProps) => {
  const { t } = useTranslation("timeAllocation");
  if (entries.length === 0) {
    return <p className="empty-copy">{t("entries.empty")}</p>;
  }
  const batches = [...new Set(entries.map((entry) => entry.batchId))];

  return (
    <div className="allocation-lines">
      {batches.map((batchId) => {
        const batch = entries.filter((entry) => entry.batchId === batchId);
        return (
          <div key={batchId} className="allocation-batch">
            <ul className="allocation-lines">
              {batch.map((entry) => {
                const time = formatRange(entry.startAt, entry.endAt, timeZone);
                return (
                  <li key={entry.id} className="allocation-entry">
                    <strong>{time}</strong>
                    <span>{formatMinutes(minutesOf(entry))}</span>
                    <span>
                      {entry.kind === "ignored" ? t("target.ignored") : targetLabel(names, entry)}
                    </span>
                    <button
                      className="button button--ghost"
                      type="button"
                      aria-label={t("entries.deleteLabel", { time })}
                      onClick={() => onDelete(entry.id)}
                    >
                      {t("entries.delete")}
                    </button>
                  </li>
                );
              })}
            </ul>
            <button className="button" type="button" onClick={() => onUndoBatch(batchId)}>
              {t("entries.undo", { count: batch.length })}
            </button>
          </div>
        );
      })}
    </div>
  );
};
