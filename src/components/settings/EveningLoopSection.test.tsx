import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAppSettings } from "../../domain/daily-entry";
import type { AppSettings } from "../../domain/types";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { EveningLoopSection } from "./EveningLoopSection";

const host = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  calls: [] as Array<[string, unknown]>,
  fail: "",
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args?: unknown) => {
    host.calls.push([command, args]);
    if (command === host.fail) throw new Error("node_missing");
    if (command === "evening_loop_install") {
      const { time, port, clientId } = args as { time: string; port: number; clientId: string };
      host.status = { ...host.status, installed: true, time, port, clientId };
    }
    if (command === "evening_loop_uninstall") {
      host.status = { ...host.status, installed: false, time: null, clientId: null };
    }
    return host.status;
  },
}));

vi.mock("../../lib/storage/factory", () => ({ isTauriRuntime: () => true }));

const render = async () => {
  const repository = new MemoryRepository();
  await repository.initialize();
  const settings: AppSettings = {
    ...defaultAppSettings(),
    assistantLoopsEnabled: true,
    llmBridgeEnabled: true,
    runInTray: true,
  };
  await renderWithApp(<EveningLoopSection />, { repository, contextOverrides: { settings } });
  return repository;
};

describe("EveningLoopSection", () => {
  beforeEach(() => {
    host.status = { supported: true, installed: false, time: null, clientId: null, last: null };
    host.calls = [];
    host.fail = "";
  });

  it("installs with a routine client of its own, and revokes it on removal", async () => {
    const repository = await render();

    fireEvent.click(await screen.findByRole("button", { name: "Installer" }));

    await screen.findByRole("button", { name: "Retirer" });
    const [client] = await repository.listAssistantClients();
    expect(client).toMatchObject({ preset: "loop", name: "Routine du soir", revokedAt: null });
    const [, args] = host.calls.find(([command]) => command === "evening_loop_install") ?? [];
    expect(args).toMatchObject({ time: "20:30", weeklyTime: "08:00", clientId: client.id });
    expect((args as { token: string }).token).toMatch(/^[0-9a-f]{32,}$/);

    fireEvent.click(screen.getByRole("button", { name: "Retirer" }));

    await waitFor(async () => {
      expect((await repository.listAssistantClients())[0].revokedAt).not.toBeNull();
    });
  });

  it("creates no client when a program is missing", async () => {
    host.fail = "evening_loop_check";
    const repository = await render();

    fireEvent.click(await screen.findByRole("button", { name: "Installer" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Node.js est introuvable");
    expect(await repository.listAssistantClients()).toEqual([]);
  });

  it("leaves no live client when the job is not installed", async () => {
    host.fail = "evening_loop_install";
    const repository = await render();

    fireEvent.click(await screen.findByRole("button", { name: "Installer" }));

    await screen.findByRole("alert");
    const clients = await repository.listAssistantClients();
    expect(clients).toHaveLength(1);
    expect(clients[0].revokedAt).not.toBeNull();
    expect(host.calls.map(([command]) => command)).toContain("evening_loop_uninstall");
  });

  it("shows the last result", async () => {
    host.status = {
      ...host.status,
      installed: true,
      time: "19:00",
      last: { at: "2026-03-10T19:00:00.000Z", date: "2026-03-10", status: "timeout", seconds: 300 },
    };
    await render();

    expect(await screen.findByText(/arrêté après 5 minutes/)).toBeInTheDocument();
    expect(screen.getByText(/réinstalle la routine/)).toBeInTheDocument();
  });
});
