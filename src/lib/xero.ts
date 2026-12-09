// Xero OAuth 2.0 (authorization code + rotating refresh tokens) and the
// Repeating Invoices API. Connection state persists in app_meta.

import { getAllMeta, setMeta } from "../data/db";

const AUTH_URL = "https://login.xero.com/identity/connect/authorize";
const TOKEN_URL = "https://identity.xero.com/connect/token";
import { houseLabel } from "./labels";

const CONNECTIONS_URL = "https://api.xero.com/connections";
const REPEATING_URL = "https://api.xero.com/api.xro/2.0/RepeatingInvoices";

// This Xero app exposes the granular scope set (no accounting.transactions).
// Repeating bills are invoice-family objects → accounting.invoices.read;
// contacts.read for embedded vendor names; settings.read for org info;
// offline_access for refresh tokens.
export const XERO_SCOPES = "offline_access accounting.invoices.read accounting.banktransactions.read accounting.reports.profitandloss.read accounting.reports.balancesheet.read accounting.contacts.read accounting.settings.read projects.read";

export type XeroTokens = {
  access_token: string;
  refresh_token: string;
  expires_in: number; // seconds
};

export type XeroState = {
  configured: boolean; // client id+secret present
  connected: boolean; // refresh token stored
  orgName: string | null;
  lastSync: string | null;
  callbackUrl: string; // the exact redirect_uri this deployment sends to Xero
};

export function authUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: XERO_SCOPES,
    state,
  });
  return `${AUTH_URL}?${q.toString()}`;
}

function basicAuth(clientId: string, clientSecret: string): string {
  return "Basic " + btoa(`${clientId}:${clientSecret}`);
}

async function tokenRequest(clientId: string, clientSecret: string, form: Record<string, string>): Promise<XeroTokens> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: basicAuth(clientId, clientSecret), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  if (!res.ok) throw new Error(`Xero token endpoint ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as XeroTokens;
}

export function exchangeCode(clientId: string, clientSecret: string, code: string, redirectUri: string): Promise<XeroTokens> {
  return tokenRequest(clientId, clientSecret, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
}

export function refreshTokens(clientId: string, clientSecret: string, refreshToken: string): Promise<XeroTokens> {
  return tokenRequest(clientId, clientSecret, { grant_type: "refresh_token", refresh_token: refreshToken });
}

export async function persistTokens(db: D1Database, t: XeroTokens): Promise<void> {
  await setMeta(db, "xero_access_token", t.access_token);
  await setMeta(db, "xero_refresh_token", t.refresh_token); // rotates on every refresh — must persist
  await setMeta(db, "xero_access_expires", String(Date.now() + (t.expires_in - 60) * 1000));
}

/** A valid access token, refreshing (and persisting the rotated refresh token) if needed. */
export async function ensureAccessToken(db: D1Database, clientId: string, clientSecret: string): Promise<string | null> {
  const m = await getAllMeta(db);
  if (!m.xero_refresh_token) return null;
  const expires = Number(m.xero_access_expires ?? 0);
  if (m.xero_access_token && Date.now() < expires) return m.xero_access_token;
  const t = await refreshTokens(clientId, clientSecret, m.xero_refresh_token);
  await persistTokens(db, t);
  return t.access_token;
}

export async function fetchConnections(accessToken: string): Promise<{ tenantId: string; tenantName: string }[]> {
  const res = await fetch(CONNECTIONS_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`Xero connections ${res.status}`);
  const list = (await res.json()) as any[];
  return list.map((c) => ({ tenantId: c.tenantId, tenantName: c.tenantName }));
}

// ---- repeating invoices (bills) -------------------------------------------

export type XeroRepeatingBill = {
  xero_id: string;
  name: string;
  vendor: string | null;
  amount: number;
  frequency: string;
  interval_months: number;
  next_date: string | null;
  currency: string;
};

/** '/Date(1518685950940+0000)/' → 'YYYY-MM-DD' */
function parseXeroDate(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = v.match(/\/Date\((\d+)/);
  if (!m) return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
  return new Date(Number(m[1])).toISOString().slice(0, 10);
}

function scheduleToFrequency(unit: string, period: number): { frequency: string; interval_months: number } {
  if (unit === "WEEKLY") {
    const months = (period * 7) / 30.436875; // average month length
    if (period === 1) return { frequency: "weekly", interval_months: 12 / 52 };
    return { frequency: `every ${period} weeks`, interval_months: months };
  }
  // MONTHLY
  if (period === 1) return { frequency: "monthly", interval_months: 1 };
  if (period === 3) return { frequency: "quarterly", interval_months: 3 };
  if (period === 6) return { frequency: "biannual", interval_months: 6 };
  if (period === 12) return { frequency: "annual", interval_months: 12 };
  return { frequency: `every ${period} months`, interval_months: period };
}

export type VendorSummary = {
  key: string; // Xero ContactID
  name: string;
  months: Record<string, number>; // 'YYYY-MM' -> total billed
  monthCount: number;
  billCount: number;
  total: number;
  avgMonthly: number; // average over months actually billed
  currency: string;
  bills: { date: string; amount: number; reference: string | null }[];
};

/**
 * All ACCPAY bill activity in the last `monthsBack` months, grouped by vendor
 * with per-month totals. The recurring decision (track/exclude/threshold) is
 * made by the caller.
 */
export async function fetchVendorBillSummary(accessToken: string, tenantId: string, monthsBack = 6): Promise<VendorSummary[]> {
  const now = new Date();
  const sinceM = now.getUTCMonth() + 1 - monthsBack;
  const y = sinceM >= 1 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  const m = ((sinceM - 1 + 12) % 12) + 1;
  const hdrs = { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": tenantId, Accept: "application/json" };
  const q = new URLSearchParams({
    where: `Type=="ACCPAY" AND Date >= DateTime(${y},${String(m).padStart(2, "0")},01)`,
  });
  const res = await fetch(`https://api.xero.com/api.xro/2.0/Invoices?${q.toString()}`, { headers: hdrs });
  if (!res.ok) throw new Error(`Xero Invoices ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = (await res.json()) as any;

  // Spend-money bank transactions: direct payments that never become bills.
  // Paged fetch; tolerated to fail (e.g. before the scope is re-consented).
  const bankTxns: any[] = [];
  try {
    for (let page = 1; page <= 10; page++) {
      const bq = new URLSearchParams({
        where: `Type=="SPEND" AND Date >= DateTime(${y},${String(m).padStart(2, "0")},01)`,
        page: String(page),
      });
      const bres = await fetch(`https://api.xero.com/api.xro/2.0/BankTransactions?${bq.toString()}`, { headers: hdrs });
      if (!bres.ok) break;
      const bdata = (await bres.json()) as any;
      const list = bdata.BankTransactions ?? [];
      bankTxns.push(...list);
      if (list.length < 100) break;
    }
  } catch {
    // bank-transaction scope not granted yet — bills-only summary
  }

  // Ignore mis-captured dates (e.g. a bill typed as year 3107) — anything
  // outside the fetch window up to the end of the current month.
  const sinceMonth = `${y}-${String(m).padStart(2, "0")}`;
  const currentMonth = now.toISOString().slice(0, 7);

  const byVendor = new Map<string, VendorSummary>();
  const sources: { rows: any[]; statuses: string[]; refField: (r: any) => string | null }[] = [
    { rows: data.Invoices ?? [], statuses: ["AUTHORISED", "PAID"], refField: (r) => (r.InvoiceNumber ? String(r.InvoiceNumber) : r.Reference ? String(r.Reference) : null) },
    { rows: bankTxns, statuses: ["AUTHORISED"], refField: (r) => (r.Reference ? `(bank) ${r.Reference}` : "(bank)") },
  ];
  for (const src of sources)
  for (const inv of src.rows) {
    if (!src.statuses.includes(inv.Status)) continue;
    // Bank rows: only spend money reconciled to a real payee — with one
    // exception: SARS payments (recognisable by reference) are real business
    // outflows and group under a synthetic "SARS" vendor. Other generic
    // "Bank Transaction" lines are transfers / salary EFTs — skipped.
    let keyOverride: string | null = null;
    let nameOverride: string | null = null;
    if (src.rows === bankTxns) {
      const cn = String(inv.Contact?.Name ?? "").trim();
      const ref = String(inv.Reference ?? "");
      if (/\bSARS/i.test(ref) || /^SARS\b/i.test(cn)) {
        keyOverride = "sars";
        nameOverride = "SARS (tax)";
      } else if (!cn || /^bank transaction$/i.test(cn)) continue;
    }
    const key = keyOverride ?? String(inv.Contact?.ContactID ?? inv.Contact?.Name ?? "unknown");
    const month = (parseXeroDate(inv.Date) ?? "").slice(0, 7);
    if (!month) continue;
    if (month < sinceMonth || month > currentMonth) continue;
    if (!byVendor.has(key)) {
      byVendor.set(key, {
        key,
        name: nameOverride ?? String(inv.Contact?.Name ?? "Unknown vendor"),
        months: {},
        monthCount: 0,
        billCount: 0,
        total: 0,
        avgMonthly: 0,
        currency: String(inv.CurrencyCode ?? "ZAR"),
        bills: [],
      });
    }
    const v = byVendor.get(key)!;
    const amt = Number(inv.Total ?? 0);
    const fullDate = parseXeroDate(inv.Date);
    v.months[month] = (v.months[month] ?? 0) + amt;
    v.total += amt;
    v.billCount++;
    if (fullDate) v.bills.push({ date: fullDate, amount: amt, reference: src.refField(inv) });
  }
  const out = [...byVendor.values()];
  for (const v of out) {
    v.monthCount = Object.keys(v.months).length;
    v.avgMonthly = v.monthCount ? Math.round((v.total / v.monthCount) * 100) / 100 : 0;
  }
  return out.sort((a, b) => b.avgMonthly - a.avgMonthly);
}

