import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { useEveningLoopGuard } from "./use-evening-loop-guard";

const loop = vi.hoisted(() => ({
  readEveningLoop: vi.fn(),
  uninstallEveningLoop: vi.fn(async () => ({})),
}));

vi.mock("../lib/evening-loop", () => loop);

describe("useEveningLoopGuard", () => {
  const repository = new MemoryRepository();
  const guard = (ready: boolean, allowed: boolean) =>
    renderHook(() => useEveningLoopGuard({ repository, ready, allowed }));

  beforeEach(() => {
    loop.readEveningLoop.mockReset().mockResolvedValue({ installed: true });
    loop.uninstallEveningLoop.mockClear();
  });

  it("removes an installed job once it is no longer allowed", async () => {
    guard(true, false);

    await waitFor(() => expect(loop.uninstallEveningLoop).toHaveBeenCalledWith(repository));
  });

  it("leaves the job alone while allowed, or before the settings are read", () => {
    guard(true, true);
    guard(false, false);

    expect(loop.readEveningLoop).not.toHaveBeenCalled();
  });

  it("removes nothing when no job is installed", async () => {
    loop.readEveningLoop.mockResolvedValue({ installed: false });
    guard(true, false);

    await waitFor(() => expect(loop.readEveningLoop).toHaveBeenCalled());
    expect(loop.uninstallEveningLoop).not.toHaveBeenCalled();
  });
});
