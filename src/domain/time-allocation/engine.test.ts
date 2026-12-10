// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildEntryDrafts } from "./drafts";
import { buildDayProposal } from "./engine";
import { assertNoOverlap } from "./entries";
import { SLOT_MS } from "./slots";
import { dayInput, entry, row, rows, rule, TEST_DATE } from "./test-fixtures";
import { formatZonedTime } from "./timezone";
import type { DayProposal } from "./types";

const LINEAR = rule("domain", "linear.app", "p-ic");

const summary = (proposal: DayProposal) =>
  proposal.blocks.map((block) => [
    formatZonedTime(block.startAt, proposal.timeZone),
    formatZonedTime(block.endAt, proposal.timeZone),
    block.projectId,
    block.reason,
    block.confidence,
  ]);

const reconciles = ({ reconciliation: r }: DayProposal) =>
  r.importedSeconds ===
  r.assignedSeconds + r.reviewSeconds + r.ignoredSeconds + r.confirmedSeconds + r.idleSeconds;

describe("allocation engine", () => {
  const atlasTasks = (...titles: string[]) =>
    titles.map((title, index) => ({
      id: `t${index + 1}`,
      title,
      notes: "",
      projectId: "p-atlas",
    }));

  it("keeps only the project when the keywords of one slot name two tasks", () => {
    const proposal = buildDayProposal(
      dayInput({
        tasks: atlasTasks("Calibrate telemetry", "Prepare warehouse", "Review latency throughput"),
        dayTaskIds: ["t1", "t2", "t3"],
        rows: [
          ...rows("09:00", 1, "docs.google.com", "telemetry warehouse latency"),
          ...rows("09:05", 1, "docs.google.com", "latency throughput"),
        ],
      }),
    );
    expect(proposal.blocks).toHaveLength(1);
    expect(proposal.blocks[0]).toMatchObject({ projectId: "p-atlas", taskId: null });
  });

  it("does not let the word order of a commit subject choose between two tasks", () => {
    const tasks = atlasTasks("Calibrate telemetry", "Prepare warehouse");
    for (const subject of ["Telemetry warehouse", "Warehouse telemetry"]) {
      const proposal = buildDayProposal(
        dayInput({
          tasks,
          dayTaskIds: ["t1", "t2"],
          rows: rows("09:00", 2, "Claude"),
          commits: [
            { repo: "sandbox", slug: null, authoredAt: "2026-11-10T14:05:00.000Z", subject },
          ],
        }),
      );
      expect(proposal.blocks[0]).toMatchObject({ projectId: "p-atlas", taskId: null });
    }
  });

  it("counts the task named inside a filled hole", () => {
    const proposal = buildDayProposal(
      dayInput({
        today: "2026-11-12",
        tasks: atlasTasks("Calibrate telemetry", "Prepare warehouse"),
        dayTaskIds: ["t2"],
        rules: [rule("domain", "a.example", "p-atlas", { taskId: "t1" })],
        rows: [
          ...rows("09:00", 2, "a.example"),
          ...rows("09:10", 1, "docs.google.com", "warehouse"),
          ...rows("09:15", 2, "a.example"),
        ],
      }),
    );
    expect(proposal.blocks).toHaveLength(1);
    expect(proposal.blocks[0]).toMatchObject({ minutes: 25, taskId: null });
  });

  it("suggests only the project when the slots to check name different tasks", () => {
    // Recent day, one keyword each: both slots are too weak to assign and merge for review.
    const tasks = atlasTasks("Calibrate telemetry", "Prepare warehouse");
    const suggestionFor = (second: string) =>
      buildDayProposal(
        dayInput({
          today: "2026-11-12",
          tasks,
          dayTaskIds: ["t1", "t2"],
          rows: [
            ...rows("09:00", 1, "docs.google.com", "telemetry"),
            ...rows("09:05", 1, "docs.google.com", second),
          ],
        }),
      ).review.map((item) => [item.minutes, item.suggestion?.target]);

    // The second run of words conflicts on its own, then merges with a slot naming t1.
    for (const second of ["warehouse", "telemetry warehouse"]) {
      expect(suggestionFor(second)).toEqual([[10, { projectId: "p-atlas", taskId: null }]]);
    }
    expect(suggestionFor("telemetry")).toEqual([[10, { projectId: "p-atlas", taskId: "t1" }]]);
  });

  it("never merges away a task the user picked", () => {
    const input = dayInput({
      tasks: atlasTasks("First", "Second"),
      rules: [rule("domain", "a.example", "p-atlas", { taskId: "t2" })],
      rows: [...rows("09:00", 2, "a.example"), ...rows("09:10", 2, "tool.example")],
    });
    const pick = (time: number, taskId: string) => ({
      [new Date(Date.parse("2026-11-10T14:00:00.000Z") + time * 60_000).toISOString()]: {
        kind: "assign" as const,
        projectId: "p-atlas",
        taskId,
      },
    });
    const tasksOf = (overrides: ReturnType<typeof pick>) =>
      buildDayProposal(input, { overrides }).blocks.map((block) => [block.minutes, block.taskId]);

    expect(tasksOf({ ...pick(10, "t1"), ...pick(15, "t1") })).toEqual([
      [10, "t2"],
      [10, "t1"],
    ]);
    // Agreeing with the neighbour still gives one block.
    expect(tasksOf({ ...pick(10, "t2"), ...pick(15, "t2") })).toEqual([[20, "t2"]]);
  });

  it("keeps only the project once two tasks disagree, whatever comes after", () => {
    const tasks = ["t1", "t2", "t3"].map((id) => ({
      id,
      title: `Task ${id}`,
      notes: "",
      projectId: "p-atlas",
    }));
    const rules = [
      rule("domain", "a.example", "p-atlas", { taskId: "t1" }),
      rule("domain", "b.example", "p-atlas", { taskId: "t2" }),
      rule("domain", "c.example", "p-atlas", { taskId: "t3" }),
    ];
    const mixed = (time: string) =>
      ["a.example", "b.example", "c.example"].map((site) =>
        row(time, site, "No Details", { seconds: 100 }),
      );
    // The last slot alone points at t3: the block still holds a disagreement.
    for (const input of [
      [...mixed("09:00"), ...mixed("09:05")],
      [...mixed("09:00"), ...rows("09:05", 1, "c.example")],
    ]) {
      const proposal = buildDayProposal(dayInput({ tasks, rules, rows: input }));
      expect(proposal.blocks).toHaveLength(1);
      expect(proposal.blocks[0]).toMatchObject({ projectId: "p-atlas", taskId: null });
    }
  });

  it("applies an explicit rule over history and heuristics", () => {
    const proposal = buildDayProposal(
      dayInput({
        rows: rows("09:00", 3, "linear.app", "Borealis backlog"),
        rules: [LINEAR],
        history: [
          entry("2026-11-09T14:00:00.000Z", "2026-11-09T15:00:00.000Z", "p-atlas", {
            "domain:linear.app": 3600,
          }),
        ],
      }),
    );
    expect(summary(proposal)).toEqual([["09:00", "09:15", "p-ic", "rule", "high"]]);
    expect(proposal.blocks[0].reasonDetail).toBe("domain: linear.app");
    expect(proposal.totals).toEqual([
      { key: "p-ic", projectId: "p-ic", taskId: null, minutes: 15, trackedSeconds: 900 },
    ]);
    expect(reconciles(proposal)).toBe(true);
  });

  it("learns from confirmed entries, but never from the day being proposed", () => {
    const learned = entry("2026-11-09T14:00:00.000Z", "2026-11-09T15:00:00.000Z", "p-atlas", {
      "channel:random-name": 3600,
    });
    const input = dayInput({
      rows: rows("09:00", 3, "Slack", "random-name (Channel) - Example Co - Slack"),
      history: [learned],
    });
    expect(summary(buildDayProposal(input))).toEqual([
      ["09:00", "09:15", "p-atlas", "history", "high"],
    ]);
    const sameDay = buildDayProposal({ ...input, history: [{ ...learned, date: TEST_DATE }] });
    expect(sameDay.blocks).toEqual([]);
    expect(sameDay.review).toHaveLength(1);
  });

  it("matches project names, day-task keywords, repositories and Pomodoros", () => {
    const named = buildDayProposal(
      dayInput({ rows: rows("09:00", 2, "docs.google.com", "Borealis launch plan") }),
    );
    expect(named.blocks[0]).toMatchObject({ projectId: "p-borealis", reason: "heuristic" });

    const tasks = [
      { id: "t1", title: "Calibrate telemetry sensors", notes: "", projectId: "p-atlas" },
    ];
    const keyword = buildDayProposal(
      dayInput({
        rows: rows("09:00", 2, "docs.google.com", "Telemetry sensors reading"),
        tasks,
        dayTaskIds: ["t1"],
      }),
    );
    expect(keyword.blocks[0]).toMatchObject({
      projectId: "p-atlas",
      taskId: "t1",
      reasonDetail: "mots-clés",
      reasons: [{ reason: "heuristic", detail: "sensors, telemetry", minutes: 10 }],
    });

    const repo = buildDayProposal(
      dayInput({
        projects: [{ id: "p-app", title: "Atlas App", status: "active" }],
        rows: rows("09:00", 2, "github.com", "Issues · demo-org/atlas-app"),
      }),
    );
    expect(repo.blocks[0]).toMatchObject({ projectId: "p-app", confidence: "high" });

    const pomodoro = buildDayProposal(
      dayInput({
        rows: rows("09:00", 3, "Terminal"),
        tasks,
        pomodoro: [
          {
            taskId: "t1",
            startedAt: "2026-11-10T14:00:00.000Z",
            endedAt: "2026-11-10T14:15:00.000Z",
          },
        ],
      }),
    );
    expect(pomodoro.blocks[0]).toMatchObject({
      projectId: "p-atlas",
      taskId: "t1",
      reason: "pomodoro",
      confidence: "high",
    });
  });

  it("uses git commits only when the screen shows a generic tool", () => {
    const commits = [
      {
        repo: "borealis",
        slug: "demo-org/borealis",
        authoredAt: "2026-11-10T14:12:00.000Z",
        subject: "Add exporter",
      },
    ];
    const generic = buildDayProposal(
      dayInput({ rows: rows("09:00", 3, "T3 Code (Alpha)", "T3 Code"), commits }),
    );
    expect(generic.blocks[0]).toMatchObject({
      projectId: "p-borealis",
      reason: "commit",
      reasonDetail: "demo-org/borealis",
    });
    expect(generic.blocks[0].evidence.commits).toEqual(["demo-org/borealis: Add exporter"]);
    expect(generic.blocks[0].signals["repo:borealis"]).toBeGreaterThan(0);

    const specific = buildDayProposal(
      dayInput({ rows: rows("09:00", 3, "docs.google.com", "Untitled"), commits }),
    );
    expect(specific.blocks).toEqual([]);
  });

  it("propagates to neighbours within 30 minutes, never transitively", () => {
    const proposal = buildDayProposal(
      dayInput({
        rows: [
          ...rows("09:00", 2, "linear.app"),
          ...rows("09:10", 10, "Claude"),
          ...rows("10:00", 2, "Claude"),
        ],
        rules: [LINEAR],
      }),
    );
    // 09:10 to 09:35 are within 30 minutes of the rule; later slots are not, even though their
    // own neighbours were filled. Most of the block is inferred, and its confidence says so.
    expect(summary(proposal)).toEqual([["09:00", "09:40", "p-ic", "rule", "low"]]);
    expect(proposal.blocks[0].reasons.map((item) => [item.reason, item.minutes])).toEqual([
      ["rule", 10],
      ["neighbour", 30],
    ]);
    expect(proposal.review.map((item) => item.minutes)).toEqual([30]);
    expect(proposal.review[0].suggestion).toBeNull();
  });

  it("trusts a sandwiched neighbour more than a one-sided one", () => {
    const sandwiched = buildDayProposal(
      dayInput({
        today: TEST_DATE,
        rows: [
          ...rows("09:00", 2, "linear.app"),
          ...rows("09:10", 4, "Claude"),
          ...rows("09:30", 2, "linear.app"),
        ],
        rules: [LINEAR],
      }),
    );
    expect(sandwiched.mode).toBe("recent");
    expect(summary(sandwiched)).toEqual([["09:00", "09:40", "p-ic", "rule", "medium"]]);
    expect(sandwiched.review).toEqual([]);
  });

  it("never lets a neighbour be more confident than its sources", () => {
    const input = dayInput({
      today: TEST_DATE,
      rows: [
        ...rows("09:00", 3, "linear.app"),
        ...rows("09:15", 2, "Claude"),
        ...rows("09:25", 3, "linear.app"),
      ],
      // Under 5 confirmed minutes: history only ever says "low".
      history: [
        entry("2026-11-09T14:00:00.000Z", "2026-11-09T14:05:00.000Z", "p-ic", {
          "domain:linear.app": 200,
        }),
      ],
    });
    const recent = buildDayProposal(input);
    expect(recent.mode).toBe("recent");
    expect(recent.blocks).toEqual([]);
    expect(recent.reconciliation.assignedSeconds).toBe(0);
    expect(recent.reconciliation.reviewSeconds).toBe(8 * 300);
    expect(recent.review.flatMap((item) => item.slotStarts)).toHaveLength(8);
    for (const item of recent.review) {
      expect(item.suggestion).toMatchObject({ confidence: "low", target: { projectId: "p-ic" } });
    }
  });

  it("assigns best effort in past days and asks for recent ones", () => {
    const input = dayInput({
      rows: [...rows("09:00", 2, "linear.app"), ...rows("09:10", 2, "Claude")],
      rules: [LINEAR],
    });
    const past = buildDayProposal(input);
    expect(past.mode).toBe("past");
    expect(past.review).toEqual([]);

    const recent = buildDayProposal({ ...input, today: "2026-11-12" });
    expect(recent.mode).toBe("recent");
    expect(recent.blocks.map((block) => block.minutes)).toEqual([10]);
    expect(recent.review[0].suggestion).toMatchObject({
      reason: "neighbour",
      confidence: "low",
      target: { projectId: "p-ic" },
    });
  });

  it("fills holes of at most 10 minutes between blocks of one project", () => {
    const filled = buildDayProposal(
      dayInput({
        rows: [...rows("09:00", 2, "linear.app"), ...rows("09:20", 2, "linear.app")],
        rules: [LINEAR],
      }),
    );
    expect(summary(filled)).toEqual([["09:00", "09:30", "p-ic", "rule", "high"]]);
    expect(filled.blocks[0].trackedSeconds).toBe(1200);

    const tooWide = buildDayProposal(
      dayInput({
        rows: [...rows("09:00", 2, "linear.app"), ...rows("09:25", 2, "linear.app")],
        rules: [LINEAR],
      }),
    );
    expect(tooWide.blocks).toHaveLength(2);
  });

  it("never fills a hole over leisure, another project or a confirmed entry", () => {
    const around = (middle: ReturnType<typeof row>[]) =>
      dayInput({
        rows: [...rows("09:00", 2, "linear.app"), ...middle, ...rows("09:15", 2, "linear.app")],
        rules: [LINEAR, rule("domain", "atlas.example", "p-atlas")],
      });
    const leisure = buildDayProposal(
      around([row("09:10", "youtube.com", "Clip", { category: "Video" })]),
    );
    expect(leisure.blocks).toHaveLength(2);
    expect(leisure.ignored[0]).toMatchObject({ reason: "leisure", explicit: false });

    const other = buildDayProposal(around([row("09:10", "atlas.example")]));
    expect(other.blocks.map((block) => block.projectId)).toEqual(["p-ic", "p-atlas", "p-ic"]);

    const confirmed = buildDayProposal({
      ...around([]),
      entries: [entry("2026-11-10T14:10:00.000Z", "2026-11-10T14:15:00.000Z", "p-atlas")],
    });
    expect(confirmed.blocks).toHaveLength(2);
  });

  it("drops a 5-minute fragment unless its evidence is strong", () => {
    const weak = buildDayProposal(
      dayInput({ rows: rows("09:00", 1, "docs.google.com", "Borealis note") }),
    );
    expect(weak.blocks).toEqual([]);
    expect(weak.review[0].suggestion?.target?.projectId).toBe("p-borealis");

    const strong = buildDayProposal(
      dayInput({ rows: rows("09:00", 1, "linear.app"), rules: [LINEAR] }),
    );
    expect(strong.blocks.map((block) => block.minutes)).toEqual([5]);
  });

  it("leaves leisure unassigned unless a rule or a correction claims it", () => {
    const input = dayInput({
      rows: rows("09:00", 2, "youtube.com", "Talk", { category: "Video" }),
      history: [
        entry("2026-11-09T14:00:00.000Z", "2026-11-09T15:00:00.000Z", "p-atlas", {
          "domain:youtube.com": 3600,
        }),
      ],
    });
    expect(buildDayProposal(input).blocks).toEqual([]);
    expect(
      buildDayProposal({ ...input, rules: [rule("domain", "youtube.com", "p-ic")] }).blocks[0]
        .projectId,
    ).toBe("p-ic");
    const starts = buildDayProposal(input).ignored[0].slotStarts;
    const corrected = buildDayProposal(input, {
      overrides: Object.fromEntries(
        starts.map((start) => [start, { kind: "assign", projectId: "p-atlas", taskId: null }]),
      ),
    });
    expect(corrected.blocks[0]).toMatchObject({ projectId: "p-atlas", reason: "manual" });
  });

  it("writes explicit ignores, not the leisure it merely skipped", () => {
    const proposal = buildDayProposal(
      dayInput({
        rows: [
          ...rows("09:00", 2, "youtube.com", "Clip", { category: "Video" }),
          ...rows("09:10", 2, "news.example", "Headlines"),
        ],
        rules: [rule("domain", "news.example", null, { action: "ignore" })],
      }),
    );
    const drafts = buildEntryDrafts(proposal, { keepEvidence: false });
    expect(drafts.map((draft) => [draft.kind, draft.reason, draft.evidence])).toEqual([
      ["ignored", "rule", null],
    ]);
  });

  it("proposes only aligned, disjoint blocks that avoid confirmed entries", () => {
    const entries = [entry("2026-11-10T14:20:00.000Z", "2026-11-10T14:40:00.000Z", "p-atlas")];
    const proposal = buildDayProposal(
      dayInput({
        rows: [...rows("09:00", 8, "linear.app"), ...rows("09:40", 6, "atlas.example")],
        rules: [LINEAR, rule("domain", "atlas.example", "p-atlas")],
        entries,
      }),
    );
    for (const block of proposal.blocks) {
      expect(Date.parse(block.startAt) % SLOT_MS).toBe(0);
      expect(Date.parse(block.endAt) % SLOT_MS).toBe(0);
    }
    const drafts = buildEntryDrafts(proposal, { keepEvidence: true });
    expect(() => assertNoOverlap(drafts, entries)).not.toThrow();
    expect(proposal.reconciliation.confirmedSeconds).toBe(1200);
    expect(reconciles(proposal)).toBe(true);
  });

  it("settles only the residue with AI suggestions", () => {
    const input = dayInput({
      today: "2026-11-12",
      rows: [...rows("09:00", 2, "linear.app"), ...rows("11:00", 2, "Claude")],
      rules: [LINEAR],
    });
    const starts = buildDayProposal(input).review[0].slotStarts;
    const withAi = buildDayProposal(input, {
      aiSuggestions: Object.fromEntries(
        starts.map((start) => [start, { projectId: "p-borealis", ignore: false }]),
      ),
    });
    // A recent day: the model only ever suggests.
    expect(withAi.blocks.map((block) => block.projectId)).toEqual(["p-ic"]);
    expect(withAi.review[0].suggestion).toMatchObject({
      reason: "ai",
      confidence: "low",
      target: { projectId: "p-borealis" },
    });
  });

  it("is deterministic and independent of row order", () => {
    const input = dayInput({
      rows: [
        ...rows("09:00", 6, "linear.app", "ATL-1", { seconds: 150 }),
        ...rows("09:00", 6, "Slack", "borealis (Channel) - Example Co - Slack", { seconds: 150 }),
      ],
      rules: [LINEAR],
    });
    const first = buildDayProposal(input);
    expect(buildDayProposal(input)).toEqual(first);
    expect(buildDayProposal({ ...input, rows: [...input.rows].reverse() })).toEqual(first);
  });

  it("handles the repeated hour of a fall-back day without overlapping blocks", () => {
    const date = "2026-11-01";
    const proposal = buildDayProposal(
      dayInput({
        date,
        rows: [
          ...rows("00:50", 18, "linear.app", "No Details", { date }),
          ...rows("01:00", 12, "linear.app", "No Details", { date }),
        ],
        rules: [LINEAR],
      }),
    );
    expect(proposal.blocks).toHaveLength(1);
    expect(proposal.reconciliation.importedSeconds).toBe(30 * 300);
    expect(reconciles(proposal)).toBe(true);
  });
});
