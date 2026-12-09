// Cost rule matching and split arithmetic for the Client Billing module.
// All amounts are integer cents; percentage application uses Math.round and
// the LAST piece always absorbs the rounding difference so pieces sum exactly.

import type { CostRule, TargetKind } from "./billing_types";

export type MatchableLine = {
  supplier: string | null;
  description: string | null;
  glCode: string | null;
  txnDate: string;
};

export function ruleMatches(rule: CostRule, line: MatchableLine): boolean {
  if (!rule.active) return false;
  if (rule.supplierMatch !== null) {
    // The vendor match also reads the bank narration: card payments arrive
    // under the generic "Bank Transaction" payee with the vendor's name only
    // in the description (same reasoning as staff payee aliases).
    const m = rule.supplierMatch.toLowerCase();
    const inSupplier = line.supplier !== null && line.supplier.toLowerCase().includes(m);
    const inDescription = line.description !== null && line.description.toLowerCase().includes(m);
    if (!inSupplier && !inDescription) return false;
  }
  if (rule.descriptionMatch !== null) {
    if (line.description === null) return false;
    if (!line.description.toLowerCase().includes(rule.descriptionMatch.toLowerCase())) return false;
  }
  if (rule.glCode !== null && line.glCode !== rule.glCode) return false;
  // YYYY-MM-DD strings compare correctly lexicographically.
  if (rule.effectiveFrom !== null && line.txnDate < rule.effectiveFrom) return false;
  if (rule.effectiveTo !== null && line.txnDate > rule.effectiveTo) return false;
  return true;
}

export function firstMatchingRule(rules: CostRule[], line: MatchableLine): CostRule | null {
  const ordered = [...rules].sort(
    (a, b) => a.priority - b.priority || a.name.localeCompare(b.name)
  );
  for (const rule of ordered) {
    if (ruleMatches(rule, line)) return rule;
  }
  return null;
}

export type SplitPiece = { targetKind: TargetKind; projectId: string | null; employeeId: string | null; amountC: number };

/** Percent splits: callers guarantee pcts total 100. Last split absorbs rounding. */
export function applyPctSplits(
  amountC: number,
  splits: { targetKind: TargetKind; projectId: string | null; employeeId?: string | null; pct: number }[]
): SplitPiece[] {
  if (splits.length === 0 || amountC === 0) return [];
  const pieces: SplitPiece[] = [];
  let allocated = 0;
  for (let i = 0; i < splits.length; i++) {
    const s = splits[i];
    const amt = i === splits.length - 1 ? amountC - allocated : Math.round((amountC * s.pct) / 100);
    allocated += amt;
    if (amt !== 0) pieces.push({ targetKind: s.targetKind, projectId: s.projectId, employeeId: s.employeeId ?? null, amountC: amt });
  }
  return pieces;
}

