import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, Route, Routes } from "react-router-dom";
import { renderWithApp } from "../test/test-utils";
import { AppShell } from "./AppShell";

const Broken = () => {
  throw new Error("Page cassée pour le test");
};

const renderShell = () =>
  renderWithApp(
    <Routes>
      <Route path="/" element={<AppShell />}>
        <Route index element={<Link to="/casse">Aller à la page cassée</Link>} />
        <Route path="casse" element={<Broken />} />
        <Route path="ok" element={<p>Page saine</p>} />
      </Route>
    </Routes>,
    { route: "/casse" },
  );

describe("RouteErrorBoundary", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows a recovery screen and keeps the sidebar usable when a page throws", async () => {
    await renderShell();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Cette page a rencontré un problème",
    );
    expect(screen.getByText("Page cassée pour le test")).toBeInTheDocument();
    // The sidebar link and the recovery link are both there.
    expect(screen.getAllByRole("link", { name: "Aujourd'hui" })).toHaveLength(2);
  });

  it("clears the error when another page is opened", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("alert");

    await user.click(screen.getAllByRole("link", { name: "Aujourd'hui" })[0]);

    expect(await screen.findByRole("link", { name: "Aller à la page cassée" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
