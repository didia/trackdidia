import { describe, expect, it } from "vitest";
import { addDays } from "../lib/date";
import {
  claimWeightReward,
  listWeightMilestones,
  normalizeWeightMilestones,
  parseRewards,
  saveWeightMilestones,
  unlockWeightRewards,
  validateWeightMilestones,
  type WeightMilestonePlan,
} from "./weight-milestones";
import { buildWeightTrend } from "./weight-trend";

const START = "2026-03-01";

/** Invented weights: 80 to 70 kg in 20 steps of 0.5 kg. */
const plan = (changes: Partial<WeightMilestonePlan> = {}): WeightMilestonePlan => ({
  startKg: 80,
  targetKg: 70,
  count: 20,
  startedOn: START,
  rewards: ["Glace", "Biscuits", "Resto"],
  unlocked: [],
  ...changes,
});

/** One weigh-in a day from `START`. */
const trendOf = (...weights: number[]) =>
  buildWeightTrend(weights.map((weightKg, day) => ({ date: addDays(START, day), weightKg })));
const days = (count: number, weight: number) => Array<number>(count).fill(weight);
const wonWeights = (value: WeightMilestonePlan) => value.unlocked.map(({ weightKg }) => weightKg);

describe("listWeightMilestones", () => {
  it("cuts the objective into equal steps that end on the target, rewards in turn", () => {
    const milestones = listWeightMilestones(plan());
    expect(milestones).toHaveLength(20);
    expect(milestones[0]).toEqual({ number: 1, weightKg: 79.5, reward: "Glace", reached: false });
    expect(milestones[3]).toMatchObject({ weightKg: 78, reward: "Glace" });
    expect(milestones[19]).toMatchObject({ number: 20, weightKg: 70 });
  });

  it("ends on the exact target when the steps do not divide evenly", () => {
    const milestones = listWeightMilestones(plan({ count: 7 }));
    expect(milestones[0].weightKg).toBe(78.57);
    expect(milestones[6].weightKg).toBe(70);
  });
});

describe("unlockWeightRewards", () => {
  it("unlocks nothing for one light weigh-in, even as the newest day", () => {
    const current = plan();
    expect(unlockWeightRewards(current, trendOf(...days(10, 80), 78))).toBe(current);
    // The trend, unlike the weigh-in, never got to 79.5.
    expect(unlockWeightRewards(current, trendOf(...days(10, 80), 79, ...days(10, 80)))).toBe(
      current,
    );
  });

  it("unlocks once the day has three days averaged on each side, dated by that day", () => {
    const current = plan();
    expect(unlockWeightRewards(current, trendOf(...days(3, 79.5), ...days(3, 79.5)))).toBe(current);
    const won = unlockWeightRewards(current, trendOf(...days(7, 79.5)));
    expect(won.unlocked).toEqual([
      { weightKg: 79.5, reachedOn: addDays(START, 3), reward: "Glace", claimedOn: null },
    ]);
  });

  it("unlocks every milestone passed since the last look", () => {
    expect(wonWeights(unlockWeightRewards(plan(), trendOf(...days(7, 78.4))))).toEqual([
      79.5, 79, 78.5,
    ]);
  });

  it("never gives a reward twice after the weight went up and down again", () => {
    const first = unlockWeightRewards(plan(), trendOf(...days(7, 79.5)));
    const claimed = claimWeightReward(first, 79.5, "2026-03-09");
    const again = trendOf(...days(7, 79.5), ...days(40, 81), ...days(10, 79.5));
    expect(unlockWeightRewards(claimed, again)).toBe(claimed);
    // Nor is it taken back when the trend is no longer there.
    expect(unlockWeightRewards(claimed, trendOf(...days(20, 81)))).toBe(claimed);
  });

  it("counts a milestone shown as reached: 79.54 displays as 79.5", () => {
    expect(wonWeights(unlockWeightRewards(plan(), trendOf(...days(7, 79.54))))).toEqual([79.5]);
    expect(wonWeights(unlockWeightRewards(plan(), trendOf(...days(7, 79.56))))).toEqual([]);
  });

  it("ignores the days before the objective was set", () => {
    const current = plan({ startedOn: addDays(START, 20) });
    expect(unlockWeightRewards(current, trendOf(...days(10, 75), ...days(25, 80)))).toBe(current);
  });
});

