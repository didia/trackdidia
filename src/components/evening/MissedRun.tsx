import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { subscribeAssistantChange } from "../../app/assistant-change";
import {
  completedEveningRun,
  isRunAlive,
  openEveningRun,
  overdueEvening,
} from "../../domain/assistant/evening-run";
import { logDebug } from "../../lib/debug";
import { type EveningLoopStatus, readEveningLoop, runEveningLoopNow } from "../../lib/evening-loop";
import { resultKey } from "../settings/EveningLoopSection";

const CHECK_MS = 60_000;

/** "The assistant did not come", with why and a way to start it again. No notification. */
export const MissedRun = ({ date }: { date: string }) => {
  const { t } = useTranslation(["evening", "settings"]);
  const { repository, settings } = useAppContext();
  const [missing, setMissing] = useState<{ job: EveningLoopStatus; evening: string } | null>(null);
  // The log line that was the last one when "Relancer" was pressed: a newer line means that attempt
  // is over.
  const [relaunchedAfter, setRelaunchedAfter] = useState<{ at: string | null } | null>(null);
  const [tick, setTick] = useState(0);
  const time = settings.assistantEveningTime;

  useEffect(() => {
    const again = () => setTick((current) => current + 1);
    const timer = window.setInterval(again, CHECK_MS);
    const stop = subscribeAssistantChange(again);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      const job = await readEveningLoop();
      if (!job.installed) return null;
      const now = new Date();
      // The installed job decides when it runs, not a time changed in Settings since.
      const evening = overdueEvening(now, job.time ?? time);
      // Yesterday's missed run is still said after midnight, while it can be started again.
      if (!evening || evening > date) return null;
      if (evening < date && now.getHours() >= 3) return null;
      const [runs, clients] = await Promise.all([
        repository.listAssistantRuns(),
        repository.listAssistantClients(),
      ]);
      if (completedEveningRun(runs, clients, evening)) return null;
      const open = openEveningRun(runs, clients, evening);
      if (open) {
        const [latest] = await repository.listAssistantActions({ runId: open.id, limit: 1 });
        if (isRunAlive(now, open, latest?.createdAt ?? null)) return null;
      }
      return { job, evening };
    };
    void check()
      .then((next) => {
        if (!cancelled) setMissing(next);
      })
      .catch((error) => logDebug("warn", "evening.missed", "Failed to check the run", error));
    return () => {
      cancelled = true;
    };
  }, [repository, date, time, tick]);

  if (!missing) return null;
  const last = missing.job.last?.date === missing.evening ? missing.job.last : null;
  const lastAt = missing.job.last?.at ?? null;
  const relaunched = relaunchedAfter !== null && relaunchedAfter.at === lastAt;

  return (
    <div className="banner" role="status">
      <strong>{t("evening:missed.title")}</strong>{" "}
      {last
        ? t("evening:missed.cause", {
            result: t(`settings:loop.result.${resultKey(last.status)}`),
          })
        : t("evening:missed.notStarted")}
      <div className="section-actions">
        <button
          type="button"
          className="button"
          disabled={relaunched}
          onClick={() => {
            setRelaunchedAfter({ at: lastAt });
            void runEveningLoopNow().catch((error) => {
              setRelaunchedAfter(null);
              logDebug("warn", "evening.missed", "Failed to start the run", error);
            });
          }}
        >
          {relaunched ? t("evening:missed.started") : t("evening:missed.again")}
        </button>
      </div>
    </div>
  );
};
