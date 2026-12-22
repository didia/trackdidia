import { act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "../test/test-utils";
import { DesktopTray } from "./DesktopTray";

const shell = vi.hoisted(() => ({
  presence: vi.fn(async () => undefined),
  handler: null as ((action: string) => void) | null,
}));

vi.mock("../lib/desktop-shell", () => ({
  setDesktopPresence: shell.presence,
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
});