export function applyRuleSplits(amountC: number, rule: CostRule): SplitPiece[] {
  if (amountC === 0) return [];

  // 'paye' mode is resolved by the engine (it needs the payroll register);
  // here it is one staff-marker piece so previews can label it.
  if (rule.mode === "paye") return [{ targetKind: "staff", projectId: null, employeeId: null, amountC }];

  if (rule.mode === "percent") {
    const pctSplits = rule.splits
      .filter((s) => s.pct !== null)
      .map((s) => ({ targetKind: s.targetKind as TargetKind, projectId: s.projectId, employeeId: s.employeeId ?? null, pct: s.pct as number }));
    return applyPctSplits(amountC, pctSplits);
  }

  // Fixed mode.
  const pieces: SplitPiece[] = [];
  const push = (targetKind: TargetKind, projectId: string | null, employeeId: string | null, amt: number) => {
    if (amt !== 0) pieces.push({ targetKind, projectId, employeeId, amountC: amt });
  };
  const fixed = rule.splits.filter((s) => !s.isRemainder && s.fixedC !== null);
  const remainderSplit = rule.splits.find((s) => s.isRemainder) ?? null;
  const sumFixed = fixed.reduce((t, s) => t + (s.fixedC as number), 0);

  if (amountC >= sumFixed) {
    for (const s of fixed) push(s.targetKind, s.projectId, s.employeeId ?? null, s.fixedC as number);
    const leftover = amountC - sumFixed;
    if (remainderSplit !== null) push(remainderSplit.targetKind, remainderSplit.projectId, remainderSplit.employeeId ?? null, leftover);
    else push("overhead", null, null, leftover); // no remainder split: leftover stays allocated via overhead
  } else if (sumFixed > 0) {
    // Shortfall (or negative amount): scale fixed amounts pro rata, last absorbs.
    let allocated = 0;
    for (let i = 0; i < fixed.length; i++) {
      const s = fixed[i];
      const amt =
        i === fixed.length - 1
          ? amountC - allocated
          : Math.round((amountC * (s.fixedC as number)) / sumFixed);
      allocated += amt;
      push(s.targetKind, s.projectId, s.employeeId ?? null, amt);
    }
    // Remainder split gets 0 in a shortfall (dropped).
  } else if (remainderSplit !== null) {
    push(remainderSplit.targetKind, remainderSplit.projectId, remainderSplit.employeeId ?? null, amountC);
  } else {
    push("overhead", null, null, amountC);
  }
  return pieces;
}

// ---------------------------------------------------------------------------
// Automatic rule names
// ---------------------------------------------------------------------------

/** What a rule matches on, as the left side of its name. */
export function ruleSubject(r: Pick<CostRule, "supplierMatch" | "descriptionMatch" | "glCode">): string {
  return r.supplierMatch ?? r.descriptionMatch ?? (r.glCode ? `Account ${r.glCode}` : "Rule");
}

/**
 * A name that says where the money goes, e.g. "Hetzner → 70% Overhead / 30% General"
 * or "Cloudflare → Overhead (acct 315)". `targetName` resolves project / staff ids.
 */
export function autoRuleName(
  r: Pick<CostRule, "supplierMatch" | "descriptionMatch" | "glCode" | "mode" | "splits">,
  targetName: (kind: "project" | "staff", id: string | null) => string,
): string {
  const label = (s: CostRule["splits"][number]) =>
    s.targetKind === "overhead" ? "Overhead" : targetName(s.targetKind, s.targetKind === "staff" ? s.employeeId : s.projectId);
  let dest: string;
  if (r.mode === "paye") dest = "staff by PAYE";
  else if (r.mode === "fixed") {
    const fixed = r.splits.filter((s) => !s.isRemainder && s.fixedC != null);
    const rest = r.splits.filter((s) => s.isRemainder);
    dest = [
      ...fixed.map((s) => `R ${Math.round((s.fixedC ?? 0) / 100).toLocaleString("en-ZA").replace(/,/g, " ")} ${label(s)}`),
      ...rest.map((s) => `rest ${label(s)}`),
    ].join(" / ") || "—";
  } else {
    const legs = [...r.splits].filter((s) => (s.pct ?? 0) > 0).sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0));
    dest = legs.length === 1 ? label(legs[0]) : legs.map((s) => `${Number((s.pct ?? 0).toFixed(2))}% ${label(s)}`).join(" / ") || "—";
  }
  const acct = r.glCode && (r.supplierMatch || r.descriptionMatch) ? ` (acct ${r.glCode})` : "";
  return `${ruleSubject(r)} → ${dest}${acct}`;
}

/**
 * True when a rule's name was generated (or follows the generated pattern),
 * so it can be regenerated when the rule changes. Hand-written names
 * ("SARS PAYE", "Hosting for ABF") are left alone. Blank counts as automatic.
 */
export function isAutoRuleName(name: string, subjects: (string | null)[]): boolean {
  const n = name.trim();
  if (!n) return true;
  return subjects.some((s) => s != null && s !== "" && (n.startsWith(`${s} → `) || n === `${s} split`));
}
