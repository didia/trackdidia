import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, Route, Routes } from "react-router-dom";
import { renderWithApp } from "../test/test-utils";
import { BackButton } from "./BackButton";

describe("BackButton", () => {
  it("appears after a navigation and returns to the previous page", async () => {
    const user = userEvent.setup();
    await renderWithApp(
      <>
        <BackButton />
        <Routes>
          <Route path="/" element={<Link to="/journal">aller</Link>} />
          <Route path="/journal" element={<p>journal</p>} />
        </Routes>
      </>,
      { route: "/" },
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "aller" }));
    await user.click(screen.getByRole("button", { name: /retour/i }));

    expect(screen.getByRole("link", { name: "aller" })).toBeInTheDocument();
  });
});
