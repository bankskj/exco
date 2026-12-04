import type { FC } from "hono/jsx";
import { Layout, AsAt, Info, ExportPdfButton } from "./layout";
import type { PeriodResult, ClientResult, ProjectResult, StaffPiece } from "../lib/billing_types";
import { formatZAR } from "../lib/money";
import { pairColumns } from "../lib/charts";
import { label, shortLabel, fiscalYearOf, fyLabel } from "../lib/period";

/** Cents → whole-rand display (grids never show decimals). */
const R = (c: number) => formatZAR(Math.round(c / 100));
const pct1 = (p: number | null): string => (p == null ? "—" : `${p.toFixed(1)}%`);
const netPctOf = (netC: number, revenueC: number): number | null =>
  revenueC > 0 ? Math.round((netC / revenueC) * 1000) / 10 : null;

// ---------------------------------------------------------------------------
// Shared period filter
// ---------------------------------------------------------------------------

export type BillingPeriodKey = "month" | "lastmonth" | "quarter" | "lastquarter" | "fy" | "all";

export const BILLING_PERIOD_TABS: { key: BillingPeriodKey; label: string }[] = [
  { key: "month", label: "This month" },
  { key: "lastmonth", label: "Last month" },
  { key: "quarter", label: "This quarter" },
  { key: "lastquarter", label: "Last quarter" },
  { key: "fy", label: "This FY" },
  { key: "all", label: "All time" },
];

/** Segmented ?p=… period links, shared by every Clients-section page. */
export const BillingPeriodTabs: FC<{ active: BillingPeriodKey; base: string; extraQS?: string }> = ({
  active,
  base,
  extraQS,
}) => (
  <div class="segmented">
    {BILLING_PERIOD_TABS.map((t) => (
      <a href={`${base}?p=${t.key}${extraQS ? `&${extraQS}` : ""}`} class={active === t.key ? "seg active" : "seg"}>
        {t.label}
      </a>
    ))}
  </div>
);

const Kpi: FC<{ label: string; value: string; sub?: string; tone?: string }> = ({ label, value, sub, tone }) => (
  <div class="kpi">
    <div class="k-label">{label}</div>
    <div class={`k-value ${tone ?? ""}`}>{value}</div>
    {sub ? <div class="k-sub muted">{sub}</div> : null}
  </div>
);

// ---------------------------------------------------------------------------
// Summary page
// ---------------------------------------------------------------------------

/** One active overhead charge-back rule, pre-formatted for the breakdown rows. */
export type ChargebackNote = { clientId: string; projectId: string; text: string };
const CB_GROUP = "Overhead charge-back";
const cbHint = (notes: ChargebackNote[] | undefined, keep: (n: ChargebackNote) => boolean): string | null => {
  const t = (notes ?? []).filter(keep).map((n) => n.text);
  return t.length ? t.join(" · ") : null;
};

export type ClientsSummaryPageProps = {
  result: PeriodResult | null;
  periodKey: BillingPeriodKey;
  periodLabel: string;
  months: string[];
  view: "table" | "grid";
  monthlyNet: { month: string; poolC: number; byClient: Record<string, number> }[] | null;
  lastSyncLabel: string | null;
  closedBadge?: string | null;
  /** The Xero P&L (accrual) for the same window — the tie-out strip under the table. */
  xeroCheck: { incomeC: number; costC: number; monthsCovered: number; balanceSheetCostC: number } | null;
  /** View toggles (?oh= / ?cy=): include overhead recovery / carry in Net. */
  showOverhead: boolean;
  showCarry: boolean;
  /** Client ids whose breakdown rows are open (?open=a,b), or "all". */
  open?: string[] | "all";
  /** ?print=1 — open the print dialog on load (the PDF export). */
  autoPrint?: boolean;
  chargebackNotes?: ChargebackNote[];
  /** All clients combined, per computed month — the revenue / cost / staff chart. */
  trend?: { month: string; revenueC: number; peopleC: number; directC: number; overheadC: number; peopleByStaff: StaffPiece[] }[];
};

const budgetVariance = (c: { netC: number; budgetRevenueC: number | null; budgetCostC: number | null }): number | null =>
  c.budgetRevenueC == null && c.budgetCostC == null ? null : c.netC - ((c.budgetRevenueC ?? 0) - (c.budgetCostC ?? 0));

/**
 * Clients summary — per-client P&L for the selected period, with a month-grid
 * alternative view, reconciliation status and exception queues.
 */
