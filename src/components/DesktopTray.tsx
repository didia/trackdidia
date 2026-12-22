import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { notifyAssistantChange } from "../app/assistant-change";
import { listenTrayActions, reportStartup, setDesktopPresence } from "../lib/desktop-shell";
import { logDebug } from "../lib/debug";

/**
 * The tray menu's side of the webview: it says what state the assistant is in, and carries out what
 * is chosen there. Renders only a failure; does nothing outside the desktop app.
 */
export const DesktopTray = () => {
  const { t } = useTranslation("settings");
  const { settings, updateSettings, browserPreview, deviceProfile, llmBridgeStatus } =
    useAppContext();
  const navigate = useNavigate();
  const bridge = llmBridgeStatus.state;
  const status = !settings.llmBridgeEnabled
    ? ""
    : settings.assistantPaused
      ? t("presence.tray.paused")
      : bridge === "running"
        ? t("presence.tray.listening")
        : t("presence.tray.notListening");
  const paused = settings.llmBridgeEnabled ? settings.assistantPaused : null;
  const evening = deviceProfile === "personal";

  useEffect(() => {
    if (!browserPreview) void setDesktopPresence({ status, paused, evening });
    // `runInTray`: a tray just built starts without the state.
  }, [browserPreview, status, paused, evening, settings.runInTray]);

  const [pauseFailed, setPauseFailed] = useState(false);

  const act = useRef((_action: string) => {});
  act.current = (action) => {
    if (action === "evening") {
      navigate("/fermeture-soir");
    } else if (action === "toggle-pause") {
      setPauseFailed(false);
      void updateSettings((current) => ({
        ...current,
        assistantPaused: !current.assistantPaused,
      }))
        .then(notifyAssistantChange)
        .catch((error) => {
          logDebug("warn", "desktop.tray", "Failed to toggle the pause", error);
          // Chosen with the window hidden: bring it up, or the assistant seems suspended.
          setPauseFailed(true);
          void reportStartup(true);
        });
    }
  };

  useEffect(() => {
    if (browserPreview) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void listenTrayActions((action) => act.current(action))
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch((error) => logDebug("warn", "desktop.tray", "Failed to listen to the tray", error));
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [browserPreview]);

  return pauseFailed ? (
    <div className="banner banner--danger" role="alert">
      {t("presence.tray.pauseFailed")}
    </div>
  ) : null;
};
