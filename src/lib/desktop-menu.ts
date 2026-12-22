import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./storage/factory";

export const DESKTOP_CAPTURE_EVENT = "desktop-capture";
export const DESKTOP_FOCUS_EVENT = "desktop-open-focus";

/** Subscribes to a menu-bar or global-shortcut request; does nothing outside the desktop app. */
export const onDesktopEvent = (name: string, handler: () => void): (() => void) => {
  if (!isTauriRuntime()) {
    return () => undefined;
  }
  let stopped = false;
  let unlisten: (() => void) | null = null;
  void listen(name, handler).then((stop) => {
    if (stopped) {
      stop();
    } else {
      unlisten = stop;
    }
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
};

/** Text beside the menu-bar icon; an empty string removes it. A missing tray is not an error. */
export const setTrayTitle = (title: string): void => {
  if (isTauriRuntime()) {
    void invoke("desktop_set_tray_title", { title }).catch(() => undefined);
  }
};
