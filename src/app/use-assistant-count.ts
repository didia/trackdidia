import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { addDays, getTodayDate } from "../lib/date";
import { useAppContext } from "./app-context";
import { subscribeAssistantChange } from "./assistant-change";
import { useGtdExternalChangeRevision } from "./gtd-external-change";

/** How many suggestions wait for a decision, for the sidebar badge. As cheap as the Inbox one. */
export const useAssistantCount = (): number => {
  const { repository, calendarDay, deviceProfile, pulseRevision } = useAppContext();
  const { pathname } = useLocation();
  const externalRevision = useGtdExternalChangeRevision();
  const [revision, setRevision] = useState(0);
  const [count, setCount] = useState(0);

  useEffect(() => subscribeAssistantChange(() => setRevision((current) => current + 1)), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: all but the repository are triggers.
  useEffect(() => {
    if (deviceProfile !== "personal") return;
    let cancelled = false;
    const since = `${addDays(getTodayDate(), -8)}T00:00:00.000Z`;
    void Promise.all([
      repository.listAssistantActions({ status: ["proposed"] }),
      repository.listAiProposalsSince(since),
    ])
      .then(([actions, proposals]) => {
        if (!cancelled) {
          setCount(
            actions.length + proposals.filter((proposal) => proposal.status === "pending").length,
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [repository, calendarDay, pathname, externalRevision, revision, pulseRevision, deviceProfile]);

  return count;
};
