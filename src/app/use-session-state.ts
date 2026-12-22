import { useCallback, useState } from "react";

const PREFIX = "trackdidia:view:";

const read = <T>(key: string, fallback: T): T => {
  try {
    const raw = window.sessionStorage.getItem(PREFIX + key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
};

/** `useState` that survives leaving the page, for filters and sort order. Forgotten on restart. */
export const useSessionState = <T>(key: string, initial: T): [T, (value: T) => void] => {
  const [value, setValue] = useState<T>(() => read(key, initial));
  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        window.sessionStorage.setItem(PREFIX + key, JSON.stringify(next));
      } catch {
        // Storage can be unavailable; the choice then lasts as long as the page.
      }
    },
    [key],
  );
  return [value, set];
};
