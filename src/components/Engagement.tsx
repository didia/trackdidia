import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { useEngagement } from "../app/use-engagement";
import { reminderStep } from "../domain/assistant/engagement";
import { logDebug } from "../lib/debug";
import { notifyPomodoroCompletion } from "../lib/pomodoro/sound";

export const REMINDER_KEY = "trackdidia.assistant.absence-reminder";

/** Opens the restart screen when you come back after an absence. Renders nothing. */
export const RepriseRedirect = () => {
  const engagement = useEngagement(true);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // Once per session: leaving the screen is an answer too.
  const offeredRef = useRef(false);
  useEffect(() => {
    if (engagement?.state !== "returning" || offeredRef.current || pathname !== "/") return;
    offeredRef.current = true;
    navigate("/reprise");
  }, [engagement, pathname, navigate]);
  return null;
};

/** One reminder on day 3 of an absence, one on day 7, then silence. Renders nothing. */
export const AbsenceReminder = () => {
  const { t } = useTranslation("notifications");
  const engagement = useEngagement();
  useEffect(() => {
    if (!engagement) return;
    const step = reminderStep(engagement);
    if (step === null) return;
    const key = `${engagement.lastSeen}:${step}`;
    if (localStorage.getItem(REMINDER_KEY) === key) return;
    // Marked first, so that a second reading does not say it twice.
    localStorage.setItem(REMINDER_KEY, key);
    void notifyPomodoroCompletion(t("repriseTitle"), t("repriseBody")).catch((error) =>
      logDebug("warn", "engagement", "Failed to send the reminder", error),
    );
  }, [engagement, t]);
  return null;
};
