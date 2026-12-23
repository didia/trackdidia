import type { ProposalDecisions } from "../app/use-proposal-decisions";
import { ProposalList } from "./ProposalList";
import { useTranslation } from "react-i18next";
import { principleDefinitions } from "../domain/definitions";
import type { AiProviderId, AppSettings, CoachPulseResult, PrincipleKey } from "../domain/types";
import { t as translate } from "../i18n";
import { AI_DISABLED_COPY, aiUnavailableReason } from "../lib/ai/gateway";
import { AiCardHeader, AiRetry } from "./AiProviderMenu";

const principleLabel = (key: PrincipleKey | null | undefined): string | null => {
  if (!key) {
    return null;
  }

  return principleDefinitions.find((definition) => definition.key === key)?.label ?? key;
};

interface CoachPulsePanelProps {
  title: string;
  result: CoachPulseResult | null;
  loading: boolean;
  settings: AppSettings;
  /** When true, hide the explicit request button because the page auto-loads AI. */
  autoloadAi?: boolean;
  /** A routine prepared this moment: nothing was written, and the coach can be asked. */
  waiting?: boolean;
  onRequestCoach?: () => void;
  onRegenerate: () => void;
  onRetryWith: (provider: AiProviderId) => void;
  decisions: ProposalDecisions;
}

export const CoachPulsePanel = ({
  title,
  result,
  loading,
  settings,
  autoloadAi = false,
  waiting = false,
  onRequestCoach,
  onRegenerate,
  onRetryWith,
  decisions,
}: CoachPulsePanelProps) => {
  const { t } = useTranslation("coach");
  const { t: tCommon } = useTranslation("common");
  const unavailable = aiUnavailableReason(settings);
  const aiAvailable = unavailable === null;
  const disabledReason = unavailable ? t(AI_DISABLED_COPY[unavailable]) : null;

  const silent = waiting && !result && !loading;
  if (!result && !loading && !waiting) {
    return null;
  }

  const pulse = result?.pulse;
  const principleRecovery = principleLabel(pulse?.principleToRecover);

  return (
    <section className="coach-card coach-pulse">
      <AiCardHeader
        title={title}
        settings={settings}
        result={result}
        loadingLabel={loading ? tCommon("status.loading") : null}
      />

      {silent ? <p>{t("waiting")}</p> : null}

      {loading && !pulse ? <p>{t("pulse.preparing")}</p> : null}

      {pulse ? (
        <div className="coach-pulse__body">
          <p className="coach-pulse__stance">
            {translate(`stance.${pulse.stance}`, { ns: "coach" })}
          </p>
          <h3 className="coach-pulse__headline">{pulse.headline}</h3>
          <p>{pulse.read}</p>
          {pulse.move ? (
            <article className="coach-pulse__move">
              <strong>{pulse.move.what}</strong>
              <span>{pulse.move.why}</span>
              <small>{t("pulse.horizonPrefix", { horizon: pulse.move.horizon })}</small>
            </article>
          ) : null}

          {pulse.priorities && pulse.priorities.length > 0 ? (
            <div className="coach-pulse__priorities">
              <strong>{t("pulse.priorities")}</strong>
              <ul>
                {pulse.priorities.map((priority, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: priorities have no stable id; the list is static per render
                  <li key={`${priority.title}-${index}`}>
                    {priority.title} {tCommon("emDash")} {priority.why}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {pulse.wins && pulse.wins.length > 0 ? (
            <div className="coach-pulse__wins">
              <strong>{t("pulse.wins")}</strong>
              <ul>
                {pulse.wins.map((win) => (
                  <li key={win}>{win}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {pulse.frictionPoint ? (
            <article className="coach-pulse__friction">
              <strong>{t("pulse.friction")}</strong>
              <p>{pulse.frictionPoint.what}</p>
              <p>{pulse.frictionPoint.why}</p>
              <p>
                <em>{t("pulse.adjustment")}</em> {pulse.frictionPoint.adjustment}
              </p>
            </article>
          ) : null}

          {principleRecovery ? (
            <p className="coach-pulse__principle">
              <strong>{t("pulse.principleToRecover")}</strong> {principleRecovery}
            </p>
          ) : null}
        </div>
      ) : null}

      {result?.warning ? (
        <small className="coach-card__warning">
          {t("warningFallbackPrefix", { warning: result.warning })}
        </small>
      ) : null}
      {result?.warning && !loading ? <AiRetry settings={settings} onRetry={onRetryWith} /> : null}

      <ProposalList
        surface="pulse"
        proposals={result?.proposals ?? []}
        decisions={decisions}
        message={result?.message}
      />

      <div className="section-actions coach-pulse__actions">
        {(!autoloadAi || silent) && onRequestCoach ? (
          <button
            className="button button--primary"
            type="button"
            disabled={!aiAvailable || loading}
            title={disabledReason ?? undefined}
            onClick={onRequestCoach}
          >
            {disabledReason ?? t("request")}
          </button>
        ) : null}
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
        {autoloadAi && disabledReason && !silent ? (
          <small className="coach-card__warning">{disabledReason}</small>
        ) : null}
      </div>
    </section>
  );
};
