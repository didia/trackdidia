import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../../app/app-context";
import { dayTotalsByProject, safeBlocks } from "../../domain/time-allocation/day-totals";
import { buildDayProposal } from "../../domain/time-allocation/engine";
import { formatUnknownError, logDebug } from "../../lib/debug";
import { confirmProposal, type LoadedDay, loadDay } from "../../lib/time-allocation/service";
import { SectionCard } from "../SectionCard";
import { formatMinutes, formatSeconds } from "../time-allocation/format";

/**
 * The day's time on the prepared evening: totals by project from the usual engine, without AI, and
 * one tap for the blocks it is sure of. The rest is checked on the time page.
 */
export const DayTime = ({ date, load = loadDay }: { date: string; load?: typeof loadDay }) => {
  const { t } = useTranslation("evening");
  const { repository, settings } = useAppContext();
  const [day, setDay] = useState<LoadedDay | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState<{ id: string; count: number } | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const hasKey = settings.rescuetimeApiKey.trim().length > 0;

  const reload = useCallback(async () => {
    try {
      setDay(await load(repository, settingsRef.current, date));
      setFailed(false);
    } catch (error) {
      logDebug("warn", "evening.time", "Failed to read the day's time", formatUnknownError(error));
      setFailed(true);
    }
  }, [load, repository, date]);

  useEffect(() => {
    if (hasKey) void reload();
  }, [hasKey, reload]);

  if (!hasKey) return null;

  const timeLink = (
    <Link to={`/temps?date=${date}&run=1`} className="button button--ghost">
      {t("prep.time.open")}
    </Link>
  );
  if (failed || !day) {
    return (
      <SectionCard title={t("prep.time.title")}>
        <p className="empty-copy">{t(failed ? "prep.time.failed" : "prep.time.loading")}</p>
        {failed ? timeLink : null}
      </SectionCard>
    );
  }

  const proposal = buildDayProposal(day.input);
  const totals = dayTotalsByProject(proposal, day.input.entries);
  const safe = safeBlocks(proposal);
  const safeMinutes = safe.reduce((sum, block) => sum + block.minutes, 0);
  const titles = new Map(day.input.projects.map(({ id, title }) => [id, title]));

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      await reload();
    } catch (error) {
      logDebug("warn", "evening.time", "Failed to save the day's time", formatUnknownError(error));
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const confirmSafe = () =>
    act(async () => {
      const saved = await confirmProposal(repository, settings, {
        ...proposal,
        blocks: safe,
        ignored: [],
      });
      if (saved.length > 0) setBatch({ id: saved[0].batchId, count: saved.length });
    });

  return (
    <SectionCard title={t("prep.time.title")}>
      {totals.length === 0 ? (
        <p className="empty-copy">{t("prep.time.empty")}</p>
      ) : (
        <ul className="allocation-totals">
          {totals.map((total) => (
            <li key={total.projectId ?? "none"}>
              <span>
                {total.projectId
                  ? (titles.get(total.projectId) ?? t("prep.time.unknownProject"))
                  : t("prep.time.noProject")}
              </span>
              <strong>{formatMinutes(total.minutes)}</strong>
            </li>
          ))}
        </ul>
      )}
      {proposal.reconciliation.reviewSeconds > 0 ? (
        <p>
          {t("prep.time.review", {
            duration: formatSeconds(proposal.reconciliation.reviewSeconds),
          })}
        </p>
      ) : null}
      <div className="form-actions">
        {safe.length > 0 ? (
          <button
            type="button"
            className="button button--primary"
            disabled={busy}
            onClick={() => void confirmSafe()}
          >
            {t("prep.time.confirm", { duration: formatMinutes(safeMinutes) })}
          </button>
        ) : null}
        {batch ? (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await repository.deleteTimeEntryBatch(batch.id);
                setBatch(null);
              })
            }
          >
            {t("prep.time.undo", { count: batch.count })}
          </button>
        ) : null}
        {timeLink}
      </div>
    </SectionCard>
  );
};
