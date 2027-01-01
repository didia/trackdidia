import { useEffect, useRef } from "react";
import type { Task } from "../domain/types";
import { notifyGtdExternalChange } from "./gtd-external-change";

/**
 * Completing or removing a task in an embedded list changes what the rest of the page shows, which
 * reloads on the same signal as outside writes. Ids only, so that reload cannot re-trigger it.
 */
export const useAnnounceTaskChanges = ({ tasks, loading }: { tasks: Task[]; loading: boolean }) => {
  const openIds = tasks.map((task) => task.id).join("\n");
  const previousIds = useRef<string | null>(null);
  useEffect(() => {
    if (loading) {
      return;
    }
    if (previousIds.current !== null && previousIds.current !== openIds) {
      notifyGtdExternalChange();
    }
    previousIds.current = openIds;
  }, [openIds, loading]);
};
