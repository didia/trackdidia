import { useTranslation } from "react-i18next";
import { principleDefinitions } from "../domain/definitions";
import type { AiProviderId, AppSettings, PastorVerseResult, PrincipleKey } from "../domain/types";
import { formatReferenceFr } from "../lib/pastor/bible-books";
import {
  resolveVerseText,
  TRANSLATION_LABELS,
  TRANSLATION_NOTICES,
} from "../lib/pastor/translations";
import { AI_DISABLED_COPY, aiUnavailableReason } from "../lib/ai/gateway";
import { AiCardHeader, AiRetry } from "./AiProviderMenu";

interface PastorVerseCardProps {
  title: string;
  result: PastorVerseResult | null;
  loading: boolean;
  regenerating: boolean;
  settings: AppSettings;
  aiConfigured: boolean;
  onRegenerate: () => void;
  onRetryWith: (provider: AiProviderId) => void;
  onAddToCatalog: () => void;
  addingToCatalog: boolean;
  addedToCatalog: boolean;
  addToCatalogError: string | null;
}

const principleLabel = (key: PrincipleKey | null | undefined): string | null => {
  if (!key) {
    return null;
  }

  return principleDefinitions.find((definition) => definition.key === key)?.label ?? key;
};

export const PastorVerseCard = ({
  title,
  result,
  loading,
  regenerating,
  settings,
  aiConfigured,
  onRegenerate,
  onRetryWith,
  onAddToCatalog,
  addingToCatalog,
  addedToCatalog,
  addToCatalogError,
}: PastorVerseCardProps) => {
  const { t } = useTranslation("today");
  const { t: tCoach } = useTranslation("coach");
  const unavailable = aiUnavailableReason(settings);
  const disabledReason = unavailable ? tCoach(AI_DISABLED_COPY[unavailable]) : null;

  if (!result && !loading) {
    return null;
  }

  const body = result?.body;
  const resolvedText = result?.verse ? resolveVerseText(result.verse) : null;
  const referenceLabel = body?.reference ? formatReferenceFr(body.reference) : null;
  const distinctTitle = body?.title?.trim() ?? "";
  const showDistinctTitle = distinctTitle.length > 0 && distinctTitle !== referenceLabel;
  const principle = principleLabel(body?.principleKey);
  // Mirrors `buildCustomVerseFromOffListPick`'s eligibility check so the button never renders for
  // a pick that "Ajouter à ma liste" would silently no-op on (e.g. no principle to tag it with).
  const canAddToCatalog =
    body?.pick === "outside" && body.reference != null && body.principleKey != null;

  return (
    <section className="coach-card pastor-verse">
      <AiCardHeader
        title={title}
        settings={settings}
        result={result}
        loadingLabel={loading ? t("pastor.preparing") : null}
      />

      {loading && !body ? <p>{t("pastor.preparing")}</p> : null}

      {body ? (
        <div className="pastor-verse__body">
          <span className="tag-chip">
            {body.pick === "outside"
              ? t("pastor.origin.aiSuggestion")
              : t("pastor.origin.fromList")}
          </span>

          {referenceLabel ? (
            <div className="pastor-verse__reference">
              <strong>{referenceLabel}</strong>
              {resolvedText ? <small>{TRANSLATION_LABELS[resolvedText.translation]}</small> : null}
            </div>
          ) : (
            <p className="empty-copy">{t("pastor.emptyCatalog")}</p>
          )}

          {resolvedText ? (
            <blockquote className="pastor-verse__quote">{resolvedText.text}</blockquote>
          ) : null}

          {resolvedText && TRANSLATION_NOTICES[resolvedText.translation] ? (
            <small className="pastor-verse__notice">
              {TRANSLATION_NOTICES[resolvedText.translation]}
            </small>
          ) : null}

          {showDistinctTitle ? <h3 className="pastor-verse__title">{distinctTitle}</h3> : null}
          <p>{body.explanation}</p>

          {body.practice ? (
            <p className="pastor-verse__practice">
              <strong>{t("pastor.practice")}</strong> {body.practice}
            </p>
          ) : null}

          <div className="pastor-verse__chips">
            {principle ? <span className="tag-chip">{principle}</span> : null}
            <span className="tag-chip">{t(`pastor.intent.${body.intent}`)}</span>
          </div>

          {canAddToCatalog ? (
            <div className="section-actions pastor-verse__add-to-catalog">
              <button
                className="button"
                type="button"
                disabled={addingToCatalog || addedToCatalog}
                onClick={onAddToCatalog}
              >
                {addedToCatalog
                  ? t("pastor.addedToList")
                  : addingToCatalog
                    ? t("pastor.addingToList")
                    : t("pastor.addToList")}
              </button>
              {addToCatalogError ? (
                <small className="coach-card__warning">{addToCatalogError}</small>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {result?.warning ? (
        <small className="coach-card__warning">
          {tCoach("warningFallbackPrefix", { warning: result.warning })}
        </small>
      ) : null}
      {result?.warning && !loading && !regenerating ? (
        <AiRetry settings={settings} onRetry={onRetryWith} />
      ) : null}

      <div className="section-actions coach-pulse__actions">
        <button
          className="button"
          type="button"
          disabled={!aiConfigured || loading || regenerating}
          title={disabledReason ?? undefined}
          onClick={onRegenerate}
        >
          {regenerating ? t("pastor.regenerating") : t("pastor.regenerate")}
        </button>
        {disabledReason ? <small className="coach-card__warning">{disabledReason}</small> : null}
      </div>
    </section>
  );
};
