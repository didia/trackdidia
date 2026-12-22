import { screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { ProjectsPage } from "./ProjectsPage";

describe("project page", () => {
  it("shows one project, open, with a way back", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const stamp = "2027-01-01T00:00:00.000Z";
    for (const [id, title] of [
      ["project:a", "Refaire la cuisine"],
      ["project:b", "Autre"],
    ]) {
      await repository.saveProject({
        id,
        title,
        status: "active",
        statusChangedAt: stamp,
        notes: "",
        contextIds: [],
        source: "manual",
        sourceExternalId: null,
        createdAt: stamp,
        updatedAt: stamp,
      });
    }

    await renderWithApp(
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectsPage />} />
      </Routes>,
      { repository, route: "/projects/project%3Aa" },
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "Refaire la cuisine" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Autre")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tous les projets" })).toHaveAttribute(
      "href",
      "/projects",
    );
  });
});
