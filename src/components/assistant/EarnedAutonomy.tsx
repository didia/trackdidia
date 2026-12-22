import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { notifyAssistantChange, subscribeAssistantChange } from "../../app/assistant-change";
import {
  autonomyOffers,
  overridesWithGrants,
  returnedToPropose,
} from "../../domain/assistant/earned";
import type { AssistantAction, AssistantActionType } from "../../domain/assistant/types";
import { getTodayDate } from "../../lib/date";
import { nowIso } from "../../lib/gtd/shared";
import { logDebug } from "../../lib/debug";

/**
 * What routines could now do by themselves, and what they no longer do after your undos. Nothing
 * rises without your tap. Renders nothing when there is nothing to say.
 */
export const EarnedAutonomy = () => {
  const { t } = useTranslation("assistant");
  const { repository, settings, updateSettings } = useAppContext();
  const [journal, setJournal] = useState<{
    actions: AssistantAction[];
    routineIds: Set<string>;
  } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      Promise.all([repository.listAssistantActions(), repository.listAssistantClients()])
        .then(([actions, clients]) => {
          if (cancelled) return;
          const routineIds = new Set(
            clients.filter((client) => client.preset === "loop").map((client) => client.id),
          );
          setJournal({ actions, routineIds });
        })
        .catch((error) => logDebug("warn", "assistant.earned", "Failed to read actions", error));
    void load();
    const stop = subscribeAssistantChange(load);
    return () => {
      cancelled = true;
      stop();
    };
  }, [repository]);

  if (!journal) return null;
  const grants = settings.assistantAutonomyGrants;
  const returned = returnedToPropose(grants, journal.actions, journal.routineIds);
  const offers = autonomyOffers({
    ...journal,
    overrides: overridesWithGrants({
      ...journal,
      overrides: settings.assistantAutonomy,
      grants,
      now: nowIso(),
    }),
    today: getTodayDate(),
  });
  if (returned.length === 0 && offers.length === 0) return null;

  const name = (type: AssistantActionType) => t(`actionType.${type}`);
  const grant = async (type: AssistantActionType) => {
    setFailed(false);
    try {
      await updateSettings((current) => ({
        ...current,
        assistantAutonomyGrants: { ...current.assistantAutonomyGrants, [type]: nowIso() },
      }));
      notifyAssistantChange();
    } catch (error) {
      logDebug("warn", "assistant.earned", "Failed to grant autonomy", error);
      setFailed(true);
    }
  };

  return (
    <div className="earned-autonomy">
      {failed ? (
        <p className="banner" role="alert">
          {t("notice.error")}
        </p>
      ) : null}
      {returned.map((type) => (
        <p key={type} className="banner" role="status">
          {t("earned.returned", { action: name(type) })}
        </p>
      ))}
      {offers.map((offer) => (
        <div key={offer.actionType} className="banner">
          <p>
            {t("earned.offer", {
              action: name(offer.actionType),
              accepted: offer.accepted,
              decided: offer.decided,
            })}
          </p>
          <button type="button" className="button" onClick={() => void grant(offer.actionType)}>
            {t("earned.allow")}
          </button>
        </div>
      ))}
    </div>
  );
};
