import type { ProposalDecisions } from "../app/use-proposal-decisions";
import { ProposalList } from "./ProposalList";
import { outsideSections } from "./SectionDraft";
import { useTranslation } from "react-i18next";
import type { AiProviderId, AppSettings, WeeklySynthesisResult } from "../domain/types";
import { AI_DISABLED_COPY, aiUnavailableReason } from "../lib/ai/gateway";
import { AiCardHeader, AiRetry } from "./AiProviderMenu";

interface WeeklySynthesisPanelProps {
  result: WeeklySynthesisResult | null;
  loading: boolean;
  settings: AppSettings;
  /** A routine prepared this period: nothing was written, and the coach can be asked. */
  waiting?: boolean;
  onRequestCoach: () => void;
  onRegenerate: () => void;
  onRetryWith: (provider: AiProviderId) => void;
  decisions: ProposalDecisions;
}

export const WeeklySynthesisPanel = ({
  result,
  loading,
  settings,
  waiting = false,
  onRequestCoach,
  onRegenerate,
  onRetryWith,
  decisions,
}: WeeklySynthesisPanelProps) => {
  const { t } = useTranslation("coach");
  const { t: tCommon } = useTranslation("common");
  const unavailable = aiUnavailableReason(settings);
  const aiAvailable = unavailable === null;
  const disabledReason = unavailable ? t(AI_DISABLED_COPY[unavailable]) : null;

  const silent = waiting && !result && !loading;
  if (!result && !loading && !waiting) {
    return null;
  }

  const synthesis = result?.synthesis;

  return (
    <section className="coach-card coach-pulse">
      <AiCardHeader
        title={t("weekly.title")}
        settings={settings}
        result={result}
        loadingLabel={loading ? tCommon("status.loading") : null}
      />

      {silent ? <p>{t("waiting")}</p> : null}

      {loading && !synthesis ? <p>{t("weekly.preparing")}</p> : null}

      {synthesis ? (
        <div className="coach-pulse__body">
          <h3 className="coach-pulse__headline">{synthesis.headline}</h3>
          <p>{synthesis.scoreExplanation}</p>
          <p>
            <strong>{t("weekly.strongestAxis")}</strong> {synthesis.strongestAxis}
          </p>
          <p>
            <strong>{t("weekly.weakestAxes")}</strong> {(synthesis.weakestAxes ?? []).join(", ")}
          </p>
        </div>
      ) : null}

      {result?.warning ? (
        <small className="coach-card__warning">
          {t("warningFallbackPrefix", { warning: result.warning })}
        </small>
      ) : null}
      {result?.warning && !loading ? <AiRetry settings={settings} onRetry={onRetryWith} /> : null}

      <ProposalList
        surface="weekly"
        proposals={outsideSections(result?.proposals)}
        decisions={decisions}
        message={result?.message}
      />

      <div className="section-actions coach-pulse__actions">
        <button
          className="button button--primary"
          type="button"
          disabled={!aiAvailable || loading}
          title={disabledReason ?? undefined}
          onClick={onRequestCoach}
        >
          {disabledReason ?? t("request")}
        </button>
        {silent ? null : (
          <button
            className="button"
            type="button"
            disabled={!aiAvailable || loading}
            title={disabledReason ?? undefined}
            onClick={onRegenerate}
          >
            {t("regenerate")}
          </button>
        )}
      </div>
    </section>
  );
};
