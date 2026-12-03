import type { FC } from "hono/jsx";
import { Layout } from "./layout";
import { formatZAR } from "../lib/money";
import { shortLabel, fyLabel, fyRangeLabel } from "../lib/period";
import type { ChargebackRow } from "../data/billing";

const R = (c: number) => formatZAR(c / 100);
const rands = (c: number) => String(Math.round(c) / 100);

export type ChargebacksPageProps = {
  rows: ChargebackRow[];
  targets: { id: string; label: string }[];
  suppliers: string[];
  months: string[]; // the FY shown
  fy: number;
  fyChoices: number[];
  /** Xero cost per supplier (lower-cased) per month, cents — for reference. */
  supplierCost: Record<string, Record<string, number>>;
  saved: boolean;
  error: string | null;
  /** Charge-back id -> an active cost rule also sending this supplier to a client. */
  ruleClash?: Record<string, { rule: string; sameClient: boolean }>;
};

const inRange = (cb: ChargebackRow, p: string) => cb.startPeriod <= p && (cb.endPeriod == null || p <= cb.endPeriod);
export const amountFor = (cb: ChargebackRow, p: string): number => (!cb.active || !inRange(cb, p) ? 0 : cb.overrides[p] ?? cb.defaultC);

export const ChargebacksPage: FC<ChargebacksPageProps> = ({ rows, targets, suppliers, months, fy, fyChoices, supplierCost, saved, error, ruleClash = {} }) => {
  const label = new Map(targets.map((t) => [t.id, t.label]));
  const monthTotal = (p: string) => rows.reduce((s, cb) => s + amountFor(cb, p), 0);
  const fyTotal = months.reduce((s, p) => s + monthTotal(p), 0);
  const cellStyle = "width:86px;padding:4px 6px;font-size:12px;text-align:right";
  return (
    <Layout title="Overhead charge-backs" authed section="clients" wide>
      <div class="container" style="max-width:1500px">
        <div class="row spread">
          <div>
            <h1 style="margin-top:12px">Overhead charge-backs</h1>
            <p class="muted" style="margin-top:0;max-width:820px">
              Charge a fixed rand amount of a supplier's cost to a client each month. The amount comes out of the
              Shared Overhead pool and lands on that client as direct cost, before the rest of the pool is spread.
              Set a default per month and type over any month that differs (0 = nothing that month). Unlike a
              fixed cost rule, this is once per month however many bills the supplier sends.
            </p>
          </div>
          <div class="row" style="gap:8px;margin-top:16px">
            <a class="btn btn-sm" href="/app/costs">← Cost inbox</a>
            <a class="btn btn-sm" href="/app/costs/rules">Cost rules</a>
            <a class="btn btn-sm" href="/app/clients">Clients →</a>
          </div>
        </div>

        {saved ? <div class="callout section-block">✓ Saved.</div> : null}
        {error ? <div class="callout section-block" style="border-color:var(--danger)">{error}</div> : null}

        <div class="card section-block">
          <h3 style="margin:0 0 10px">Add a charge-back</h3>
          <form method="post" action="/app/costs/chargebacks/add" class="formgrid">
            <div>
              <label>Supplier</label>
              <input type="text" name="supplier" list="cb-suppliers" required placeholder="e.g. Runcloud" />
              <datalist id="cb-suppliers">{suppliers.map((s) => <option value={s} />)}</datalist>
            </div>
            <div>
              <label>Charge to</label>
              <select name="project_id" required>
                <option value="">— client / project —</option>
                {targets.map((t) => <option value={t.id}>{t.label}</option>)}
              </select>
            </div>
            <div><label>Default R / month</label><input type="text" inputmode="decimal" name="default" required /></div>
            <div><label>From (YYYY-MM)</label><input type="text" name="from" value={months[0]} required /></div>
            <div><label>To (optional)</label><input type="text" name="to" placeholder="open-ended" /></div>
            <div><label>Note</label><input type="text" name="note" /></div>
            <input type="hidden" name="fy" value={String(fy)} />
            <div><button class="btn btn-primary" type="submit">Add</button></div>
          </form>
        </div>

        <div class="row spread section-block">
          <div class="segmented">
            {fyChoices.map((y) => (
              <a href={`/app/costs/chargebacks?fy=${y}`} class={y === fy ? "seg active" : "seg"} title={fyRangeLabel(y)}>{fyLabel(y)}</a>
            ))}
          </div>
          <span class="muted" style="font-size:12px">Blank month = the default. Grey line under each row = that supplier's cost in Xero that month.</span>
        </div>

        {rows.length === 0 ? (
          <p class="muted section-block">No charge-backs yet.</p>
        ) : (
          <>
            {/* Delete buttons post their own forms; the grid inputs join #cbsave via form=. */}
            <form id="cbsave" method="post" action="/app/costs/chargebacks/save"><input type="hidden" name="fy" value={String(fy)} /></form>
            <div class="tablewrap section-block">
              <table class="grid fixed" style={`min-width:${560 + months.length * 96}px`}>
                <colgroup>
                  <col style="width:220px" />
                  <col style="width:110px" />
                  <col style="width:150px" />
                  {months.map(() => <col style="width:96px" />)}
                  <col style="width:110px" />
                  <col style="width:80px" />
                </colgroup>
                <thead>
                  <tr>
                    <th style="text-align:left">Supplier → client</th>
                    <th>Default / mo</th>
                    <th>From – to</th>
                    {months.map((p) => <th>{shortLabel(p)}</th>)}
                    <th>{fyLabel(fy)}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((cb) => {
                    const cost = supplierCost[cb.supplier.trim().toLowerCase()] ?? {};
                    const rowFy = months.reduce((s, p) => s + amountFor(cb, p), 0);
                    return (
                      <>
                        <tr class={cb.active ? "" : "muted"}>
                          <td style="text-align:left">
                            <strong>{cb.supplier}</strong>
                            <div class="cellhint">→ {label.get(cb.projectId) ?? "(project removed)"}{cb.note ? ` · ${cb.note}` : ""}</div>
                            {ruleClash[cb.id] ? (
                              <div class="cellhint" style="color:#f6c453">
                                ⚠ <a href={`/app/costs/rules?q=${encodeURIComponent(cb.supplier)}`} style="color:#f6c453">{ruleClash[cb.id].rule}</a>{" "}
                                {ruleClash[cb.id].sameClient
                                  ? "also sends a share to this client — counted twice"
                                  : "sends this supplier to clients, not the pool"}
                              </div>
                            ) : null}
                            <label class="cellhint" style="display:inline-flex;gap:4px;margin:2px 0 0;cursor:pointer">
                              <input form="cbsave" type="checkbox" name={`act_${cb.id}`} value="1" checked={cb.active} style="width:auto;margin:0" />active
                            </label>
                          </td>
                          <td><input form="cbsave" type="text" inputmode="decimal" name={`d_${cb.id}`} value={rands(cb.defaultC)} style={cellStyle} /></td>
                          <td>
                            <input form="cbsave" type="text" name={`from_${cb.id}`} value={cb.startPeriod} style="width:68px;padding:4px 6px;font-size:11px" />
                            <input form="cbsave" type="text" name={`to_${cb.id}`} value={cb.endPeriod ?? ""} placeholder="open" style="width:68px;padding:4px 6px;font-size:11px;margin-left:4px" />
                          </td>
                          {months.map((p) => {
                            if (!inRange(cb, p)) return <td class="muted" style="text-align:center">—</td>;
                            const ov = cb.overrides[p];
                            return (
                              <td>
                                <input form="cbsave" type="text" inputmode="decimal" name={`m_${cb.id}_${p}`}
                                  value={ov != null ? rands(ov) : ""} placeholder={rands(cb.defaultC)} autocomplete="off"
                                  style={`${cellStyle}${ov != null ? ";border-color:#f6c453" : ""}`} title={ov != null ? "Override — clear to use the default" : "Default"} />
                              </td>
                            );
                          })}
                          <td class="num" style="font-weight:700">{R(rowFy)}</td>
                          <td>
                            <form method="post" action="/app/costs/chargebacks/delete" style="margin:0" onsubmit="return confirm('Delete this charge-back and its monthly amounts?')">
                              <input type="hidden" name="id" value={cb.id} />
                              <input type="hidden" name="fy" value={String(fy)} />
                              <button class="btn btn-sm btn-danger" type="submit">Delete</button>
                            </form>
                          </td>
                        </tr>
                        <tr class="muted">
                          <td style="text-align:left" class="cellhint">{cb.supplier} cost in Xero</td>
                          <td></td>
                          <td></td>
                          {months.map((p) => {
                            const c = cost[p] ?? 0;
                            const over = amountFor(cb, p) > c && c > 0;
                            return <td class="num cellhint" style={over ? "color:#f6c453" : ""} title={over ? "Charged back more than the supplier cost this month" : undefined}>{c ? R(c) : "—"}</td>;
                          })}
                          <td class="num cellhint">{R(months.reduce((s, p) => s + (cost[p] ?? 0), 0))}</td>
                          <td></td>
                        </tr>
                      </>
                    );
                  })}
                  <tr class="total">
                    <td style="text-align:left">Out of overhead</td>
                    <td></td>
                    <td></td>
                    {months.map((p) => <td class="num">{R(monthTotal(p))}</td>)}
                    <td class="num">{R(fyTotal)}</td>
                    <td></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div class="toolbar">
              <button form="cbsave" class="btn btn-primary" type="submit">Save charge-backs</button>
              <span class="muted" style="font-size:12px">Saves defaults, date ranges, active flags and every month shown.</span>
            </div>
          </>
        )}
      </div>
    </Layout>
  );
};
