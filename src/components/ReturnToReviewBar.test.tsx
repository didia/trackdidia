import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, Route, Routes } from "react-router-dom";
import { renderWithApp } from "../test/test-utils";
import { ReturnToReviewBar } from "./ReturnToReviewBar";

describe("ReturnToReviewBar", () => {
  it("leads back to the review a step came from", async () => {
    const user = userEvent.setup();
    await renderWithApp(
      <>
        <ReturnToReviewBar />
        <Routes>
          <Route
            path="/semaine"
            element={
              <Link to="/next-actions" state={{ returnTo: "/semaine?date=2026-09-13" }}>
                étape
              </Link>
            }
          />
          <Route path="/next-actions" element={<p>liste</p>} />
        </Routes>
      </>,
      { route: "/semaine" },
    );

    await user.click(screen.getByRole("link", { name: "étape" }));

    const back = screen.getByRole("link", { name: "Retour à la revue" });
    expect(back).toHaveAttribute("href", "/semaine?date=2026-09-13");
    await user.click(back);
    expect(screen.queryByRole("link", { name: "Retour à la revue" })).not.toBeInTheDocument();
  });
});
