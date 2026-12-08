import type { FC } from "hono/jsx";
import type { BankPosition } from "../lib/xero";
import { Layout, AsAt, Info, StateBadge } from "./layout";
import type { DerivedCashflow } from "../lib/cashflow_engine";
import type { CFSettings } from "../lib/forecast";
import type { CashRisk } from "../lib/metrics";
import { formatZAR } from "../lib/money";
import { label, shortLabel, fiscalYearOf, fyLabel, formatDMY } from "../lib/period";
import { lineChart, comboBars } from "../lib/charts";
import { FinanceTabs } from "./income";

const srcLabel = (s: string): string =>
  s === "none" ? "—" : s === "manual" ? "override" : s === "yoy" ? "YoY" : s === "payroll" ? "payroll" : s === "ctc" ? "payroll CTC" : s === "bank" ? "bank" : "avg";

const Kpi: FC<{ label: string; value: string; sub?: string; tone?: string; info?: string; badge?: "actual" | "forecast" | "estimate" | "manual" }> = ({ label, value, sub, tone, info, badge }) => (
  <div class="kpi">
    <div class="k-label">{label} {info ? <Info text={info} /> : null} {badge ? <StateBadge state={badge} /> : null}</div>
    <div class={`k-value ${tone ?? ""}`}>{value}</div>
    {sub ? <div class="k-sub muted">{sub}</div> : null}
  </div>
);

export const RISK_LABEL: Record<CashRisk, string> = {
  healthy: "Healthy",
  watch: "Watch",
  funding: "Funding required",
  overdrawn: "Overdrawn",
};

export const riskSub = (risk: CashRisk, fundingMonth: string | null, lowest: { month: string; balance: number }): string =>
  risk === "healthy" ? "Cash stays above zero through the forecast"
  : risk === "watch" ? `Lowest point ${formatZAR(lowest.balance)} in ${label(lowest.month)}`
  : risk === "overdrawn" ? "Estimated bank balance is already below zero"
  : `Forecast cash drops below zero in ${fundingMonth ? label(fundingMonth) : "—"}`;

