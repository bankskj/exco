/**
 * House naming for staff incentive lines: what Xero calls "Bonus - UKG - Danie"
 * or "MRA completion - Bonus Danie" is shown in Exco as "Danie - Commission - UKG".
 * Applied when Xero lines are synced, so the wording stays consistent site wide.
 */
const COMMISSION_STAFF = ["Danie"];

export function houseLabel(text: string | null): string | null {
  if (!text) return text;
  for (const name of COMMISSION_STAFF) {
    const nameRe = new RegExp(`\\b${name}\\b`, "i");
    if (!nameRe.test(text) || !/\bbonus(es)?\b/i.test(text)) continue;
    const rest = text
      .replace(new RegExp(`\\b${name}\\b`, "gi"), " ")
      .replace(/\bbonus(es)?\b/gi, " ")
      .split(/\s*[-–—:|]\s*/)
      .map((p) => p.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" - ");
    return rest ? `${name} - Commission - ${rest}` : `${name} - Commission`;
  }
  return text;
}
