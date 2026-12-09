import type { FC } from "hono/jsx";
import { Layout, Info } from "./layout";
import { formatZAR } from "../lib/money";
import { formatDMY, shortLabel } from "../lib/period";
import { BillingPeriodTabs, type BillingPeriodKey } from "./clients";

/** Cents → whole-rand display (cents only appear in drill-downs). */
const R = (c: number) => formatZAR(Math.round(c / 100));

// ---------------------------------------------------------------------------
// Cost inbox
// ---------------------------------------------------------------------------

export type CostInboxTab = "all" | "unassigned" | "unmatched" | "byrule" | "assigned" | "overhead" | "excluded";

const INBOX_TABS: { key: CostInboxTab; label: string }[] = [
  { key: "unassigned", label: "Unassigned" },
  { key: "unmatched", label: "Unmatched staff" },
  { key: "byrule", label: "By rule" },
  { key: "assigned", label: "Assigned" },
  { key: "overhead", label: "Overhead" },
  { key: "excluded", label: "Excluded" },
  { key: "all", label: "All lines" },
];
const QUEUE_NAME: Record<string, string> = Object.fromEntries(INBOX_TABS.map((t) => [t.key, t.label]));

export type CostInboxLine = {
  id: string;
  txnDate: string;
  supplier: string | null;
  description: string | null;
  glCode: string | null;
  reportGroup: string;
  treatment: string;
  amountC: number;
  docKind: string | null;
  /** Human-readable current target, e.g. "ABF Sugar — default", "Rule: Hetzner split". */
  target: string;
  employeeName: string | null;
  hasSplits: boolean;
  ruleName: string | null;
  /** The queue this line sits in (never "all"). */
  queue: Exclude<CostInboxTab, "all">;
};

export type CostAccountOption = { code: string; name: string; group: string; count: number; totalC: number };

export type CostInboxPageProps = {
  /** Account codes in the window (All lines filter) and the one selected. */
  accounts: CostAccountOption[];
  acct: string | null;
  msg?: string | null;
  periodKey: BillingPeriodKey;
  periodLabel: string;
  tab: CostInboxTab;
  counts: Record<CostInboxTab, number>;
  lines: CostInboxLine[];
  /** Assignable targets (grouped labels incl client names). */
  projects: { id: string; label: string }[];
  staffOptions: { id: string; name: string }[];
  /** Line id whose inline editor row is open (?split= / ?map=). */
  openSplit: string | null;
};

const TargetSelect: FC<{ name: string; projects: { id: string; label: string }[]; allowEmpty?: boolean }> = ({
  name,
  projects,
  allowEmpty,
}) => {
  const clients = projects.filter((p) => !p.id.startsWith("staff:"));
  const staff = projects.filter((p) => p.id.startsWith("staff:"));
  return (
    <select name={name} style="width:auto;min-width:200px;padding:6px 8px;font-size:13px">
      {allowEmpty ? <option value="">—</option> : null}
      <optgroup label="Clients & projects">
        {clients.map((p) => <option value={p.id}>{p.label}</option>)}
      </optgroup>
      <optgroup label="Pool / excluded">
        <option value="overhead">Shared Overhead</option>
        <option value="excluded">Excluded</option>
      </optgroup>
      <optgroup label="Staff — follows their share %">
        {staff.map((p) => <option value={p.id}>{p.label.replace(/^Staff: /, "")}</option>)}
      </optgroup>
    </select>
  );
};

/**
 * Cost inbox — every cost line in the period, split into queues (tabs). Row
 * actions open a server-rendered inline editor row (?split={id}) holding the
 * assign / split / map-payee forms; a bulk bar assigns many lines at once via
 * the form="bulkform" attribute trick.
 */
