import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LATEST_MIGRATION_ID } from "../../lib/storage/migrations";

/** Choose a backup, confirm, and the app restarts on it. The current database is kept aside. */
export const RestoreBackup = ({ disabled }: { disabled: boolean }) => {
  const { t } = useTranslation("settings");
  const [source, setSource] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState("");

  const choose = async () => {
    setError("");
    const selected = await open({
      multiple: false,
      filters: [{ name: "SQLite", extensions: ["db"] }],
    });
    if (selected && !Array.isArray(selected)) {
      setSource(selected);
    }
  };
  const restore = async () => {
    setRestoring(true);
    setError("");
    try {
      await invoke("db_restore_backup", { source, latestSchema: LATEST_MIGRATION_ID });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setSource("");
      setRestoring(false);
    }
  };

  return (
    <div>
      {error ? <div className="banner">{error}</div> : null}
      {source ? (
        <>
          <p>{t("backup.restore.confirm", { file: source.split(/[/\\]/).pop() })}</p>
          <div className="form-actions">
            <button
              type="button"
              className="button button--primary"
              disabled={restoring}
              onClick={() => void restore()}
            >
              {t("backup.restore.go")}
            </button>
            <button
              type="button"
              className="button button--ghost"
              disabled={restoring}
              onClick={() => setSource("")}
            >
              {t("backup.restore.cancel")}
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="button" disabled={disabled} onClick={() => void choose()}>
          {t("backup.restore.choose")}
        </button>
      )}
    </div>
  );
};