export const CashLiquidityPage: FC<{
  cf: DerivedCashflow;
  settings: CFSettings;
  fy: number | null;
  fys: number[];
  bankEstimate: number;
  facility: { used: number; limit: number | null; available: number | null };
  liquidity: number | null;
  risk: CashRisk;
  fundingMonth: string | null;
  next30Net: number;
  receivablesOutstanding: number;
  commissionOwed: number;
  syncNote?: string;
  lastSync?: string | null;
  msg?: string;
  walk?: {
    bank: BankPosition | null;
    bankError: string | null;
    payroll: { amount: number; month: string | null; current: boolean };
    avgExpenses: { amount: number; months: string[] };
    vatOwing: number | null;
  };
}> = ({ cf, settings, fy, fys, bankEstimate, facility, liquidity, risk, fundingMonth, next30Net, receivablesOutstanding, commissionOwed, syncNote, lastSync, msg, walk }) => {
  // Actual balances from Xero (last sync) when we have them; the model's estimate otherwise.
  const bank = walk?.bank ?? null;
  const bankLines = bank ? [...bank.accounts, ...bank.loans] : [];
  const bankNet = bank ? bankLines.reduce((t, l) => t + l.balance, 0) : bankEstimate;
  const cashHeld = bank ? bank.accounts.filter((l) => l.balance > 0).reduce((t, l) => t + l.balance, 0) : bankEstimate;
  const owedOnAccounts = bank ? -bankLines.filter((l) => l.balance < 0).reduce((t, l) => t + l.balance, 0) : facility.used;
  const payroll = walk?.payroll.amount ?? 0;
  const avgExp = walk?.avgExpenses.amount ?? 0;
  const vat = walk?.vatOwing ?? 0;
  const walkAway = bank
    ? bankNet + receivablesOutstanding - commissionOwed - payroll - avgExp - vat
    : bankEstimate + receivablesOutstanding - facility.used - commissionOwed - payroll - avgExp - vat;
  const bankAsAt = bank ? formatDMY(bank.date) : null;
  const inFy = (m: string) => fy == null || fiscalYearOf(m) === fy;
  const visible = cf.columns.filter((c) => inFy(c.month));
  const boundary = settings.actuals_through;

  const balanceLine = visible.map((c) => ({ label: shortLabel(c.month), value: c.balance, forecast: c.isForecast }));
  const combo = visible.map((c) => ({ label: shortLabel(c.month), income: c.income + c.adjIncome + c.recIncome + c.openIncome + c.receivedIncome, cost: c.cost, net: c.net, forecast: c.isForecast }));

  return (
    <Layout title="Cash & Liquidity" authed section="finance" wide>
      <div class="container">
        <div class="row spread">
          <div>
            <h1 style="margin-top:12px">Finance · Cash &amp; Liquidity</h1>
            <p class="muted" style="margin-top:0">
              How much money do we have, and can we pay our bills? Everything here is cash — money actually received
              and paid. Actual months run through <strong>{label(boundary)}</strong>; later months come from the{" "}
              <a href="/app/finance/forecast">Forecast</a>.
            </p>
            <AsAt lastSync={lastSync} />
          </div>
          <a class="btn btn-sm" href="/app/accounts/export.csv" style="margin-top:16px">⬇ Export CSV</a>
        </div>

        {msg ? <div class="callout" style="margin-bottom:16px">{msg}</div> : null}
        {syncNote ? <div class="callout" style="margin-bottom:16px;border-left-color:var(--danger)">{syncNote}</div> : null}

        <FinanceTabs active="cash" />

        <div class="row spread section-block" style="align-items:center">
          <div class="segmented">
            <a href="/app/finance/cash?fy=all" class={fy == null ? "seg active" : "seg"}>All</a>
            {fys.map((y) => (
              <a href={`/app/finance/cash?fy=${y}`} class={fy === y ? "seg active" : "seg"}>{fyLabel(y)}</a>
            ))}
          </div>
          <span class={`risk ${risk}`} title={riskSub(risk, fundingMonth, cf.kpis.lowest)}>Cash risk: {RISK_LABEL[risk]}</span>
        </div>

        <div class="kpis section-block">
          {bank ? (
            <Kpi label="Bank balance (net)" badge="actual" value={formatZAR(bankNet)} tone={bankNet < 0 ? "neg" : "pos"}
              sub={`Xero as at ${bankAsAt}: ${formatZAR(cashHeld)} held − ${formatZAR(owedOnAccounts)} owed`}
              info="Every bank, credit-card, overdraft and loan account from the Xero Balance Sheet at the last sync, netted. Breakdown at the bottom of this page." />
          ) : (
            <Kpi label="Bank balance" badge="estimate" value={formatZAR(bankEstimate)} tone={bankEstimate < 0 ? "neg" : "pos"}
              sub={`modelled from the ${label(settings.opening_period)} statement anchor — run a Xero sync for actual balances`}
              info="Cash currently in the bank, estimated by the model: the anchored statement balance plus every cash movement since. Not a live bank feed." />
          )}
          {bank ? (
            <Kpi label="Owed on bank accounts" badge="actual" value={formatZAR(owedOnAccounts)} tone={owedOnAccounts > 0 ? "warn" : ""}
              sub="overdrafts, credit cards and loans in Xero"
              info="What it would take to bring every overdrawn account, credit card and loan to zero, from the Xero Balance Sheet at the last sync." />
          ) : (
          <Kpi label="Credit facility" value={facility.limit != null ? `${formatZAR(facility.used)} of ${formatZAR(facility.limit)}` : formatZAR(facility.used)}
            sub={facility.available != null ? `${formatZAR(facility.available)} available` : "set the facility limit under Forecast → Assumptions to see headroom"}
            tone={facility.used > 0 ? "warn" : ""}
            info="Amount currently drawn on the revolving access facility." />
          )}
          <Kpi label="Available liquidity" value={liquidity != null ? formatZAR(liquidity) : "—"}
            tone={liquidity != null && liquidity < 0 ? "neg" : "pos"}
            sub="bank cash + undrawn facility"
            info="What could be paid tomorrow: estimated bank cash plus the undrawn part of the facility." />
          <Kpi label="Next 30 days" badge="forecast" value={formatZAR(next30Net)} tone={next30Net < 0 ? "neg" : "pos"}
            sub="expected receipts − expected payments"
            info="The next forecast month's net cash movement, from the Forecast model." />
          <Kpi label="Walk-away balance" badge="estimate" value={formatZAR(walkAway)} tone={walkAway < 0 ? "neg" : "pos"}
            sub="bank net + invoices owed − commission − payroll − average expenses − VAT"
            info="Where we'd stand if every bank, card, overdraft and loan account was brought to zero, every customer invoice collected, commission paid, staff paid at month end and one average month of expenses and the VAT owed to SARS paid. The full calculation is at the bottom of this page." />
        </div>

        <div class="card section-block">
          <div class="row spread">
            <h3 style="margin:0">Cash position</h3>
            <div class="legend">
              <span><span class="swatch" style="background:#4f8cff"></span>ACTUAL</span>
              <span style="font-weight:700">←&nbsp;|&nbsp;→</span>
              <span><span class="swatch" style="background:#4f8cff;opacity:.5"></span>FORECAST from {label(boundary)}</span>
            </div>
          </div>
          <div dangerouslySetInnerHTML={{ __html: lineChart(balanceLine, { height: 260 }) }} />
        </div>

        <div class="card section-block">
          <div class="row spread">
            <h3 style="margin:0">Cash received vs paid</h3>
            <div class="legend">
              <span><span class="swatch" style="background:#3fb984"></span>Received</span>
              <span><span class="swatch" style="background:#ff6b6b"></span>Paid</span>
              <span><span class="swatch" style="background:#4f8cff"></span>Net</span>
            </div>
          </div>
          <div dangerouslySetInnerHTML={{ __html: comboBars(combo, { height: 280 }) }} />
        </div>

        <div class="section-block">
          <h3>Cash movements by month</h3>
          <div class="tablewrap">
            <table class="grid">
              <thead>
                <tr>
                  <th style="text-align:left">Month</th><th title="Actual months: cash received. Forecast months: manual other income, plus the trend estimate before the current month">Cash received / other</th><th>People paid</th>
                  <th>Other paid</th><th>SARS (tax)</th><th>Recurring (manual)</th><th>Recurring invoices</th><th title="Unpaid invoices by due date at bank value (incl VAT) — overdue expected next month — plus payments already received this month">Open / received</th><th>Adjustments</th><th>Net movement</th><th>Closing cash</th><th></th>
                </tr>
              </thead>
              <tbody>
                {visible.map((c) => (
                  <tr>
                    <td style="text-align:left">{label(c.month)}</td>
                    <td class="num">{formatZAR(c.income)}{c.isForecast ? <span class="cellhint"> {srcLabel(c.incomeSrc)}</span> : null}</td>
                    <td class="num">{formatZAR(c.people)}{c.isForecast ? <span class="cellhint"> {srcLabel(c.peopleSrc)}</span> : null}</td>
                    <td class="num">{formatZAR(c.other)}{c.isForecast ? <span class="cellhint"> {srcLabel(c.otherSrc)}</span> : null}</td>
                    <td class="num">{formatZAR(c.sars)}{c.isForecast ? <span class="cellhint"> VAT due</span> : null}</td>
                    <td class="num">{formatZAR(c.recurring)}</td>
                    <td class={`num ${c.recIncome - c.recBills < 0 ? "neg" : ""}`} title="Xero repeating invoices less repeating bills, by due date, at bank value (incl VAT)">
                      {c.recIncome || c.recBills ? <a href="/app/finance/recurring">{formatZAR(c.recIncome - c.recBills)}</a> : "—"}
                    </td>
                    <td class="num" title="Unpaid Xero sales invoices by due date (incl VAT; overdue expected next month), plus payments already received this month">
                      {c.openIncome + c.receivedIncome ? <a href="/app/finance/receivables">{formatZAR(c.openIncome + c.receivedIncome)}</a> : "—"}
                    </td>
                    <td class={`num ${c.adjIncome - c.adjCost < 0 ? "neg" : ""}`}>{c.adjIncome || c.adjCost ? formatZAR(c.adjIncome - c.adjCost) : "—"}</td>
                    <td class={`num ${c.net < 0 ? "neg" : "pos"}`}>{formatZAR(c.net)}</td>
                    <td class={`num ${c.balance < 0 ? "neg" : ""}`}>{formatZAR(c.balance)}</td>
                    <td>{c.isForecast ? <span class="badge forecast">FORECAST</span> : <span class="badge actual">ACTUAL</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p class="muted" style="font-size:12px;margin-top:8px">
            Closing cash rolls forward: each month's closing balance is the previous month's closing plus the net
            movement. The invoiced/accrual view that matches Xero's net profit is on{" "}
            <a href="/app/finance/pnl">Profit &amp; Loss</a>; every document behind a month is in{" "}
            <a href="/app/finance/transactions">Transaction Detail</a>.
          </p>
        </div>

        <div class="card section-block">
          <div class="row spread">
            <h3 style="margin:0">Walk-away balance — the calculation, shown in full</h3>
            <span class="muted" style="font-size:12px">analytic view — debtors are not cash until collected</span>
          </div>
          {bank ? (
            <div class="tablewrap" style="margin-top:12px">
              <table class="grid">
                <thead><tr><th style="text-align:left">Xero account — as at {bankAsAt}</th><th style="text-align:left">Type</th><th>Balance</th><th>To bring to zero</th></tr></thead>
                <tbody>
                  {bankLines.map((l) => (
                    <tr>
                      <td style="text-align:left">{l.name}</td>
                      <td style="text-align:left" class="muted">{l.kind === "card" ? "credit card" : l.kind === "loan" ? "loan / facility" : l.balance < 0 ? "bank (overdrawn)" : "bank"}</td>
                      <td class={`num ${l.balance < 0 ? "neg" : ""}`}>{formatZAR(l.balance)}</td>
                      <td class="num muted">{l.balance < 0 ? `pay ${formatZAR(-l.balance)}` : l.balance > 0 ? `${formatZAR(l.balance)} available` : "—"}</td>
                    </tr>
                  ))}
                  <tr><td colspan={2} style="text-align:left;font-weight:700">Net across all accounts</td><td class={`num ${bankNet < 0 ? "neg" : ""}`} style="font-weight:700">{formatZAR(bankNet)}</td><td></td></tr>
                </tbody>
              </table>
            </div>
          ) : (
            <p class="muted" style="margin:10px 0 0;font-size:12px">
              No Xero bank balances yet{walk?.bankError ? ` (last error: ${walk.bankError})` : ""} — run a Xero sync. Until then the bank line below is the model estimate.
            </p>
          )}
          <div class="kpis" style="margin-top:14px">
            <div class="kpi"><div class="k-label">{bank ? "Bank net (all accounts to zero)" : "Bank balance"} <StateBadge state={bank ? "actual" : "estimate"} /></div><div class={`k-value ${bankNet < 0 ? "neg" : "pos"}`}>{formatZAR(bankNet)}</div><div class="k-sub muted">{bank ? `held − overdrafts, cards & loans · Xero ${bankAsAt}` : `estimate anchored ${label(settings.opening_period)}`}</div></div>
            {!bank ? <div class="kpi"><div class="k-label">− Credit facility used</div><div class="k-value neg">{formatZAR(facility.used)}</div><div class="k-sub muted">manual figure</div></div> : null}
            <div class="kpi"><div class="k-label">+ Amount owed by customers</div><div class="k-value warn">{formatZAR(receivablesOutstanding)}</div><div class="k-sub muted"><a href="/app/finance/receivables">open invoices</a> — credit notes not netted</div></div>
            <div class="kpi"><div class="k-label">− Commission owed to staff</div><div class="k-value neg">{formatZAR(commissionOwed)}</div><div class="k-sub muted"><a href="/app/pipeline">invoiced/paid deals</a></div></div>
            <div class="kpi"><div class="k-label">− Staff pay, end of this month</div><div class="k-value neg">{formatZAR(payroll)}</div><div class="k-sub muted">{walk?.payroll.month ? (walk.payroll.current ? `gross, ${label(walk.payroll.month)} payroll` : `gross — ${label(walk.payroll.month)} payroll (this month not fully captured yet)`) : "no payroll captured"}</div></div>
            <div class="kpi"><div class="k-label">− Average month of expenses</div><div class="k-value neg">{formatZAR(avgExp)}</div><div class="k-sub muted">{walk?.avgExpenses.months.length ? `Xero cash P&L excl. staff & developer accounts (in payroll), avg of ${walk.avgExpenses.months.map((m) => label(m)).join(", ")}` : "no actuals yet"}</div></div>
            <div class="kpi"><div class="k-label">− VAT owed to SARS</div><div class={`k-value ${vat > 0 ? "neg" : "pos"}`}>{formatZAR(vat)}</div><div class="k-sub muted">{walk?.vatOwing == null ? "run a Xero sync for the VAT balance" : vat < 0 ? "refund due (Xero VAT accounts)" : "Xero VAT Payable, same sync"}</div></div>
            <div class="kpi"><div class="k-label">= Walk-away balance</div><div class={`k-value ${walkAway < 0 ? "neg" : "pos"}`}>{formatZAR(walkAway)}</div><div class="k-sub muted">all accounts at zero, debtors collected, commission, staff, VAT and a month's expenses paid</div></div>
          </div>
        </div>
      </div>
    </Layout>
  );
};
