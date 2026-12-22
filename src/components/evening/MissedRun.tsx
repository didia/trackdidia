import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { subscribeAssistantChange } from "../../app/assistant-change";
import { completedEveningRun, isEveningRunOverdue } from "../../domain/assistant/evening-run";
import { logDebug } from "../../lib/debug";
import { type EveningLoopStatus, readEveningLoop, runEveningLoopNow } from "../../lib/evening-loop";
import { resultKey } from "../settings/EveningLoopSection";

const CHECK_MS = 60_000;

/** "The assistant did not come", with why and a way to start it again. No notification. */
export const MissedRun = ({ date }: { date: string }) => {
  const { t } = useTranslation(["evening", "settings"]);
  const { repository, settings } = useAppContext();
  const [missing, setMissing] = useState<EveningLoopStatus | null>(null);
  const [relaunched, setRelaunched] = useState(false);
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
      if (!isEveningRunOverdue(new Date(), time, date)) return null;
      const job = await readEveningLoop();
      if (!job.installed) return null;
      const [runs, clients] = await Promise.all([
        repository.listAssistantRuns({ status: "completed" }),
        repository.listAssistantClients(),
      ]);
      return completedEveningRun(runs, clients, date) ? null : job;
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
  const last = missing.last?.date === date ? missing.last : null;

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
            setRelaunched(true);
            void runEveningLoopNow().catch((error) => {
              setRelaunched(false);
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