/**
 * Convert a vendor summary into the expense-upsert shape, inferring the
 * billing frequency from the pattern:
 *   3+ billed months  → monthly, at average spend per billed month
 *   2 billed months   → interval = the gap between them (quarterly etc.)
 *   1 billed month    → assumed annual (one-off big subs); user can override
 */
export function vendorToBill(v: VendorSummary, monthsBack = 6): XeroRepeatingBill {
  const monthsSorted = Object.keys(v.months).sort();
  let frequency: string;
  let interval_months: number;
  let amount: number;

  if (v.monthCount >= 3) {
    frequency = `monthly (detected, ${v.monthCount}/${monthsBack} mo)`;
    interval_months = 1;
    amount = v.avgMonthly;
  } else if (v.monthCount === 2) {
    const [a, b] = monthsSorted;
    const gap = Math.max(1, (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7))));
    interval_months = gap;
    frequency =
      gap === 1 ? `monthly (detected, 2/${monthsBack} mo)`
      : gap === 3 ? "quarterly (detected)"
      : gap === 6 ? "biannual (detected)"
      : `every ${gap} months (detected)`;
    amount = Math.round((v.total / 2) * 100) / 100; // per occurrence
  } else {
    frequency = "annual (detected, 1 bill)";
    interval_months = 12;
    amount = Math.round(v.total * 100) / 100;
  }

  return {
    xero_id: `vendor:${v.key}`,
    name: v.name,
    vendor: v.name,
    amount,
    frequency,
    interval_months,
    next_date: null,
    currency: v.currency,
  };
}

