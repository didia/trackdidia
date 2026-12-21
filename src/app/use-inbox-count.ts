import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAppContext } from "./app-context";
import { useGtdExternalChangeRevision } from "./gtd-external-change";

/**
 * How many active tasks wait in the Inbox, for the sidebar badge. Cheap and approximate by
 * design: it refreshes when the day changes, when a page is opened, and when something outside the
 * open screen (the LLM bridge) adds a task, not after every keystroke on the Inbox page itself.
 */
export const useInboxCount = (): number => {
  const { repository, calendarDay } = useAppContext();
  const { pathname } = useLocation();
  const externalRevision = useGtdExternalChangeRevision();
  const [count, setCount] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname and the revision are triggers.
  useEffect(() => {
    let cancelled = false;
    void repository
      .listTasks({ bucket: "inbox", status: "active" })
      .then((tasks) => {
        if (!cancelled) {
          setCount(tasks.length);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [repository, calendarDay, pathname, externalRevision]);

  return count;
};
