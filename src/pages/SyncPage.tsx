import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";
import {
  describeIssue,
  folderLabel,
  keyedIssues,
  persistentKindOf,
} from "../components/sync/describe-issue";
import { SyncErrorMessage } from "../components/sync/SyncErrorMessage";
import { formatDateTimeShort } from "../lib/date";
import type { PeerStatus, PullReport, SyncIssue } from "../lib/sync/engine-types";
import { backfillPercent } from "../lib/sync/backfill-driver";
import { isSyncPageEnabled } from "../lib/sync/gate";

const shortId = (deviceId: string): string => deviceId.replace(/^dev:/, "").slice(0, 8);

const timeOf = (ms: number): string => formatDateTimeShort(new Date(ms).toISOString());

const conflictTitles = new Map<string, string>(
  Object.entries({
    terminal_divergence: "Décisions différentes",
    name_collision: "Nom déjà utilisé",
    overwritten_edit: "Modification remplacée",
    orphaned_child: "Élément associé indisponible",
    pending_collision: "Éléments en attente en double",
  }),
);
const conflictTitle = (kind: string): string =>
  conflictTitles.get(kind) ?? "Conflit de synchronisation";

const conflictValues = new Map<string, string>(
  Object.entries({
    completed: "Terminée",
    cancelled: "Annulée",
    accepted: "Acceptée",
    dismissed: "Écartée",
    expired: "Expirée",
    corrected: "Corrigée",
  }),
);

const conflictValue = (value: unknown): string => {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return conflictValues.get(value) ?? value;
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) return value.map(conflictValue).join(", ");
  const record = value as Record<string, unknown>;
  for (const key of ["status", "outcome", "name", "value"]) {
    if (record[key] !== undefined) return conflictValue(record[key]);
  }
  const values = Object.entries(record)
    .filter(([key]) => !/clock|hlc|(^|_)id$/.test(key))
    .map(([, item]) => conflictValue(item));
  return values.length ? values.join(" · ") : "Voir les détails techniques";
};

const IssueItem = ({ issue }: { issue: SyncIssue }) => {
  const { t } = useTranslation("sync");
  const described = describeIssue(t, issue);
  return (
    <li className={`sync-issue sync-issue--${issue.severity}`}>
      <strong>{t(`page.issues.severity.${issue.severity}`)}</strong>
      {described.title ? <> — {described.title}. </> : " — "}
      {described.body}
      <details>
        <summary>{t("page.issues.technical")}</summary>
        <code>{issue.message}</code>
      </details>
    </li>
  );
};

const PeerRow = ({
  peer,
  onApprove,
  approving,
  onConfirm,
  onCancel,
  disabled,
  haltedForBackup,
}: {
  peer: PeerStatus;
  /** The last pull stopped this peer's merge because the required safety backup could not be made. */
  haltedForBackup: boolean;
  onApprove: () => void;
  approving: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  disabled: boolean;
}) => {
  const { t } = useTranslation("sync");
  const unknown = t("page.peers.unknownValue");
  return (
    <tr>
      <th scope="row">
        {peer.peerName || peer.peerId}
        <br />
        <small>{shortId(peer.peerId)}</small>
      </th>
      <td>{peer.lastSyncedAt ? formatDateTimeShort(peer.lastSyncedAt) : t("page.peers.never")}</td>
      <td>
        {peer.appVersion !== null && peer.schemaVersion !== null
          ? t("page.peers.versionValue", { app: peer.appVersion, schema: peer.schemaVersion })
          : unknown}
      </td>
      <td>{peer.profile ?? unknown}</td>
      <td>{t(`page.peerState.${peer.state}`)}</td>
      <td>
        {peer.state === "pending" ? (
          t("page.peers.pendingDetail")
        ) : peer.state === "error" && haltedForBackup ? (
          <>
            {t("page.peers.haltedBackup")}{" "}
            <Link to="/parametres?section=sauvegarde">{t("page.gate.settingsLink")}</Link>
          </>
        ) : (
          peer.message
        )}
        {peer.state === "stale" ? (
          <div className="sync-stale">
            <p>{t("page.stale.warning", { name: peer.peerName || shortId(peer.peerId) })}</p>
            {approving ? (
              <div className="form-actions">
                <button
                  className="button button--primary"
                  type="button"
                  disabled={disabled}
                  onClick={onConfirm}
                >
                  {t("page.stale.confirm", { name: peer.peerName || shortId(peer.peerId) })}
                </button>
                <button className="button" type="button" onClick={onCancel}>
                  {t("page.stale.cancel")}
                </button>
              </div>
            ) : (
              <button className="button" type="button" disabled={disabled} onClick={onApprove}>
                {t("page.stale.approve", { name: peer.peerName || shortId(peer.peerId) })}
              </button>
            )}
          </div>
        ) : null}
      </td>
    </tr>
  );
};

