import { describe, expect, it } from "vitest";
import type { FinanceRecurringSeries, FinanceTransaction } from "./finance";
import { eveningFinanceAlert, recurringChanges } from "./finance-review";

const series = (patch: Partial<FinanceRecurringSeries> = {}): FinanceRecurringSeries => ({
  id: "series:1",
  merchantKey: "loyer",
  accountId: "account:1",
  categoryId: null,
  cadence: "monthly",
  expectedAmountMinor: -10_000,
  amountToleranceMinor: 100,
  dayOfMonth: 12,
  lastSeenDate: "2026-02-12",
  nextExpectedDate: "2026-03-12",
  occurrenceCount: 4,
  status: "active",
  confirmedByUser: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...patch,
});

const exhausted = { categoryId: "category:1", status: "exhausted" as const };
const forecast = (cashRunoutDate: string | null, envelopes: unknown[] = []) =>
  ({ cashRunoutDate, envelopes }) as Parameters<typeof eveningFinanceAlert>[0]["forecast"];

describe("eveningFinanceAlert", () => {
  const today = "2026-03-10";

  it("says one thing: cash first, then a bill due, then an empty envelope", () => {
    expect(
      eveningFinanceAlert({
        today,
        forecast: forecast("2026-03-20", [exhausted]),
        series: [series()],
      }),
    ).toEqual({ kind: "cash", date: "2026-03-20" });
    expect(
      eveningFinanceAlert({
        today,
        forecast: forecast("2026-04-20", [exhausted]),
        series: [series()],
      }),
    ).toMatchObject({ kind: "bill", date: "2026-03-12", amountMinor: 10_000 });
    expect(
      eveningFinanceAlert({ today, forecast: forecast(null, [exhausted]), series: [] }),
    ).toEqual({ kind: "envelope", categoryId: "category:1" });
  });

  it("moves on from a bill you made a task of", () => {
    expect(
      eveningFinanceAlert({
        today,
        forecast: forecast(null, [exhausted]),
        series: [series()],
        handled: (merchantKey, date) => merchantKey === "loyer" && date === "2026-03-12",
      }),
    ).toEqual({ kind: "envelope", categoryId: "category:1" });
  });

  it("says nothing when nothing needs you", () => {
    const later = series({ nextExpectedDate: "2026-03-14" });
    const income = series({ expectedAmountMinor: 10_000 });
    const dismissed = series({ status: "ended" });

    expect(
      eveningFinanceAlert({ today, forecast: forecast(null), series: [later, income, dismissed] }),
    ).toBeNull();
  });
});

describe("recurringChanges", () => {
  const paid = (postedDate: string, amountMinor = -10_000, merchantKey = "loyer") =>
    ({ merchantKey, accountId: "account:1", postedDate, amountMinor }) as FinanceTransaction;
  /** The account was followed well before. */
  const history = paid("2025-09-01", -500, "autre");

  it("names a bill paid another amount than the time before, once", () => {
    const usual = [
      history,
      paid("2025-10-02"),
      paid("2025-11-02"),
      paid("2025-12-02"),
      paid("2026-01-02"),
    ];
    expect(
      recurringChanges([series()], [...usual, paid("2026-02-02", -10_050)], "2026-02"),
    ).toEqual([]);
    const raised = [...usual, paid("2026-02-02", -12_000), paid("2026-03-02", -12_000)];
    expect(recurringChanges([series()], raised, "2026-02")).toMatchObject([
      { kind: "amount", paidMinor: 12_000, previousMinor: 10_000 },
    ]);
    // The month after, and the month before, say nothing.
    expect(recurringChanges([series()], raised, "2026-03")).toEqual([]);
    expect(recurringChanges([series()], raised, "2026-01")).toEqual([]);
  });

  it("calls a bill new the month it comes back often enough, never on a first import", () => {
    const payments = [paid("2026-01-02"), paid("2026-02-02"), paid("2026-03-02")];
    expect(recurringChanges([series()], [history, ...payments], "2026-03")).toMatchObject([
      { kind: "new" },
    ]);
    expect(recurringChanges([series()], payments, "2026-03")).toEqual([]);
    // Added by you from one payment.
    expect(recurringChanges([series()], [history, paid("2026-03-02")], "2026-03")).toMatchObject([
      { kind: "new" },
    ]);
  });
});
