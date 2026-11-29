import { describe, it, expect } from "vitest";
import { buildDebitMonth, debitDate, saHolidays, type DebitOrder } from "../src/lib/debit_orders";

const o = (id: string, day: number, amount: number): DebitOrder =>
  ({ id, name: id, narration: null, day, amount, category: null, active: 1, notes: null });

describe("debitDate", () => {
  it("moves a Sunday to Monday (1 Nov 2026 → 2 Nov, as on the statement)", () => {
    expect(debitDate(1, "2026-11").date).toBe("2026-11-02");
  });
  it("keeps Saturdays (1 Aug 2026 ran on the Saturday)", () => {
    expect(debitDate(1, "2026-08").date).toBe("2026-08-01");
  });
  it("uses the last day for day 31 in short months and moves back rather than into next month", () => {
    expect(debitDate(31, "2026-02").date).toBe("2026-02-28");
    expect(debitDate(31, "2026-05")).toEqual({ nominal: "2026-05-31", date: "2026-05-30" });
  });
  it("skips public holidays, including Sunday holidays moved to Monday", () => {
    expect(saHolidays(2026).has("2026-04-03")).toBe(true); // Good Friday
    expect(debitDate(16, "2026-12").date).toBe("2026-12-17"); // Day of Reconciliation
    expect(debitDate(1, "2027-01").date).toBe("2027-01-02"); // New Year's Day
  });
});

describe("buildDebitMonth", () => {
  const orders = [o("a", 1, 100), o("b", 15, 50), o("c", 31, 25), { ...o("x", 5, 999), active: 0 }];
  it("totals, cumulative and remaining by date", () => {
    const r = buildDebitMonth(orders, "2026-12", "2026-11-29", 1000);
    expect(r.total).toBe(175);
    expect(r.items.map((i) => [i.date, i.cumulative, i.remaining])).toEqual([
      ["2026-12-01", 100, 175], ["2026-12-15", 150, 75], ["2026-12-31", 175, 25],
    ]);
    expect(r.isCurrent).toBe(false);
    expect(r.weeks[0]).toMatchObject({ label: "1–6 Dec", total: 100, neededAtStart: 175, bankAfter: null });
    expect(r.weeks.at(-1)!.cumulative).toBe(175);
  });
  it("runs the bank down only for debits still to come in the current month", () => {
    const r = buildDebitMonth(orders, "2026-12", "2026-12-10", 1000);
    expect(r.stillToGo).toBe(75);
    expect(r.bankAfterAll).toBe(925);
    expect(r.weeks.find((w) => w.start <= "2026-12-15" && w.end >= "2026-12-15")!.bankAfter).toBe(950);
  });
});
