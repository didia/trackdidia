import { useTranslation } from "react-i18next";
import { adherenceOf, coverageOf, isProvisional, type Tally } from "../../domain/commitments";
import { formatPercent } from "../../lib/format";

/** Adherence and coverage, always side by side: one without the other misleads. */
export const Figures = ({
  tally,
  target,
  recovery,
}: {
  tally: Tally;
  target?: number | null;
  recovery?: { opportunities: number; recovered: number };
}) => {
  const { t } = useTranslation("commitments");
  const adherence = adherenceOf(tally);
  const coverage = coverageOf(tally);
  const recorded = tally.done + tally.missed;
  return (
    <div className="commitment-figures">
      <article className="status-card">
        <span>{t("figures.adherence")}</span>
        <strong>
          {adherence === null
            ? t("figures.none")
            : t("figures.value", {
                percent: formatPercent(adherence),
                part: tally.done,
                total: recorded,
              })}
        </strong>
        <small>
          {[
            adherence !== null && isProvisional(tally) ? t("figures.provisional") : "",
            target ? t("figures.target", { percent: formatPercent(target) }) : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </article>
      <article className="status-card">
        <span>{t("figures.coverage")}</span>
        <strong>
          {coverage === null
            ? t("figures.nothingDue")
            : t("figures.value", {
                percent: formatPercent(coverage),
                part: recorded,
                total: recorded + tally.unlogged,
              })}
        </strong>
      </article>
      {recovery ? (
        <article className="status-card">
          <span>{t("figures.recovery")}</span>
          <strong>
            {recovery.opportunities === 0
              ? t("figures.recoveryNone")
              : t("figures.recoveryValue", recovery)}
          </strong>
        </article>
      ) : null}
    </div>
  );
};
