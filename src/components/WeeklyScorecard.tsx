import { useTranslation } from "react-i18next";

export interface ScorecardRow {
  key: string;
  label: string;
  value: string;
  score: string;
  change: number | null;
}

/** One row per measure: what happened, how far that is from target, and the move since last week. */
export const WeeklyScorecard = ({ rows }: { rows: ScorecardRow[] }) => {
  const { t } = useTranslation("reviews");

  return (
    <table className="scorecard">
      <thead>
        <tr>
          <th scope="col">{t("weekly.scorecard.measure")}</th>
          <th scope="col">{t("weekly.scorecard.value")}</th>
          <th scope="col">{t("weekly.scorecard.score")}</th>
          <th scope="col">{t("weekly.scorecard.change")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <th scope="row">{row.label}</th>
            <td>{row.value}</td>
            <td>{row.score}</td>
            <td
              className={
                row.change
                  ? `scorecard__change scorecard__change--${row.change > 0 ? "up" : "down"}`
                  : "scorecard__change"
              }
            >
              {row.change === null
                ? "—"
                : row.change === 0
                  ? "="
                  : t(row.change > 0 ? "weekly.scorecard.up" : "weekly.scorecard.down", {
                      n: Math.abs(row.change),
                    })}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};
