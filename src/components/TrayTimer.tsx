import { useEffect } from "react";
import { useAppContext } from "../app/app-context";
import { usePomodoroTiming } from "../app/use-pomodoro-timing";
import { formatTimerRemaining } from "../lib/date";
import { setTrayTitle } from "../lib/desktop-menu";

/** Shows the running countdown beside the menu-bar icon. Renders nothing. */
export const TrayTimer = () => {
  const { pomodoro } = useAppContext();
  const session = pomodoro.state.activeSession;
  const timing = usePomodoroTiming(session);
  const title = session && timing.valid ? formatTimerRemaining(timing.remainingMs) : "";

  useEffect(() => {
    setTrayTitle(title);
  }, [title]);

  return null;
};