/** Every repeating invoice template (sales and bills) — the raw Xero payload. */
export async function fetchRepeatingRaw(accessToken: string, tenantId: string): Promise<any[]> {
  const res = await fetch(REPEATING_URL, {
    headers: { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": tenantId, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Xero RepeatingInvoices ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = (await res.json()) as any;
  return data.RepeatingInvoices ?? [];
}

export type XeroRepeatingSchedule = {
  xero_id: string;
  type: "ACCREC" | "ACCPAY";
  status: "AUTHORISED" | "DRAFT";
  contact: string | null;
  reference: string | null;
  sub_total: number;
  total: number;
  currency: string;
  unit: "WEEKLY" | "MONTHLY";
  period: number;
  next_date: string | null;
  end_date: string | null;
  due_day: number | null;
  due_type: string | null;
};

/**
 * Live repeating schedules, sales and bills. DRAFT templates (which create
 * draft invoices someone must approve) are kept and flagged; deleted ones drop.
 */
export function toSchedules(raw: any[]): XeroRepeatingSchedule[] {
  const out: XeroRepeatingSchedule[] = [];
  for (const ri of raw) {
    if (ri.Type !== "ACCREC" && ri.Type !== "ACCPAY") continue;
    if (ri.Status !== "AUTHORISED" && ri.Status !== "DRAFT") continue;
    const sched = ri.Schedule ?? {};
    const firstLine = (ri.LineItems ?? [])[0];
    const dueDay = Number(sched.DueDate);
    out.push({
      xero_id: String(ri.RepeatingInvoiceID),
      type: ri.Type,
      status: ri.Status,
      contact: ri.Contact?.Name ? String(ri.Contact.Name) : null,
      reference: (ri.Reference || firstLine?.Description) ? String(ri.Reference || firstLine?.Description).slice(0, 120) : null,
      sub_total: Number(ri.SubTotal ?? ri.Total ?? 0),
      total: Number(ri.Total ?? 0),
      currency: String(ri.CurrencyCode ?? "ZAR"),
      unit: sched.Unit === "WEEKLY" ? "WEEKLY" : "MONTHLY",
      period: Math.max(1, Number(sched.Period ?? 1) || 1),
      next_date: parseXeroDate(sched.NextScheduledDate),
      end_date: parseXeroDate(sched.EndDate),
      due_day: Number.isFinite(dueDay) ? dueDay : null,
      due_type: sched.DueDateType ? String(sched.DueDateType) : null,
    });
  }
  return out;
}

/** Authorised repeating BILLS (Type=ACCPAY) from the connected org. */
export async function fetchRepeatingBills(accessToken: string, tenantId: string, raw?: any[]): Promise<XeroRepeatingBill[]> {
  const list = raw ?? (await fetchRepeatingRaw(accessToken, tenantId));
  const out: XeroRepeatingBill[] = [];
  for (const ri of list) {
    if (ri.Type !== "ACCPAY") continue; // bills only — expenses, not sales
    if (ri.Status !== "AUTHORISED") continue;
    const sched = ri.Schedule ?? {};
    const { frequency, interval_months } = scheduleToFrequency(String(sched.Unit ?? "MONTHLY"), Number(sched.Period ?? 1));
    const firstLine = (ri.LineItems ?? [])[0];
    out.push({
      xero_id: String(ri.RepeatingInvoiceID),
      name: String(ri.Reference || firstLine?.Description || ri.Contact?.Name || "Repeating bill").slice(0, 120),
      vendor: ri.Contact?.Name ? String(ri.Contact.Name) : null,
      amount: Number(ri.Total ?? 0),
      frequency,
      interval_months,
      next_date: parseXeroDate(sched.NextScheduledDate),
      currency: String(ri.CurrencyCode ?? "ZAR"),
    });
  }
  return out;
}

// ---- Profit & Loss report --------------------------------------------------

export type PnLRow = { name: string; values: number[] };
export type PnL = {
  months: string[]; // 'YYYY-MM' ascending, aligned with every values[] array
  incomeRows: PnLRow[];
  cosRows: PnLRow[]; // cost of sales
  opexRows: PnLRow[]; // operating expenses
  incomeTotal: number[];
  cosTotal: number[];
  opexTotal: number[];
};

const pnlNum = (v: unknown): number => {
  const n = parseFloat(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};

/**
 * Xero Profit & Loss, monthly columns ending at toDate (monthsCount columns,
 * fetched one report call per month and assembled here).
 */
/** One month of the P&L report, parsed into section buckets. */
type PnLMonth = {
  income: Map<string, number>;
  cos: Map<string, number>;
  opex: Map<string, number>;
  incomeTotal: number | null;
  cosTotal: number | null;
  opexTotal: number | null;
};

async function fetchPnLMonth(accessToken: string, tenantId: string, month: string, paymentsOnly: boolean): Promise<PnLMonth> {
  const [y, m] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const q = new URLSearchParams({
    fromDate: `${month}-01`,
    toDate: `${month}-${String(lastDay).padStart(2, "0")}`,
    standardLayout: "true",
  });
  if (paymentsOnly) q.set("paymentsOnly", "true"); // cash basis — income when received, expenses when paid
  const res = await fetch(`https://api.xero.com/api.xro/2.0/Reports/ProfitAndLoss?${q.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": tenantId, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Xero P&L ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as any;
  const rows = data.Reports?.[0]?.Rows ?? [];
  const out: PnLMonth = { income: new Map(), cos: new Map(), opex: new Map(), incomeTotal: null, cosTotal: null, opexTotal: null };
  for (const sec of rows) {
    if (sec.RowType !== "Section") continue;
    const title = String(sec.Title ?? "");
    let bucket: Map<string, number> | null = null;
    if (/cost of sales/i.test(title)) bucket = out.cos;
    else if (/operating expense|less expense|expenses/i.test(title)) bucket = out.opex;
    else if (/income|revenue|sales|turnover/i.test(title)) bucket = out.income;
    for (const r of sec.Rows ?? []) {
      const cells = r.Cells ?? [];
      const name = String(cells[0]?.Value ?? "");
      const value = pnlNum(cells[1]?.Value);
      if (r.RowType === "Row" && bucket) bucket.set(name, (bucket.get(name) ?? 0) + value);
      if (r.RowType === "SummaryRow") {
        if (/^total (income|revenue|sales|trading income)/i.test(name)) out.incomeTotal = value;
        else if (/^total cost of sales/i.test(name)) out.cosTotal = value;
        else if (/^total (operating expenses|expenses)/i.test(name)) out.opexTotal = value;
      }
    }
  }
  return out;
}

export async function fetchProfitAndLoss(accessToken: string, tenantId: string, toDate: string, monthsCount: number, paymentsOnly = false): Promise<PnL> {
  // One report call PER MONTH, never `periods`: Xero builds comparison
  // periods with the base period's end DAY, so a 30-day base month silently
  // drops the 31st of every longer month. The FY27 "journal residual"
  // (~R272k across exactly the 31-day months) was this.
  const [ey, em] = toDate.slice(0, 7).split("-").map(Number);
  const months: string[] = [];
  for (let i = monthsCount - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(ey, em - 1 - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  // Pairs only — Xero rejects bursts of concurrent report calls.
  const parts = new Array<PnLMonth>(months.length);
  for (let i = 0; i < months.length; i += 2) {
    await Promise.all(
      months.slice(i, i + 2).map(async (m, j) => {
        parts[i + j] = await fetchPnLMonth(accessToken, tenantId, m, paymentsOnly);
      }),
    );
  }
  const assemble = (sel: (p: PnLMonth) => Map<string, number>): PnLRow[] => {
    const names: string[] = [];
    for (const p of parts) for (const n of sel(p).keys()) if (!names.includes(n)) names.push(n);
    return names
      .map((name) => ({ name, values: parts.map((p) => sel(p).get(name) ?? 0) }))
      .filter((r) => r.values.some((v) => v !== 0));
  };
  const totals = (sel: (p: PnLMonth) => number | null, rows: (p: PnLMonth) => Map<string, number>): number[] =>
    parts.map((p) => sel(p) ?? [...rows(p).values()].reduce((s, v) => s + v, 0));
  return {
    months,
    incomeRows: assemble((p) => p.income),
    cosRows: assemble((p) => p.cos),
    opexRows: assemble((p) => p.opex),
    incomeTotal: totals((p) => p.incomeTotal, (p) => p.income),
    cosTotal: totals((p) => p.cosTotal, (p) => p.cos),
    opexTotal: totals((p) => p.opexTotal, (p) => p.opex),
  };
}

// ---- debtors: sales-invoice cohorts by billing month ------------------------

export type DebtorCohort = { month: string; billed: number; paid: number; due: number };

/** ACCREC invoices since `sinceISO`, grouped by billing month with paid/due. */
export async function fetchDebtorCohorts(accessToken: string, tenantId: string, sinceISO: string): Promise<DebtorCohort[]> {
  const [y, m] = sinceISO.split("-");
  const q = new URLSearchParams({ where: `Type=="ACCREC" AND Date >= DateTime(${y},${m},01)` });
  const res = await fetch(`https://api.xero.com/api.xro/2.0/Invoices?${q.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": tenantId, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Xero ACCREC invoices ${res.status}`);
  const data = (await res.json()) as any;
  const byMonth = new Map<string, DebtorCohort>();
  const nowMonth = new Date().toISOString().slice(0, 7);
  for (const inv of data.Invoices ?? []) {
    if (inv.Status !== "AUTHORISED" && inv.Status !== "PAID") continue;
    const month = (parseXeroDate(inv.Date) ?? "").slice(0, 7);
    if (!month || month > nowMonth || month < "2020-01") continue;
    if (!byMonth.has(month)) byMonth.set(month, { month, billed: 0, paid: 0, due: 0 });
    const c = byMonth.get(month)!;
    c.billed += Number(inv.Total ?? 0);
    c.paid += Number(inv.AmountPaid ?? 0);
    c.due += Number(inv.AmountDue ?? 0);
  }
  return [...byMonth.values()].sort((a, b) => (a.month < b.month ? -1 : 1));
}

// ---- Raw actuals: every sale, bill and spend-money txn -----------------------

export type XeroTxn = {
  id: string;
  kind: "sale" | "bill" | "spend";
  date: string; // YYYY-MM-DD
  dueDate: string | null; // YYYY-MM-DD — invoices/bills only
  paidOn: string | null; // FullyPaidOnDate — invoices/bills only
  payments: { date: string; amount: number }[]; // dated payments (incl VAT) when Xero returns them
  contact: string;
  reference: string | null;
  subTotal: number; // excl VAT
  total: number; // incl VAT
  amountDue: number;
  status: string;
};

/**
 * Fetch every approved sales invoice (ACCREC), supplier bill (ACCPAY) and
 * spend-money bank transaction since the window start — unfiltered, so the
 * Actuals view balances. Paged; calls run sequentially (Xero concurrency).
 */
export async function fetchActualTxns(
  accessToken: string,
  tenantId: string,
  monthsBack = 18,
  opts: { salesOnly?: boolean } = {},
): Promise<{ since: string; txns: XeroTxn[] }> {
  const now = new Date();
  const sinceM = now.getUTCMonth() + 1 - monthsBack;
  const y = sinceM >= 1 ? now.getUTCFullYear() : now.getUTCFullYear() - Math.ceil((1 - sinceM) / 12);
  const m = ((sinceM - 1 + 12 * 10) % 12) + 1;
  const since = `${y}-${String(m).padStart(2, "0")}-01`;
  const hdrs = { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": tenantId, Accept: "application/json" };
  const currentMonth = now.toISOString().slice(0, 7);

  // Rate-limit aware GET: the sync makes 30+ calls before this fetch, so 429s
  // are expected — honour Retry-After instead of silently returning nothing.
  const get = async (url: string): Promise<any> => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(url, { headers: hdrs });
      if (res.status === 429) {
        const wait = Math.min(60, Number(res.headers.get("Retry-After") ?? 10) || 10);
        await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
        continue;
      }
      if (!res.ok) throw new Error(`Xero ${res.status} ${url.split("?")[0].split("/").pop()}: ${(await res.text()).slice(0, 200)}`);
      return res.json();
    }
    throw new Error("Xero rate limit: retries exhausted");
  };

  const txns: XeroTxn[] = [];
  const push = (kind: XeroTxn["kind"], id: unknown, row: any, ref: string | null) => {
    const date = parseXeroDate(row.Date) ?? "";
    const month = date.slice(0, 7);
    if (!date || month < since.slice(0, 7) || month > currentMonth) return; // guard mis-typed dates
    txns.push({
      id: String(id),
      kind,
      date,
      dueDate: parseXeroDate(row.DueDate),
      paidOn: parseXeroDate(row.FullyPaidOnDate),
      payments: (Array.isArray(row.Payments) ? row.Payments : [])
        .map((p: any) => ({ date: parseXeroDate(p.Date) ?? "", amount: Number(p.Amount ?? 0) }))
        .filter((p: { date: string; amount: number }) => p.date && p.amount),
      contact: String(row.Contact?.Name ?? "").trim() || "(no contact)",
      reference: ref,
      subTotal: Number(row.SubTotal ?? row.Total ?? 0),
      total: Number(row.Total ?? 0),
      amountDue: Number(row.AmountDue ?? 0),
      status: String(row.Status ?? ""),
    });
  };

  // salesOnly: the daily refresh — sales invoices (and their payments) only,
  // so invoices raised by repeating templates reach the forecast the next day.
  const types = opts.salesOnly ? (["ACCREC"] as const) : (["ACCREC", "ACCPAY"] as const);
  for (const type of types) {
    for (let page = 1; page <= 60; page++) {
      const q = new URLSearchParams({
        where: `Type=="${type}" AND Date >= DateTime(${y},${String(m).padStart(2, "0")},01)`,
        page: String(page),
      });
      const list = ((await get(`https://api.xero.com/api.xro/2.0/Invoices?${q.toString()}`)) as any).Invoices ?? [];
      for (const inv of list) {
        if (inv.Status !== "AUTHORISED" && inv.Status !== "PAID") continue;
        push(type === "ACCREC" ? "sale" : "bill", inv.InvoiceID, inv, inv.InvoiceNumber ? String(inv.InvoiceNumber) : inv.Reference ? String(inv.Reference) : null);
      }
      if (list.length < 100) break;
    }
  }
  // Bank feeds are dense (~300 rows/month) — page until the window is done.
  for (let page = 1; page <= (opts.salesOnly ? 0 : 150); page++) {
    const q = new URLSearchParams({
      where: `Type=="SPEND" AND Date >= DateTime(${y},${String(m).padStart(2, "0")},01)`,
      page: String(page),
    });
    const list = ((await get(`https://api.xero.com/api.xro/2.0/BankTransactions?${q.toString()}`)) as any).BankTransactions ?? [];
    for (const bt of list) {
      if (bt.Status !== "AUTHORISED") continue;
      push("spend", bt.BankTransactionID, bt, bt.Reference ? String(bt.Reference) : null);
    }
    if (list.length < 100) break;
  }
  return { since, txns };
}

// ---- Xero Projects ------------------------------------------------------------

export type XeroProject = {
  id: string;
  name: string;
  status: string; // INPROGRESS | CLOSED
  currency: string;
  estimate: number | null;
  minutes_logged: number;
  task_amount: number; // charge for time/tasks
  expense_amount: number; // charge for expenses assigned to the project
  invoiced: number; // projectAmountInvoiced
  to_be_invoiced: number;
  deposit: number;
};

export type XeroProjectTask = {
  id: string;
  project_id: string;
  name: string;
  charge_type: string; // TIME | FIXED | NON_CHARGEABLE
  rate: number;
  minutes: number;
  amount: number;
  amount_invoiced: number;
};

const PROJECTS_URL = "https://api.xero.com/projects.xro/2.0/projects";

function projGet(accessToken: string, tenantId: string) {
  const hdrs = { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": tenantId, Accept: "application/json" };
  return async (url: string): Promise<any> => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(url, { headers: hdrs });
      if (res.status === 429) {
        const wait = Math.min(60, Number(res.headers.get("Retry-After") ?? 10) || 10);
        await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
        continue;
      }
      if (!res.ok) throw new Error(`Xero Projects ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return res.json();
    }
    throw new Error("Xero rate limit: retries exhausted");
  };
}

const amt = (v: any): number => Number(v?.value ?? v ?? 0) || 0;

/** All projects (any state) with their lifetime financial totals. */
export async function fetchProjects(accessToken: string, tenantId: string): Promise<{ projects: XeroProject[]; rawSample: string }> {
  const get = projGet(accessToken, tenantId);
  const out: XeroProject[] = [];
  let rawSample = "";
  for (let page = 1; page <= 20; page++) {
    const data = await get(`${PROJECTS_URL}?page=${page}&pageSize=50`);
    const items = data.items ?? [];
    if (page === 1 && items.length) {
      // Diagnostic: the largest-invoiced project's raw payload, so field-name
      // drift in Xero's API is visible instead of silently zeroing charges.
      const biggest = [...items].sort((a: any, b: any) => amt(b.projectAmountInvoiced ?? b.totalInvoiced) - amt(a.projectAmountInvoiced ?? a.totalInvoiced))[0];
      rawSample = JSON.stringify(biggest).slice(0, 4000);
    }
    for (const p of items) {
      // Field fallbacks: some tenants return the split invoiced/to-be-invoiced
      // amounts without the total* rollups.
      const taskAmount = amt(p.totalTaskAmount) || amt(p.taskAmountInvoiced) + amt(p.taskAmountToBeInvoiced);
      const expenseAmount = amt(p.totalExpenseAmount) || amt(p.expenseAmountInvoiced) + amt(p.expenseAmountToBeInvoiced);
      out.push({
        id: String(p.projectId),
        name: String(p.name ?? "Unnamed project"),
        status: String(p.status ?? ""),
        currency: String(p.currencyCode ?? "ZAR"),
        estimate: p.estimate != null ? amt(p.estimate) : null,
        minutes_logged: Number(p.minutesLogged ?? 0) || 0,
        task_amount: taskAmount,
        expense_amount: expenseAmount,
        invoiced: amt(p.projectAmountInvoiced ?? p.totalInvoiced),
        to_be_invoiced: amt(p.taskAmountToBeInvoiced) + amt(p.expenseAmountToBeInvoiced),
        deposit: amt(p.deposit),
      });
    }
    if (items.length < 50 || page >= Number(data.pagination?.pageCount ?? 1)) break;
  }
  return { projects: out, rawSample };
}

/** Tasks (time items) for one project — expense line items are not exposed by the API. */
export async function fetchProjectTasks(accessToken: string, tenantId: string, projectId: string): Promise<XeroProjectTask[]> {
  const get = projGet(accessToken, tenantId);
  const out: XeroProjectTask[] = [];
  for (let page = 1; page <= 10; page++) {
    const data = await get(`${PROJECTS_URL}/${projectId}/tasks?page=${page}&pageSize=50`);
    const items = data.items ?? [];
    for (const t of items) {
      out.push({
        id: String(t.taskId),
        project_id: projectId,
        name: String(t.name ?? ""),
        charge_type: String(t.chargeType ?? ""),
        rate: amt(t.rate),
        minutes: Number(t.totalMinutes ?? 0) || 0,
        amount: amt(t.totalAmount),
        amount_invoiced: amt(t.amountInvoiced),
      });
    }
    if (items.length < 50 || page >= Number(data.pagination?.pageCount ?? 1)) break;
  }
  return out;
}

/**
 * VAT owed to SARS right now: the VAT control account balance(s) from the
 * Balance Sheet as at today. Positive = owing; negative = refund due.
 */
export async function fetchVatOwing(accessToken: string, tenantId: string): Promise<{ amount: number; accounts: string[] }> {
  const today = new Date().toISOString().slice(0, 10);
  const res = await fetch(`https://api.xero.com/api.xro/2.0/Reports/BalanceSheet?date=${today}`, {
    headers: { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": tenantId, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Xero BalanceSheet ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as any;
  let amount = 0;
  const accounts: string[] = [];
  // Liability VAT accounts add (owing); asset VAT accounts subtract (refund due).
  // Opening-balance / adjustment and provision accounts are not VAT owed.
  const walk = (rows: any[], liability: boolean) => {
    for (const r of rows ?? []) {
      if (r.RowType === "Section" || r.Rows) {
        walk(r.Rows ?? [], liability || /liabilit/i.test(String(r.Title ?? "")));
        continue;
      }
      const cells = r.Cells ?? [];
      const name = String(cells[0]?.Value ?? "");
      if (/\bVAT\b|value[- ]added tax/i.test(name) && !/provision|adjust|opening/i.test(name)) {
        const v = Number(cells[1]?.Value ?? 0);
        if (Number.isFinite(v) && v !== 0) {
          amount += liability ? v : -v;
          accounts.push(name.trim());
        }
      }
    }
  };
  walk(data.Reports?.[0]?.Rows ?? [], false);
  return { amount, accounts };
}

// ---- Client Billing: chart of accounts + line-level ledger fetch -------------

export type XeroBillingRevenueRow = {
  sourceRef: string; // LineItemID (fallback: `${docId}:${index}` when missing)
  xeroDocId: string;
  docNumber: string | null;
  docType: "ACCREC" | "ACCRECCREDIT" | "RECEIVE";
  txnDate: string; // YYYY-MM-DD
  contactName: string | null;
  xeroContactId: string | null;
  glCode: string | null;
  description: string | null;
  amountC: number; // ZAR cents excl VAT; credit notes negative
  currency: string;
  fxRate: number | null;
  amountFxC: number | null;
  status: string;
  tracking: string | null; // JSON {"Category":"Option"} when the line is tracked
};

export type XeroBillingCostRow = {
  sourceRef: string; // LineItemID (fallback: `${docId}:${index}` when missing)
  xeroDocId: string;
  docKind: "bill" | "spend" | "refund";
  txnDate: string; // YYYY-MM-DD
  supplier: string | null; // Contact name
  reference: string | null;
  description: string | null;
  glCode: string | null;
  amountC: number; // ZAR cents excl VAT; credit notes negative
  currency: string;
  fxRate: number | null;
  amountFxC: number | null;
  status: string;
  tracking: string | null; // JSON {"Category":"Option"} when the line is tracked
};

export type XeroAccount ={ code: string; name: string; type: string; cls: string | null };

/** Rate-limit-aware GET for the billing sync (mirrors fetchActualTxns). Calls run SEQUENTIALLY — Xero rejects concurrent bursts. */
function billingGet(accessToken: string, tenantId: string) {
  const base = { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": tenantId, Accept: "application/json" };
  return async (url: string, extra?: Record<string, string>): Promise<any> => {
    const headers = extra ? { ...base, ...extra } : base;
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(url, { headers });
      if (res.status === 429) {
        const wait = Math.min(60, Number(res.headers.get("Retry-After") ?? 10) || 10);
        await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
        continue;
      }
      if (res.status === 304) return null; // If-Modified-Since: nothing changed
      if (!res.ok) throw new Error(`Xero ${res.status} ${url.split("?")[0].split("/").pop()}: ${(await res.text()).slice(0, 200)}`);
      return res.json();
    }
    throw new Error("Xero rate limit: retries exhausted");
  };
}

/** GET /Accounts (not paged) — accounts with a Code only. */
export async function fetchChartOfAccounts(accessToken: string, tenantId: string): Promise<XeroAccount[]> {
  const get = billingGet(accessToken, tenantId);
  const data = await get("https://api.xero.com/api.xro/2.0/Accounts");
  const out: XeroAccount[] = [];
  for (const a of data?.Accounts ?? []) {
    if (a.Code == null || String(a.Code) === "") continue;
    out.push({
      code: String(a.Code),
      name: String(a.Name ?? ""),
      type: String(a.Type ?? ""),
      cls: a.Class != null ? String(a.Class) : null,
    });
  }
  return out;
}

/** One balance from the Balance Sheet: + money we hold, − money we owe. */
export type BankLine = { name: string; kind: "bank" | "card" | "loan" | "other"; balance: number };
export type BankPosition = { asAt: string; date: string; accounts: BankLine[]; loans: BankLine[]; otherLiabilities: BankLine[] };

/** Loan-type liabilities that must be settled to "owe nothing" (not director / shareholder loans). */
const LOAN_RE = /revolv|\bloan\b|facility|overdraft|access bond|credit line|credit card/i;
const NOT_LOAN_RE = /director|shareholder|member|related part/i;

/**
 * Actual bank position as at today from Xero: every BANK-type account
 * (cheque, savings, credit cards — overdrawn or in credit) plus loan / facility
 * / overdraft liabilities, read from the Balance Sheet. Signed: + held, − owed.
 */
export async function fetchBankPosition(accessToken: string, tenantId: string): Promise<BankPosition> {
  const get = billingGet(accessToken, tenantId);
  const acc = await get("https://api.xero.com/api.xro/2.0/Accounts");
  const bankIds = new Map<string, "bank" | "card">();
  for (const a of acc?.Accounts ?? []) {
    if (String(a.Type) !== "BANK" || String(a.Status ?? "ACTIVE") === "ARCHIVED") continue;
    bankIds.set(String(a.AccountID), String(a.BankAccountType ?? "") === "CREDITCARD" ? "card" : "bank");
  }
  const date = new Date().toISOString().slice(0, 10);
  const bs = await get(`https://api.xero.com/api.xro/2.0/Reports/BalanceSheet?date=${date}`);
  const accounts: BankLine[] = [];
  const loans: BankLine[] = [];
  const otherLiabilities: BankLine[] = [];
  const walk = (rows: any[], liability: boolean) => {
    for (const r of rows ?? []) {
      if (r.RowType === "Section") {
        walk(r.Rows ?? [], liability || /liabilit/i.test(String(r.Title ?? "")));
        continue;
      }
      if (r.RowType !== "Row") continue;
      const cells = r.Cells ?? [];
      const name = String(cells[0]?.Value ?? "").trim();
      const id = String((cells[0]?.Attributes ?? []).find((x: any) => x.Id === "account")?.Value ?? "");
      const v = Number(cells[1]?.Value ?? 0);
      if (!name || !Number.isFinite(v)) continue;
      const signed = liability ? -v : v;
      const kind = bankIds.get(id);
      if (kind) accounts.push({ name, kind, balance: signed });
      else if (liability && v !== 0 && LOAN_RE.test(name) && !NOT_LOAN_RE.test(name)) loans.push({ name, kind: "loan", balance: signed });
      else if (liability && v !== 0) otherLiabilities.push({ name, kind: "other", balance: signed });
    }
  };
  walk(bs?.Reports?.[0]?.Rows ?? [], false);
  return { asAt: new Date().toISOString(), date, accounts, loans, otherLiabilities };
}

export type XeroTrackingCategory = { name: string; options: string[] };

/** GET /TrackingCategories — active categories and their active options. */
export async function fetchTrackingCategories(accessToken: string, tenantId: string): Promise<XeroTrackingCategory[]> {
  const get = billingGet(accessToken, tenantId);
  const data = await get("https://api.xero.com/api.xro/2.0/TrackingCategories");
  const out: XeroTrackingCategory[] = [];
  for (const tc of data?.TrackingCategories ?? []) {
    if (String(tc.Status ?? "ACTIVE") !== "ACTIVE") continue;
    out.push({
      name: String(tc.Name ?? ""),
      options: (tc.Options ?? []).filter((o: any) => String(o.Status ?? "ACTIVE") === "ACTIVE").map((o: any) => String(o.Name ?? "")),
    });
  }
  return out;
}

/**
 * Every billing-relevant LINE since `sinceISO` (YYYY-MM-DD): ACCREC invoices
 * and RECEIVE bank txns (revenue), ACCPAY bills and SPEND bank txns (costs),
 * plus credit notes with negated amounts. When `modifiedSince` is given, a
 * second If-Modified-Since pass (no date filter) also captures edits/voids on
 * older docs; merged and de-duped by sourceRef/docId. VOIDED/DELETED docs
 * surface in removedDocIds; DRAFT/SUBMITTED are skipped entirely.
 */
export async function fetchBillingDocs(
  accessToken: string,
  tenantId: string,
  sinceISO: string,
  modifiedSince: string | null,
): Promise<{ revenue: XeroBillingRevenueRow[]; costs: XeroBillingCostRow[]; removedDocIds: string[] }> {
  const get = billingGet(accessToken, tenantId);
  const [sy, sm, sd] = sinceISO.split("-");
  const dateFilter = `Date >= DateTime(${sy},${sm},${sd})`;

  const revenue = new Map<string, XeroBillingRevenueRow>();
  const costs = new Map<string, XeroBillingCostRow>();
  const removed = new Set<string>();

  /** Drop every previously collected line of a doc (second-pass refresh / void). */
  const dropDoc = (docId: string) => {
    for (const [k, r] of revenue) if (r.xeroDocId === docId) revenue.delete(k);
    for (const [k, r] of costs) if (r.xeroDocId === docId) costs.delete(k);
  };

  const ACTIVE = new Set(["AUTHORISED", "PAID"]); // BankTransactions only ever reach AUTHORISED
  const REMOVED = new Set(["VOIDED", "DELETED"]);

  type LinePiece = { sourceRef: string; glCode: string | null; description: string | null; amountC: number; fxRate: number | null; amountFxC: number | null; tracking: string | null };

  /** Invoice lines carry Tracking as [{Name, Option}]; bank-txn lines as [{Name, Option}] too. */
  const extractTracking = (li: any): string | null => {
    const arr = li.Tracking ?? li.TrackingCategories ?? [];
    if (!Array.isArray(arr) || !arr.length) return null;
    const obj: Record<string, string> = {};
    for (const t of arr) {
      const name = String(t.Name ?? t.TrackingCategoryName ?? "").trim();
      const option = String(t.Option ?? t.TrackingOptionName ?? "").trim();
      if (name && option) obj[name] = option;
    }
    return Object.keys(obj).length ? JSON.stringify(obj) : null;
  };

  const extractLines = (doc: any, docId: string, negate: boolean): LinePiece[] => {
    const inclusive = String(doc.LineAmountTypes ?? "") === "Inclusive";
    const currency = String(doc.CurrencyCode ?? "ZAR");
    // FX direction: Xero's CurrencyRate is defined so that the base-currency
    // (ZAR) amount = foreign amount / CurrencyRate. VERIFY this direction
    // against one known EUR invoice before trusting multicurrency totals.
    const rate = Number(doc.CurrencyRate ?? 0) || null;
    const fx = currency !== "" && currency !== "ZAR";
    const out: LinePiece[] = [];
    (doc.LineItems ?? []).forEach((li: any, i: number) => {
      const lineAmount = Number(li.LineAmount ?? 0);
      let excl = inclusive ? lineAmount - Number(li.TaxAmount ?? 0) : lineAmount;
      if (negate) excl = -excl;
      out.push({
        sourceRef: li.LineItemID ? String(li.LineItemID) : `${docId}:${i}`,
        glCode: li.AccountCode != null && String(li.AccountCode) !== "" ? String(li.AccountCode) : null,
        description: li.Description ? houseLabel(String(li.Description)) : null,
        amountC: fx ? Math.round((excl / (rate || 1)) * 100) : Math.round(excl * 100),
        fxRate: fx ? rate : null,
        amountFxC: fx ? Math.round(excl * 100) : null,
        tracking: extractTracking(li),
      });
    });
    return out;
  };

  const handleRevenueDoc = (doc: any, docId: string, docType: XeroBillingRevenueRow["docType"], docNumber: string | null, negate: boolean, refresh: boolean) => {
    if (refresh) dropDoc(docId);
    const status = String(doc.Status ?? "");
    if (REMOVED.has(status)) {
      removed.add(docId);
      return;
    }
    if (!ACTIVE.has(status)) return; // DRAFT/SUBMITTED
    const txnDate = parseXeroDate(doc.Date);
    if (!txnDate) return;
    const contactName = String(doc.Contact?.Name ?? "").trim() || null;
    const xeroContactId = doc.Contact?.ContactID ? String(doc.Contact.ContactID) : null;
    const currency = String(doc.CurrencyCode ?? "ZAR");
    for (const li of extractLines(doc, docId, negate)) {
      revenue.set(li.sourceRef, {
        sourceRef: li.sourceRef, xeroDocId: docId, docNumber, docType, txnDate, contactName, xeroContactId,
        glCode: li.glCode, description: li.description, amountC: li.amountC, currency, fxRate: li.fxRate, amountFxC: li.amountFxC, status, tracking: li.tracking,
      });
    }
  };

  const handleCostDoc = (doc: any, docId: string, docKind: XeroBillingCostRow["docKind"], reference: string | null, negate: boolean, refresh: boolean) => {
    if (refresh) dropDoc(docId);
    const status = String(doc.Status ?? "");
    if (REMOVED.has(status)) {
      removed.add(docId);
      return;
    }
    if (!ACTIVE.has(status)) return;
    const txnDate = parseXeroDate(doc.Date);
    if (!txnDate) return;
    const supplier = String(doc.Contact?.Name ?? "").trim() || null;
    const currency = String(doc.CurrencyCode ?? "ZAR");
    for (const li of extractLines(doc, docId, negate)) {
      costs.set(li.sourceRef, {
        sourceRef: li.sourceRef, xeroDocId: docId, docKind, txnDate, supplier, reference,
        glCode: li.glCode, description: li.description, amountC: li.amountC, currency, fxRate: li.fxRate, amountFxC: li.amountFxC, status, tracking: li.tracking,
      });
    }
  };

  // One pass over all five endpoints; `secondPass` sends If-Modified-Since
  // with NO date filter (Xero then returns only docs changed since then).
  const runPass = async (secondPass: boolean) => {
    const extra = secondPass ? { "If-Modified-Since": new Date(modifiedSince!).toUTCString() } : undefined;
    const withDate = (typeWhere: string | null): string | null => {
      if (secondPass) return typeWhere;
      return typeWhere ? `${typeWhere} AND ${dateFilter}` : dateFilter;
    };
    // `page` makes Xero include LineItems; a page holds up to 100 docs.
    const paged = async (resource: string, listKey: string, where: string | null, onDoc: (d: any) => void) => {
      for (let page = 1; page <= 120; page++) {
        const q = new URLSearchParams({ page: String(page) });
        if (where) q.set("where", where);
        const data = await get(`https://api.xero.com/api.xro/2.0/${resource}?${q.toString()}`, extra);
        const list = data?.[listKey] ?? [];
        for (const d of list) onDoc(d);
        if (list.length < 100) break;
      }
    };

    await paged("Invoices", "Invoices", withDate(`Type=="ACCREC"`), (inv) =>
      handleRevenueDoc(inv, String(inv.InvoiceID), "ACCREC", inv.InvoiceNumber ? String(inv.InvoiceNumber) : null, false, secondPass));
    await paged("Invoices", "Invoices", withDate(`Type=="ACCPAY"`), (inv) =>
      handleCostDoc(inv, String(inv.InvoiceID), "bill", inv.InvoiceNumber ? String(inv.InvoiceNumber) : inv.Reference ? String(inv.Reference) : null, false, secondPass));
    await paged("CreditNotes", "CreditNotes", withDate(null), (cn) => {
      const id = String(cn.CreditNoteID);
      const num = cn.CreditNoteNumber ? String(cn.CreditNoteNumber) : cn.Reference ? String(cn.Reference) : null;
      if (cn.Type === "ACCRECCREDIT") handleRevenueDoc(cn, id, "ACCRECCREDIT", num, true, secondPass);
      else if (cn.Type === "ACCPAYCREDIT") handleCostDoc(cn, id, "bill", num, true, secondPass);
    });
    await paged("BankTransactions", "BankTransactions", withDate(`Type=="SPEND"`), (bt) =>
      handleCostDoc(bt, String(bt.BankTransactionID), "spend", bt.Reference ? String(bt.Reference) : null, false, secondPass));
    // RECEIVE rows are returned unfiltered — the data layer keeps only lines
    // coded to revenue accounts.
    await paged("BankTransactions", "BankTransactions", withDate(`Type=="RECEIVE"`), (bt) =>
      handleRevenueDoc(bt, String(bt.BankTransactionID), "RECEIVE", bt.Reference ? String(bt.Reference) : null, false, secondPass));
  };

  await runPass(false);
  if (modifiedSince) await runPass(true);

  // A doc voided in the second pass may have emitted lines in the first.
  for (const id of removed) dropDoc(id);

  return { revenue: [...revenue.values()], costs: [...costs.values()], removedDocIds: [...removed] };
}