export const CostInboxPage: FC<CostInboxPageProps> = ({
  periodKey,
  periodLabel,
  tab,
  counts,
  lines,
  projects,
  staffOptions,
  openSplit,
  accounts,
  acct,
  msg,
}) => {
  const acctQS = acct ? `&acct=${encodeURIComponent(acct)}` : "";
  const base = `/app/costs?p=${periodKey}&tab=${tab}${acctQS}`;
  const acctOpt = acct ? accounts.find((a) => a.code === acct) : undefined;
  // Where the filtered account's lines land, queue by queue.
  const byQueue = new Map<string, { n: number; c: number }>();
  if (acct) for (const l of lines) {
    const q = byQueue.get(l.queue) ?? { n: 0, c: 0 };
    q.n++; q.c += l.amountC;
    byQueue.set(l.queue, q);
  }
  const generalN = (byQueue.get("unassigned")?.n ?? 0) + (byQueue.get("unmatched")?.n ?? 0);
  const generalC = (byQueue.get("unassigned")?.c ?? 0) + (byQueue.get("unmatched")?.c ?? 0);
  const total = lines.reduce((s, l) => s + l.amountC, 0);
  return (
    <Layout title="Cost inbox" authed section="clients" wide>
      <div class="container" style="max-width:1320px">
        <div class="row spread">
          <div>
            <h1 style="margin-top:12px">Cost inbox</h1>
            <p class="muted" style="margin-top:0">
              Every cost line and where it lands. Work the <strong>Unassigned</strong> and{" "}
              <strong>Unmatched staff</strong> queues down to zero before closing the month.{" "}
              <Info text="Unassigned direct costs fall to General Sales until you assign them to a project, the overhead pool, or exclude them. Save as rule to auto-assign the same supplier next month." />
            </p>
          </div>
          <div class="row" style="gap:8px;margin-top:16px">
            <a class="btn btn-sm" href="/app/costs/directors">Director spend →</a>
            <a class="btn btn-sm" href="/app/costs/rules">Rules →</a>
            <a class="btn btn-sm" href="/app/costs/chargebacks">Charge-backs →</a>
            <a class="btn btn-sm" href={`/app/costs/export.csv?p=${periodKey}&tab=${tab}${acctQS}`}>
              ⬇ Export CSV{tab === "all" ? (acct ? ` (account ${acct})` : " (all lines)") : ` (${QUEUE_NAME[tab]})`}
            </a>
          </div>
        </div>

        <div class="row section-block" style="gap:10px;align-items:center">
          <div class="segmented">
            {INBOX_TABS.map((t) => (
              <a href={`/app/costs?p=${periodKey}&tab=${t.key}`} class={tab === t.key ? "seg active" : "seg"}>
                {t.label} <span class="muted" style="font-size:11px">({counts[t.key]})</span>
              </a>
            ))}
          </div>
          <BillingPeriodTabs active={periodKey} base="/app/costs" extraQS={`tab=${tab}${acctQS}`} />
        </div>

        {tab === "all" ? (
          <form method="get" action="/app/costs" class="row section-block" style="gap:10px;align-items:center">
            <input type="hidden" name="p" value={periodKey} />
            <input type="hidden" name="tab" value="all" />
            <span class="muted" style="font-size:13px">Account:</span>
            <select name="acct" onchange="this.form.submit()" style="width:auto;min-width:320px;padding:6px 8px;font-size:13px">
              <option value="">All accounts ({accounts.length})</option>
              {accounts.map((a) => (
                <option value={a.code} selected={a.code === acct}>
                  {a.code}{a.name ? ` · ${a.name}` : ""} — {a.group} ({a.count} · {R(a.totalC)})
                </option>
              ))}
            </select>
            <noscript><button class="btn btn-sm" type="submit">Filter</button></noscript>
            {acct ? <a class="btn btn-sm" href={`/app/costs?p=${periodKey}&tab=all`}>✕ Clear account</a> : null}
            {acct ? (
              <span class="muted" style="font-size:13px">
                {acctOpt ? `${acctOpt.name || acct} lands in: ` : "Lands in: "}
                {[...byQueue.entries()].map(([q, v], i) => (
                  <>{i ? " · " : ""}<strong>{QUEUE_NAME[q]}</strong> {v.n} ({R(v.c)})</>
                ))}
              </span>
            ) : null}
          </form>
        ) : null}
        {tab === "all" && acct && generalN > 0 ? (
          <form method="post" action="/app/costs/bulk-overhead" class="row" style="gap:10px;align-items:center;margin-top:10px"
            onsubmit={`return confirm('Move ${generalN} line(s) of account ${acct.replace(/'/g, "")} (${R(generalC)}) from General Sales to Shared Overhead?')`}>
            <input type="hidden" name="p" value={periodKey} />
            <input type="hidden" name="acct" value={acct} />
            <button class="btn btn-sm btn-primary" type="submit">
              Move {generalN} line(s) going to General ({R(generalC)}) → Shared Overhead
            </button>
            <span class="muted" style="font-size:12px">Only Unassigned / Unmatched lines in {periodLabel}; rule-based, assigned and excluded lines stay as they are.</span>
          </form>
        ) : null}
        {msg ? <div class="callout" style="margin-top:12px">{msg}</div> : null}

        {/* The bulk bar is its own form; row checkboxes reference it via form="bulkform". */}
        <form id="bulkform" method="post" action="/app/costs/assign" class="row section-block" style="gap:10px">
          <input type="hidden" name="p" value={periodKey} />
          <input type="hidden" name="tab" value={tab} />
          {acct ? <input type="hidden" name="acct" value={acct} /> : null}
          <span class="muted" style="font-size:13px">Apply to ticked lines:</span>
          <TargetSelect name="target" projects={projects} />
          <button class="btn btn-sm" type="submit">Assign selected</button>
        </form>

        <div class="section-block tablewrap">
          <table class="grid">
            <thead>
              <tr>
                <th style="text-align:left;width:28px"></th>
                <th style="text-align:left">Date</th>
                <th style="text-align:left">Supplier</th>
                <th style="text-align:left">Description</th>
                <th style="text-align:left">Account</th>
                <th>Amount</th>
                <th style="text-align:left">Current target</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr>
                  <td colspan={8} style="text-align:left" class="muted">Nothing in this queue for {periodLabel}.</td>
                </tr>
              ) : null}
              {lines.map((l) => {
                const isOpen = openSplit === l.id;
                const desc = l.description ?? "";
                const toggleHref = isOpen ? base : `${base}&split=${encodeURIComponent(l.id)}`;
                return (
                  <>
                    <tr style={isOpen ? "background:rgba(79,140,255,.08)" : ""}>
                      <td style="text-align:left">
                        <input type="checkbox" name="ids" value={l.id} form="bulkform" />
                      </td>
                      <td style="text-align:left">{formatDMY(l.txnDate)}</td>
                      <td style="text-align:left">
                        {l.supplier ?? <span class="muted">—</span>}
                        {l.employeeName ? <div class="cellhint">staff: {l.employeeName}</div> : null}
                      </td>
                      <td style="text-align:left;max-width:260px;overflow:hidden;text-overflow:ellipsis" title={desc}>
                        {desc.length > 48 ? `${desc.slice(0, 48)}…` : desc || <span class="muted">—</span>}
                      </td>
                      <td style="text-align:left">
                        {l.glCode ?? "—"} <span class="muted" style="font-size:11px">{l.reportGroup}</span>
                      </td>
                      <td class={`num ${l.amountC < 0 ? "neg" : ""}`}>{R(l.amountC)}</td>
                      <td style="text-align:left">
                        {tab === "all" ? <span class="badge" style="margin-right:6px">{QUEUE_NAME[l.queue]}</span> : null}
                        {l.target}
                        {l.ruleName ? <span class="badge recurring" style="margin-left:6px">{l.ruleName}</span> : null}
                        {l.hasSplits ? <span class="badge manual" style="margin-left:6px">split</span> : null}
                      </td>
                      <td style="text-align:left">
                        <a href={toggleHref} class="btn btn-sm">
                          {l.queue === "unmatched" ? "Map payee" : "Assign / split"} {isOpen ? "▲" : "▼"}
                        </a>
                      </td>
                    </tr>
                    {isOpen ? (
                      <tr>
                        <td colspan={8} style="text-align:left;background:#0c0f14;padding:16px 20px">
                          {l.queue === "unmatched" ? (
                            <form method="post" action="/app/costs/map-payee" class="row" style="gap:10px">
                              <input type="hidden" name="id" value={l.id} />
                              <input type="hidden" name="p" value={periodKey} />
                              <input type="hidden" name="tab" value={tab} />
                              {acct ? <input type="hidden" name="acct" value={acct} /> : null}
                              <select name="employee" style="width:auto;min-width:180px;padding:6px 8px;font-size:13px">
                                {staffOptions.map((s) => <option value={s.id}>{s.name}</option>)}
                              </select>
                              <input
                                type="text"
                                name="match_text"
                                value={l.supplier ?? ""}
                                style="width:220px;padding:6px 8px;font-size:13px"
                                placeholder="payee match text"
                              />
                              <select name="match_mode" style="width:auto;padding:6px 8px;font-size:13px">
                                <option value="word">whole word</option>
                                <option value="exact">exact</option>
                                <option value="contains">contains</option>
                              </select>
                              <button class="btn btn-sm btn-primary" type="submit">Map payee</button>
                            </form>
                          ) : (
                            <div>
                              <form method="post" action="/app/costs/assign" class="row" style="gap:10px;margin-bottom:14px">
                                <input type="hidden" name="ids" value={l.id} />
                                <input type="hidden" name="p" value={periodKey} />
                                <input type="hidden" name="tab" value={tab} />
                                {acct ? <input type="hidden" name="acct" value={acct} /> : null}
                                <strong style="font-size:13px">Assign whole line</strong>
                                <TargetSelect name="target" projects={projects} />
                                <label style="display:inline-flex;align-items:center;gap:6px;margin:0;font-size:13px">
                                  <input type="checkbox" name="save_rule" value="1" style="width:auto" /> Save as rule for{" "}
                                  {l.supplier ?? "this supplier"}
                                </label>
                                <button class="btn btn-sm btn-primary" type="submit">Assign</button>
                              </form>
                              <form method="post" action="/app/costs/split">
                                <input type="hidden" name="id" value={l.id} />
                                <input type="hidden" name="p" value={periodKey} />
                                <input type="hidden" name="tab" value={tab} />
                                {acct ? <input type="hidden" name="acct" value={acct} /> : null}
                                <strong style="font-size:13px">…or split it ({R(l.amountC)})</strong>
                                {/* 12 legs = one per client; empty rows are ignored on save. */}
                                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:4px 28px;margin-top:6px;max-width:760px">
                                  {Array.from({ length: 12 }, (_, i) => (
                                    <div class="row" style="gap:8px;align-items:center">
                                      <TargetSelect name={`split_target_${i}`} projects={projects} allowEmpty />
                                      <input
                                        name={`split_pct_${i}`}
                                        size={4}
                                        inputmode="decimal"
                                        autocomplete="off"
                                        placeholder="%"
                                        style="width:70px;padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text);text-align:right"
                                      />
                                      <span class="muted" style="font-size:12px">%</span>
                                    </div>
                                  ))}
                                </div>
                                <div class="row" style="gap:12px;align-items:center;margin-top:8px">
                                  <button class="btn btn-sm" type="submit">Save split</button>
                                  <label style="display:inline-flex;align-items:center;gap:6px;margin:0;font-size:13px">
                                    <input type="checkbox" name="save_rule" value="1" style="width:auto" /> Save as rule for{" "}
                                    {l.supplier ?? "this supplier"}
                                  </label>
                                  <span class="muted" style="font-size:12px">Percentages must total 100; leave unused lines blank. Staff legs follow that person's share %.</span>
                                </div>
                              </form>
                            </div>
                          )}
                        </td>
                      </tr>
                    ) : null}
                  </>
                );
              })}
              {lines.length ? (
                <tr class="total">
                  <td></td>
                  <td style="text-align:left">Total ({lines.length} lines)</td>
                  <td></td><td></td><td></td>
                  <td class={`num ${total < 0 ? "neg" : ""}`}>{R(total)}</td>
                  <td></td><td></td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <div class="card section-block" style="max-width:560px">
          <h3>Import cost lines (CSV)</h3>
          <form method="post" action="/app/costs/import" enctype="multipart/form-data" class="row" style="gap:10px">
            <input type="file" name="file" accept=".csv" required style="width:260px;font-size:12px;color:var(--muted)" />
            <button class="btn btn-sm" type="submit">Import CSV</button>
          </form>
          <p class="muted" style="font-size:12px;margin:8px 0 0">
            Columns: date, supplier, description, account code, amount. Imported lines join this inbox as source “csv”.
          </p>
        </div>
      </div>
    </Layout>
  );
};

