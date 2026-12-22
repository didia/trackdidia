import { useCallback, useEffect, useState } from "react";
import { loadGtdHealthInput } from "../lib/gtd/health-input";
import { buildGtdHealthReport, type GtdHealthReport } from "../lib/gtd/health-report";
import { nowIso } from "../lib/gtd/shared";
import { logDebug } from "../lib/debug";
import { useAppContext } from "./app-context";
import { useGtdExternalChangeRevision } from "./gtd-external-change";
import { useLatestRequest } from "./use-latest-request";

/** The GTD health report, rebuilt when the list, the day or `revision` changes. It never writes. */
export const useGtdHealth = (revision?: unknown) => {
  const { repository, calendarDay } = useAppContext();
  const externalRevision = useGtdExternalChangeRevision();
  const [report, setReport] = useState<GtdHealthReport | null>(null);
  const [failed, setFailed] = useState(false);
  const { run } = useLatestRequest();

  const reload = useCallback(
    () =>
      run(async ({ isLatest }) => {
        try {
          const input = await loadGtdHealthInput(repository, nowIso());
          if (!isLatest()) return;
          setReport(buildGtdHealthReport(input));
          setFailed(false);
        } catch (error) {
          logDebug("error", "gtd.health", "Failed to build the GTD health report", error);
          if (isLatest()) setFailed(true);
        }
      }),
    [repository, run],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: all but `reload` are triggers.
  useEffect(() => {
    void reload();
  }, [reload, calendarDay, externalRevision, revision]);

  return { report, failed, reload };
};
