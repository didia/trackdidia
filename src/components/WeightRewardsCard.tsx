import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { SectionCard } from "./SectionCard";
import { WeightRewardsList } from "./WeightRewardsList";

/** Today card: shown only while a reward waits to be enjoyed. */
export const WeightRewardsCard = () => {
  const { t } = useTranslation("weight");
  const { settings, deviceProfile } = useAppContext();
  const waiting = settings.weightMilestones?.unlocked.some(({ claimedOn }) => claimedOn === null);
  if (!waiting || deviceProfile !== "personal") return null;

  return (
    <SectionCard title={t("rewards.title")}>
      <WeightRewardsList />
      <Link className="button" to="/poids">
        {t("rewards.link")}
      </Link>
    </SectionCard>
  );
};
