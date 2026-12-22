import { screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { defaultAppSettings } from "../domain/daily-entry";
import { inertSyncController } from "../app/use-multi-device-sync";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { AppShell } from "./AppShell";

describe("AppShell finance nav gating", () => {
  it("hides the Finances nav link when financeEnabled is false", async () => {
    await renderWithApp(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<p>today</p>} />
        </Route>
      </Routes>,
      { contextOverrides: { settings: { ...defaultAppSettings(), financeEnabled: false } } },
    );

    expect(screen.queryByRole("link", { name: "Finances" })).not.toBeInTheDocument();
  });

  it("shows the Finances nav link when financeEnabled is true", async () => {
    await renderWithApp(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<p>today</p>} />
        </Route>
      </Routes>,
      { contextOverrides: { settings: { ...defaultAppSettings(), financeEnabled: true } } },
    );

    expect(screen.getByRole("link", { name: "Finances" })).toBeInTheDocument();
  });
});

describe("AppShell sync nav gating", () => {
  const shell = (contextOverrides: Parameters<typeof renderWithApp>[1]) =>
    renderWithApp(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<p>today</p>} />
        </Route>
      </Routes>,
      contextOverrides,
    );

  it("lists Synchronisation only when sync is enabled", async () => {
    for (const [debugEnabled, multiDeviceSyncEnabled, shown] of [
      [true, true, true],
      [true, false, false],
      [false, true, true],
      [false, false, false],
    ] as const) {
      const view = await shell({
        contextOverrides: {
          debugEnabled,
          settings: { ...defaultAppSettings(), multiDeviceSyncEnabled },
        },
      });
      expect(
        screen.queryByRole("link", { name: "Synchronisation" }) !== null,
        `debug=${debugEnabled} enabled=${multiDeviceSyncEnabled}`,
      ).toBe(shown);
      view.unmount();
    }
  });

  it("links to /sync", async () => {
    await shell({
      contextOverrides: {
        debugEnabled: true,
        settings: { ...defaultAppSettings(), multiDeviceSyncEnabled: true },
      },
    });
    expect(screen.getByRole("link", { name: "Synchronisation" })).toHaveAttribute("href", "/sync");
  });
});

describe("AppShell sync status chip", () => {
  it("shows the chip beside the brand only when sync is enabled", async () => {
    for (const [debugEnabled, multiDeviceSyncEnabled, shown] of [
      [true, true, true],
      [true, false, false],
      [false, true, true],
    ] as const) {
      const view = await renderWithApp(
        <Routes>
          <Route path="/" element={<AppShell />}>
            <Route index element={<p>today</p>} />
          </Route>
        </Routes>,
        {
          contextOverrides: {
            debugEnabled,
            browserPreview: false,
            settings: { ...defaultAppSettings(), multiDeviceSyncEnabled },
            sync: { ...inertSyncController, supported: true },
          },
        },
      );
      expect(
        document.querySelector(".sync-chip") !== null,
        `debug=${debugEnabled} enabled=${multiDeviceSyncEnabled}`,
      ).toBe(shown);
      view.unmount();
    }
  });

  it("names the page, not the daily quote, as the one top-level heading", async () => {
    await renderWithApp(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<h1>Aujourd'hui</h1>} />
        </Route>
      </Routes>,
    );

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Aujourd'hui");
  });

  describe("grouped navigation", () => {
    const shell = (
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<p>today</p>} />
        </Route>
      </Routes>
    );

    it("groups the links by activity and keeps Paramètres in its own footer", async () => {
      await renderWithApp(shell);

      const nav = screen.getByRole("navigation", { name: "Navigation principale" });
      for (const heading of ["Aujourd'hui", "Tâches", "Revues", "Vie"]) {
        expect(within(nav).getByText(heading, { selector: "p" })).toBeInTheDocument();
      }
      const tasks = within(nav).getByText("Tâches", { selector: "p" }).closest(".nav__group");
      expect(within(tasks as HTMLElement).getByRole("link", { name: "Inbox GTD" })).toBeVisible();
      expect(within(tasks as HTMLElement).queryByRole("link", { name: "Semaine" })).toBeNull();
      expect(
        screen.getByRole("link", { name: "Paramètres" }).closest(".nav__footer"),
      ).not.toBeNull();
    });

    it("shows how many items wait in the Inbox", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await repository.createTask({ title: "Un", bucket: "inbox" });
      await repository.createTask({ title: "Deux", bucket: "inbox" });
      await repository.createTask({ title: "Faite ailleurs", bucket: "next_action" });

      await renderWithApp(shell, { repository });

      await waitFor(() =>
        expect(screen.getByRole("link", { name: "Inbox GTD, 2 en attente" })).toBeInTheDocument(),
      );
    });

    it("shows no count when the Inbox is empty", async () => {
      await renderWithApp(shell);

      expect(screen.getByRole("link", { name: "Inbox GTD" })).toBeInTheDocument();
      expect(document.querySelector(".nav__count")).toBeNull();
    });

    it("no longer puts the daily quote in the sidebar", async () => {
      await renderWithApp(shell);

      expect(document.querySelector(".sidebar .brand-quote")).toBeNull();
      expect(screen.getByText("Trackdidia", { selector: "p.brand-name" })).toBeInTheDocument();
    });
  });
});

describe("AppShell assistant count", () => {
  const shell = async (deviceProfile: "personal" | "work") => {
    const repository = new MemoryRepository();
    await repository.initialize();
    repository.listAssistantActions = async () => [{ id: "one" } as never, { id: "two" } as never];
    return renderWithApp(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<p>today</p>} />
        </Route>
      </Routes>,
      { repository, contextOverrides: { deviceProfile } },
    );
  };

  it("counts the waiting suggestions beside Assistant", async () => {
    await shell("personal");

    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Assistant.*2/ })).toBeInTheDocument(),
    );
  });

  it("has no Assistant entry on a work computer", async () => {
    await shell("work");

    expect(screen.queryByRole("link", { name: /Assistant/ })).not.toBeInTheDocument();
  });

  it("keeps the one Journal entry marked on the day view", async () => {
    await renderWithApp(<AppShell />, { route: "/historique" });

    expect(screen.getByRole("link", { name: "Journal" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: "Historique quotidien" })).not.toBeInTheDocument();
  });
});
