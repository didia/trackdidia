import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { logDebug } from "../lib/debug";

/** How long a removal can be undone before it is written. */
export const UNDO_WINDOW_MS = 6_000;

export interface UndoableAction {
  /** Shown while the action can still be undone, e.g. "Fait : Appeler le plombier". */
  message: string;
  /** Writes the change. Runs once the window ends, or earlier when the app is closing. */
  commit: () => Promise<unknown>;
  /** Puts the item back in the interface. Runs on Undo and when `commit` fails. */
  restore: () => void;
}

interface ToastApi {
  /**
   * Applies the change in the interface at once and writes it after `UNDO_WINDOW_MS`, unless the
   * person undoes it. Without a host (tests, screens outside the shell) it writes immediately.
   */
  undoable: (action: UndoableAction) => void;
}

const immediate: ToastApi = {
  undoable: ({ commit, restore }) => {
    void commit().catch(() => restore());
  },
};

const ToastContext = createContext<ToastApi>(immediate);

export const useToast = (): ToastApi => useContext(ToastContext);

interface Pending extends UndoableAction {
  id: number;
  timer: number;
}

const MAX_VISIBLE = 3;

export const ToastProvider = ({ children }: PropsWithChildren) => {
  const { t } = useTranslation("common");
  const [toasts, setToasts] = useState<{ id: number; message: string }[]>([]);
  const [failure, setFailure] = useState("");
  const pendingRef = useRef(new Map<number, Pending>());
  const nextId = useRef(1);

  const finish = useCallback(
    async (id: number) => {
      const pending = pendingRef.current.get(id);
      if (!pending) {
        return;
      }
      pendingRef.current.delete(id);
      window.clearTimeout(pending.timer);
      setToasts((current) => current.filter((toast) => toast.id !== id));
      try {
        await pending.commit();
      } catch (error) {
        logDebug("error", "app.undoable", "Écriture différée en échec", error);
        pending.restore();
        setFailure(t("undo.failed", { message: pending.message }));
      }
    },
    [t],
  );

  const undo = useCallback((id: number) => {
    const pending = pendingRef.current.get(id);
    if (!pending) {
      return;
    }
    pendingRef.current.delete(id);
    window.clearTimeout(pending.timer);
    setToasts((current) => current.filter((toast) => toast.id !== id));
    pending.restore();
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      undoable: (action) => {
        const id = nextId.current++;
        const timer = window.setTimeout(() => void finish(id), UNDO_WINDOW_MS);
        pendingRef.current.set(id, { ...action, id, timer });
        setFailure("");
        setToasts((current) => [...current, { id, message: action.message }]);
      },
    }),
    [finish],
  );

  // Nothing waiting for its window may be lost when the window closes or the shell goes away.
  useEffect(() => {
    const flush = () => {
      for (const id of [...pendingRef.current.keys()]) {
        void finish(id);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        flush();
      }
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [finish]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {toasts.slice(-MAX_VISIBLE).map((toast) => (
          <div key={toast.id} className="toast">
            <span>{toast.message}</span>
            <button type="button" className="toast__action" onClick={() => undo(toast.id)}>
              {t("undo.action")}
            </button>
          </div>
        ))}
        {failure ? (
          <div className="toast toast--error" role="alert">
            <span>{failure}</span>
            <button type="button" className="toast__action" onClick={() => setFailure("")}>
              {t("actions.close")}
            </button>
          </div>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
};
