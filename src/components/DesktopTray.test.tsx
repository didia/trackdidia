import { act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAppSettings } from "../domain/daily-entry";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { DesktopTray } from "./DesktopTray";

const shell = vi.hoisted(() => ({
  presence: vi.fn(async () => undefined),
  report: vi.fn(async () => undefined),
  handler: null as ((action: string) => void) | null,
}));

vi.mock("../lib/desktop-shell", () => ({
  setDesktopPresence: shell.presence,
  reportStartup: shell.report,
  listenTrayActions: async (handler: (action: string) => void) => {
    shell.handler = handler;
    return () => undefined;
  },
}));

describe("DesktopTray", () => {
  beforeEach(() => {
    shell.presence.mockClear();
    shell.handler = null;
  });

  it("tells the tray the state and suspends the assistant from it", async () => {
    const { repository } = await renderWithApp(<DesktopTray />, {
      contextOverrides: { browserPreview: false },
    });

    await waitFor(() =>
      expect(shell.presence).toHaveBeenCalledWith({ status: "", paused: null, evening: true }),
    );
    await waitFor(() => expect(shell.handler).not.toBeNull());

    await act(async () => shell.handler?.("toggle-pause"));

    await waitFor(async () => {
      expect((await repository.getSettings()).assistantPaused).toBe(true);
    });
  });

  it("reports the bridge, then the pause, and shows the window when pausing fails", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const settings = { ...defaultAppSettings(), llmBridgeEnabled: true };
    const rendered = await renderWithApp(<DesktopTray />, {
      repository,
      contextOverrides: {
        browserPreview: false,
        settings,
        llmBridgeStatus: { state: "running", port: 7777 },
        updateSettings: async () => {
          throw new Error("disk");
        },
      },
    });

    await waitFor(() =>
      expect(shell.presence).toHaveBeenCalledWith({
        status: "Assistant prêt",
        paused: false,
        evening: true,
      }),
    );
    await waitFor(() => expect(shell.handler).not.toBeNull());
    await act(async () => shell.handler?.("toggle-pause"));

    expect(await rendered.findByRole("alert")).toBeInTheDocument();
    expect(shell.report).toHaveBeenCalledWith(true);
  });
});
