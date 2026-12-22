import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { useEngagement } from "../app/use-engagement";
import { reminderStep } from "../domain/assistant/engagement";
import { loopNoticesOn, recordLoopNotice } from "../lib/assistant/loop-notices";
import { getTodayDate } from "../lib/date";
import { logDebug } from "../lib/debug";
import { notifyPomodoroCompletion } from "../lib/pomodoro/sound";

export const REMINDER_KEY = "trackdidia.assistant.absence-reminder";
export const OFFERED_KEY = "trackdidia.assistant.reprise-offered";

/** Opens the restart screen when you come back after an absence. Renders nothing. */
export const RepriseRedirect = () => {
  const engagement = useEngagement(true);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (engagement?.state !== "returning" || pathname !== "/") return;
    // Once per absence: leaving the screen is an answer too.
    const absence = engagement.since ?? "";
    if (localStorage.getItem(OFFERED_KEY) === absence) return;
    localStorage.setItem(OFFERED_KEY, absence);
    navigate("/reprise");
  }, [engagement, pathname, navigate]);
  return null;
};

/**
 * One reminder on day 3 of an absence, one on day 7, then silence. Only while you are not looking at
 * the app, and within the day's notification cap. Renders nothing.
 */
export const AbsenceReminder = () => {
  const { t } = useTranslation("notifications");
  const { settings } = useAppContext();
  const cap = settings.aiPulseMaxNotificationsPerDay;
  const engagement = useEngagement();
  const sendingRef = useRef(false);
  useEffect(() => {
    if (!engagement || sendingRef.current) return;
    const step = reminderStep(engagement);
    if (step === null || (document.visibilityState === "visible" && document.hasFocus())) return;
    const key = `${engagement.since}:${step}`;
    const today = getTodayDate();
    if (localStorage.getItem(REMINDER_KEY) === key || loopNoticesOn(today) >= cap) return;
    sendingRef.current = true;
    void notifyPomodoroCompletion(t("repriseTitle"), t("repriseBody"))
      .then((sent) => {
        // Not delivered: tried again at the next reading.
        if (!sent) return;
        localStorage.setItem(REMINDER_KEY, key);
        recordLoopNotice(today);
      })
      .catch((error) => logDebug("warn", "engagement", "Failed to send the reminder", error))
      .finally(() => {
        sendingRef.current = false;
      });
  }, [engagement, t, cap]);
  return null;
};
