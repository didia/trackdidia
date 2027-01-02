import { screen } from "@testing-library/react";
import { AppRoutes } from "./App";
import { renderWithApp } from "./test/test-utils";

describe("work routes", () => {
  it.each(["/", "/journal", "/finances", "/routine-matin", "/poids"])(
    "opens Prochaines actions for %s without personal navigation",
    async (route) => {
      await renderWithApp(<AppRoutes />, { route, contextOverrides: { deviceProfile: "work" } });
      expect(await screen.findByRole("link", { name: /Prochaines actions/i })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Journal/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Finances/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Poids" })).not.toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Prochaines actions" })).toBeInTheDocument();
    },
  );
});
