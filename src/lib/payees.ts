// Staff-payee matching: which register person a Xero cost line belongs to.
// Pure so it can be unit-tested; billing.ts loads the aliases and calls in.

export type PayeeMatchMode = "exact" | "contains" | "word" | "exclude";

export type PayeeAlias = { employeeId: string; matchText: string; matchMode: PayeeMatchMode | string };

/** Case-insensitive alias test against supplier, then reference, then description. */
export function payeeHit(matchText: string, matchMode: string, supplier: string | null, reference: string | null, description: string | null): boolean {
  const t = matchText.trim().toLowerCase();
  if (!t) return false;
  // "word" (and "exclude") match whole words only, so the alias "Dom" never
  // hits "domain" and "Alex" never hits "Alexander Forbes".
  const wholeWord = matchMode === "word" || matchMode === "exclude";
  const wordRe = wholeWord ? new RegExp(`\\b${t.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&")}\\b`, "i") : null;
  for (const field of [supplier, reference, description]) {
    if (!field) continue;
    const v = String(field).toLowerCase();
    if (wordRe ? wordRe.test(v) : matchMode === "exact" ? v.trim() === t : v.includes(t)) return true;
  }
  return false;
}

/**
 * The person a line belongs to: the first matching positive alias, unless one
 * of that person's "exclude" aliases also hits (rent paid to a director,
 * suppliers whose bank reference carries a staff member's name).
 */
export function resolvePayee(aliases: PayeeAlias[], supplier: string | null, reference: string | null, description: string | null): string | null {
  const excluded = new Set<string>();
  for (const a of aliases) {
    if (a.matchMode === "exclude" && payeeHit(a.matchText, "exclude", supplier, reference, description)) excluded.add(a.employeeId);
  }
  for (const a of aliases) {
    if (a.matchMode === "exclude" || excluded.has(a.employeeId)) continue;
    if (payeeHit(a.matchText, String(a.matchMode), supplier, reference, description)) return a.employeeId;
  }
  return null;
}

export function parsePayeeMode(v: unknown): PayeeMatchMode {
  return v === "exact" || v === "word" || v === "exclude" ? v : "contains";
}
