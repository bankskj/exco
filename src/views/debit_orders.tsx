import type { FC } from "hono/jsx";
import { formatZAR } from "../lib/money";
import { label, addMonths } from "../lib/period";
import { buildDebitMonth, type DebitOrder } from "../lib/debit_orders";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayLabel = (d: string) => {
  const dt = new Date(`${d}T00:00:00Z`);
  return `${DOW[dt.getUTCDay()]} ${dt.getUTCDate()}`;
};
const dayRule = (day: number) => (day >= 31 ? "Last day" : `${day}${day === 1 || day === 21 ? "st" : day === 2 || day === 22 ? "nd" : day === 3 || day === 23 ? "rd" : "th"}`);

export const DebitOrdersTab: FC<{
  orders: DebitOrder[];
  month: string; // YYYY-MM
  today: string; // YYYY-MM-DD
  bankEstimate: number;
  facility: { used: number; limit: number | null };
}> = ({ orders, month, today, bankEstimate, facility }) => {
  const r = buildDebitMonth(orders, month, today, bankEstimate);
  const headroom = facility.limit != null ? facility.limit - facility.used : null;
  const short = r.bankAfterAll != null && r.bankAfterAll < 0;
  const thisMonth = today.slice(0, 7);
  const href = (m: string) => `/app/finance/forecast?t=debits&m=${m}`;

  return (
    <>
      <div class="row spread section-block" style="align-items:center">
        <div class="segmented">
          <a class="seg" href={href(addMonths(month, -1))}>← {label(addMonths(month, -1))}</a>
          <span class="seg active">{label(month)}</span>
          <a class="seg" href={href(addMonths(month, 1))}>{label(addMonths(month, 1))} →</a>
        </div>
        {month !== thisMonth ? <a class="btn btn-sm" href={href(thisMonth)}>This month</a> : null}
      </div>

      <div class="kpis section-block">
        <div class="kpi">
          <div class="k-label">Debit orders this month</div>
          <div class="k-value">{formatZAR(r.total)}</div>
          <div class="k-sub muted">{r.items.length} debits · balance needed on the 1st</div>
        </div>
        {r.isCurrent ? (
          <>
            <div class="kpi">
              <div class="k-label">Still to go</div>
              <div class="k-value">{formatZAR(r.stillToGo)}</div>
              <div class="k-sub muted">{r.items.filter((i) => !i.done).length} debits from today</div>
            </div>
            <div class="kpi">
              <div class="k-label">Bank after debits <span class="badge">estimate</span></div>
              <div class={`k-value ${short ? "neg" : "pos"}`}>{formatZAR(r.bankAfterAll)}</div>
              <div class="k-sub muted">today's modelled {formatZAR(bankEstimate)} less debits still to go, before any income</div>
            </div>
          </>
        ) : (
          <div class="kpi">
            <div class="k-label">Largest week</div>
            <div class="k-value">{formatZAR(Math.max(0, ...r.weeks.map((w) => w.total)))}</div>
            <div class="k-sub muted">{r.weeks.reduce((a, w) => (w.total > a.total ? w : a), r.weeks[0])?.label}</div>
          </div>
        )}
        {headroom != null ? (
          <div class="kpi">
            <div class="k-label">Facility headroom</div>
            <div class="k-value">{formatZAR(headroom)}</div>
            <div class="k-sub muted">revolving loan available if the account runs short</div>
          </div>
        ) : null}
      </div>

      <div class="card section-block">
        <h3 style="margin-top:0">Week by week</h3>
        <table class="grid">
          <thead>
            <tr>
              <th style="text-align:left">Week</th><th class="num">Debits</th><th class="num">This week</th><th class="num">Running total</th>
              <th class="num">Needed in bank at start of week</th>
              {r.isCurrent ? <th class="num">Bank after week (no income)</th> : null}
            </tr>
          </thead>
          <tbody>
            {r.weeks.map((w) => (
              <tr class={r.isCurrent && w.end < today ? "muted" : ""}>
                <td>{w.label}</td>
                <td class="num">{w.count || "—"}</td>
                <td class="num">{w.total ? formatZAR(w.total) : "—"}</td>
                <td class="num">{formatZAR(w.cumulative)}</td>
                <td class="num"><strong>{formatZAR(w.neededAtStart)}</strong></td>
                {r.isCurrent ? <td class={`num ${w.bankAfter != null && w.bankAfter < 0 ? "neg" : ""}`}>{w.bankAfter != null ? formatZAR(w.bankAfter) : "—"}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
        <p class="muted" style="font-size:12px;margin:10px 0 0">
          Weeks run Monday to Sunday. “Needed at start of week” is every debit from that week to month end — keep at
          least this in the main account on the Monday so nothing bounces, before counting money coming in.
        </p>
      </div>

      <div class="card section-block">
        <h3 style="margin-top:0">Every debit by date — {label(month)}</h3>
        <table class="grid">
          <thead>
            <tr>
              <th style="text-align:left">Date</th><th style="text-align:left">Debit order</th><th style="text-align:left">Category</th><th class="num">Amount</th>
              <th class="num">Running total</th><th class="num">Needed in bank that morning</th>
            </tr>
          </thead>
          <tbody>
            {r.items.map((i) => (
              <tr class={i.done && r.isCurrent ? "muted" : ""}>
                <td style="white-space:nowrap;text-align:left">
                  {dayLabel(i.date)}
                  {i.moved ? <span class="muted" style="font-size:11px" title={`Due ${i.nominal}; moved for a Sunday or public holiday`}> (due {dayLabel(i.nominal)})</span> : null}
                  {i.done && r.isCurrent ? <span class="badge" style="margin-left:6px">gone</span> : null}
                </td>
                <td style="text-align:left">
                  {i.name}
                  {i.notes ? <div class="muted" style="font-size:11px">{i.notes}</div> : null}
                </td>
                <td class="muted" style="text-align:left">{i.category ?? ""}</td>
                <td class="num">{formatZAR(i.amount)}</td>
                <td class="num">{formatZAR(i.cumulative)}</td>
                <td class="num">{formatZAR(i.remaining)}</td>
              </tr>
            ))}
            <tr style="font-weight:700">
              <td colspan={3}>Total</td><td class="num">{formatZAR(r.total)}</td><td></td><td></td>
            </tr>
          </tbody>
        </table>
        <p class="muted" style="font-size:12px;margin:10px 0 0">
          Dates follow how FNB ran them on the 2026 statements: a Sunday or public holiday moves to the next business
          day (back to the last one at month end); Saturdays stand. Amounts are the latest debit, or the highest of
          the last three where it moves. SARS (VAT and EMP201) and salaries are EFTs, not debit orders, so they are
          not on this list.
        </p>
      </div>

      <details class="card section-block">
        <summary><strong>Edit debit orders</strong> <span class="muted" style="font-size:12px">— {orders.filter((o) => o.active).length} active</span></summary>
        <form method="post" action="/app/finance/debit-orders/save" style="margin-top:12px">
          <input type="hidden" name="m" value={month} />
          <table class="grid">
            <thead>
              <tr><th>Name</th><th>Day</th><th class="num">Amount</th><th>Category</th><th>Notes</th><th>Active</th></tr>
            </thead>
            <tbody>
              {[...orders, null].map((o) => {
                const k = o ? o.id : "new";
                return (
                  <tr>
                    <td><input type="text" name={`n_${k}`} value={o?.name ?? ""} placeholder={o ? "" : "Add a debit order…"} /></td>
                    <td>
                      <select name={`d_${k}`} style="width:auto">
                        {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                          <option value={d} selected={(o?.day ?? 1) === d}>{dayRule(d)}</option>
                        ))}
                      </select>
                    </td>
                    <td><input type="text" inputmode="decimal" name={`a_${k}`} value={o ? o.amount.toFixed(2) : ""} style="text-align:right" /></td>
                    <td><input type="text" name={`c_${k}`} value={o?.category ?? ""} /></td>
                    <td><input type="text" name={`x_${k}`} value={o?.notes ?? ""} /></td>
                    <td>{o ? <input type="checkbox" name={`on_${k}`} value="1" checked={!!o.active} /> : <input type="hidden" name="on_new" value="1" />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div class="row" style="gap:10px;align-items:center;margin-top:12px">
            <button class="btn btn-sm btn-primary" type="submit">Save</button>
            <span class="muted" style="font-size:12px">Untick Active to stop a debit order without losing it.</span>
          </div>
        </form>
      </details>
    </>
  );
};
