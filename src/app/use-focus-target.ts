import { useEffect } from "react";
import { useLocation } from "react-router-dom";

const ATTEMPTS = 20;
const INTERVAL_MS = 100;

/** Brings the row a search result points to into view once its page has loaded it. */
export const useFocusTarget = () => {
  const { key, state } = useLocation();
  const selector = (state as { focus?: string } | null)?.focus;

  useEffect(() => {
    if (!selector) return;
    let attempts = 0;
    let timer = 0;
    const seek = () => {
      const target = document.querySelector<HTMLElement>(selector);
      if (target) {
        target.scrollIntoView?.({ block: "center" });
        target.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
      } else if (++attempts < ATTEMPTS) {
        timer = window.setTimeout(seek, INTERVAL_MS);
      }
    };
    timer = window.setTimeout(seek, INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [key, selector]);
};
