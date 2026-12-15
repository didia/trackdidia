import { useEffect, useRef } from "react";
import { useAppContext } from "./app-context";

/** Calls `onChange` each time health data changes (`healthRevision`), never on mount. */
export const useOnHealthRevision = (onChange: () => void): void => {
  const { healthRevision } = useAppContext();
  const seenRef = useRef(healthRevision);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (seenRef.current === healthRevision) {
      return;
    }
    seenRef.current = healthRevision;
    onChangeRef.current();
  }, [healthRevision]);
};