const PullSummary = ({ pull }: { pull: PullReport }) => {
  const { t } = useTranslation("sync");
  const skipped = pull.peers.filter((peer) => peer.status !== "ok");
  const skewed = pull.peers.filter((peer) => peer.clockSkewMs !== undefined);
  return (
    <div>
      <h4>{t("page.last.pull")}</h4>
      {pull.totals.bundlesApplied === 0 ? (
        <p>{t("page.last.noBundles")}</p>
      ) : (
        <p>
          {t("page.last.totals", {
            bundles: pull.totals.bundlesApplied,
            applied: pull.totals.applied,
            skipped: pull.totals.skipped,
            tombstones: pull.totals.tombstonesApplied,
            conflicts: pull.totals.conflictsLogged,
          })}
        </p>
      )}
      {pull.complete ? null : <p>{t("page.last.incomplete", { count: pull.remaining.length })}</p>}
      {pull.peers
        .flatMap((peer) => peer.domains)
        .filter((result) => result.chunks !== undefined)
        .map((result, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is rebuilt whole, never reordered
          <p key={`chunks:${result.domain}:${index}`}>
            {result.outcome === "deferred"
              ? t("page.last.partial", {
                  domain: t(`page.domain.${result.domain as "gtd"}`),
                  done: result.chunks?.applied ?? 0,
                  total: result.chunks?.total ?? 0,
                })
              : t("page.last.chunks", {
                  domain: t(`page.domain.${result.domain as "gtd"}`),
                  count: result.chunks?.total ?? 0,
                  ms: Math.round(result.chunks?.maxMs ?? 0),
                })}
          </p>
        ))}
      <p>
        <strong>{t("page.last.backup.title")} : </strong>
        {pull.safetyBackup.status === "taken" && pull.safetyBackup.path
          ? t("page.last.backup.taken", { path: pull.safetyBackup.path })
          : pull.safetyBackup.status === "taken"
            ? t("page.last.backup.takenNoPath")
            : t(`page.last.backup.${pull.safetyBackup.status}`)}
      </p>
      {skipped.length > 0 ? (
        <>
          <h5>{t("page.last.skippedPeers")}</h5>
          <ul>
            {skipped.map((peer) => (
              <li key={`${peer.transport}:${peer.peerId || peer.peerName}`}>
                {t(`page.last.skipped.${peer.status as "update_required"}`, {
                  name: peer.peerName || shortId(peer.peerId),
                })}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {skewed.length > 0 ? (
        <ul>
          {skewed.map((peer) => (
            <li key={`skew:${peer.transport}:${peer.peerId}`}>
              {t("page.last.skew", { name: peer.peerName || shortId(peer.peerId) })}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
};

export const SyncPage = () => {
  const { t } = useTranslation("sync");
  const { sync, settings, debugEnabled, browserPreview } = useAppContext();
  const [rename, setRename] = useState<Map<string, string>>(() => new Map());
  const [confirmConflict, setConfirmConflict] = useState<{
    id: string;
    side: "local" | "remote";
  } | null>(null);
  const [approving, setApproving] = useState<string | null>(null);
  const open = isSyncPageEnabled(debugEnabled, settings) && sync.supported && !browserPreview;
  const busy = sync.phase !== "idle";

  // Also while sync is not turned on yet: an enable that was interrupted (the app quit during the
  // first pass) left a stored backfill that this page offers to resume.
  const reachable = sync.supported && !browserPreview;
  const { refresh } = sync;
  useEffect(() => {
    if (reachable) void refresh();
  }, [reachable, open, refresh]);

  const header = (actions?: React.ReactNode) => (
    <PageHeader
      eyebrow={t("page.eyebrow")}
      title={t("page.title")}
      copy={t("page.copy")}
      actions={actions}
    />
  );

  if (browserPreview || !sync.supported) {
    return (
      <div className="page">
        {header()}
        <div className="banner" role="status">
          {t("page.gate.preview")}
        </div>
      </div>
    );
  }
  if (!settings.multiDeviceSyncEnabled) {
    return (
      <div className="page">
        {header()}
        <div className="banner" role="status">
          {t("page.gate.disabled")}{" "}
          <Link to="/parametres?section=sauvegarde">{t("page.gate.settingsLink")}</Link>
        </div>
        {sync.backfill ? (
          <div className="banner" role="status">
            <strong>{t("page.backfill.title")}</strong>
            <p>{t("page.backfill.body", { percent: sync.backfill.percent })}</p>
            <button
              className="button button--primary"
              type="button"
              disabled={busy}
              onClick={() => void sync.resumeBackfill()}
            >
              {sync.phase === "resuming" || sync.phase === "enabling"
                ? t("page.backfill.resuming")
                : t("page.backfill.resume")}
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  const status = sync.status;
  const allIssues = status?.issues ?? [];
  const persistent = allIssues.filter((issue) => persistentKindOf(issue) !== null);
  const ordinary = allIssues.filter((issue) => persistentKindOf(issue) === null);
  // Issues of the last run the engine status does not carry (it leaves out notes): the pull's and the
  // publish's, including informational ones such as a publish replaced by a newer one.
  const runIssues = [
    ...(sync.run?.report?.pull.issues ?? []),
    ...(sync.run?.report?.publish.issues ?? []),
  ].filter((issue) => !allIssues.includes(issue));
  const syncingNow = sync.phase === "syncing";
  // Peers whose merge the last pull never started because the safety backup could not be made.
  const haltedPeerIds = new Set(
    (status?.lastPull?.peers ?? [])
      .filter((peer) => peer.domains.some((domain) => domain.outcome === "halted"))
      .map((peer) => peer.peerId),
  );

  return (
    <div className="page">
      {header(
        <>
          <button
            className="button button--primary"
            type="button"
            disabled={busy || sync.setupError?.code === "unsupported_profile"}
            onClick={() => void sync.syncNow()}
          >
            {syncingNow ? t("page.syncing") : t("page.syncNow")}
          </button>
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={() => void sync.refresh()}
          >
            {t("page.refresh")}
          </button>
        </>,
      )}

      <div className="banner" role="note">
        {t("page.automaticNote")}
      </div>

      {sync.setupError ? (
        <div className="banner banner--danger" role="alert">
          <SyncErrorMessage error={sync.setupError} />
        </div>
      ) : null}

      {persistent.length > 0 ? (
        <div className="banner banner--danger" role="alert">
          <ul>
            {keyedIssues(persistent).map(({ key, issue }) => (
              <IssueItem key={key} issue={issue} />
            ))}
          </ul>
        </div>
      ) : null}

      {status === null && sync.phase === "checking" ? (
        <p role="status">{t("page.loading")}</p>
      ) : null}

      {status !== null && !status.backfill.complete ? (
        <div className="banner" role="status">
          <strong>{t("page.backfill.title")}</strong>
          <p>
            {t("page.backfill.body", {
              percent: sync.backfill?.percent ?? backfillPercent(status.backfill.progress, false),
            })}
          </p>
          <button
            className="button button--primary"
            type="button"
            disabled={busy}
            onClick={() => void sync.resumeBackfill()}
          >
            {sync.phase === "resuming" ? t("page.backfill.resuming") : t("page.backfill.resume")}
          </button>
        </div>
      ) : null}

      {status !== null && !status.ready && status.backfill.complete ? (
        <div className="banner" role="status">
          {t("page.notReady")}
        </div>
      ) : null}

      {status !== null ? (
        <>
          <SectionCard title={t("page.summary.title")}>
            <p role="status">
              {status.pendingChanges > 0
                ? t("page.summary.pending", { count: status.pendingChanges })
                : t("page.summary.pendingNone")}
            </p>
          </SectionCard>

          <SectionCard title={t("page.peers.title")}>
            {status.peers.length === 0 ? (
              <p className="muted-copy">{t("page.peers.empty")}</p>
            ) : (
              <table className="analytics-table">
                <caption className="visually-hidden">{t("page.peers.caption")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("page.peers.name")}</th>
                    <th scope="col">{t("page.peers.lastSync")}</th>
                    <th scope="col">{t("page.peers.version")}</th>
                    <th scope="col">{t("page.peers.profile")}</th>
                    <th scope="col">{t("page.peers.state")}</th>
                    <th scope="col">{t("page.peers.detail")}</th>
                  </tr>
                </thead>
                <tbody>
                  {status.peers.map((peer) => (
                    <PeerRow
                      key={peer.peerId}
                      peer={peer}
                      approving={approving === peer.peerId}
                      disabled={busy}
                      haltedForBackup={haltedPeerIds.has(peer.peerId)}
                      onApprove={() => setApproving(peer.peerId)}
                      onCancel={() => setApproving(null)}
                      onConfirm={() => {
                        setApproving(null);
                        void sync.syncNow({ approveStalePeers: [peer.peerId] });
                      }}
                    />
                  ))}
                </tbody>
              </table>
            )}
            {sync.ignored.map((folder) => (
              <details key={folder.transport}>
                <summary>
                  {folderLabel(t, folder.transport)} — {folder.entries.length}
                </summary>
                <ul>
                  {folder.entries.map((entry) => (
                    <li key={entry.path}>
                      <code>{entry.path}</code> — {entry.reason}
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </SectionCard>
        </>
      ) : null}

      <SectionCard title="Conflits et modifications remplacées">
        {sync.conflicts.filter((conflict) => !conflict.resolvedAt).length === 0 ? (
          <p>Aucun conflit en attente.</p>
        ) : (
          <ul>
            {sync.conflicts
              .filter((conflict) => !conflict.resolvedAt)
              .map((conflict) => (
                <li key={conflict.id}>
                  <strong>{conflictTitle(conflict.kind)}</strong>
                  <p>
                    Valeur locale : <span>{conflictValue(conflict.local)}</span>
                  </p>
                  <p>
                    Valeur reçue : <span>{conflictValue(conflict.remote)}</span>
                  </p>
                  <details>
                    <summary>Détails techniques</summary>
                    <code>
                      {conflict.entityType} / {conflict.entityId}
                    </code>
                    <pre>
                      {JSON.stringify({ local: conflict.local, remote: conflict.remote }, null, 2)}
                    </pre>
                  </details>
                  {conflict.kind === "terminal_divergence" ? (
                    confirmConflict?.id === conflict.id ? (
                      <div role="alert">
                        <p>
                          Confirmer le choix de la valeur{" "}
                          {confirmConflict.side === "local" ? "locale" : "reçue"} ?
                        </p>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            void sync.resolveConflict(conflict.id, {
                              action: "choose",
                              side: confirmConflict.side,
                            });
                            setConfirmConflict(null);
                          }}
                        >
                          Confirmer
                        </button>
                        <button type="button" onClick={() => setConfirmConflict(null)}>
                          Annuler
                        </button>
                      </div>
                    ) : (
                      <div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmConflict({ id: conflict.id, side: "local" })}
                        >
                          Choisir : {conflictValue(conflict.local)} (cet ordinateur)
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmConflict({ id: conflict.id, side: "remote" })}
                        >
                          Choisir : {conflictValue(conflict.remote)} (reçue)
                        </button>
                      </div>
                    )
                  ) : conflict.kind === "name_collision" ? (
                    <div>
                      <label>
                        Nouveau nom{" "}
                        <input
                          value={rename.get(conflict.id) ?? ""}
                          onChange={(event) => {
                            const name = event.target.value;
                            setRename((current) => new Map(current).set(conflict.id, name));
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        disabled={busy || !(rename.get(conflict.id) ?? "").trim()}
                        onClick={() =>
                          void sync.resolveConflict(conflict.id, {
                            action: "rename",
                            name: (rename.get(conflict.id) ?? "").trim(),
                          })
                        }
                      >
                        Renommer et résoudre
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void sync.resolveConflict(conflict.id, { action: "dismiss" })}
                    >
                      J’ai pris connaissance
                    </button>
                  )}
                </li>
              ))}
          </ul>
        )}
      </SectionCard>

      {sync.conflicts.some((conflict) => conflict.resolvedAt) ? (
        <details>
          <summary>Historique des conflits résolus</summary>
          <ul>
            {sync.conflicts
              .filter((conflict) => conflict.resolvedAt)
              .map((conflict) => (
                <li key={conflict.id}>
                  <strong>{conflictTitle(conflict.kind)}</strong>
                  <p>
                    Valeur locale : <span>{conflictValue(conflict.local)}</span>
                  </p>
                  <p>
                    Valeur reçue : <span>{conflictValue(conflict.remote)}</span>
                  </p>
                  <details>
                    <summary>Détails techniques</summary>
                    <code>
                      {conflict.entityType} / {conflict.entityId}
                    </code>
                    <pre>
                      {JSON.stringify(
                        {
                          local: conflict.local,
                          remote: conflict.remote,
                          resolution: conflict.resolution,
                        },
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                </li>
              ))}
          </ul>
        </details>
      ) : null}

      <SectionCard title={t("page.last.title")}>
        {sync.run === null ? (
          <p className="muted-copy">{t("page.last.none")}</p>
        ) : (
          <div role="status">
            <p>{t("page.last.finishedAt", { time: timeOf(sync.run.finishedAtMs) })}</p>
            {sync.run.error ? (
              <p role="alert">
                {t("page.last.failed")} <SyncErrorMessage error={sync.run.error} />
              </p>
            ) : null}
            {sync.run.report ? (
              <>
                <PullSummary pull={sync.run.report.pull} />
                <h4>{t("page.last.publish")}</h4>
                <ul>
                  {sync.run.report.publish.domains.map((result) => (
                    <li key={result.domain}>
                      {t(`page.last.published.${result.outcome}`, {
                        domain: t(`page.domain.${result.domain}`),
                        generation: result.generation ?? "",
                      })}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        )}
      </SectionCard>

      {ordinary.length + runIssues.length > 0 ? (
        <SectionCard title={t("page.issues.title")}>
          <ul>
            {keyedIssues([...ordinary, ...runIssues]).map(({ key, issue }) => (
              <IssueItem key={key} issue={issue} />
            ))}
          </ul>
        </SectionCard>
      ) : status !== null ? (
        <p className="muted-copy">{t("page.issues.none")}</p>
      ) : null}
    </div>
  );
};