describe("saveWeightMilestones", () => {
  const draft = { startKg: 80, targetKg: 70, count: 40, rewards: ["Autre"] };

  it("starts today, and keeps the start and the rewards when edited", () => {
    expect(saveWeightMilestones(null, draft, START)).toEqual({
      ...draft,
      startedOn: START,
      unlocked: [],
    });
    const won = unlockWeightRewards(plan(), trendOf(...days(7, 79)));
    const edited = saveWeightMilestones(won, draft, "2026-05-01");
    expect(edited.startedOn).toBe(START);
    expect(edited.unlocked).toBe(won.unlocked);
    // Twice as many milestones: those inside the kilos already rewarded give nothing more.
    expect(listWeightMilestones(edited).filter(({ reached }) => reached)).toHaveLength(4);
    expect(unlockWeightRewards(edited, trendOf(...days(7, 79)))).toBe(edited);
    expect(listWeightMilestones(edited)[1].reward).toBe("Glace");
  });

  it("finds the same milestone in an edited objective, whatever its steps round like", () => {
    // Both objectives have one at 72.575: step 33 of the first, step 30 of the second.
    const first = plan({ targetKg: 71, count: 40 });
    const trend = trendOf(...days(7, 72.5));
    const won = unlockWeightRewards(first, trend);
    expect(Math.min(...wonWeights(won))).toBe(72.58);
    const edited = saveWeightMilestones(won, { ...first, targetKg: 70.1 }, "2026-05-01");
    expect(listWeightMilestones(edited)[29].weightKg).toBe(72.58);
    expect(unlockWeightRewards(edited, trend)).toBe(edited);
  });
});

describe("an edited objective", () => {
  // One milestone only, at the target.
  const single = (targetKg: number, trendKg: number, from: WeightMilestonePlan | null = null) =>
    unlockWeightRewards(
      saveWeightMilestones(from, { ...plan(), targetKg, count: 1 }, START),
      trendOf(...days(7, trendKg)),
    );

  it("keeps a lower target open until the trend gets down to it", () => {
    const won = single(79, 79);
    const before = single(78.99, 79, won);
    expect(wonWeights(before)).toEqual([79]);
    expect(listWeightMilestones(before)[0].reached).toBe(false);
    const after = single(78.99, 78.9, before);
    expect(wonWeights(after)).toEqual([79, 78.99]);
    expect(listWeightMilestones(after)[0].reached).toBe(true);
  });

  it("does not reward again a target that the same displayed trend reaches", () => {
    const won = single(78.99, 78.9);
    const edited = single(78.91, 78.9, won);
    expect(wonWeights(edited)).toEqual([78.99]);
    expect(listWeightMilestones(edited)[0].reached).toBe(true);
    expect(wonWeights(single(78.89, 78.8, edited))).toEqual([78.99, 78.89]);
  });

  it("keeps every milestone of the tightest objective apart", () => {
    const tight = plan({ targetKg: 77.99 });
    expect(wonWeights(unlockWeightRewards(tight, trendOf(...days(7, 77.9))))).toHaveLength(20);
    let oneByOne = tight;
    for (const { weightKg } of listWeightMilestones(tight))
      oneByOne = unlockWeightRewards(oneByOne, trendOf(...days(7, Math.floor(weightKg * 10) / 10)));
    expect(oneByOne.unlocked).toHaveLength(20);
  });
});

describe("claimWeightReward", () => {
  it("marks one reward, and keeps its first date", () => {
    const won = unlockWeightRewards(plan(), trendOf(...days(7, 79)));
    const claimed = claimWeightReward(won, 79.5, "2026-03-10");
    expect(claimed.unlocked.map(({ claimedOn }) => claimedOn)).toEqual(["2026-03-10", null]);
    expect(claimWeightReward(claimed, 79.5, "2026-03-11")).toEqual(claimed);
  });
});

describe("validation", () => {
  it.each([
    [{}, null],
    [{ startKg: Number.NaN }, "weights"],
    [{ targetKg: 0 }, "weights"],
    [{ targetKg: 70.125 }, "precision"],
    [{ startKg: 79.99, targetKg: 70.07 }, null],
    [{ targetKg: 80 }, "order"],
    [{ count: 2.5 }, "count"],
    [{ count: 101 }, "count"],
    [{ targetKg: 79 }, "step"],
    [{ targetKg: 78 }, null],
    [{ rewards: [] }, "rewards"],
  ])("%j gives %s", (changes, error) => {
    expect(validateWeightMilestones(plan(changes))).toBe(error);
  });

  it("reads one reward per line", () => {
    expect(parseRewards(" Glace \n\n Biscuits\r\n")).toEqual(["Glace", "Biscuits"]);
  });

  it("reads a stored plan back, drops what it cannot use", () => {
    const stored = claimWeightReward(
      unlockWeightRewards(plan(), trendOf(...days(7, 79))),
      79.5,
      START,
    );
    expect(normalizeWeightMilestones(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    const [won] = stored.unlocked;
    expect(
      normalizeWeightMilestones({
        ...stored,
        unlocked: [won, won, null, { ...won, weightKg: 75, reachedOn: "2026-02-30" }],
      })?.unlocked,
    ).toEqual([won]);
    for (const broken of [undefined, null, "x", {}, { ...stored, targetKg: 90 }])
      expect(normalizeWeightMilestones(broken)).toBeNull();
  });
});