// ---------------------------------------------------------------------------
// Cost rules
// ---------------------------------------------------------------------------

export type CostRuleSplitSummary = {
  label: string;
  pct: number | null;
  fixedC: number | null;
  isRemainder: boolean;
};

export type CostRuleListRow = {
  id: string;
  name: string;
  priority: number;
  supplierMatch: string | null;
  descriptionMatch: string | null;
  glCode: string | null;
  mode: "percent" | "fixed" | "paye";
  active: boolean;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  splits: CostRuleSplitSummary[];
};

export type CostRuleEditing = {
  id: string;
  name: string;
  priority: number;
  supplierMatch: string | null;
  descriptionMatch: string | null;
  glCode: string | null;
  mode: "percent" | "fixed" | "paye";
  active: boolean;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  /** projectId null + employeeId null = Shared Overhead; employeeId set = a staff leg. */
  splits: { projectId: string | null; employeeId: string | null; pct: number | null; fixedC: number | null; isRemainder: boolean }[];
};

export type CostRulePreviewRow = {
  txnDate: string;
  supplier: string | null;
  description: string | null;
  amountC: number;
  pieces: { label: string; amountC: number }[];
};

export type CostRulesPageProps = {
  rules: CostRuleListRow[];
  editing: CostRuleEditing | null;
  projects: { id: string; label: string }[];
  /** Matching lines over the last 3 months and how each would split. */
  preview: CostRulePreviewRow[] | null;
  error: string | null;
  /** Pagination: 1-based page, rows per page (0 = all). */
  page?: number;
  per?: number;
  /** Search text: matches name, supplier/description/account and split targets. */
  q?: string;
};

