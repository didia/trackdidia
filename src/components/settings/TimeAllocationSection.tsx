import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import {
  isDayCount,
  MAX_EVIDENCE_RETENTION_DAYS,
  MAX_GIT_REPOS,
  MAX_RECENT_DAYS,
} from "../../domain/settings";
import { isValidTimeZone } from "../../domain/time-allocation/timezone";
import type { AppSettings } from "../../domain/types";
import { SectionCard } from "../SectionCard";
import { useSectionSave } from "./useSectionSave";

const parseDays = (value: string, max: number): number | null => {
  const parsed = value.trim() === "" ? Number.NaN : Number(value);
  return isDayCount(parsed, max) ? parsed : null;
};

/** Settings of "Remplir ma journée". Only fields edited here are written. */
export const TimeAllocationSection = () => {
  const { t } = useTranslation("settings");
  const { settings, updateSettings, browserPreview, deviceProfile } = useAppContext();
  const [timeZone, setTimeZone] = useState(settings.timeAllocationTimeZone);
  const [recentDays, setRecentDays] = useState(String(settings.timeAllocationRecentDays));
  const [retention, setRetention] = useState(String(settings.timeAllocationEvidenceRetentionDays));
  const [repos, setRepos] = useState(settings.timeAllocationGitRepos);
  const [repoDraft, setRepoDraft] = useState("");
  const [aiEnabled, setAiEnabled] = useState(settings.timeAllocationAiEnabled);
  const [apiKey, setApiKey] = useState(settings.rescuetimeApiKey);
  const [folderError, setFolderError] = useState("");
  // The key has its own section on a personal device; a work device only has this one.
  const showKey = deviceProfile !== "personal";

  const addRepo = (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    setRepos((current) =>
      current.includes(trimmed) ? current : [...current, trimmed].slice(0, MAX_GIT_REPOS),
    );
  };

  const save = useSectionSave(async () => {
    if (!isValidTimeZone(timeZone.trim())) {
      throw new Error(t("timeAllocation.timeZoneInvalid"));
    }
    const recent = parseDays(recentDays, MAX_RECENT_DAYS);
    const kept = parseDays(retention, MAX_EVIDENCE_RETENTION_DAYS);
    if (recent === null || kept === null) {
      throw new Error(t("timeAllocation.daysInvalid"));
    }
    const patch: Partial<AppSettings> = {
      timeAllocationTimeZone: timeZone.trim(),
      timeAllocationRecentDays: recent,
      timeAllocationEvidenceRetentionDays: kept,
      timeAllocationGitRepos: repos,
      timeAllocationAiEnabled: aiEnabled,
      ...(showKey ? { rescuetimeApiKey: apiKey.trim() } : {}),
    };
    await updateSettings((current) => ({ ...current, ...patch }));
  });

  const chooseFolder = async () => {
    setFolderError("");
    try {
      const selected = await open({ directory: true, multiple: false });
      if (selected && !Array.isArray(selected)) addRepo(selected);
    } catch {
      setFolderError(t("timeAllocation.folderError"));
    }
  };

  return (
    <SectionCard title={t("timeAllocation.title")} subtitle={t("timeAllocation.subtitle")}>
      {save.message ? <div className="banner">{save.message}</div> : null}
      {folderError ? <div className="banner">{folderError}</div> : null}

      <div className="settings-form">
        {showKey ? (
          <label>
            <span>{t("timeAllocation.apiKey")}</span>
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </label>
        ) : null}
        <label>
          <span>{t("timeAllocation.timeZone")}</span>
          <input value={timeZone} onChange={(event) => setTimeZone(event.target.value)} />
        </label>
        <label>
          <span>{t("timeAllocation.recentDays")}</span>
          <input
            type="number"
            min={0}
            max={MAX_RECENT_DAYS}
            value={recentDays}
            onChange={(event) => setRecentDays(event.target.value)}
          />
        </label>
        <label>
          <span>{t("timeAllocation.retention")}</span>
          <input
            type="number"
            min={0}
            max={MAX_EVIDENCE_RETENTION_DAYS}
            value={retention}
            onChange={(event) => setRetention(event.target.value)}
          />
        </label>
        <p className="muted-copy">{t("timeAllocation.retentionHint")}</p>

        <div>
          <strong>{t("timeAllocation.repos")}</strong>
          <p className="muted-copy">{t("timeAllocation.reposHint")}</p>
          {repos.length === 0 ? (
            <p className="empty-copy">{t("timeAllocation.noRepo")}</p>
          ) : (
            <ul className="allocation-lines">
              {repos.map((path) => (
                <li key={path} className="allocation-entry">
                  <span>{path}</span>
                  <button
                    className="button button--ghost"
                    type="button"
                    aria-label={t("timeAllocation.removeRepo", { path })}
                    onClick={() => setRepos((current) => current.filter((item) => item !== path))}
                  >
                    {t("timeAllocation.remove")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <label className="stacked-field">
          <span>{t("timeAllocation.repoPath")}</span>
          <input value={repoDraft} onChange={(event) => setRepoDraft(event.target.value)} />
        </label>
        <div className="form-actions">
          <button
            className="button"
            type="button"
            disabled={!repoDraft.trim()}
            onClick={() => {
              addRepo(repoDraft);
              setRepoDraft("");
            }}
          >
            {t("timeAllocation.addRepo")}
          </button>
          <button
            className="button"
            type="button"
            disabled={browserPreview}
            onClick={() => void chooseFolder()}
          >
            {t("timeAllocation.chooseRepo")}
          </button>
        </div>

        {deviceProfile === "personal" ? (
          <>
            <label className="switch-row">
              <input
                type="checkbox"
                checked={aiEnabled}
                onChange={(event) => setAiEnabled(event.target.checked)}
              />
              <span>{t("timeAllocation.ai")}</span>
            </label>
            <p className="muted-copy">{t("timeAllocation.aiHint")}</p>
          </>
        ) : null}
      </div>

      <div className="form-actions">
        <button
          className="button button--primary"
          type="button"
          disabled={save.saving}
          onClick={() => void save.run(t("timeAllocation.saved"), t("timeAllocation.saveError"))}
        >
          {save.saving ? t("timeAllocation.saving") : t("timeAllocation.save")}
        </button>
      </div>
    </SectionCard>
  );
};