export const ClientsSummaryPage: FC<ClientsSummaryPageProps> = ({
  result,
  periodKey,
  periodLabel,
  months,
  view,
  monthlyNet,
  lastSyncLabel,
  closedBadge,
  xeroCheck,
  showOverhead,
  showCarry,
  open,
  autoPrint,
  chargebackNotes,
  trend,
}) => {
  const togQS = `oh=${showOverhead ? 1 : 0}&cy=${showCarry ? 1 : 0}`;
  const base = `/app/clients?p=${periodKey}&${togQS}`;
  const openIds = open === "all" ? null : new Set(open ?? []);
  const isOpen = (id: string) => open === "all" || (openIds?.has(id) ?? false);
  const toggleHref = (id: string) => {
    const next = new Set(open === "all" ? (result?.clients.map((x) => x.clientId) ?? []) : open ?? []);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next.size ? `${base}&open=${[...next].join(",")}` : base;
  };
  const tailCols = 3 + (showOverhead ? 1 : 0) + (showCarry ? 1 : 0) + 2; // Balance, Bal %, [OH], [Carry], Net, Net %, Budget var
  /** Breakdown sub-rows under one client: each item lands in its own column. */
  const breakdownRows = (c: ClientResult) => {
    const line = (label: string, col: 0 | 1 | 2, amountC: number, badge?: string | null, hint?: string | null) => (
      <tr style="opacity:.85">
        <td style="text-align:left;padding-left:30px" class="muted">
          {label}
          {badge ? <span class="badge estimate" style="margin-left:6px">{badge}</span> : null}
          {hint ? <div class="cellhint">{hint}</div> : null}
        </td>
        {[0, 1, 2].map((i) => (
          <td class={`num ${i === col && amountC < 0 ? "neg" : ""}`}>{i === col ? R(amountC) : ""}</td>
        ))}
        {Array.from({ length: tailCols }).map(() => <td></td>)}
      </tr>
    );
    const head = (t: string) => (
      <tr><td style="text-align:left;padding-left:22px;font-size:11px;font-weight:600" class="muted" colspan={4 + tailCols}>{t}</td></tr>
    );
    const byAmt = <T extends { amountC: number }>(xs: T[]) => [...xs].filter((x) => x.amountC !== 0).sort((a, b) => Math.abs(b.amountC) - Math.abs(a.amountC));
    const rev = byAmt(c.revenueByGroup);
    const ppl = byAmt(c.peopleByStaff);
    const dir = byAmt(c.directByGroup);
    const sup = byAmt(c.directBySupplier);
    return (
      <>
        {rev.length ? head("Revenue by group") : null}
        {rev.map((g) => line(g.group, 0, g.amountC))}
        {ppl.length ? head("People by staff") : null}
        {ppl.map((sp) => line(sp.name, 1, sp.amountC, sp.estimated ? "estimated" : null))}
        {dir.length ? head("Direct by report group") : null}
        {dir.map((g) => line(g.group, 2, g.amountC, null, g.group === CB_GROUP ? cbHint(chargebackNotes, (n) => n.clientId === c.clientId) : null))}
        {sup.length ? head("Direct by supplier — same total, split by who was paid") : null}
        {sup.map((x) => line(x.supplier, 2, x.amountC))}
        {!rev.length && !ppl.length && !dir.length ? (
          <tr><td style="text-align:left;padding-left:30px" class="muted" colspan={4 + tailCols}>Nothing in {periodLabel}.</td></tr>
        ) : null}
      </>
    );
  };
  const adjNet = (x: { contributionC: number; overheadC: number; carryC: number }): number =>
    x.contributionC - (showOverhead ? x.overheadC : 0) - (showCarry ? x.carryC : 0);
  const netLabel = showOverhead && showCarry ? "Net" : `Net (excl ${[!showOverhead ? "overhead" : null, !showCarry ? "carry" : null].filter(Boolean).join(" & ")})`;
  return (
    <Layout title="Clients" authed section="clients" wide>
      <div class="container">
        <div class="row spread">
          <div>
            <h1 style="margin-top:12px">
              Clients{closedBadge ? <span class="badge income" style="margin-left:10px;vertical-align:middle">{closedBadge}</span> : null}
            </h1>
            <p class="muted" style="margin-top:0">
              Who makes us money? Revenue, people cost, direct cost and the overhead recovery per client —{" "}
              every cent of cost lands on exactly one line.{" "}
              <Info text="People = allocated staff cost; Direct = supplier costs assigned to the client; Balance = Revenue − People − Direct (before deductions); Overhead = the shared pool recovered on the configured basis; Carry = a General Sales loss carried by the key accounts in proportion to revenue (General Sales gets the offsetting credit and nets zero). Net = Balance − Overhead − Carry." />
            </p>
            <AsAt lastSync={lastSyncLabel} />
          </div>
          <div class="row" style="gap:8px;margin-top:16px">
            {(() => {
              // Exports follow the "Lines" choice: totals only, or every client's
              // breakdown lines. Defaults to what the table shows now.
              const gridQS = view === "grid" ? "&view=grid" : "";
              const pdf = { totals: `${base}${gridQS}&print=1`, all: `${base}${gridQS}&open=all&print=1` };
              const csv = { totals: `/app/clients/export.csv?view=summary&p=${periodKey}`, all: `/app/clients/export.csv?view=summary&p=${periodKey}&lines=all` };
              const start = open === "all" ? "all" : "totals";
              return (
                <div class="row noprint" style="gap:6px;align-items:center">
                  <select id="xlines" title="What the PDF and CSV include" style="width:auto;padding:5px 8px;font-size:12px"
                    data-pdf-totals={pdf.totals} data-pdf-all={pdf.all} data-csv-totals={csv.totals} data-csv-all={csv.all}
                    onchange="var s=this,v=s.value;document.getElementById('xpdf').href=s.getAttribute('data-pdf-'+v);document.getElementById('xcsv').href=s.getAttribute('data-csv-'+v);">
                    <option value="totals" selected={start === "totals"}>Totals only</option>
                    <option value="all" selected={start === "all"}>All lines</option>
                  </select>
                  <a id="xpdf" class="btn btn-sm" target="_blank" href={pdf[start]}>⤓ Export PDF</a>
                  <a id="xcsv" class="btn btn-sm" href={csv[start]}>⤓ CSV</a>
                </div>
              );
            })()}
            <a class="btn btn-sm" href="/app/clients/settings">Settings</a>
            <a class="btn btn-sm" href="/app/clients/close">Month-end close</a>
          </div>
        </div>

        <div class="row spread section-block" style="align-items:center;flex-wrap:wrap;gap:10px">
          <BillingPeriodTabs active={periodKey} base="/app/clients" extraQS={`${togQS}${view === "grid" ? "&view=grid" : ""}`} />
          <div class="row" style="gap:10px;align-items:center">
            <DeductionToggles showOverhead={showOverhead} showCarry={showCarry} extraQS={`p=${periodKey}${view === "grid" ? "&view=grid" : ""}`} />
            <div class="segmented">
              <a href={base} class={view === "table" ? "seg active" : "seg"}>Table</a>
              <a href={`${base}&view=grid`} class={view === "grid" ? "seg active" : "seg"}>Month grid</a>
            </div>
            {view === "table" ? (
              <a class="btn btn-sm" href={open === "all" ? base : `${base}&open=all`}>{open === "all" ? "Collapse all" : "Expand all"}</a>
            ) : null}
          </div>
        </div>

        {result == null ? (
          <div class="card section-block">
            <h2>No billing data yet</h2>
            <p class="muted" style="margin:6px 0 0">
              Nothing computed for {periodLabel}. Run a Xero sync (Overview → Sync now) to pull revenue and cost
              lines in, then map contacts and categories under <a href="/app/clients/settings">Settings</a>.
            </p>
          </div>
        ) : (
          <>
            <div class="kpis section-block">
              <Kpi label={`Revenue — ${periodLabel}`} value={R(result.totals.revenueC)} />
              <Kpi
                label="Balance"
                value={R(result.totals.contributionC)}
                tone={result.totals.contributionC < 0 ? "neg" : "pos"}
                sub="revenue − people − direct"
              />
              <Kpi label="Overhead pool" value={R(result.poolC)} sub={`recovered on ${result.overheadBasis.replace("_", " ")}`} />
              {(() => {
                // Company result for the period: Balance less the whole overhead
                // pool, whatever the toggles (carry nets to zero across clients).
                const t = result.totals.contributionC - result.poolC;
                return <Kpi label="Net after overhead" value={R(t)} tone={t < 0 ? "neg" : "pos"} sub="balance − overhead pool" />;
              })()}
            </div>

            {trend && trend.length > 1 ? (
              <TrackerChart
                months={trend.map((t) => t.month)}
                perMonth={trend}
                showOverhead={showOverhead}
                periodLabel={periodLabel}
                staffLabel="Staff on client work"
              />
            ) : null}

            {result.reconciliation.ok ? (
              <p style="margin:14px 0 0">
                <span class="badge income">✓ Reconciles to the cent</span>{" "}
                <span class="muted" style="font-size:12px">
                  cost in {R(result.reconciliation.costInC)} = allocated {R(result.reconciliation.costAllocatedC)} · revenue in{" "}
                  {R(result.reconciliation.revenueInC)} = allocated {R(result.reconciliation.revenueAllocatedC)}
                </span>
              </p>
            ) : (
              <div class="callout section-block" style="border-left-color:var(--danger)">
                <strong class="neg">Does not reconcile.</strong> Cost in {R(result.reconciliation.costInC)} vs allocated{" "}
                {R(result.reconciliation.costAllocatedC)}; revenue in {R(result.reconciliation.revenueInC)} vs allocated{" "}
                {R(result.reconciliation.revenueAllocatedC)}.
              </div>
            )}

            {(() => {
              const ex = result.exceptions;
              const chips: { count: number; text: string; href: string }[] = [
                { count: ex.unmappedContacts.length, text: "contact(s) defaulting to General", href: `/app/revenue?p=${periodKey}` },
                { count: ex.unassignedDirect.length, text: "unassigned direct cost(s)", href: `/app/costs?p=${periodKey}&tab=unassigned` },
                { count: ex.unmatchedStaff.length, text: "unmatched staff payment(s)", href: `/app/costs?p=${periodKey}&tab=unmatched` },
                { count: ex.estimatedStaff.length, text: "payroll estimate(s)", href: "/app/allocations" },
                { count: ex.overAllocated.length, text: "over-allocated staff", href: "/app/allocations" },
              ].filter((c) => c.count > 0);
              return chips.length ? (
                <div class="row" style="gap:8px;margin-top:12px">
                  {chips.map((c) => (
                    <a href={c.href} class="badge cost" style="text-decoration:none">
                      {c.count} {c.text} →
                    </a>
                  ))}
                </div>
              ) : (
                <p class="muted" style="font-size:12px;margin:12px 0 0">No open exceptions for this period.</p>
              );
            })()}

            {view === "table" ? (
              <div class="section-block tablewrap">
                <table class="grid">
                  <thead>
                    <tr>
                      <th style="text-align:left">Client</th>
                      <th>Revenue</th>
                      <th>People</th>
                      <th>Direct</th>
                      <th title="Revenue − People − Direct, before overhead and carry">Balance</th>
                      <th>Bal %</th>
                      {showOverhead ? <th>Overhead</th> : null}
                      {showCarry ? <th title="General Sales loss carried by the key accounts, by revenue share">Carry</th> : null}
                      <th>{netLabel}</th>
                      <th>Net %</th>
                      <th title="Net − (budget revenue − budget cost)">Budget var</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.clients.map((c) => {
                      const bv = budgetVariance(c);
                      return (
                        <>
                        <tr>
                          <td style="text-align:left">
                            <a href={toggleHref(c.clientId)} class="noprint" style="display:inline-block;width:16px;font-size:10px;text-decoration:none" title={isOpen(c.clientId) ? "Hide breakdown" : "Show revenue, people and direct breakdown"}>
                              {isOpen(c.clientId) ? "▲" : "▼"}
                            </a>
                            <a href={`/app/clients/${c.clientId}?p=${periodKey}`} style="font-weight:600">{c.name}</a>
                            {c.isGeneral ? <span class="badge manual" style="margin-left:8px">general</span> : null}
                          </td>
                          <td class="num">{R(c.revenueC)}</td>
                          <td class="num">{R(c.peopleC)}</td>
                          <td class="num">{R(c.directC)}</td>
                          <td class={`num ${c.contributionC < 0 ? "neg" : ""}`}>{R(c.contributionC)}</td>
                          <td class={`num ${c.contributionPct != null && c.contributionPct < 0 ? "neg" : ""}`}>{pct1(c.contributionPct)}</td>
                          {showOverhead ? <td class="num">{R(c.overheadC)}</td> : null}
                          {showCarry ? <td class={`num ${c.carryC < 0 ? "muted" : ""}`}>{c.carryC === 0 ? <span class="muted">—</span> : R(c.carryC)}</td> : null}
                          {(() => {
                            const n = adjNet(c);
                            const p = c.revenueC > 0 ? (n / c.revenueC) * 100 : null;
                            return (
                              <>
                                <td class={`num ${n < 0 ? "neg" : ""}`}>{R(n)}</td>
                                <td class={`num ${p != null && p < 0 ? "neg" : ""}`}>{pct1(p)}</td>
                              </>
                            );
                          })()}
                          <td class={`num ${bv != null && bv < 0 ? "neg" : ""}`}>{bv == null ? "—" : R(bv)}</td>
                        </tr>
                        {isOpen(c.clientId) ? breakdownRows(c) : null}
                        </>
                      );
                    })}
                    <tr class="total">
                      <td style="text-align:left">Total</td>
                      <td class="num">{R(result.totals.revenueC)}</td>
                      <td class="num">{R(result.totals.peopleC)}</td>
                      <td class="num">{R(result.totals.directC)}</td>
                      <td class={`num ${result.totals.contributionC < 0 ? "neg" : ""}`}>{R(result.totals.contributionC)}</td>
                      <td class="num">{pct1(netPctOf(result.totals.contributionC, result.totals.revenueC))}</td>
                      {showOverhead ? <td class="num">{R(result.totals.overheadC)}</td> : null}
                      {showCarry ? (
                        <td class="num muted" title={result.carriedLossC ? `General Sales loss of ${R(result.carriedLossC)} redistributed — nets to zero` : undefined}>
                          {result.carriedLossC ? `(${R(result.carriedLossC)})` : "—"}
                        </td>
                      ) : null}
                      {(() => {
                        const t = adjNet({ contributionC: result.totals.contributionC, overheadC: result.totals.overheadC, carryC: result.totals.carryC });
                        return (
                          <>
                            <td class={`num ${t < 0 ? "neg" : ""}`}>{R(t)}</td>
                            <td class="num">{pct1(netPctOf(t, result.totals.revenueC))}</td>
                          </>
                        );
                      })()}
                      <td></td>
                    </tr>
                    {result.poolC !== 0 ? (() => {
                      // Reference only: the shared overhead pool is not a client, so it sits
                      // below Total. With Overhead on, it is already spread across clients.
                      const poolDirectC = result.poolC - result.poolPeopleC;
                      const afterBal = result.totals.contributionC - result.poolC;
                      const afterNet = adjNet({ contributionC: result.totals.contributionC, overheadC: result.totals.overheadC, carryC: result.totals.carryC }) - (showOverhead ? 0 : result.poolC);
                      return (
                        <>
                          <tr class="muted" title="Shared overhead pool — reference only, not included in Total">
                            <td style="text-align:left">
                              <span style="font-weight:600">Overheads</span>
                              <span class="badge manual" style="margin-left:8px">reference</span>
                              <div class="cellhint">
                                <a href="/app/costs/chargebacks">{result.chargebackC ? `${R(result.chargebackC)} charged back to clients →` : "Charge costs back to clients →"}</a>
                              </div>
                            </td>
                            <td class="num">{R(0)}</td>
                            <td class="num">{R(result.poolPeopleC)}</td>
                            <td class="num">{R(poolDirectC)}</td>
                            <td class="num neg">{R(-result.poolC)}</td>
                            <td class="num">—</td>
                            {showOverhead ? <td class="num" title="Recovered from clients above">({R(result.totals.overheadC)})</td> : null}
                            {showCarry ? <td class="num">—</td> : null}
                            <td class={`num ${showOverhead ? "" : "neg"}`}>{showOverhead ? <span title="Already recovered from clients">—</span> : R(-result.poolC)}</td>
                            <td class="num">—</td>
                            <td></td>
                          </tr>
                          <tr class="total">
                            <td style="text-align:left">After overheads</td>
                            <td class="num">{R(result.totals.revenueC)}</td>
                            <td class="num">{R(result.totals.peopleC + result.poolPeopleC)}</td>
                            <td class="num">{R(result.totals.directC + poolDirectC)}</td>
                            <td class={`num ${afterBal < 0 ? "neg" : ""}`}>{R(afterBal)}</td>
                            <td class="num">{pct1(netPctOf(afterBal, result.totals.revenueC))}</td>
                            {showOverhead ? <td></td> : null}
                            {showCarry ? <td></td> : null}
                            <td class={`num ${afterNet < 0 ? "neg" : ""}`}>{R(afterNet)}</td>
                            <td class="num">{pct1(netPctOf(afterNet, result.totals.revenueC))}</td>
                            <td></td>
                          </tr>
                        </>
                      );
                    })() : null}
                  </tbody>
                </table>
              </div>
            ) : (
              <div class="section-block tablewrap">
                <table class="grid">
                  <thead>
                    <tr>
                      <th style="text-align:left">Net by client</th>
                      {months.map((m) => <th>{shortLabel(m)}</th>)}
                      <th>{months.length ? fyLabel(fiscalYearOf(months[months.length - 1])) : "FY"}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.clients.map((c) => {
                      const row = months.map((m) => monthlyNet?.find((e) => e.month === m)?.byClient[c.clientId] ?? 0);
                      const fy = row.reduce((s, v) => s + v, 0);
                      return (
                        <tr>
                          <td style="text-align:left">
                            <a href={`/app/clients/${c.clientId}?p=${periodKey}`} style="font-weight:600">{c.name}</a>
                          </td>
                          {row.map((v) => <td class={`num ${v < 0 ? "neg" : ""}`}>{R(v)}</td>)}
                          <td class={`num ${fy < 0 ? "neg" : ""}`} style="font-weight:700">{R(fy)}</td>
                        </tr>
                      );
                    })}
                    <tr class="total">
                      <td style="text-align:left">Total</td>
                      {months.map((m) => {
                        const v = result.clients.reduce((s, c) => s + (monthlyNet?.find((e) => e.month === m)?.byClient[c.clientId] ?? 0), 0);
                        return <td class={`num ${v < 0 ? "neg" : ""}`}>{R(v)}</td>;
                      })}
                      {(() => {
                        const fy = result.clients.reduce(
                          (s, c) => s + months.reduce((s2, m) => s2 + (monthlyNet?.find((e) => e.month === m)?.byClient[c.clientId] ?? 0), 0),
                          0,
                        );
                        return <td class={`num ${fy < 0 ? "neg" : ""}`}>{R(fy)}</td>;
                      })()}
                    </tr>
                    {(() => {
                      // Reference rows, as in the table view: the shared overhead pool
                      // per month (not in Total), then the company after overheads.
                      const poolOf = (m: string) => monthlyNet?.find((e) => e.month === m)?.poolC ?? 0;
                      const totalOf = (m: string) => result.clients.reduce((s, c) => s + (monthlyNet?.find((e) => e.month === m)?.byClient[c.clientId] ?? 0), 0);
                      const ohOf = (m: string) => (showOverhead ? 0 : -poolOf(m));
                      const afterOf = (m: string) => totalOf(m) + ohOf(m);
                      if (!months.some((m) => poolOf(m) !== 0)) return null;
                      const ohFy = months.reduce((s, m) => s + ohOf(m), 0);
                      const afterFy = months.reduce((s, m) => s + afterOf(m), 0);
                      return (
                        <>
                          <tr class="muted" title={showOverhead ? "Shared overhead pool — already recovered from the clients above" : "Shared overhead pool — reference only, not included in Total"}>
                            <td style="text-align:left">
                              <span style="font-weight:600">Overheads</span>
                              <span class="badge manual" style="margin-left:8px">reference</span>
                            </td>
                            {months.map((m) =>
                              showOverhead ? <td class="num" title={`Pool ${R(poolOf(m))}, recovered from clients`}>—</td> : <td class="num neg">{R(ohOf(m))}</td>,
                            )}
                            {showOverhead ? <td class="num">—</td> : <td class="num neg">{R(ohFy)}</td>}
                          </tr>
                          <tr class="total">
                            <td style="text-align:left">After overheads</td>
                            {months.map((m) => <td class={`num ${afterOf(m) < 0 ? "neg" : ""}`}>{R(afterOf(m))}</td>)}
                            <td class={`num ${afterFy < 0 ? "neg" : ""}`}>{R(afterFy)}</td>
                          </tr>
                        </>
                      );
                    })()}
                  </tbody>
                </table>
              </div>
            )}

            {/* Xero tie-out: proves every invoice/bill is catered for in the window. */}
            <div class="card section-block" style="max-width:720px">
              <h3 style="margin:0 0 2px">Xero P&amp;L check — {periodLabel}</h3>
              <p class="muted" style="font-size:12px;margin:0 0 10px">
                The module's totals against the Xero profit &amp; loss for the same period.{" "}
                <Info text="Excluded = items the module deliberately keeps out of client reporting (balance-sheet movements, interest, tax, other income). Δ is what remains: journals outside invoices/bills/spend, payroll estimates vs actual salary timing, and in-progress month movement." />
              </p>
              {xeroCheck == null ? (
                <p class="muted" style="font-size:13px">No Xero P&amp;L synced for this window yet — run a sync.</p>
              ) : (
                (() => {
                  // Excluded here = P&L items the module keeps out of client
                  // reporting; balance-sheet payments are outside BOTH sides.
                  const exclPnlCostC = result.excludedC - xeroCheck.balanceSheetCostC;
                  const rows = [
                    { label: "Income", exco: result.totals.revenueC, excl: result.excludedRevenueC, xero: xeroCheck.incomeC },
                    { label: "Expenditure", exco: result.reconciliation.costInC, excl: exclPnlCostC, xero: xeroCheck.costC },
                    { label: "Balance (profit)", exco: result.totals.revenueC - result.reconciliation.costInC, excl: result.excludedRevenueC - exclPnlCostC, xero: xeroCheck.incomeC - xeroCheck.costC },
                  ];
                  return (
                    <table style="border-collapse:collapse;font-size:13px;width:100%">
                      <thead>
                        <tr>
                          {["", "Clients module", "Excluded", "= Total", "Xero P&L", "Δ"].map((h, i) => (
                            <th style={`text-align:${i === 0 ? "left" : "right"};padding:4px 12px 4px 0;color:var(--muted);font-weight:600`}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r2) => {
                          const total = r2.exco + r2.excl;
                          const diff = total - r2.xero;
                          return (
                            <tr>
                              <td style="padding:4px 12px 4px 0;text-align:left">{r2.label}</td>
                              <td style="padding:4px 12px 4px 0;text-align:right;font-variant-numeric:tabular-nums">{R(r2.exco)}</td>
                              <td style="padding:4px 12px 4px 0;text-align:right;font-variant-numeric:tabular-nums" class="muted">{r2.excl === 0 ? "—" : R(r2.excl)}</td>
                              <td style="padding:4px 12px 4px 0;text-align:right;font-variant-numeric:tabular-nums;font-weight:600">{R(total)}</td>
                              <td style="padding:4px 12px 4px 0;text-align:right;font-variant-numeric:tabular-nums">{R(r2.xero)}</td>
                              <td style={`padding:4px 0;text-align:right;font-variant-numeric:tabular-nums;${Math.abs(diff) < 100 ? "color:var(--accent-2)" : "color:#f6c453"}`}>
                                {Math.abs(diff) < 100 ? "✓" : R(diff)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  );
                })()
              )}
              {xeroCheck != null ? (
                (() => {
                  const estC = result.exceptions.estimatedStaff.reduce((s2, e) => s2 + e.amountC, 0);
                  return (
                    <p class="muted" style="font-size:11px;margin:8px 0 0">
                      Xero P&amp;L covers {xeroCheck.monthsCovered} month(s) of this window · accrual basis, excl VAT.
                      {xeroCheck.balanceSheetCostC !== 0 ? (
                        <> Balance-sheet payments of <strong>{R(xeroCheck.balanceSheetCostC)}</strong> (VAT, loans, transfers) sit outside both sides of this comparison.</>
                      ) : null}
                      {estC > 0 ? (
                        <>
                          {" "}Module expenditure includes <strong>{R(estC)} of payroll estimates</strong> for staff whose
                          payments have no payee alias yet — the single biggest source of Δ until aliases are seeded.
                        </>
                      ) : null}
                    </p>
                  );
                })()
              ) : null}
            </div>

            {/* Print-only ledgers: the PDF export carries the full staff and
                expense detail behind the summary, so the report stands alone. */}
            <div class="card printonly">
              <h3>People ledger — {periodLabel}</h3>
              {(() => {
                const map = new Map<string, { name: string; totalC: number; estimated: boolean; alloc: { client: string; amountC: number }[] }>();
                for (const cl of result.clients)
                  for (const p of cl.peopleByStaff) {
                    const cur = map.get(p.employeeId) ?? { name: p.name, totalC: 0, estimated: false, alloc: [] };
                    cur.totalC += p.amountC;
                    cur.estimated = cur.estimated || p.estimated;
                    cur.alloc.push({ client: cl.shortName ?? cl.name, amountC: p.amountC });
                    map.set(p.employeeId, cur);
                  }
                const rows = [...map.values()].sort((a, b) => b.totalC - a.totalC);
                const totalC = rows.reduce((s, r) => s + r.totalC, 0);
                return (
                  <>
                    <table class="grid">
                      <thead>
                        <tr>
                          <th style="text-align:left">Staff</th>
                          <th>Period cost</th>
                          <th style="text-align:left">Source</th>
                          <th style="text-align:left">Split across clients</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => (
                          <tr>
                            <td style="text-align:left">{r.name}</td>
                            <td class="num">{R(r.totalC)}</td>
                            <td style="text-align:left">{r.estimated ? "payroll estimate" : "paid"}</td>
                            <td style="text-align:left;white-space:normal">
                              {r.alloc
                                .map((a) => `${a.client} ${R(a.amountC)}${r.totalC !== 0 ? ` (${Math.round((a.amountC / r.totalC) * 100)}%)` : ""}`)
                                .join(" · ")}
                            </td>
                          </tr>
                        ))}
                        <tr style="font-weight:700">
                          <td style="text-align:left">Total allocated to clients</td>
                          <td class="num">{R(totalC)}</td>
                          <td colspan={2}></td>
                        </tr>
                      </tbody>
                    </table>
                    <p class="muted" style="font-size:10px;margin:6px 0 0">
                      Staff allocated to overhead sit inside the shared overhead pool of {R(result.poolC)}, recovered across clients by {result.overheadBasis === "revenue" ? "revenue share" : result.overheadBasis === "direct_cost" ? "direct-cost share" : "fixed shares"}.
                    </p>
                  </>
                );
              })()}
            </div>

            <div class="card printonly">
              <h3>Expense ledger — direct costs by payee, {periodLabel}</h3>
              <table class="grid">
                <thead>
                  <tr>
                    <th style="text-align:left">Client / payee</th>
                    <th>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {result.clients
                    .filter((cl) => cl.directC !== 0 || cl.directBySupplier.length > 0)
                    .map((cl) => (
                      <>
                        <tr style="font-weight:700;background:var(--panel-2)">
                          <td style="text-align:left;white-space:normal">
                            {cl.name}
                            {cl.directByGroup.length ? (
                              <span class="muted" style="font-weight:400;font-size:10px">
                                {"  —  "}
                                {cl.directByGroup.map((g) => `${g.group} ${R(g.amountC)}`).join(" · ")}
                              </span>
                            ) : null}
                          </td>
                          <td class="num">{R(cl.directC)}</td>
                        </tr>
                        {cl.directBySupplier.map((s) => (
                          <tr>
                            <td style="text-align:left;padding-left:18px">{s.supplier || "(no payee on the line)"}</td>
                            <td class="num">{R(s.amountC)}</td>
                          </tr>
                        ))}
                      </>
                    ))}
                  <tr style="font-weight:700">
                    <td style="text-align:left">Total direct costs</td>
                    <td class="num">{R(result.totals.directC)}</td>
                  </tr>
                </tbody>
              </table>
              <p class="muted" style="font-size:10px;margin:6px 0 0">
                Shared overhead pool {R(result.poolC)} and excluded items {R(result.excludedC)} (balance-sheet, VAT, transfers) sit outside direct costs; excluded revenue {R(result.excludedRevenueC)}.
              </p>
            </div>
          </>
        )}
      </div>
      {autoPrint ? (
        <script dangerouslySetInnerHTML={{ __html: 'window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 400); });' }} />
      ) : null}
    </Layout>
  );
};

// ---------------------------------------------------------------------------
// Client tracker (per-client, 2025-tracker layout)
// ---------------------------------------------------------------------------

/** One aggregate block of the tracker (a quarter subtotal or the FY total). */
export type TrackerAggregate = {
  revenueC: number;
  peopleC: number;
  directC: number;
  contributionC: number;
  overheadC: number;
  carryC: number;
  netC: number;
  budgetRevenueC: number | null;
  budgetCostC: number | null;
};

/**
 * Export controls for the client tracker and project view: a Lines choice
 * (totals only / all lines) that both the PDF and the CSV follow.
 */
const TrackerExports: FC<{ full?: boolean; lines?: "all" | "totals"; showOverhead: boolean; showCarry: boolean; csv: string }> = ({ full, lines, showOverhead, showCarry, csv }) => {
  if (full) return <ExportPdfButton label="Print / save PDF" />;
  const tq = `oh=${showOverhead ? 1 : 0}&cy=${showCarry ? 1 : 0}`;
  const pdf = { all: `?full=1&${tq}`, totals: `?full=1&lines=totals&${tq}` };
  const csvs = { all: csv, totals: `${csv}&lines=totals` };
  const start = lines === "totals" ? "totals" : "all";
  return (
    <div class="row noprint" style="gap:6px;align-items:center">
      <select title="What the PDF and CSV include" style="width:auto;padding:5px 8px;font-size:12px"
        data-pdf-totals={pdf.totals} data-pdf-all={pdf.all} data-csv-totals={csvs.totals} data-csv-all={csvs.all}
        onchange="var s=this,v=s.value,r=s.parentNode;r.querySelector('.xpdf').href=s.getAttribute('data-pdf-'+v);r.querySelector('.xcsv').href=s.getAttribute('data-csv-'+v);">
        <option value="all" selected={start === "all"}>All lines</option>
        <option value="totals" selected={start === "totals"}>Totals only</option>
      </select>
      <a class="btn btn-sm xpdf" target="_blank" href={pdf[start]}>⤓ Export PDF</a>
      <a class="btn btn-sm xcsv" href={csvs[start]}>⤓ CSV</a>
    </div>
  );
};

export type ClientTrackerPageProps = {
  client: { id: string; name: string; isGeneral: boolean };
  /** The FY months, Mar..Feb. */
  months: string[];
  /** Aligned to months. */
  perMonth: (ClientResult | null)[];
  quarterTotals: TrackerAggregate[];
  fyTotal: TrackerAggregate;
  /** Open expansion: "revenue" | "people" | "direct" | "suppliers" | null. */
  expand: string | null;
  projectCount: number;
  periodLabel: string;
  /** View toggles (?oh= / ?cy=): include overhead recovery / carry in Net. */
  showOverhead: boolean;
  showCarry: boolean;
  /** Full export mode: every row expanded + line-item appendix, auto-prints. */
  full?: boolean;
  /** Export detail: every breakdown line (default) or totals only. */
  lines?: "all" | "totals";
  items?: TrackerLineItems;
  chargebackNotes?: ChargebackNote[];
};

export type TrackerLineItem = {
  month: string;
  txnDate: string;
  party: string | null;
  reference: string | null;
  description: string | null;
  glCode: string | null;
  group: string;
  project: string;
  via: string;
  amountC: number;
};
export type TrackerPeopleItem = { month: string; name: string; project: string; amountC: number; estimated: boolean };
export type TrackerLineItems = { revenue: TrackerLineItem[]; direct: TrackerLineItem[]; people: TrackerPeopleItem[] };

/** Full-export appendix: revenue lines, people pieces, direct-cost lines; auto-prints. */
const LineItemsAppendix: FC<{ items: TrackerLineItems; periodLabel: string; revenueC: number; directC: number }> = ({ items, periodLabel, revenueC, directC }) => (
  <>
    <h2 class="section-block" style="margin-bottom:4px">Line items — {periodLabel}</h2>
    <LineItemTable title="Revenue" rows={items.revenue} partyLabel="Contact" summaryC={revenueC} />
    <div class="section-block lineitems">
      <h3 style="margin:0 0 6px">People <span class="muted" style="font-size:12px;font-weight:400">· staff cost per month by share %</span></h3>
      <div class="tablewrap">
        <table class="grid">
          <thead>
            <tr><th style="text-align:left">Month</th><th style="text-align:left">Staff</th><th style="text-align:left">Project</th><th style="text-align:left">Basis</th><th>Amount</th></tr>
          </thead>
          <tbody>
            {items.people.map((r) => (
              <tr>
                <td style="text-align:left">{label(r.month)}</td>
                <td style="text-align:left">{r.name}</td>
                <td style="text-align:left">{r.project}</td>
                <td style="text-align:left" class="muted">{r.estimated ? "estimated from payroll" : "Xero payments"}</td>
                <td class={`num ${r.amountC < 0 ? "neg" : ""}`}>{R(r.amountC)}</td>
              </tr>
            ))}
            <tr>
              <td colspan={4} style="text-align:left;font-weight:700">Total</td>
              <td class="num" style="font-weight:700">{R(items.people.reduce((t, r) => t + r.amountC, 0))}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <LineItemTable title="Direct costs" rows={items.direct} partyLabel="Supplier" summaryC={directC} />
    <style dangerouslySetInnerHTML={{ __html: "@page { size: A4 landscape; margin: 10mm; } @media print { .tablewrap { overflow: visible !important; } table.grid { font-size: 8.5px; } table.grid th, table.grid td { padding: 3px 5px !important; } .lineitems { break-inside: auto; } }" }} />
    <script dangerouslySetInnerHTML={{ __html: 'window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 400); });' }} />
  </>
);

const formatDMYs = (iso: string): string => (iso.length >= 10 ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso);

const LineItemTable: FC<{ title: string; rows: TrackerLineItem[]; partyLabel: string; summaryC: number }> = ({ title, rows, partyLabel, summaryC }) => {
  const total = rows.reduce((t, r) => t + r.amountC, 0);
  return (
    <div class="section-block lineitems">
      <h3 style="margin:0 0 6px">{title} <span class="muted" style="font-size:12px;font-weight:400">· {rows.length} line(s)</span></h3>
      <div class="tablewrap">
        <table class="grid">
          <thead>
            <tr>
              <th style="text-align:left">Date</th>
              <th style="text-align:left">{partyLabel}</th>
              <th style="text-align:left">Reference</th>
              <th style="text-align:left">Description</th>
              <th style="text-align:left">Account</th>
              <th style="text-align:left">Project</th>
              <th style="text-align:left">How allocated</th>
              <th>Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colspan={8} style="text-align:left" class="muted">No lines.</td></tr>
            ) : null}
            {rows.map((r) => (
              <tr>
                <td style="text-align:left;white-space:nowrap">{formatDMYs(r.txnDate)}</td>
                <td style="text-align:left">{r.party ?? "—"}</td>
                <td style="text-align:left">{r.reference ?? ""}</td>
                <td style="text-align:left">{r.description ?? ""}</td>
                <td style="text-align:left;white-space:nowrap">{r.glCode ?? "—"} <span class="muted" style="font-size:11px">{r.group}</span></td>
                <td style="text-align:left">{r.project}</td>
                <td style="text-align:left" class="muted">{r.via}</td>
                <td class={`num ${r.amountC < 0 ? "neg" : ""}`}>{R(r.amountC)}</td>
              </tr>
            ))}
            <tr>
              <td colspan={7} style="text-align:left;font-weight:700">Total</td>
              <td class="num" style="font-weight:700">{R(total)}</td>
            </tr>
            {total !== summaryC ? (
              <tr>
                <td colspan={8} style="text-align:left" class="warn">
                  Differs from the tracker row ({R(summaryC)}) by {R(summaryC - total)} — closed months show their frozen
                  snapshot, while line detail is re-run with today's rules.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
};

/** Monthly revenue vs cost columns with a staff-count line — client tracker and project view. */
export const TrackerChart: FC<{
  months: string[];
  perMonth: (Pick<ClientResult, "revenueC" | "peopleC" | "directC" | "overheadC" | "peopleByStaff"> | null)[];
  showOverhead: boolean;
  periodLabel: string;
  staffLabel?: string;
}> = ({ months, perMonth, showOverhead, periodLabel, staffLabel }) => {
  // Computed months only.
  const pts = months.flatMap((m, i) => {
    const r = perMonth[i];
    return r ? [{ m, r }] : [];
  });
  if (!pts.length) return null;
  const svg = pairColumns(
    pts.map(({ m, r }) => ({
      label: shortLabel(m),
      a: Math.round(r.revenueC / 100),
      b: Math.round((r.peopleC + r.directC) / 100),
      // Overhead always stacked on cost, whatever the toggle — otherwise every month looks far too profitable.
      b2: Math.round(r.overheadC / 100),
    })),
    {
      aLabel: "Revenue",
      bLabel: "People + direct",
      b2Label: "Overhead",
      overlay: { values: pts.map(({ r }) => r.peopleByStaff.filter((sp) => sp.amountC !== 0).length), label: staffLabel ?? "Staff on client" },
    },
  );
  return (
    <div class="card section-block">
      <h3>Revenue, cost &amp; staff — {periodLabel}</h3>
      <div dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
};

type TrackerCol = { t: "m"; i: number } | { t: "q"; i: number } | { t: "fy" };

const buildCols = (months: string[]): TrackerCol[] => {
  // YTD leads so the headline is visible without scrolling; months follow.
  const cols: TrackerCol[] = [{ t: "fy" }];
  months.forEach((_, i) => {
    cols.push({ t: "m", i });
    if (i % 3 === 2) cols.push({ t: "q", i: Math.floor(i / 3) });
  });
  return cols;
};

const QCOL_STYLE = "font-weight:600;background:var(--panel-2)";

const TrackerHead: FC<{ months: string[]; cols: TrackerCol[]; firstLabel: string }> = ({ months, cols, firstLabel }) => (
  <thead>
    <tr>
      <th style="text-align:left">{firstLabel}</th>
      {cols.map((c) => (
        <th style={c.t !== "m" ? QCOL_STYLE : ""}>
          {c.t === "m" ? shortLabel(months[c.i]) : c.t === "q" ? `Q${c.i + 1}` : months.length ? `YTD ${fyLabel(fiscalYearOf(months[months.length - 1]))}` : "YTD"}
        </th>
      ))}
    </tr>
  </thead>
);

/** Toggle chips: include/exclude overhead recovery and carry from Net. */
const DeductionToggles: FC<{ showOverhead: boolean; showCarry: boolean; extraQS?: string }> = ({ showOverhead, showCarry, extraQS }) => {
  const qs = (oh: boolean, cy: boolean) => `?oh=${oh ? 1 : 0}&cy=${cy ? 1 : 0}${extraQS ? `&${extraQS}` : ""}`;
  return (
    <div class="segmented noprint" style="margin:8px 0 2px">
      <a href={qs(!showOverhead, showCarry)} class={showOverhead ? "seg active" : "seg"} title="Include overhead recovery in Net">
        Overhead {showOverhead ? "on" : "off"}
      </a>
      <a href={qs(showOverhead, !showCarry)} class={showCarry ? "seg active" : "seg"} title="Include the General Sales carry in Net">
        Carry {showCarry ? "on" : "off"}
      </a>
    </div>
  );
};

/**
 * Per-client tracker — the 2025 layout: FY months across, Q1..Q4 subtotal
 * columns and an FY total, with server-rendered expandable Revenue / People /
 * Direct rows (?expand=…) one level deep.
 */
export const ClientTrackerPage: FC<ClientTrackerPageProps> = ({
  client,
  months,
  perMonth,
  quarterTotals,
  fyTotal,
  expand,
  projectCount,
  periodLabel,
  showOverhead,
  showCarry,
  full,
  lines,
  items,
  chargebackNotes,
}) => {
  const isExp = (k: string) => (full && lines !== "totals") || expand === k;
  const adjNet = (a: TrackerAggregate): number => a.contributionC - (showOverhead ? a.overheadC : 0) - (showCarry ? a.carryC : 0);
  const netLabel = showOverhead && showCarry ? "Net" : `Net (excl ${[!showOverhead ? "overhead" : null, !showCarry ? "carry" : null].filter(Boolean).join(" & ")})`;
  const cols = buildCols(months);
  const aggOf = (c: TrackerCol): TrackerAggregate | null =>
    c.t === "m" ? perMonth[c.i] ?? null : c.t === "q" ? quarterTotals[c.i] ?? null : fyTotal;

  const numRow = (
    name: string,
    get: (a: TrackerAggregate) => number | null,
    opts?: { expandKey?: string; negRed?: boolean; strong?: boolean },
  ) => {
    const isOpen = opts?.expandKey != null && (expand === opts.expandKey || (opts.expandKey === "direct" && expand === "suppliers"));
    return (
      <tr>
        <td style={`text-align:left${opts?.strong ? ";font-weight:700" : ""}`}>
          {opts?.expandKey ? (
            <a href={isOpen ? `?oh=${showOverhead ? 1 : 0}&cy=${showCarry ? 1 : 0}` : `?expand=${opts.expandKey}&oh=${showOverhead ? 1 : 0}&cy=${showCarry ? 1 : 0}`} style="font-weight:600">
              {name} <span class="muted" style="font-size:10px">{isOpen ? "▲" : "▼"}</span>
            </a>
          ) : (
            name
          )}
        </td>
        {cols.map((c) => {
          const a = aggOf(c);
          const v = a ? get(a) : null;
          return (
            <td class={`num ${v != null && opts?.negRed && v < 0 ? "neg" : ""}`} style={c.t !== "m" ? QCOL_STYLE : ""}>
              {v == null ? "—" : R(v)}
            </td>
          );
        })}
      </tr>
    );
  };

  /** Indented sub-row from per-month cent values (quarters/FY summed). */
  const subRow = (name: string, monthVals: (number | null)[], badge?: string | null, hint?: string | null) => {
    const sumRange = (from: number, to: number) => monthVals.slice(from, to).reduce<number>((s, v) => s + (v ?? 0), 0);
    return (
      <tr style="opacity:.85">
        <td style="text-align:left;padding-left:26px" class="muted">
          {name}
          {badge ? <span class="badge estimate" style="margin-left:6px">{badge}</span> : null}
          {hint ? <div class="cellhint">{hint}</div> : null}
        </td>
        {cols.map((c) => {
          const v =
            c.t === "m" ? monthVals[c.i] : c.t === "q" ? sumRange(c.i * 3, c.i * 3 + 3) : sumRange(0, monthVals.length);
          return (
            <td class={`num ${v != null && v < 0 ? "neg" : ""}`} style={c.t !== "m" ? QCOL_STYLE : ""}>
              {v == null || v === 0 ? <span class="muted">—</span> : R(v)}
            </td>
          );
        })}
      </tr>
    );
  };

  // Expansion data, collected across the months present.
  const revenueGroups = [...new Set(perMonth.flatMap((m) => (m ? m.revenueByGroup.map((g) => g.group) : [])))];
  const staffPieces = (() => {
    const map = new Map<string, { name: string; estimated: boolean }>();
    for (const m of perMonth)
      for (const s of m?.peopleByStaff ?? [])
        map.set(s.employeeId, { name: s.name, estimated: (map.get(s.employeeId)?.estimated ?? false) || s.estimated });
    return [...map.entries()];
  })();
  const directGroups = [...new Set(perMonth.flatMap((m) => (m ? m.directByGroup.map((g) => g.group) : [])))];
  const suppliers = [...new Set(perMonth.flatMap((m) => (m ? m.directBySupplier.map((s) => s.supplier) : [])))];

  const projects = (() => {
    const map = new Map<string, string>();
    for (const m of perMonth) for (const p of m?.projects ?? []) if (!map.has(p.projectId)) map.set(p.projectId, p.name);
    return [...map.entries()];
  })();

  const hasBudget =
    fyTotal.budgetRevenueC != null ||
    fyTotal.budgetCostC != null ||
    perMonth.some((m) => m != null && (m.budgetRevenueC != null || m.budgetCostC != null));

  return (
    <Layout title={client.name} authed section="clients" wide>
      <div class="container" style="max-width:1320px">
        <p style="margin:14px 0 0;font-size:13px">
          <a href="/app/clients">← Clients</a>
        </p>
        <div class="row spread">
          <div>
            <h1 style="margin-top:4px">
              {client.name}
              {client.isGeneral ? <span class="badge manual" style="margin-left:10px;vertical-align:middle">general</span> : null}
            </h1>
            <p class="muted" style="margin-top:0">
              {periodLabel} tracker — click Revenue, People or Direct to break the row down.{" "}
              <Info text="YTD and quarter columns are subtotals of the computed months. People breaks down by staff member, Direct by report group (and from there by supplier)." />
            </p>
          </div>
          <div class="row" style="gap:8px;margin-top:10px;align-items:center">
            <DeductionToggles showOverhead={showOverhead} showCarry={showCarry} />
            <TrackerExports full={full} lines={lines} showOverhead={showOverhead} showCarry={showCarry} csv={`/app/clients/export.csv?view=client&id=${client.id}`} />
          </div>
        </div>

        <div class="kpis section-block">
          <Kpi label={`Revenue — ${periodLabel}`} value={R(fyTotal.revenueC)} />
          <Kpi label="Balance" value={R(fyTotal.contributionC)} tone={fyTotal.contributionC < 0 ? "neg" : "pos"} sub="revenue − people − direct" />
          <Kpi label="Overhead share" value={R(fyTotal.overheadC)} sub="this client's share of the pool" />
          {(() => {
            // Whatever the toggles: Balance less this client's overhead share.
            const t = fyTotal.contributionC - fyTotal.overheadC;
            return <Kpi label="Net after overhead" value={R(t)} tone={t < 0 ? "neg" : "pos"} sub="balance − overhead share" />;
          })()}
        </div>

        <TrackerChart months={months} perMonth={perMonth} showOverhead={showOverhead} periodLabel={periodLabel} />

        {projectCount > 1 && projects.length ? (
          <div style="margin:10px 0 2px">
            {projects.map(([id, name]) => (
              <a class="subnav" href={`/app/clients/${client.id}/projects/${id}`}>{name} →</a>
            ))}
          </div>
        ) : null}

        <div class="section-block tablewrap">
          <table class="grid">
            <TrackerHead months={months} cols={cols} firstLabel={client.name} />
            <tbody>
              {numRow("Revenue", (a) => a.revenueC, { expandKey: "revenue" })}
              {isExp("revenue")
                ? revenueGroups.map((g) =>
                    subRow(g, perMonth.map((m) => (m ? m.revenueByGroup.find((x) => x.group === g)?.amountC ?? 0 : null))),
                  )
                : null}
              {numRow("People", (a) => a.peopleC, { expandKey: "people" })}
              {isExp("people")
                ? staffPieces.map(([empId, st]) =>
                    subRow(
                      st.name,
                      perMonth.map((m) => (m ? m.peopleByStaff.find((x) => x.employeeId === empId)?.amountC ?? 0 : null)),
                      st.estimated ? "estimated" : null,
                    ),
                  )
                : null}
              {numRow("Direct", (a) => a.directC, { expandKey: "direct" })}
              {isExp("direct") || isExp("suppliers") ? (
                <>
                  <tr><td style="text-align:left;padding-left:26px;font-size:11px" class="muted" colspan={cols.length + 1}>Direct by report group</td></tr>
                  {directGroups.map((g) =>
                    subRow(
                      g,
                      perMonth.map((m) => (m ? m.directByGroup.find((x) => x.group === g)?.amountC ?? 0 : null)),
                      null,
                      g === CB_GROUP ? cbHint(chargebackNotes, (n) => n.clientId === client.id) : null,
                    ),
                  )}
                  {suppliers.length ? (
                    <tr><td style="text-align:left;padding-left:26px;font-size:11px" class="muted" colspan={cols.length + 1}>Direct by supplier — same total, split by who was paid</td></tr>
                  ) : null}
                  {suppliers.map((sup) =>
                    subRow(sup, perMonth.map((m) => (m ? m.directBySupplier.find((x) => x.supplier === sup)?.amountC ?? 0 : null))),
                  )}
                </>
              ) : null}
              {numRow("Balance", (a) => a.contributionC, { negRed: true, strong: true })}
              {showOverhead ? numRow("Overhead recovery", (a) => a.overheadC) : null}
              {showCarry ? numRow("Carry (General Sales loss)", (a) => (a.carryC === 0 ? null : a.carryC)) : null}
              {numRow(netLabel, adjNet, { negRed: true, strong: true })}
              {showOverhead && !showCarry ? null : numRow("Net after overhead", (a) => a.contributionC - a.overheadC, { negRed: true })}
              <tr>
                <td style="text-align:left">Net %</td>
                {cols.map((c) => {
                  const a = aggOf(c);
                  const p = a ? netPctOf(adjNet(a), a.revenueC) : null;
                  return (
                    <td class={`num ${p != null && p < 0 ? "neg" : ""}`} style={c.t !== "m" ? QCOL_STYLE : ""}>
                      {pct1(p)}
                    </td>
                  );
                })}
              </tr>
              {hasBudget ? (
                <>
                  {numRow("Budget revenue", (a) => a.budgetRevenueC)}
                  {numRow("Budget cost", (a) => a.budgetCostC)}
                  {numRow(
                    "Variance",
                    (a) => (a.budgetRevenueC == null && a.budgetCostC == null ? null : budgetVariance(a)),
                    { negRed: true },
                  )}
                </>
              ) : null}
            </tbody>
          </table>
        </div>
        <p class="muted" style="font-size:12px;margin-top:8px">
          Variance = Net − (budget revenue − budget cost). Months with no computed result show “—”.
        </p>
        {full && items ? <LineItemsAppendix items={items} periodLabel={periodLabel} revenueC={fyTotal.revenueC} directC={fyTotal.directC} /> : null}
      </div>
    </Layout>
  );
};

// ---------------------------------------------------------------------------
// Project view (per-project tracker)
// ---------------------------------------------------------------------------

export type ProjectViewPageProps = {
  client: { id: string; name: string };
  project: {
    id: string;
    name: string;
    billingType: string;
    contractValueC: number | null;
    invoicedToDateC: number;
  };
  months: string[];
  perMonth: (ProjectResult | null)[];
  fyTotal: TrackerAggregate;
  periodLabel: string;
  showOverhead: boolean;
  showCarry: boolean;
  /** Full export mode: every row broken down + line-item appendix, auto-prints. */
  full?: boolean;
  /** Export detail: every breakdown line (default) or totals only. */
  lines?: "all" | "totals";
  items?: TrackerLineItems;
  chargebackNotes?: ChargebackNote[];
  /** Open expansion: "revenue" | "people" | "direct" | "suppliers" | null. */
  expand?: string | null;
};

/**
 * Per-project tracker — same month layout as the client tracker (months + FY
 * total, no quarter columns), plus contract-value and invoiced-to-date KPIs.
 */
export const ProjectViewPage: FC<ProjectViewPageProps> = ({ client, project, months, perMonth, fyTotal, periodLabel, showOverhead, showCarry, full, lines, items, expand, chargebackNotes }) => {
  const isExp = (k: string) => (full && lines !== "totals") || expand === k;
  const tq = `oh=${showOverhead ? 1 : 0}&cy=${showCarry ? 1 : 0}`;
  const adjNet = (a: TrackerAggregate): number => a.contributionC - (showOverhead ? a.overheadC : 0) - (showCarry ? a.carryC : 0);
  const netLabel = showOverhead && showCarry ? "Net" : `Net (excl ${[!showOverhead ? "overhead" : null, !showCarry ? "carry" : null].filter(Boolean).join(" & ")})`;
  const cols: TrackerCol[] = [{ t: "fy" }, ...months.map((_, i): TrackerCol => ({ t: "m", i }))];
  const aggOf = (c: TrackerCol): TrackerAggregate | null => (c.t === "m" ? perMonth[c.i] ?? null : c.t === "fy" ? fyTotal : null);
  const row = (name: string, get: (a: TrackerAggregate) => number | null, negRed?: boolean, strong?: boolean, expandKey?: string) => (
    <tr>
      <td style={`text-align:left${strong ? ";font-weight:700" : ""}`}>
        {expandKey && !full ? (
          <a href={expand === expandKey || (expandKey === "direct" && expand === "suppliers") ? `?${tq}` : `?expand=${expandKey}&${tq}`} style="font-weight:600">
            {name}{" "}
            <span class="muted" style="font-size:10px">{expand === expandKey || (expandKey === "direct" && expand === "suppliers") ? "▲" : "▼"}</span>
          </a>
        ) : (
          name
        )}
      </td>
      {cols.map((c) => {
        const a = aggOf(c);
        const v = a ? get(a) : null;
        return (
          <td class={`num ${v != null && negRed && v < 0 ? "neg" : ""}`} style={c.t === "fy" ? QCOL_STYLE : ""}>
            {v == null ? "—" : R(v)}
          </td>
        );
      })}
    </tr>
  );
  const hasBudget = fyTotal.budgetRevenueC != null || fyTotal.budgetCostC != null;
  /** Indented breakdown row (full export only); FY column sums the months. */
  const sub = (name: string, vals: (number | null)[], badge?: string | null, hint?: string | null) => (
    <tr style="opacity:.85">
      <td style="text-align:left;padding-left:26px" class="muted">
        {name}
        {badge ? <span class="badge estimate" style="margin-left:6px">{badge}</span> : null}
        {hint ? <div class="cellhint">{hint}</div> : null}
      </td>
      {cols.map((c) => {
        const v = c.t === "m" ? vals[c.i] : vals.reduce<number>((t, x) => t + (x ?? 0), 0);
        return (
          <td class={`num ${v != null && v < 0 ? "neg" : ""}`} style={c.t === "fy" ? QCOL_STYLE : ""}>
            {v == null || v === 0 ? <span class="muted">—</span> : R(v)}
          </td>
        );
      })}
    </tr>
  );
  const heading = (t: string) => (
    <tr><td style="text-align:left;padding-left:26px;font-size:11px" class="muted" colspan={cols.length + 1}>{t}</td></tr>
  );
  const uniq = <T,>(xs: T[]) => [...new Set(xs)];
  const revenueGroups = uniq(perMonth.flatMap((m) => m?.revenueByGroup.map((g) => g.group) ?? []));
  const staff = (() => {
    const map = new Map<string, { name: string; estimated: boolean }>();
    for (const m of perMonth) for (const sp of m?.peopleByStaff ?? []) map.set(sp.employeeId, { name: sp.name, estimated: (map.get(sp.employeeId)?.estimated ?? false) || sp.estimated });
    return [...map.entries()];
  })();
  const directGroups = uniq(perMonth.flatMap((m) => m?.directByGroup.map((g) => g.group) ?? []));
  const suppliers = uniq(perMonth.flatMap((m) => m?.directBySupplier.map((x) => x.supplier) ?? []));

  return (
    <Layout title={`${client.name} · ${project.name}`} authed section="clients" wide>
      <div class="container" style="max-width:1320px">
        <p style="margin:14px 0 0;font-size:13px">
          <a href="/app/clients">← Clients</a> · <a href={`/app/clients/${client.id}`}>{client.name}</a>
        </p>
        <div class="row spread">
          <div>
            <h1 style="margin-top:4px">
              {project.name} <span class="badge recurring" style="vertical-align:middle">{project.billingType}</span>
            </h1>
            <p class="muted" style="margin-top:0">{client.name} · {periodLabel}</p>
          </div>
          <div class="row" style="gap:8px;margin-top:10px;align-items:center">
            <DeductionToggles showOverhead={showOverhead} showCarry={showCarry} />
            <TrackerExports full={full} lines={lines} showOverhead={showOverhead} showCarry={showCarry} csv={`/app/clients/export.csv?view=project&id=${client.id}&pid=${project.id}`} />
          </div>
        </div>

        <div class="kpis section-block">
          <Kpi label="Contract value" value={project.contractValueC == null ? "—" : R(project.contractValueC)} />
          <Kpi
            label="Invoiced to date"
            value={R(project.invoicedToDateC)}
            sub={
              project.contractValueC
                ? `${Math.round((project.invoicedToDateC / project.contractValueC) * 100)}% of contract`
                : undefined
            }
          />
          <Kpi label={`Revenue — ${periodLabel}`} value={R(fyTotal.revenueC)} />
          {(() => {
            // Whatever the toggles: Balance less this project's overhead share.
            const t = fyTotal.contributionC - fyTotal.overheadC;
            return <Kpi label="Net after overhead" value={R(t)} tone={t < 0 ? "neg" : "pos"} sub={`balance ${R(fyTotal.contributionC)} − overhead ${R(fyTotal.overheadC)}`} />;
          })()}
        </div>

        <TrackerChart months={months} perMonth={perMonth} showOverhead={showOverhead} periodLabel={periodLabel} staffLabel="Staff on project" />

        <div class="section-block tablewrap">
          <table class="grid">
            <thead>
              <tr>
                <th style="text-align:left">{project.name}</th>
                {cols.map((c) => (
                  <th style={c.t === "fy" ? QCOL_STYLE : ""}>
                    {c.t === "m" ? shortLabel(months[c.i]) : "Total"}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {row("Revenue", (a) => a.revenueC, false, false, "revenue")}
              {isExp("revenue") ? revenueGroups.map((g) => sub(g, perMonth.map((m) => (m ? m.revenueByGroup.find((x) => x.group === g)?.amountC ?? 0 : null)))) : null}
              {row("People", (a) => a.peopleC, false, false, "people")}
              {isExp("people")
                ? staff.map(([eid, st]) =>
                    sub(st.name, perMonth.map((m) => (m ? m.peopleByStaff.filter((x) => x.employeeId === eid).reduce((t, x) => t + x.amountC, 0) : null)), st.estimated ? "estimated" : null),
                  )
                : null}
              {row("Direct", (a) => a.directC, false, false, "direct")}
              {isExp("direct") || isExp("suppliers") ? (
                <>
                  {heading("Direct by report group")}
                  {directGroups.map((g) =>
                    sub(
                      g,
                      perMonth.map((m) => (m ? m.directByGroup.find((x) => x.group === g)?.amountC ?? 0 : null)),
                      null,
                      g === CB_GROUP ? cbHint(chargebackNotes, (n) => n.projectId === project.id) : null,
                    ),
                  )}
                  {suppliers.length ? heading("Direct by supplier — same total, split by who was paid") : null}
                  {suppliers.map((sp) => sub(sp, perMonth.map((m) => (m ? m.directBySupplier.find((x) => x.supplier === sp)?.amountC ?? 0 : null))))}
                </>
              ) : null}
              {row("Balance", (a) => a.contributionC, true, true)}
              {showOverhead ? row("Overhead recovery", (a) => a.overheadC) : null}
              {showCarry ? row("Carry", (a) => (a.carryC === 0 ? null : a.carryC)) : null}
              {row(netLabel, adjNet, true, true)}
              {showOverhead && !showCarry ? null : row("Net after overhead", (a) => a.contributionC - a.overheadC, true)}
              <tr>
                <td style="text-align:left">Net %</td>
                {cols.map((c) => {
                  const a = aggOf(c);
                  const p = a ? netPctOf(adjNet(a), a.revenueC) : null;
                  return (
                    <td class={`num ${p != null && p < 0 ? "neg" : ""}`} style={c.t === "fy" ? QCOL_STYLE : ""}>{pct1(p)}</td>
                  );
                })}
              </tr>
              {hasBudget ? (
                <>
                  {row("Budget revenue", (a) => a.budgetRevenueC)}
                  {row("Budget cost", (a) => a.budgetCostC)}
                  {row("Variance", (a) => (a.budgetRevenueC == null && a.budgetCostC == null ? null : budgetVariance(a)), true)}
                </>
              ) : null}
            </tbody>
          </table>
        </div>
        <p class="muted" style="font-size:12px;margin-top:8px">
          {months.length ? <>Figures for {label(months[0])}{months.length > 1 ? ` – ${label(months[months.length - 1])}` : ""}; </> : null}
          Overhead is recovered at client level and apportioned to projects by revenue.
        </p>
        {full && items ? <LineItemsAppendix items={items} periodLabel={periodLabel} revenueC={fyTotal.revenueC} directC={fyTotal.directC} /> : null}
      </div>
    </Layout>
  );
};