const splitSummary = (s: CostRuleSplitSummary): string =>
  `${s.label}: ${s.isRemainder ? "remainder" : s.pct != null ? `${s.pct}%` : s.fixedC != null ? R(s.fixedC) : "—"}`;

/**
 * Cost rules — recurring auto-assignment rules (supplier/description/account
 * match → percent or fixed splits), with an inline editor and a dry-run
 * preview over the last three months.
 */
export const CostRulesPage: FC<CostRulesPageProps> = ({ rules: ruleList, editing, projects, preview, error, page = 1, per = 25, q = "" }) => {
  const needle = q.trim().toLowerCase();
  const allRules = needle
    ? ruleList.filter((r) =>
        [r.name, r.supplierMatch, r.descriptionMatch, r.glCode, r.mode, ...r.splits.map((s) => s.label)]
          .some((v) => v != null && String(v).toLowerCase().includes(needle)),
      )
    : ruleList;
  const pageCount = per > 0 ? Math.max(1, Math.ceil(allRules.length / per)) : 1;
  const p = Math.min(Math.max(1, page), pageCount);
  const rules = per > 0 ? allRules.slice((p - 1) * per, p * per) : allRules;
  const href = (pg: number, pp = per) => `/app/costs/rules?page=${pg}&per=${pp}${needle ? `&q=${encodeURIComponent(q.trim())}` : ""}`;
  const Pager = () => (
    <div class="pager">
      <span class="muted">Rows</span>
      <div class="segmented">
        {[25, 50, 100, 0].map((n) => <a href={href(1, n)} class={n === per ? "seg active" : "seg"}>{n === 0 ? "All" : n}</a>)}
      </div>
      {p > 1 ? <a class="btn btn-sm" href={href(p - 1)}>← Prev</a> : null}
      <span class="muted">
        Page {p} of {pageCount} · {allRules.length} rule{allRules.length === 1 ? "" : "s"}{needle ? ` matching “${q.trim()}”` : ""}
      </span>
      {p < pageCount ? <a class="btn btn-sm" href={href(p + 1)}>Next →</a> : null}
    </div>
  );
  return (
  <Layout title="Cost rules" authed section="clients" wide>
    <div class="container" style="max-width:1320px">
      <div class="row spread">
        <div>
          <h1 style="margin-top:12px">Cost rules</h1>
          <p class="muted" style="margin-top:0">
            Rules assign matching cost lines automatically, in priority order (lowest number wins).{" "}
            <Info text="A line matches when every given condition holds: supplier contains, description contains, account code equals. Percent rules split by %, fixed rules take fixed rand amounts with one remainder leg." />
          </p>
        </div>
        <div class="row" style="gap:8px;margin-top:16px">
          <a class="btn btn-sm" href="/app/costs">← Cost inbox</a>
          <a class="btn btn-sm" href="/app/costs/rules.csv">⬇ Export CSV</a>
          <a class="btn btn-sm btn-primary" href="/app/costs/rules?edit=new">+ New rule</a>
        </div>
      </div>

      {error ? (
        <div class="callout section-block" style="border-left-color:var(--danger)">
          <strong class="neg">Not saved:</strong> {error}
        </div>
      ) : null}

      <form method="get" action="/app/costs/rules" class="row section-block" style="gap:8px;align-items:center">
        <input type="search" name="q" value={q} placeholder="Search rules — name, supplier, account, client…" style="max-width:380px" />
        <input type="hidden" name="per" value={String(per)} />
        <button class="btn btn-sm" type="submit">Search</button>
        {needle ? <a class="btn btn-sm" href={`/app/costs/rules?per=${per}`}>Clear</a> : null}
        {needle ? <span class="muted" style="font-size:12px">{allRules.length} of {ruleList.length} rules</span> : null}
      </form>

      <div class="section-block tablewrap">
        <table class="grid">
          <thead>
            <tr>
              <th>Priority</th>
              <th style="text-align:left">Rule</th>
              <th style="text-align:left">Match</th>
              <th style="text-align:left">Mode</th>
              <th style="text-align:left">Splits</th>
              <th style="text-align:left">Effective</th>
              <th style="text-align:left">Active</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rules.length === 0 && needle ? (
              <tr><td colspan={8} style="text-align:left" class="muted">No rules match “{q.trim()}”.</td></tr>
            ) : null}
            {rules.length === 0 && !needle ? (
              <tr><td colspan={8} style="text-align:left" class="muted">No rules yet — assign a line in the inbox with “Save as rule”, or create one here.</td></tr>
            ) : null}
            {rules.map((r) => (
              <tr style={r.active ? "" : "opacity:.5"}>
                <td class="num">{r.priority}</td>
                <td style="text-align:left"><strong>{r.name}</strong></td>
                <td style="text-align:left" class="muted">
                  {[
                    r.supplierMatch ? `supplier ~ “${r.supplierMatch}”` : null,
                    r.descriptionMatch ? `desc ~ “${r.descriptionMatch}”` : null,
                    r.glCode ? `account ${r.glCode}` : null,
                  ]
                    .filter((x): x is string => x != null)
                    .join(" · ") || "—"}
                </td>
                <td style="text-align:left">
                  <span class={`badge ${r.mode === "percent" ? "recurring" : "manual"}`}>{r.mode}</span>
                </td>
                <td style="text-align:left" class="muted">{r.splits.map(splitSummary).join(" · ")}</td>
                <td style="text-align:left" class="muted">
                  {r.effectiveFrom || r.effectiveTo
                    ? `${r.effectiveFrom ? formatDMY(r.effectiveFrom) : "…"} – ${r.effectiveTo ? formatDMY(r.effectiveTo) : "…"}`
                    : "always"}
                </td>
                <td style="text-align:left">
                  <form method="post" action="/app/costs/rule/toggle" style="margin:0">
                    <input type="hidden" name="id" value={r.id} />
                    <button class="btn btn-sm" type="submit">{r.active ? "Disable" : "Enable"}</button>
                  </form>
                </td>
                <td style="text-align:left">
                  <div class="row" style="gap:6px;justify-content:flex-end">
                    <a class="btn btn-sm" href={`/app/costs/rules?edit=${encodeURIComponent(r.id)}`}>Edit</a>
                    <form
                      method="post"
                      action="/app/costs/rule/delete"
                      style="margin:0"
                      onsubmit="return confirm('Delete this rule? Lines it assigned keep their current target until the month is recomputed.')"
                    >
                      <input type="hidden" name="id" value={r.id} />
                      <button class="btn btn-sm btn-danger" type="submit">✕</button>
                    </form>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {allRules.length > 25 || per !== 25 || needle ? <Pager /> : null}

      {editing ? (
        <div class="card section-block">
          <h3>{editing.id ? "Edit rule" : "New rule"}</h3>
          <form method="post" action="/app/costs/rule">
            {editing.id ? <input type="hidden" name="id" value={editing.id} /> : null}
            <div class="formgrid">
              <div>
                <label>Name <span class="muted" style="font-weight:400">(automatic)</span></label>
                <input type="text" name="name" value={editing.name} placeholder="leave blank — built from vendor and splits" />
                <p class="muted" style="font-size:11px;margin:4px 0 0">
                  Names like “Vendor → 70% Overhead / 30% General” update themselves when the splits change. Type your own name to keep it fixed.
                </p>
              </div>
              <div><label>Priority</label><input type="number" name="priority" value={String(editing.priority)} /></div>
              <div><label>Vendor contains <span class="muted" style="font-weight:400">(payee or bank narration)</span></label><input type="text" name="supplier_match" value={editing.supplierMatch ?? ""} /></div>
              <div><label>Description contains</label><input type="text" name="description_match" value={editing.descriptionMatch ?? ""} /></div>
              <div>
                <label>Account code</label>
                <input type="text" name="gl_code" value={editing.glCode ?? ""} />
                {editing.glCode ? (
                  <p class="muted" style="font-size:11px;margin:4px 0 0">
                    ⚠ Only matches this supplier's lines on account {editing.glCode} — clear it to catch every account
                    (keep it for generic payees like “Bank Transaction”).
                  </p>
                ) : null}
              </div>
              <div>
                <label>Mode</label>
                <select name="mode">
                  <option value="percent" selected={editing.mode === "percent"}>percent</option>
                  <option value="fixed" selected={editing.mode === "fixed"}>fixed</option>
                  <option value="paye" selected={editing.mode === "paye"}>paye — across staff by payroll PAYE</option>
                </select>
              </div>
              <div><label>Effective from</label><input type="date" name="effective_from" value={editing.effectiveFrom ?? ""} /></div>
              <div><label>Effective to</label><input type="date" name="effective_to" value={editing.effectiveTo ?? ""} /></div>
              <div>
                <label style="display:flex;align-items:center;gap:8px;margin-bottom:0">
                  <input type="checkbox" name="active" value="1" checked={editing.active} style="width:auto" /> Active
                </label>
              </div>
            </div>
            <div style="margin-top:16px">
              <strong style="font-size:13px">Splits</strong>
              <table style="border-collapse:collapse;font-size:13px;margin-top:6px">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:4px 14px 4px 0;color:var(--muted)">Target</th>
                    <th style="text-align:right;padding:4px 14px 4px 0;color:var(--muted)">%</th>
                    <th style="text-align:right;padding:4px 14px 4px 0;color:var(--muted)">Fixed R</th>
                    <th style="text-align:left;padding:4px 0;color:var(--muted)">Remainder</th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: 12 }, (_, i) => i).map((i) => {
                    const s = editing.splits[i] ?? null;
                    const sel = s ? (s.employeeId ? `staff:${s.employeeId}` : s.projectId ?? "overhead") : "";
                    return (
                      <tr>
                        <td style="padding:3px 14px 3px 0">
                          <select name={`split_target_${i}`} style="width:auto;min-width:200px;padding:6px 8px;font-size:13px">
                            <option value="" selected={sel === ""}>—</option>
                            <optgroup label="Clients & projects">
                              {projects.filter((p) => !p.id.startsWith("staff:")).map((p) => <option value={p.id} selected={sel === p.id}>{p.label}</option>)}
                            </optgroup>
                            <optgroup label="Pool">
                              <option value="overhead" selected={sel === "overhead"}>Shared Overhead</option>
                            </optgroup>
                            <optgroup label="Staff — follows their share %">
                              {projects.filter((p) => p.id.startsWith("staff:")).map((p) => <option value={p.id} selected={sel === p.id}>{p.label.replace(/^Staff: /, "")}</option>)}
                            </optgroup>
                          </select>
                        </td>
                        <td style="padding:3px 14px 3px 0;text-align:right">
                          <input
                            name={`split_pct_${i}`}
                            size={4}
                            inputmode="decimal"
                            autocomplete="off"
                            value={s?.pct != null ? String(s.pct) : ""}
                            style="width:70px;padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text);text-align:right"
                          />
                        </td>
                        <td style="padding:3px 14px 3px 0;text-align:right">
                          <input
                            name={`split_fixed_${i}`}
                            size={8}
                            inputmode="decimal"
                            autocomplete="off"
                            value={s?.fixedC != null ? String(Math.round(s.fixedC / 100)) : ""}
                            style="width:100px;padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text);text-align:right"
                          />
                        </td>
                        <td style="padding:3px 0">
                          <input type="radio" name="remainder" value={String(i)} checked={s?.isRemainder === true} style="width:auto" />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p class="muted" style="font-size:12px;margin:8px 0 0">
                Percent mode: percentages must total 100 (or mark one leg as remainder). Fixed mode: rand amounts with
                exactly one remainder leg. PAYE mode ignores the split rows — each month's amount spreads across staff
                in proportion to their payroll PAYE (fallback gross), then follows each person's share %.
              </p>
            </div>
            <div class="toolbar">
              <button class="btn btn-primary" type="submit">Save rule</button>
              <a class="btn" href="/app/costs/rules">Cancel</a>
            </div>
          </form>
        </div>
      ) : null}

      {preview ? (
        <div class="section-block">
          <h3>Preview — matching lines, last 3 months</h3>
          {preview.length === 0 ? (
            <p class="muted">No cost lines in the last 3 months match this rule.</p>
          ) : (
            <div class="tablewrap">
              <table class="grid">
                <thead>
                  <tr>
                    <th style="text-align:left">Date</th>
                    <th style="text-align:left">Supplier</th>
                    <th style="text-align:left">Description</th>
                    <th>Amount</th>
                    <th style="text-align:left">Would split to</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.map((p) => (
                    <tr>
                      <td style="text-align:left">{formatDMY(p.txnDate)}</td>
                      <td style="text-align:left">{p.supplier ?? "—"}</td>
                      <td style="text-align:left" class="muted">{p.description ?? "—"}</td>
                      <td class={`num ${p.amountC < 0 ? "neg" : ""}`}>{R(p.amountC)}</td>
                      <td style="text-align:left" class="muted">
                        {p.pieces.map((pc) => `${pc.label} ${R(pc.amountC)}`).join(" · ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </div>
  </Layout>
  );
};

// ---------------------------------------------------------------------------
// Director spend — Xero "Director" tracking category report
// ---------------------------------------------------------------------------

export type DirectorSpendLine = {
  id: string;
  txnDate: string;
  supplier: string | null;
  description: string | null;
  glCode: string | null;
  reportGroup: string;
  docKind: string | null;
  amountC: number;
};

export type DirectorSpendGroup = {
  name: string;
  totalC: number;
  months: { period: string; totalC: number }[];
  lines: DirectorSpendLine[];
};

export type DirectorSpendPageProps = {
  periodKey: BillingPeriodKey;
  periodLabel: string;
  groups: DirectorSpendGroup[];
  /** Window cost total across all lines, tagged or not, for the share stat. */
  windowTotalC: number;
  /** True once a Director tracking category is known from Xero. */
  categoryKnown: boolean;
};

export const DirectorSpendPage: FC<DirectorSpendPageProps> = ({ periodKey, periodLabel, groups, windowTotalC, categoryKnown }) => {
  const taggedC = groups.reduce((s, g) => s + g.totalC, 0);
  return (
    <Layout title="Director spend" authed section="clients" wide>
      <div class="container" style="max-width:1100px">
        <div class="row spread">
          <div>
            <h1 style="margin-top:12px">Director spend</h1>
            <p class="muted" style="margin-top:0">
              Business expenses absorbed by the company, tagged per director with the Xero{" "}
              <strong>Director</strong> tracking category.{" "}
              <Info text="Tag the line in Xero (bill or spend-money line → Director: Kevin/Dom/Walter). Tagged documents flow in on the next sync; untagged lines simply don't appear here. The tag doesn't move the cost in the P&L — it stays in its GL account." />
            </p>
          </div>
          <a class="btn btn-sm" style="margin-top:16px" href="/app/costs?p=fy">Cost inbox →</a>
        </div>

        <div class="row section-block" style="gap:10px;align-items:center">
          <BillingPeriodTabs active={periodKey} base="/app/costs/directors" />
        </div>

        <div class="grid section-block" style={`grid-template-columns:repeat(${Math.max(groups.length + 1, 2)},minmax(150px,1fr));gap:12px`}>
          {groups.map((g) => (
            <div class="kpi">
              <div class="k-label">{g.name}</div>
              <div class="k-value">{R(g.totalC)}</div>
              <div class="k-sub muted">{g.lines.length ? `${g.lines.length} line(s) · ${periodLabel}` : `nothing tagged · ${periodLabel}`}</div>
            </div>
          ))}
          <div class="kpi">
            <div class="k-label">All directors</div>
            <div class="k-value">{R(taggedC)}</div>
            <div class="k-sub muted">{windowTotalC > 0 ? `${((taggedC / windowTotalC) * 100).toFixed(1)}% of ${R(windowTotalC)} total costs` : periodLabel}</div>
          </div>
        </div>

        {!categoryKnown ? (
          <div class="callout section-block">
            No <strong>Director</strong> tracking category seen from Xero yet — it syncs in with the next Xero sync, then tagged lines appear here.
          </div>
        ) : null}

        {groups.map((g) => (
          <div class="card section-block">
            <div class="row spread">
              <h3 style="margin:0">{g.name}</h3>
              <strong>{R(g.totalC)}</strong>
            </div>
            {g.months.length > 1 ? (
              <p class="muted" style="font-size:12px;margin:6px 0 0">
                {g.months.map((m) => `${shortLabel(m.period)} ${R(m.totalC)}`).join(" · ")}
              </p>
            ) : null}
            {g.lines.length === 0 ? (
              <p class="muted" style="font-size:13px;margin:10px 0 0">Nothing tagged to {g.name} in {periodLabel}.</p>
            ) : (
              <div class="tablewrap" style="margin-top:10px">
                <table class="grid">
                  <thead>
                    <tr>
                      <th style="text-align:left">Date</th>
                      <th style="text-align:left">Supplier</th>
                      <th style="text-align:left">Description</th>
                      <th style="text-align:left">Account</th>
                      <th style="text-align:left">Type</th>
                      <th>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.lines.map((l) => {
                      const desc = l.description ?? "";
                      return (
                        <tr>
                          <td style="text-align:left">{formatDMY(l.txnDate)}</td>
                          <td style="text-align:left">{l.supplier ?? <span class="muted">—</span>}</td>
                          <td style="text-align:left;max-width:300px;overflow:hidden;text-overflow:ellipsis" title={desc}>
                            {desc.length > 60 ? `${desc.slice(0, 60)}…` : desc || <span class="muted">—</span>}
                          </td>
                          <td style="text-align:left">
                            {l.glCode ?? "—"} <span class="muted" style="font-size:11px">{l.reportGroup}</span>
                          </td>
                          <td style="text-align:left">{l.docKind ?? "—"}</td>
                          <td class={`num ${l.amountC < 0 ? "neg" : ""}`}>{R(l.amountC)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ))}

        <p class="muted" style="font-size:12px">
          How this works: in Xero, open the bill or spend-money transaction, and on the expense line choose{" "}
          <strong>Director → Kevin / Dom / Walter</strong>. Editing a document updates it in Xero, so the next
          Exco sync re-fetches it and the tag lands here — no manual import. Amounts are excl. VAT, matching the P&amp;L.
        </p>
      </div>
    </Layout>
  );
};
