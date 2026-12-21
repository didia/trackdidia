import { render } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { useScrollRestoration } from "./use-scroll-restoration";

let go: ReturnType<typeof useNavigate>;

const Probe = () => {
  useScrollRestoration();
  go = useNavigate();
  return null;
};

describe("useScrollRestoration", () => {
  const scrollTo = vi.fn();
  beforeEach(() => {
    scrollTo.mockClear();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
    Object.defineProperty(window, "scrollY", { value: 0, writable: true, configurable: true });
  });

  const setup = () =>
    render(
      <MemoryRouter initialEntries={["/a"]}>
        <Probe />
      </MemoryRouter>,
    );

  it("opens a new page at the top", async () => {
    setup();
    scrollTo.mockClear();
    window.scrollY = 1200;
    window.dispatchEvent(new Event("scroll"));

    await import("@testing-library/react").then(({ act }) => act(() => go("/b")));

    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
  });

  it("keeps the position when only the query string changes", async () => {
    setup();
    scrollTo.mockClear();

    await import("@testing-library/react").then(({ act }) => act(() => go("/a?date=2026-12-01")));

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("returns to the earlier position on Back", async () => {
    setup();
    const { act } = await import("@testing-library/react");
    window.scrollY = 900;
    window.dispatchEvent(new Event("scroll"));
    await act(() => go("/b"));
    window.scrollY = 0;
    scrollTo.mockClear();

    await act(() => go(-1));

    expect(scrollTo).toHaveBeenLastCalledWith(0, 900);
  });
});
