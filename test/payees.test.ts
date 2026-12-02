import { describe, expect, it } from "vitest";
import { payeeHit, resolvePayee, parsePayeeMode, type PayeeAlias } from "../src/lib/payees";

const aliases: PayeeAlias[] = [
  { employeeId: "walter", matchText: "Walter", matchMode: "word" },
  { employeeId: "walter", matchText: "rent", matchMode: "exclude" },
  { employeeId: "kevin", matchText: "Kevin", matchMode: "word" },
  { employeeId: "kevin", matchText: "Multibid", matchMode: "exclude" },
  { employeeId: "dom", matchText: "Dom", matchMode: "word" },
];

describe("payee matching", () => {
  it("matches whole words only", () => {
    expect(payeeHit("Dom", "word", "Domain renewals", null, null)).toBe(false);
    expect(payeeHit("Dom", "word", null, "PAY DOM ELULA", null)).toBe(true);
  });

  it("an exclude alias releases that person's line", () => {
    expect(resolvePayee(aliases, "Walter Mandizvidza", "WALTER MANDIZVIDZA ELULA ONLINE", null)).toBe("walter");
    expect(resolvePayee(aliases, "Walter Mandizvidza", "WALTER S RENT GUH15", null)).toBeNull();
    expect(resolvePayee(aliases, "Multibid Vendors", "MULTIBID MARKETING KEVIN BANKS", null)).toBeNull();
    expect(resolvePayee(aliases, "Kevin Banks", "KJ BANKS ELULA ONLINE", null)).toBe("kevin");
  });

  it("an exclude only blocks its own person", () => {
    expect(resolvePayee(aliases, "Dom", "Rent share", null)).toBe("dom");
  });

  it("exclude is whole-word, so 'rent' leaves 'current' alone", () => {
    expect(resolvePayee(aliases, "Walter Mandizvidza", "current month salary", null)).toBe("walter");
  });

  it("parses modes", () => {
    expect(parsePayeeMode("exclude")).toBe("exclude");
    expect(parsePayeeMode("bogus")).toBe("contains");
  });
});
