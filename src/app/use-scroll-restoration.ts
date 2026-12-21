import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

/**
 * Opens a new page at its top and brings Back to where the page was left.
 *
 * Only a change of path moves the scroll position: a query-string change on the same page
 * (a date or month picker) keeps it. Positions are kept in memory for the session.
 */
export const useScrollRestoration = (): void => {
  const { pathname, key } = useLocation();
  const navigationType = useNavigationType();
  const positions = useRef(new Map<string, number>());
  const currentKey = useRef(key);
  const previousPathname = useRef(pathname);

  useEffect(() => {
    const remember = () => positions.current.set(currentKey.current, window.scrollY);
    window.addEventListener("scroll", remember, { passive: true });
    return () => window.removeEventListener("scroll", remember);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on every navigation, keyed by `key`.
  useLayoutEffect(() => {
    currentKey.current = key;
    if (previousPathname.current === pathname) {
      return;
    }
    previousPathname.current = pathname;
    const restored = navigationType === "POP" ? positions.current.get(key) : undefined;
    window.scrollTo?.(0, restored ?? 0);
  }, [key, pathname, navigationType]);
};
