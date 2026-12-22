import { createLatestValueSaver } from "./use-latest-value-saver";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("latest value saver", () => {
  it("keeps the latest edit and waits for writes submitted during settlement", async () => {
    const firstGate = deferred();
    const latestGate = deferred();
    const save = vi
      .fn()
      .mockImplementationOnce(() => firstGate.promise)
      .mockImplementation(() => latestGate.promise);
    const saver = createLatestValueSaver<string, string>(save);
    saver.hydrate("week", "stored");
    expect(saver.isDirty("week")).toBe(false);
    const first = saver.set("week", "first");
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith("first", "stored"));
    let finished = false;
    const settled = saver.settled("week").then(() => {
      finished = true;
    });
    const second = saver.set("week", "second");
    const third = saver.set("week", "latest");
    expect(saver.get("week")).toBe("latest");
    firstGate.resolve();
    await first;
    await vi.waitFor(() => expect(save).toHaveBeenLastCalledWith("latest", "first"));
    expect(finished).toBe(false);
    expect(saver.isDirty("week")).toBe(true);
    latestGate.resolve();
    await Promise.all([second, third, settled]);
    expect(finished).toBe(true);
    expect(saver.isDirty("week")).toBe(false);
    expect(save.mock.calls.map(([value]) => value)).toEqual(["first", "latest", "latest"]);
  });

  it("isolates keys so a blocked old date cannot redirect or block a new date's save", async () => {
    const gate = deferred();
    const save = vi.fn(async (value: string) => {
      if (value === "old date") await gate.promise;
    });
    const saver = createLatestValueSaver<string, string>(save);
    const oldSave = saver.set("old", "old date");
    const newSave = saver.set("new", "new date");
    await newSave;
    expect(saver.isDirty("old")).toBe(true);
    expect(saver.isDirty("new")).toBe(false);
    gate.resolve();
    await oldSave;
    expect(save.mock.calls.map(([value]) => value)).toEqual(["old date", "new date"]);
  });

  it("retains a failed draft and permits a subsequent save and settlement", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    const saver = createLatestValueSaver<string, string>(save);
    await expect(saver.set("day", "draft")).rejects.toThrow("disk full");
    await expect(saver.settled("day")).rejects.toThrow("disk full");
    expect(saver.isDirty("day")).toBe(true);
    expect(saver.get("day")).toBe("draft");
    await saver.set("day", "retry");
    await saver.settled("day");
    expect(saver.isDirty("day")).toBe(false);
  });

  it("keeps the base on a failed save, and flush writes what it left behind", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    const saver = createLatestValueSaver<string, string>(save);
    saver.hydrate("day", "shown", "stored");
    await expect(saver.set("day", "draft")).rejects.toThrow("disk full");
    await saver.run("day", () => saver.flush("day"));
    expect(save).toHaveBeenLastCalledWith("draft", "stored");
    expect(saver.isDirty("day")).toBe(false);
    await saver.run("day", () => saver.flush("day"));
    expect(save).toHaveBeenCalledTimes(2);
    saver.rebase("day", (base) => `${base}+accepted`);
    await saver.set("day", "next");
    expect(save).toHaveBeenLastCalledWith("next", "draft+accepted");
  });

  it("does not mark an edit after an externally accepted snapshot as saved", () => {
    const saver = createLatestValueSaver<string, string>(async () => undefined);
    saver.remember("week", "proposal");
    const acceptedVersion = saver.version("week");
    saver.remember("week", "user edit");
    saver.markSaved("week", acceptedVersion);
    expect(saver.isDirty("week")).toBe(true);
    expect(saver.get("week")).toBe("user edit");
  });
});

it("queues atomic actions with saves and lets failed actions be retried without blocking reloads", async () => {
  const gate = deferred();
  const save = vi.fn(async () => undefined);
  const saver = createLatestValueSaver<string, string>(save);
  saver.hydrate("day", "stored");
  const action = saver.run("day", async () => {
    await gate.promise;
    throw new Error("decision failed");
  });
  const rejection = expect(action).rejects.toThrow("decision failed");
  const saving = saver.set("day", "manual edit");
  await Promise.resolve();
  expect(save).not.toHaveBeenCalled();
  gate.resolve();
  await rejection;
  await saving;
  await saver.settled("day");
  expect(save).toHaveBeenCalledWith("manual edit", "stored");
  expect(saver.isDirty("day")).toBe(false);
  await expect(
    saver.run("day", async () => {
      throw new Error("again");
    }),
  ).rejects.toThrow("again");
  await expect(saver.settled("day")).resolves.toBeUndefined();
});
