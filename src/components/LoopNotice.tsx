import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { subscribeAssistantChange } from "../app/assistant-change";
import { countRunActions, runToAnnounce } from "../domain/assistant/evening-run";
import { logDebug } from "../lib/debug";
import { notifyPomodoroCompletion } from "../lib/pomodoro/sound";

export const ANNOUNCED_KEY = "trackdidia.assistant.announced-run";

/**
 * Says once that the evening was prepared, with counts and no titles. Never during a focus session,
 * and not past the day's notification cap. Renders nothing.
 */
export const LoopNotice = () => {
  const { t } = useTranslation("notifications");
  const { repository, settings, deviceProfile, pomodoro } = useAppContext();
  const [revision, setRevision] = useState(0);
  const focusing = pomodoro.state.activeSession?.kind === "focus";
  const enabled = settings.assistantLoopsEnabled && deviceProfile === "personal";
  const cap = settings.aiPulseMaxNotificationsPerDay;

  useEffect(() => subscribeAssistantChange(() => setRevision((current) => current + 1)), []);

  useEffect(() => {
    // Said when the session ends: the effect runs again then.
    if (!enabled || focusing) return;
    let cancelled = false;
    const announce = async () => {
      const [runs, clients] = await Promise.all([
        repository.listAssistantRuns({ status: "completed" }),
        repository.listAssistantClients(),
      ]);
      const now = new Date();
      const run = runToAnnounce(runs, clients, now, localStorage.getItem(ANNOUNCED_KEY));
      if (!run || cancelled) return;
      const counts = countRunActions(await repository.listAssistantActions({ runId: run.id }));
      const midnight = new Date(now);
      midnight.setHours(0, 0, 0, 0);
      const said = (await repository.listAiMessagesSince(midnight.toISOString())).filter(
        (message) => message.notified,
      ).length;
      if (cancelled) return;
      // Marked first: a second signal while it is being sent does not say it twice.
      localStorage.setItem(ANNOUNCED_KEY, run.id);
      if (said >= cap) return;
      await notifyPomodoroCompletion(
        t("eveningReadyTitle"),
        t("eveningReadyBody", {
          applied: counts.applied,
          proposed: counts.proposed,
          questions: counts.questions,
        }),
      );
    };
    void announce().catch((error) =>
      logDebug("warn", "assistant.notice", "Failed to announce the run", error),
    );
    return () => {
      cancelled = true;
    };
  }, [repository, enabled, focusing, cap, revision, t]);

  return null;
};
