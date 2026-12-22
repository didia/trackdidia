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
  const paid = (amountMinor: number) =>
    ({
      merchantKey: "loyer",
      accountId: "account:1",
      postedDate: "2026-03-02",
      amountMinor,
    }) as FinanceTransaction;

  it("names bills first seen in the month or paid for another amount", () => {
    expect(recurringChanges([series()], [paid(-10_050)], "2026-03")).toEqual([]);
    expect(recurringChanges([series()], [paid(-12_000)], "2026-03")).toEqual([
      { kind: "amount", merchantKey: "loyer", expectedMinor: 10_000, paidMinor: 12_000 },
    ]);
    expect(
      recurringChanges([series({ createdAt: "2026-03-05T00:00:00.000Z" })], [], "2026-03"),
    ).toMatchObject([{ kind: "new" }]);
  });
});
