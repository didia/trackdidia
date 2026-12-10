import { useTranslation } from "react-i18next";
import { formatZonedTime } from "../../domain/time-allocation/timezone";
import type {
  DayProposal,
  ProposedBlock,
  ReviewItem,
  ScreenItem,
  SlotOverride,
  TimeAllocationRuleInput,
  TimeEntryEvidence,
} from "../../domain/time-allocation/types";
import { CorrectionControls } from "./CorrectionControls";
import { matchersFor, type TargetOption, targetValue } from "./corrections";
import { formatMinutes, formatRange, formatSeconds, type Names, targetLabel } from "./format";

export type CorrectLine = (
  slotStarts: readonly string[],
  override: SlotOverride,
  rule: TimeAllocationRuleInput | null,
) => void;

interface ViewProps {
  proposal: DayProposal;
  names: Names;
  options: readonly TargetOption[];
  onCorrect: CorrectLine;
}

const EVIDENCE_KEYS: (keyof TimeEntryEvidence)[] = [
  "apps",
  "domains",
  "titles",
  "channels",
  "repos",
  "files",
  "commits",
];

const Evidence = ({ evidence }: { evidence: TimeEntryEvidence }) => {
  const { t } = useTranslation("timeAllocation");
  return (
    <details className="allocation-evidence">
      <summary>{t("blocks.evidence")}</summary>
      <dl>
        {EVIDENCE_KEYS.filter((key) => evidence[key].length > 0).map((key) => (
          <div key={key}>
            <dt>{t(`blocks.${key}`)}</dt>
            <dd>
              <ul>
                {evidence[key].map((value) => (
                  <li key={value}>{value}</li>
                ))}
              </ul>
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
};

const OnScreen = ({ items }: { items: readonly ScreenItem[] }) => {
  const { t } = useTranslation("timeAllocation");
  return (
    <div className="allocation-screen">
      <span className="allocation-screen__label">{t("review.onScreen")}</span>
      <ul>
        {items.map((item) => (
          <li key={JSON.stringify([item.app, item.domain, item.title])}>
            <strong>{item.domain ?? item.app}</strong>
            {" — "}
            {item.title ?? t("blocks.noTitle")}
            {item.channel && !item.isDirectMessage ? ` · #${item.channel}` : ""}
            {item.isDirectMessage ? ` · ${t("blocks.directMessage")}` : ""}
            {item.repo ? ` · ${item.repo}` : ""}
            <span className="allocation-screen__time">{formatSeconds(item.seconds)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

const ReviewLine = ({
  item,
  proposal,
  names,
  options,
  onCorrect,
}: ViewProps & { item: ReviewItem }) => {
  const { t } = useTranslation("timeAllocation");
  const time = formatRange(item.startAt, item.endAt, proposal.timeZone);
  const suggestion = item.suggestion;

  return (
    <li className="allocation-line allocation-line--review">
      <div className="allocation-line__head">
        <strong>{time}</strong>
        <span className="tag-chip">{formatMinutes(item.minutes)}</span>
      </div>
      <OnScreen items={item.onScreen} />
      <p className="allocation-line__why">
        {suggestion ? (
          <>
            {suggestion.target
              ? t("review.suggestion", { target: targetLabel(names, suggestion.target) })
              : t("review.suggestIgnore")}
            {" · "}
            {t(`reason.${suggestion.reason}`)}
            {suggestion.detail ? ` (${suggestion.detail})` : ""}
            {" · "}
            {t(`confidence.${suggestion.confidence}`)}
          </>
        ) : (
          t("review.noSuggestion")
        )}
      </p>
      {suggestion ? (
        <div className="form-actions">
          <button
            className="button button--primary"
            type="button"
            onClick={() =>
              onCorrect(
                item.slotStarts,
                suggestion.target ? { kind: "assign", ...suggestion.target } : { kind: "ignore" },
                null,
              )
            }
          >
            {t("review.accept")}
          </button>
        </div>
      ) : null}
      <CorrectionControls
        time={time}
        value=""
        options={options}
        matchers={matchersFor(item)}
        onCorrect={(override, rule) => onCorrect(item.slotStarts, override, rule)}
      />
    </li>
  );
};

const BlockLine = ({
  block,
  proposal,
  names,
  options,
  onCorrect,
}: ViewProps & { block: ProposedBlock }) => {
  const { t } = useTranslation("timeAllocation");
  const time = formatRange(block.startAt, block.endAt, proposal.timeZone);
  const current = targetValue(block);
  const value = options.some((option) => option.value === current)
    ? current
    : block.projectId
      ? `p:${block.projectId}`
      : "";

  return (
    <li className={`allocation-line allocation-line--${block.confidence}`}>
      <div className="allocation-line__head">
        <strong>{time}</strong>
        <span className="tag-chip">{formatMinutes(block.minutes)}</span>
        <span className="allocation-line__target">{targetLabel(names, block)}</span>
        <span className={`allocation-confidence allocation-confidence--${block.confidence}`}>
          {t(`confidence.${block.confidence}`)}
        </span>
      </div>
      <p className="allocation-line__why">
        {block.reasons
          .map(
            (item) =>
              `${t(`reason.${item.reason}`)}${item.detail ? ` (${item.detail})` : ""} ${formatMinutes(item.minutes)}`,
          )
          .join(" · ")}
      </p>
      <Evidence evidence={block.evidence} />
      <CorrectionControls
        key={`${block.id}:${value}`}
        time={time}
        value={value}
        options={options}
        matchers={matchersFor(block)}
        onCorrect={(override, rule) => onCorrect(block.slotStarts, override, rule)}
      />
    </li>
  );
};

/** Review items first: they are what needs the user. Then totals, blocks and what was ignored. */
export const DayProposalView = (props: ViewProps) => {
  const { t } = useTranslation("timeAllocation");
  const { proposal, names, onCorrect } = props;
  const { reconciliation } = proposal;
  const ignoredMinutes = proposal.ignored.reduce((sum, run) => sum + run.minutes, 0);
  const figures = [
    ["imported", reconciliation.importedSeconds],
    ["assigned", reconciliation.assignedSeconds],
    ["toCheck", reconciliation.reviewSeconds],
    ["ignored", reconciliation.ignoredSeconds],
    ["confirmed", reconciliation.confirmedSeconds],
    ["idle", reconciliation.idleSeconds],
  ] as const;

  return (
    <div className="allocation-day">
      <div className="status-grid">
        {figures.map(([key, seconds]) => (
          <article key={key} className="status-card">
            <span>{t(`day.${key}`)}</span>
            <strong>{formatSeconds(seconds)}</strong>
          </article>
        ))}
      </div>

      <section className="allocation-review" aria-label={t("review.title")}>
        <h3>{t("review.title")}</h3>
        <p className="muted-copy">{t("review.subtitle")}</p>
        {proposal.review.length === 0 ? (
          <p className="empty-copy">{t("review.empty")}</p>
        ) : (
          <ul className="allocation-lines">
            {proposal.review.map((item) => (
              <ReviewLine key={item.id} item={item} {...props} />
            ))}
          </ul>
        )}
      </section>

      <section aria-label={t("totals.title")}>
        <h3>{t("totals.title")}</h3>
        {proposal.totals.length === 0 ? (
          <p className="empty-copy">{t("totals.empty")}</p>
        ) : (
          <ul className="allocation-totals">
            {proposal.totals.map((total) => (
              <li key={total.key}>
                <span>{targetLabel(names, total)}</span>
                <strong>{formatMinutes(total.minutes)}</strong>
                <span className="muted-copy">
                  {t("totals.tracked", { duration: formatSeconds(total.trackedSeconds) })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={t("blocks.title")}>
        <h3>{t("blocks.title")}</h3>
        {proposal.blocks.length === 0 ? (
          <p className="empty-copy">{t("blocks.empty")}</p>
        ) : (
          <ul className="allocation-lines">
            {proposal.blocks.map((block) => (
              <BlockLine key={block.id} block={block} {...props} />
            ))}
          </ul>
        )}
      </section>

      {proposal.ignored.length > 0 ? (
        <details className="allocation-ignored">
          <summary>{t("ignored.title", { duration: formatMinutes(ignoredMinutes) })}</summary>
          <ul className="allocation-lines">
            {proposal.ignored.map((run) => {
              const time = `${formatZonedTime(run.startAt, proposal.timeZone)} – ${formatZonedTime(run.endAt, proposal.timeZone)}`;
              return (
                <li key={run.id} className="allocation-line">
                  <div className="allocation-line__head">
                    <strong>{time}</strong>
                    <span className="tag-chip">{formatMinutes(run.minutes)}</span>
                    <span>{t(`ignored.${run.reason}`)}</span>
                    {run.detail ? <span className="muted-copy">{run.detail}</span> : null}
                  </div>
                  <OnScreen items={run.onScreen} />
                  <CorrectionControls
                    time={time}
                    value=""
                    options={props.options}
                    matchers={matchersFor({ ...run, suggestion: null })}
                    onCorrect={(override, rule) => onCorrect(run.slotStarts, override, rule)}
                  />
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
};
