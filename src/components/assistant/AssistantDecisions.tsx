import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAssistantInbox } from "../../app/use-assistant-inbox";
import { SectionCard } from "../SectionCard";
import { PendingList } from "./PendingList";

/**
 * The same cards as the assistant screen, for the proposals of one day's runs (Today, Evening).
 * Nothing at all when none waits.
 */
export const AssistantDecisions = ({ date }: { date: string }) => {
  const { t } = useTranslation("assistant");
  const inbox = useAssistantInbox();
  const data = inbox.data;
  if (!data) return null;
  const runs = new Set(data.runs.filter((run) => run.scopeKey === date).map((run) => run.id));
  const pending = data.actions.filter(
    (action) => action.status === "proposed" && runs.has(action.runId),
  );
  if (pending.length === 0 && !inbox.expired) return null;

  return (
    <SectionCard
      title={t("decide.title")}
      aside={
        <Link className="button" to="/assistant">
          {t("decide.openAll")}
        </Link>
      }
    >
      {inbox.expired ? (
        <p className="banner" role="status">
          {t("notice.expired")}
        </p>
      ) : null}
      <PendingList actions={pending} inbox={inbox} />
    </SectionCard>
  );
};
