import { act, renderHook } from "@testing-library/react";
import { useSessionState } from "./use-session-state";

describe("useSessionState", () => {
  it("keeps the value across remounts and ignores a corrupt entry", () => {
    const first = renderHook(() => useSessionState("k", "a"));
    act(() => first.result.current[1]("b"));
    first.unmount();
    expect(renderHook(() => useSessionState("k", "a")).result.current[0]).toBe("b");

    window.sessionStorage.setItem("trackdidia:view:broken", "{");
    expect(renderHook(() => useSessionState("broken", "z")).result.current[0]).toBe("z");
  });
});
