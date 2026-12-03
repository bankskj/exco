import { describe, expect, it } from "vitest";
import { lastCapturedPeriod, lastPaidByEmployee, registerDrift, type Employee, type PayrollEntry } from "../src/data/payroll";

const emp = (id: string, over: Partial<Employee> = {}): Employee => ({
  id, name: id, mentor: null, ctc: 10000, paye_default: 1000, type: "za", status: "active", inactive_date: null, variable_pay: 0, sort_order: 0, ...over,
});
const pe = (employee_id: string, period: string, gross: number, paye = 0): PayrollEntry => ({ id: `${employee_id}${period}`, employee_id, period, gross, paye });

describe("payroll register sync", () => {
  const employees = [emp("a"), emp("b"), emp("c")];
  const entries = [
    pe("a", "2026-10", 10000, 1000), pe("b", "2026-10", 9000), pe("c", "2026-10", 10000),
    pe("a", "2026-11", 10000, 1000), pe("b", "2026-11", 9500),
    pe("a", "2027-02", 12000), // captured ahead of time — a planned month
  ];

  it("a month counts as captured once half the active staff have entries", () => {
    expect(lastCapturedPeriod(employees, entries)).toBe("2026-11");
  });

  it("last paid ignores months after the last captured one", () => {
    const last = lastPaidByEmployee(entries, "2026-11");
    expect(last.get("a")).toEqual({ period: "2026-11", gross: 10000, paye: 1000 });
    expect(last.get("c")?.period).toBe("2026-10");
  });

  it("flags CTC and PAYE drift against the last paid month", () => {
    const last = lastPaidByEmployee(entries, "2026-11");
    expect(registerDrift(employees[0], last.get("a"))).toBeNull();
    expect(registerDrift(employees[1], last.get("b"))).toEqual({ gross: true, paye: false });
    expect(registerDrift(emp("a", { paye_default: 800 }), last.get("a"))).toEqual({ gross: false, paye: true });
    expect(registerDrift(emp("b", { variable_pay: 1 }), last.get("b"))).toBeNull();
    expect(registerDrift(emp("x", { type: "international", paye_default: 0 }), { period: "2026-11", gross: 10000, paye: 0 })).toBeNull();
  });
});
