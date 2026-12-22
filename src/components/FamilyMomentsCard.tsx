import { useTranslation } from "react-i18next";
import { useGtdWorkspace } from "../app/use-gtd";
import { isRelationshipDrawTask } from "../lib/relationship-draws";
import { GtdTaskList } from "./gtd/GtdTaskList";
import { SectionCard } from "./SectionCard";

/** The day's family activities, set apart from chores. Hidden when there is none. */
export const FamilyMomentsCard = () => {
  const { t } = useTranslation("today");
  const workspace = useGtdWorkspace();
  const moments = workspace.tasks.filter(
    (task) => task.bucket === "next_action" && isRelationshipDrawTask(task),
  );

  return moments.length === 0 ? null : (
    <SectionCard title={t("moments.title")} subtitle={t("moments.subtitle")}>
      <GtdTaskList tasks={moments} workspace={workspace} showBucket={false} />
    </SectionCard>
  );
};
