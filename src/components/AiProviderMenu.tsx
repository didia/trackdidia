import { type KeyboardEvent, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useOptionalAppContext } from "../app/app-context";
import { AI_PROVIDER_CHOICES, useAiProviderStates } from "../app/use-ai-provider-states";
import type { AiProviderId, AppSettings } from "../domain/types";
import { aiProviderOfModel } from "../lib/ai/analytics/cost";
import { AI_PROVIDER_NAMES } from "../lib/ai/gateway";
import type { SurfaceSource } from "../lib/ai/structured-generation";

/** The work computer has no AI settings, and there is nothing to choose with AI off. */
const useCanChooseAi = (settings: AppSettings) => {
  const app = useOptionalAppContext();
  return app && app.deviceProfile === "personal" && settings.aiEnabled ? app : null;
};

/** A button and the list it opens, in the flow of the card. Escape closes it. */
const useDisclosure = () => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (open && event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  };
  const trigger = {
    ref: triggerRef,
    type: "button" as const,
    "aria-expanded": open,
    "aria-controls": open ? listId : undefined,
    onClick: () => setOpen((current) => !current),
    onKeyDown,
  };
  return { open, listId, trigger, close, onKeyDown };
};

interface ProviderChoicesProps {
  id: string;
  settings: AppSettings;
  choices: readonly AiProviderId[];
  /** The one in use, when choosing changes it. */
  current?: AiProviderId;
  onPick: (provider: AiProviderId) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

/** Mounted only while open, so the tools are asked for their state only then. */
const ProviderChoices = ({
  id,
  settings,
  choices,
  current,
  onPick,
  onKeyDown,
}: ProviderChoicesProps) => {
  const { t } = useTranslation("coach");
  const { t: tSettings } = useTranslation("settings");
  const { states } = useAiProviderStates(settings);

  return (
    <ul className="ai-choices" id={id}>
      {choices.map((choice) => (
        <li key={choice}>
          <button
            className="ai-choices__choice"
            type="button"
            aria-pressed={current === undefined ? undefined : current === choice}
            disabled={states[choice] !== "ready"}
            onClick={() => onPick(choice)}
            onKeyDown={onKeyDown}
          >
            <strong>{AI_PROVIDER_NAMES[choice]}</strong>
            <span>
              {tSettings(`provider.state.${states[choice]}`)} · {t(`providerMenu.to.${choice}`)}
            </span>
          </button>
          {states[choice] !== "ready" && states[choice] !== "checking" ? (
            <Link to="/parametres?section=ia" onKeyDown={onKeyDown}>
              {t("providerMenu.settings", { name: AI_PROVIDER_NAMES[choice] })}
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
};

interface AiCardHeaderProps {
  title: string;
  settings: AppSettings;
  /** The answer on screen, when there is one. */
  result?: { source: SurfaceSource; message?: { model: string } | null } | null;
  /** Shown instead of the choice while the first answer is on its way. */
  loadingLabel?: string | null;
}

/** A card's title and where its answer came from. That label opens the choice of AI. */
export const AiCardHeader = ({ title, settings, result, loadingLabel }: AiCardHeaderProps) => {
  const { t } = useTranslation("coach");
  const { t: tSettings } = useTranslation("settings");
  const app = useCanChooseAi(settings);
  const { open, listId, trigger, close, onKeyDown } = useDisclosure();
  /** What the last choice made here gave: the provider saved, or that saving failed. */
  const [picked, setPicked] = useState<AiProviderId | "failed" | null>(null);
  // Another card or Settings may have changed it since: an old confirmation would be wrong.
  const confirmation =
    picked === "failed"
      ? tSettings("provider.saveFailed")
      : picked === settings.aiProvider
        ? t("providerMenu.switched", { name: AI_PROVIDER_NAMES[picked] })
        : "";

  const label = result
    ? t(`source.${result.source}`, {
        // Who wrote this answer, which a later switch does not change.
        name: AI_PROVIDER_NAMES[
          aiProviderOfModel(result.message?.model ?? "") ?? settings.aiProvider
        ],
      })
    : (loadingLabel ?? null);
  const choosable = app !== null && (result != null || !loadingLabel);

  const pick = async (provider: AiProviderId) => {
    if (!app || provider === settings.aiProvider) {
      close();
      return;
    }
    setPicked(null);
    try {
      await app.updateSettings((current) => ({ ...current, aiProvider: provider }));
      setPicked(provider);
      close();
    } catch {
      setPicked("failed");
    }
  };

  return (
    <>
      <div className="coach-card__label">
        <span>{title}</span>
        {choosable ? (
          <button
            {...trigger}
            className="ai-source"
            aria-label={t("providerMenu.change", {
              label:
                label ?? t("providerMenu.next", { name: AI_PROVIDER_NAMES[settings.aiProvider] }),
            })}
          >
            {label ?? t("providerMenu.next", { name: AI_PROVIDER_NAMES[settings.aiProvider] })}
          </button>
        ) : label ? (
          <small>{label}</small>
        ) : null}
      </div>
      {choosable && open ? (
        <ProviderChoices
          id={listId}
          settings={settings}
          choices={AI_PROVIDER_CHOICES}
          current={settings.aiProvider}
          onPick={(provider) => void pick(provider)}
          onKeyDown={onKeyDown}
        />
      ) : null}
      {/* Always there, so that the confirmation is announced. */}
      {app ? (
        <output className={picked === "failed" ? "field-error" : "ai-choices__status"}>
          {confirmation}
        </output>
      ) : null}
    </>
  );
};

interface AiRetryProps {
  settings: AppSettings;
  onRetry: (provider: AiProviderId) => void;
}

/** Runs this one request with another AI. The saved choice stays as it is. */
export const AiRetry = ({ settings, onRetry }: AiRetryProps) => {
  const { t } = useTranslation("coach");
  const app = useCanChooseAi(settings);
  const { open, listId, trigger, close, onKeyDown } = useDisclosure();

  if (!app) {
    return null;
  }

  return (
    <div className="ai-retry">
      <button {...trigger} className="button button--ghost">
        {t("providerMenu.retry")}
      </button>
      {open ? (
        <ProviderChoices
          id={listId}
          settings={settings}
          choices={AI_PROVIDER_CHOICES.filter((choice) => choice !== settings.aiProvider)}
          onPick={(provider) => {
            close();
            onRetry(provider);
          }}
          onKeyDown={onKeyDown}
        />
      ) : null}
    </div>
  );
};
