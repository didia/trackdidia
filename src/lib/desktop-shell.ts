import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { isTauriRuntime } from "./storage/factory";

export interface DesktopShellPrefs {
  runInTray: boolean;
  launchAtLogin: boolean;
}

export interface DesktopShellResult {
  autostartError: string | null;
  trayError: string | null;
}

/**
 * Applies the tray and launch-at-login preferences to the native host. The two failures are
 * reported independently so one cannot hide the other; neither throws.
 */
export const applyDesktopShellPrefs = async (
  prefs: DesktopShellPrefs,
  browserPreview: boolean,
): Promise<DesktopShellResult> => {
  if (browserPreview || !isTauriRuntime()) {
    return { autostartError: null, trayError: null };
  }
  let trayError: string | null = null;
  try {
    await invoke("desktop_set_run_in_tray", { runInTray: prefs.runInTray });
  } catch (error) {
    trayError = error instanceof Error ? error.message : "tray_prefs_failed";
  }
  try {
    if (prefs.launchAtLogin) {
      await enable();
    } else {
      await disable();
    }
    return { autostartError: null, trayError };
  } catch (error) {
    return {
      autostartError: error instanceof Error ? error.message : "autostart_failed",
      trayError,
    };
  }
};

/** What the system holds for launch at login; null when it cannot be known. */
export const readLaunchAtLogin = async (browserPreview: boolean): Promise<boolean | null> => {
  if (browserPreview || !isTauriRuntime()) return null;
  try {
    return await isEnabled();
  } catch {
    return null;
  }
};

export interface DesktopPresence {
  /** One line of state in the tray menu; empty hides it. */
  status: string;
  /** Null hides the pause entry. */
  paused: boolean | null;
  evening: boolean;
}

export const setDesktopPresence = async (presence: DesktopPresence): Promise<void> => {
  if (!isTauriRuntime()) return;
  await invoke("desktop_set_presence", { ...presence }).catch(() => undefined);
};

/** Tells the host how startup went; a problem shows the window, even after a hidden start. */
export const reportStartup = async (needsAttention: boolean): Promise<void> => {
  if (!isTauriRuntime()) return;
  await invoke("desktop_report_startup", { needsAttention }).catch(() => undefined);
};

/** Whether the tray icon is really there, or null when it cannot be known. */
export const readTrayExists = async (browserPreview: boolean): Promise<boolean | null> => {
  if (browserPreview || !isTauriRuntime()) return null;
  try {
    return await invoke<boolean>("desktop_tray_exists");
  } catch {
    return null;
  }
};

/** What is chosen in the tray menu and left to the webview. */
export const listenTrayActions = (handler: (action: string) => void): Promise<UnlistenFn> =>
  isTauriRuntime()
    ? listen<string>("desktop-tray-action", (event) => handler(event.payload))
    : Promise.resolve(() => undefined);
