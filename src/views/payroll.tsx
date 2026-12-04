import type { FC } from "hono/jsx";
import { Layout } from "./layout";
import { type Employee, type EmployeeType, type PayrollEntry, type LastPaid, EMPLOYEE_TYPES, TYPE_LABEL, hasPaye, registerDrift, lastCapturedPeriod } from "../data/payroll";
import { formatZAR } from "../lib/money";
import { label, shortLabel, maxPeriod, fiscalYearOf, fyLabel, fyRangeLabel, formatDMY } from "../lib/period";
import { lineChart, columnChart, pairColumns } from "../lib/charts";

type Triple = { gross: number; paye: number; nett: number };
const zero = (): Triple => ({ gross: 0, paye: 0, nett: 0 });
const add = (a: Triple, g: number, p: number) => {
  a.gross += g;
  a.paye += p;
  a.nett += g - p;
};

export type PayrollReport = {
  periods: string[];
  matrix: Map<string, Map<string, { gross: number; paye: number }>>;
  monthly: Map<string, Triple>;
  latest: string | null;
  latestTot: Triple;
  prevTot: Triple;
  headcountPaid: number;
  byMentor: { label: string; value: number }[];
  byType: { type: EmployeeType; tot: Triple; count: number }[];
  totalNett: number;
};

export function buildPayrollReport(employees: Employee[], entries: PayrollEntry[], selected?: string | null): PayrollReport {
  const periodsSet = new Set<string>();
  const matrix = new Map<string, Map<string, { gross: number; paye: number }>>();
  for (const e of entries) {
    periodsSet.add(e.period);
    if (!matrix.has(e.employee_id)) matrix.set(e.employee_id, new Map());
    matrix.get(e.employee_id)!.set(e.period, { gross: e.gross, paye: e.paye });
  }
  const periods = [...periodsSet].sort();
  const monthly = new Map<string, Triple>();
  for (const p of periods) monthly.set(p, zero());
  for (const e of entries) add(monthly.get(e.period)!, e.gross, e.paye);

  // Reporting month: the selected one if it has data, else the latest COMPLETED
  // period with data (never a future month that happens to be pre-captured).
  // "Completed" = the last month most active staff were captured in, so one
  // pre-captured December entry doesn't become the headline month.
  const nowMonth = new Date().toISOString().slice(0, 7);
  const captured = lastCapturedPeriod(employees, entries);
  const completed = periods.filter((p) => p <= nowMonth && (!captured || p <= captured) && (monthly.get(p)?.gross ?? 0) > 0);
  const latest = selected && periodsSet.has(selected) ? selected : completed.length ? completed[completed.length - 1] : maxPeriod(periods);
  const idx = latest ? periods.indexOf(latest) : -1;
  const prev = idx > 0 ? periods[idx - 1] : null;
  const latestTot = latest ? monthly.get(latest)! : zero();
  const prevTot = prev ? monthly.get(prev)! : zero();

  const empById = new Map(employees.map((e) => [e.id, e]));
  const mentorMap = new Map<string, number>();
  const typeMap = new Map<EmployeeType, { tot: Triple; count: number }>();
  for (const t of EMPLOYEE_TYPES) typeMap.set(t, { tot: zero(), count: 0 });
  let headcountPaid = 0;
  if (latest) {
    for (const [empId, byPeriod] of matrix) {
      const cell = byPeriod.get(latest);
      if (!cell || cell.gross <= 0) continue;
      headcountPaid++;
      const emp = empById.get(empId);
      const nett = cell.gross - cell.paye;
      const mentor = emp?.mentor || "Unassigned";
      mentorMap.set(mentor, (mentorMap.get(mentor) ?? 0) + nett);
      const t = (emp?.type ?? "za") as EmployeeType;
      const bucket = typeMap.get(t)!;
      add(bucket.tot, cell.gross, cell.paye);
      bucket.count++;
    }
  }
  const byMentor = [...mentorMap.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  const byType = EMPLOYEE_TYPES.map((type) => ({ type, tot: typeMap.get(type)!.tot, count: typeMap.get(type)!.count }));
  const totalNett = [...monthly.values()].reduce((s, t) => s + t.nett, 0);

  return { periods, matrix, monthly, latest, latestTot, prevTot, headcountPaid, byMentor, byType, totalNett };
}

type FyCell = { gross: number; paye: number; paid: number; byType: Record<EmployeeType, number>; planned: boolean; emp: Record<string, { g: number; t: number }> };
type FyPerson = { id: string; name: string; type: EmployeeType };

/**
 * One FY by month: captured pay where it exists; months after the last
 * captured month are planned from the register (CTC / default PAYE), the same
 * prefill the capture sheet and client billing use.
 */
export function buildFyTable(employees: Employee[], report: PayrollReport, fy: number, lastCaptured: string): { months: string[]; cells: FyCell[]; people: FyPerson[] } {
  const months = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(fy - 1, 2 + i, 1));
    return d.toISOString().slice(0, 7);
  });
  const cells = months.map((p) => {
    const planned = !!lastCaptured && p > lastCaptured;
    const c: FyCell = { gross: 0, paye: 0, paid: 0, byType: { za: 0, international: 0, freelancer: 0 }, planned, emp: {} };
    for (const e of employees) {
      const got = report.matrix.get(e.id)?.get(p);
      let g = 0;
      let t = 0;
      if (got) {
        g = got.gross;
        t = got.paye;
      } else if (planned) {
        const onPayroll = e.status === "active" || (!!e.inactive_date && p <= e.inactive_date.slice(0, 7));
        if (onPayroll && e.ctc != null && e.ctc > 0) {
          g = e.ctc;
          t = hasPaye(e.type) ? e.paye_default : 0;
        }
      }
      if (g === 0 && t === 0) continue;
      c.gross += g;
      c.paye += t;
      if (g > 0) c.paid++;
      c.byType[e.type] = (c.byType[e.type] ?? 0) + g;
      c.emp[e.id] = { g, t };
    }
    return c;
  });
  const seen = new Set(cells.flatMap((c) => Object.keys(c.emp)));
  const people = employees
    .filter((e) => seen.has(e.id))
    .map((e) => ({ id: e.id, name: e.name, type: e.type }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { months, cells, people };
}

const FyTable: FC<{ fy: number; fyChoices: number[]; months: string[]; cells: FyCell[]; people?: FyPerson[]; hrefFor?: (fy: number) => string }> = ({ fy, fyChoices, months, cells, people, hrefFor }) => {
  type Col = { kind: "m"; i: number } | { kind: "q"; q: number } | { kind: "fy" };
  const cols: Col[] = [];
  for (let q = 0; q < 4; q++) {
    for (let k = 0; k < 3; k++) cols.push({ kind: "m", i: q * 3 + k });
    cols.push({ kind: "q", q });
  }
  cols.push({ kind: "fy" });
  const idx = (c: Col): number[] => (c.kind === "m" ? [c.i] : c.kind === "q" ? [c.q * 3, c.q * 3 + 1, c.q * 3 + 2] : months.map((_, i) => i));
  const sum = (c: Col, f: (x: FyCell) => number) => idx(c).reduce((s, i) => s + f(cells[i]), 0);
  const anyPlanned = (c: Col) => idx(c).some((i) => cells[i].planned);
  const head = (c: Col) => (c.kind === "m" ? shortLabel(months[c.i]) : c.kind === "q" ? `Q${c.q + 1}` : fyLabel(fy));
  const strong = (c: Col) => (c.kind === "m" ? "" : "font-weight:700;background:rgba(255,255,255,.03)");
  /** Each expandable row lists people with the per-person value of the same measure. */
  type Measure = (v: { g: number; t: number }) => number;
  const rows: { key: string; label: string; f: (x: FyCell) => number; money: boolean; avg?: boolean; sub?: boolean; per?: Measure; who?: (p: FyPerson) => boolean }[] = [
    { key: "gross", label: "Gross", f: (x) => x.gross, money: true, per: (v) => v.g },
    { key: "paye", label: "PAYE", f: (x) => x.paye, money: true, per: (v) => v.t },
    { key: "nett", label: "Nett", f: (x) => x.gross - x.paye, money: true, per: (v) => v.g - v.t },
    { key: "za", label: "ZA (PAYE) gross", f: (x) => x.byType.za, money: true, sub: true, per: (v) => v.g, who: (p) => p.type === "za" },
    { key: "intl", label: "International gross", f: (x) => x.byType.international, money: true, sub: true, per: (v) => v.g, who: (p) => p.type === "international" },
    { key: "free", label: "Freelancer gross", f: (x) => x.byType.freelancer, money: true, sub: true, per: (v) => v.g, who: (p) => p.type === "freelancer" },
    { key: "paid", label: "People paid (avg)", f: (x) => x.paid, money: false, avg: true },
  ];
  const tblId = `fyt-${fy}`;
  const cellVal = (r: (typeof rows)[number], c: Col): string => {
    if (!r.money) {
      const n = idx(c).length;
      const v = sum(c, r.f) / (c.kind === "m" ? 1 : n);
      return c.kind === "m" ? String(v) : v.toFixed(1);
    }
    return formatZAR(sum(c, r.f));
  };
  return (
    <div class="section-block card">
      <div class="row spread">
        <h3 style="margin:0">Year breakdown — {fyLabel(fy)} <span class="muted" style="font-weight:400;font-size:12px">{fyRangeLabel(fy)}</span></h3>
        <div class="row" style="gap:10px;align-items:center">
        <div class="segmented" data-fyt-views={tblId}>
          <a href="#" data-fyt-view="m" class="seg active">Monthly</a>
          <a href="#" data-fyt-view="q" class="seg">Quarterly</a>
        </div>
        <div class="segmented">
          {fyChoices.map((y) => <a href={hrefFor ? hrefFor(y) : `?fy=${y}`} class={y === fy ? "seg active" : "seg"}>{fyLabel(y)}</a>)}
        </div>
        </div>
      </div>
      <p class="muted" style="font-size:12px;margin:6px 0 10px">
        Captured pay by month, quarter and full year. <span style="color:#f6c453">Planned</span> months (after the last captured month)
        use each person's Staff setup CTC and default PAYE; quarter and FY totals include them.
      </p>
      <div class="tablewrap">
        <table class="grid fyt" id={tblId} data-view="m">
          <thead>
            <tr>
              <th style="text-align:left"></th>
              {cols.map((c) => (
                <th data-col={c.kind} style={`${strong(c)}${c.kind === "m" && cells[c.i].planned ? ";color:#f6c453" : ""}`} title={c.kind === "m" && cells[c.i].planned ? "Planned from Staff setup" : undefined}>
                  {head(c)}{c.kind !== "m" && anyPlanned(c) ? <span style="color:#f6c453"> *</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const members = r.per && people ? people.filter((p) => (r.who ? r.who(p) : true)) : [];
              const perOf = (p: FyPerson, c: Col) => idx(c).reduce((t, i) => t + (cells[i].emp[p.id] ? r.per!(cells[i].emp[p.id]) : 0), 0);
              const shown = members.filter((p) => perOf(p, { kind: "fy" }) !== 0);
              return (
                <>
                  <tr class={r.label === "Nett" ? "total" : ""}>
                    <td style={`text-align:left${r.sub ? ";padding-left:18px" : ""}`} class={r.sub ? "muted" : ""}>
                      {shown.length ? (
                        <a href="#" data-fyt={`${tblId}-${r.key}`} style="font-weight:600;text-decoration:none" title="Show per person">
                          {r.label} <span class="muted fyt-arrow" style="font-size:10px">▼</span>
                        </a>
                      ) : (
                        r.label
                      )}
                    </td>
                    {cols.map((c) => (
                      <td data-col={c.kind} class={`num${r.sub ? " muted" : ""}`} style={`${strong(c)}${c.kind === "m" && cells[c.i].planned ? ";color:#f6c453;opacity:.85" : ""}`}>
                        {cellVal(r, c)}
                      </td>
                    ))}
                  </tr>
                  {shown.map((p) => (
                    <tr data-fyt-row={`${tblId}-${r.key}`} style="display:none;opacity:.85">
                      <td style={`text-align:left;padding-left:${r.sub ? 34 : 24}px`} class="muted">{p.name}</td>
                      {cols.map((c) => {
                        const v = perOf(p, c);
                        return (
                          <td data-col={c.kind} class="num muted" style={`${strong(c)}${c.kind === "m" && cells[c.i].planned ? ";color:#f6c453;opacity:.85" : ""}`}>
                            {v === 0 ? "—" : formatZAR(v)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </>
              );
            })}
          </tbody>
        </table>
      </div>
      <style dangerouslySetInnerHTML={{ __html: "table.grid.fyt th, table.grid.fyt td { overflow: visible; text-overflow: clip; white-space: nowrap; padding-left: 10px; padding-right: 10px; } table.grid.fyt td:first-child, table.grid.fyt th:first-child { min-width: 170px; } table.grid.fyt[data-view=m] [data-col=q], table.grid.fyt[data-view=q] [data-col=m] { display: none; }" }} />
      <script dangerouslySetInnerHTML={{ __html: FYT_SCRIPT }} />
    </div>
  );
};

/** Row toggles for the year breakdown (idempotent if several tables load it). */
const FYT_SCRIPT = `(function(){if(window.__fyt)return;window.__fyt=1;document.addEventListener("click",function(e){var v=e.target.closest&&e.target.closest("a[data-fyt-view]");if(v){e.preventDefault();var g=v.parentElement;var t=document.getElementById(g.getAttribute("data-fyt-views"));if(t)t.setAttribute("data-view",v.getAttribute("data-fyt-view"));g.querySelectorAll("a").forEach(function(x){x.classList.toggle("active",x===v)});try{localStorage.setItem("fytView",v.getAttribute("data-fyt-view"))}catch(_){}return;}var a=e.target.closest&&e.target.closest("a[data-fyt]");if(!a)return;e.preventDefault();var k=a.getAttribute("data-fyt");var rows=document.querySelectorAll('tr[data-fyt-row="'+k+'"]');var open=rows.length&&rows[0].style.display==="none";rows.forEach(function(r){r.style.display=open?"":"none"});var ar=a.querySelector(".fyt-arrow");if(ar)ar.textContent=open?"\u25B2":"\u25BC";});;var sv=null;try{sv=localStorage.getItem("fytView")}catch(_){}function apply(){if(sv!=="q")return;document.querySelectorAll("[data-fyt-views]").forEach(function(g){var t=document.getElementById(g.getAttribute("data-fyt-views"));if(t)t.setAttribute("data-view","q");g.querySelectorAll("a").forEach(function(x){x.classList.toggle("active",x.getAttribute("data-fyt-view")==="q")})})}if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",apply);else apply();})();`;

/** Self-contained year breakdown for pages outside the payroll section. */
export const PayrollYearBreakdown: FC<{ employees: Employee[]; entries: PayrollEntry[]; fy: number | null; hrefFor: (fy: number) => string }> = ({ employees, entries, fy, hrefFor }) => {
  const report = buildPayrollReport(employees, entries);
  const lastCaptured = lastCapturedPeriod(employees, entries);
  const year = fy ?? fiscalYearOf(lastCaptured || new Date().toISOString().slice(0, 7));
  const t = buildFyTable(employees, report, year, lastCaptured);
  const choices = [...new Set([...fyOptions(report), year])].sort((a, b) => a - b);
  return <FyTable fy={year} fyChoices={choices} months={t.months} cells={t.cells} people={t.people} hrefFor={hrefFor} />;
};

const Kpi: FC<{ label: string; value: string; sub?: string; tone?: string }> = ({ label, value, sub, tone }) => (
  <div class="kpi">
    <div class="k-label">{label}</div>
    <div class="k-value">{value}</div>
    {sub ? <div class={`k-sub ${tone ?? ""}`}>{sub}</div> : null}
  </div>
);

const SubNav: FC<{ active: "report" | "capture" | "staff" }> = ({ active }) => (
  <div class="segmented" style="margin:14px 0 4px">
    <a href="/app/payroll" class={active === "report" ? "seg active" : "seg"}>Payroll report</a>
    <a href="/app/payroll/capture" class={active === "capture" ? "seg active" : "seg"}>Capture</a>
    <a href="/app/payroll/staff" class={active === "staff" ? "seg active" : "seg"}>Staff setup</a>
    <a href="/app/hr" class="seg">Employees</a>
  </div>
);

const TypeBadge: FC<{ type: EmployeeType }> = ({ type }) => (
  <span class={`badge type-${type}`}>{type === "za" ? "ZA" : type === "international" ? "Intl" : "Freelance"}</span>
);

/** Report view — read-only KPIs, by-type table, charts. */
export const PayrollReportPage: FC<{
  employees: Employee[];
  report: PayrollReport;
  fy: number;
  fyChoices: number[];
  fyTable: { months: string[]; cells: FyCell[]; people: FyPerson[] };
  lastCaptured: string;
  /** Client-billing revenue in cents per captured FY month (from Mar 2026). */
  revenueByMonth?: Record<string, number>;
  /** Non-staff overhead in cents per month (pool less overhead staff time). */
  overheadByMonth?: Record<string, number>;
  /** Client direct cost in cents per month (non-staff). */
  directByMonth?: Record<string, number>;
}> = ({ employees, report, fy, fyChoices, fyTable, lastCaptured, revenueByMonth, overheadByMonth, directByMonth }) => {
  // The trend stops at the last captured month — a lone pre-captured entry
  // ahead of it isn't a real month of pay.
  const trend = report.periods
    .filter((p) => !lastCaptured || p <= lastCaptured)
    .map((p) => ({ label: shortLabel(p), value: report.monthly.get(p)!.gross }));
  // People with gross pay in each trend month (same months as the line).
  const paidCount = report.periods
    .filter((p) => !lastCaptured || p <= lastCaptured)
    .map((p) => [...report.matrix.values()].filter((byP) => (byP.get(p)?.gross ?? 0) > 0).length);
  // Quarterly gross for the selected FY (planned months included, like the year breakdown).
  const quarters = [0, 1, 2, 3].map((q) => {
    const cs = fyTable.cells.slice(q * 3, q * 3 + 3);
    const ms = fyTable.months.slice(q * 3, q * 3 + 3);
    return { label: `Q${q + 1} · ${shortLabel(ms[0]).split(" ")[0]}–${shortLabel(ms[2]).split(" ")[0]}`, value: cs.reduce((t, c) => t + c.gross, 0), paid: Math.round((cs.reduce((t, c) => t + c.paid, 0) / 3) * 10) / 10, planned: cs.some((c) => c.planned) };
  });
  const momNett = report.latestTot.nett - report.prevTot.nett;
  const active = employees.filter((e) => e.status === "active").length;

  return (
    <Layout title="Payroll" authed section="people" wide>
      <div class="container">
        <div class="row spread">
          <div>
            <h1 style="margin-top:12px">Payroll</h1>
            <p class="muted" style="margin-top:0">Gross, PAYE and nett by month. Use <strong>Capture</strong> to add or edit.</p>
          </div>
          <div class="row">
            <a class="btn btn-sm" href="/app/payroll/export.csv">⬇ Export CSV</a>
            <a class="btn btn-sm btn-primary" href="/app/payroll/capture">Capture pay</a>
          </div>
        </div>

        <div class="row spread" style="align-items:center">
          <SubNav active="report" />
          <form method="get" action="/app/payroll" class="row" style="gap:8px;margin-top:14px">
            <label style="margin:0">Month</label>
            <select name="m" onchange="this.form.submit()" style="width:auto;padding:8px 12px">
              {[...report.periods].reverse().map((p) => (
                <option value={p} selected={p === report.latest}>{label(p)}</option>
              ))}
            </select>
            <noscript><button class="btn btn-sm" type="submit">Go</button></noscript>
          </form>
        </div>

        <div class="kpis section-block">
          <Kpi label={`Nett — ${report.latest ? label(report.latest) : "—"}`} value={formatZAR(report.latestTot.nett)}
            sub={report.prevTot.nett ? `${momNett >= 0 ? "▲" : "▼"} ${formatZAR(Math.abs(momNett))} vs prev` : "take-home paid"}
            tone={momNett > 0 ? "neg" : "pos"} />
          <Kpi label={`Gross — ${report.latest ? label(report.latest) : "—"}`} value={formatZAR(report.latestTot.gross)} sub={`${report.headcountPaid} paid · ${active} active`} />
          <Kpi label={`PAYE — ${report.latest ? label(report.latest) : "—"}`} value={formatZAR(report.latestTot.paye)} sub="ZA employees only" />
          <Kpi label="Active headcount" value={String(active)} sub={`${report.headcountPaid} paid in ${report.latest ? label(report.latest) : "—"}`} />
        </div>

        <div class="section-block card">
          <h3>By employee type — {report.latest ? label(report.latest) : "—"}</h3>
          <div class="tablewrap">
            <table class="grid">
              <thead><tr><th>Type</th><th>People</th><th>Gross</th><th>PAYE</th><th>Nett</th></tr></thead>
              <tbody>
                {report.byType.map((r) => (
                  <tr>
                    <td>{TYPE_LABEL[r.type]}</td>
                    <td class="num">{r.count}</td>
                    <td class="num">{formatZAR(r.tot.gross)}</td>
                    <td class="num">{formatZAR(r.tot.paye)}</td>
                    <td class="num">{formatZAR(r.tot.nett)}</td>
                  </tr>
                ))}
                <tr class="total">
                  <td>Total</td>
                  <td class="num">{report.headcountPaid}</td>
                  <td class="num">{formatZAR(report.latestTot.gross)}</td>
                  <td class="num">{formatZAR(report.latestTot.paye)}</td>
                  <td class="num">{formatZAR(report.latestTot.nett)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <FyTable fy={fy} fyChoices={fyChoices} months={fyTable.months} cells={fyTable.cells} people={fyTable.people} />

        <div class="grid section-block" style="grid-template-columns: 1.6fr 1fr; gap:18px">
          <div class="card">
            <h3>Monthly gross cost &amp; staff paid</h3>
            <div dangerouslySetInnerHTML={{ __html: lineChart(trend, { color: "#4f8cff", overlay: { values: paidCount, label: "Staff paid", mainLabel: "Gross" } }) }} />
          </div>
          <div class="card">
            <h3>Gross &amp; staff paid by quarter — {fyLabel(fy)}</h3>
            <div dangerouslySetInnerHTML={{ __html: columnChart(quarters.map((q) => ({ label: q.label, value: q.value, faded: q.planned })), { color: "#6ee7b7", overlay: { values: quarters.map((q) => q.paid), label: "Staff paid (avg)", mainLabel: "Gross" } }) }} />
            {quarters.some((q) => q.planned) ? (
              <p class="muted" style="font-size:11px;margin:6px 0 0">
                {quarters.filter((q) => q.planned).map((q) => q.label.split(" ·")[0]).join(", ")} include planned months from Staff setup CTC.
              </p>
            ) : null}
          </div>
        </div>

        {(() => {
          // Revenue vs payroll gross for the FY months that have both.
          const pts = fyTable.months.flatMap((m, i) =>
            revenueByMonth && m in revenueByMonth && !fyTable.cells[i].planned ? [{ m, c: fyTable.cells[i], revC: revenueByMonth[m] }] : [],
          );
          if (pts.length < 2) return null;
          const svg = pairColumns(
            pts.map(({ m, c, revC }) => ({ label: shortLabel(m), a: Math.round(revC / 100), b: Math.round(c.gross), b2: Math.round((directByMonth?.[m] ?? 0) / 100), b3: Math.round((overheadByMonth?.[m] ?? 0) / 100) })),
            { aLabel: "Revenue", bLabel: "Payroll gross", b2Label: "Direct", b2Color: "#f59e6b", b3Label: "Overhead (non-staff)", overlay: { values: pts.map(({ c }) => c.paid), label: "Staff paid" } },
          );
          const rev = pts.reduce((t, p) => t + p.revC / 100, 0);
          const gross = pts.reduce((t, p) => t + p.c.gross, 0);
          const oh = pts.reduce((t, p) => t + (overheadByMonth?.[p.m] ?? 0) / 100, 0);
          const dir = pts.reduce((t, p) => t + (directByMonth?.[p.m] ?? 0) / 100, 0);
          return (
            <div class="card section-block">
              <h3>Revenue, payroll &amp; staff — {fyLabel(fy)}</h3>
              <div dangerouslySetInnerHTML={{ __html: svg }} />
              <p class="muted" style="font-size:11px;margin:6px 0 0">
                Revenue from client billing (ties to Xero). Over these {pts.length} months payroll gross is {rev ? Math.round((gross / rev) * 100) : 0}% of revenue, and all costs (payroll + direct + non-staff overhead) are {rev ? Math.round(((gross + dir + oh) / rev) * 100) : 0}%. Staff paid via Xero count as payroll, and overhead excludes overhead staff time, so nobody is counted twice.
              </p>
            </div>
          );
        })()}
      </div>
    </Layout>
  );
};

type Metric = "gross" | "paye" | "nett";

/** FYs spanned by the captured data, plus the next planning year. */
function fyOptions(report: PayrollReport): number[] {
  const fys = new Set(report.periods.map(fiscalYearOf));
  if (fys.size === 0) return [2026, 2027];
  const max = Math.max(...fys);
  fys.add(max + 1);
  return [...fys].sort((a, b) => a - b);
}

/** Capture view — metric + type toggles, month-range control, fixed-layout grid. */
export const PayrollCapturePage: FC<{
  employees: Employee[];
  report: PayrollReport;
  gridPeriods: string[];
  from: string;
  months: number;
  metric: Metric;
  typeFilter: EmployeeType | null;
  saved?: boolean;
  lastCaptured: string;
  lastPaid: Map<string, LastPaid>;
}> = ({ employees, report, gridPeriods, from, months, metric, typeFilter, saved, lastCaptured, lastPaid }) => {
  const tableFy = fiscalYearOf(from);
  const fyTable = buildFyTable(employees, report, tableFy, lastCaptured);
  const visible = typeFilter ? employees.filter((e) => e.type === typeFilter) : employees;
  const cellVal = (empId: string, p: string) => report.matrix.get(empId)?.get(p);
  // Months after the last captured one are "planned": blank cells fall back to
  // CTC / default PAYE for active staff — the same values the grid displays.
  // A month only counts as captured once most active employees have entries,
  // so a stray early cell (or a cleared zero) can't switch off the prefill.
  const nDrift = employees.filter((e) => e.status === "active" && registerDrift(e, lastPaid.get(e.id))).length;
  const isPlanned = (p: string) => p > lastCaptured;
  const cutOff = (e: Employee, p: string) => e.status === "inactive" && !!e.inactive_date && p > e.inactive_date.slice(0, 7);
  // Still on payroll for this month — active, or leaving later (paid through a future month).
  const onPayroll = (e: Employee, p: string) =>
    e.status === "active" || (e.status === "inactive" && !!e.inactive_date && p <= e.inactive_date.slice(0, 7));
  /** The values a cell effectively shows: captured, or the planning prefill. */
  const effective = (e: Employee, p: string): { gross: number; paye: number; planned: boolean } | null => {
    if (cutOff(e, p)) return null;
    const c = cellVal(e.id, p);
    if (c) {
      const paye = c.paye > 0 ? c.paye : c.gross > 0 ? e.paye_default : 0;
      return { gross: c.gross, paye, planned: false };
    }
    if (isPlanned(p) && onPayroll(e, p) && e.ctc != null && e.ctc > 0) {
      return { gross: e.ctc, paye: e.paye_default, planned: true };
    }
    return null;
  };
  const colTotal = (p: string) =>
    visible.reduce((sum, e) => {
      const v = effective(e, p);
      if (!v) return sum;
      return sum + (metric === "gross" ? v.gross : metric === "paye" ? v.paye : v.gross - v.paye);
    }, 0);

  const qs = (over: Partial<{ metric: string; type: string; from: string; months: number }>) => {
    const v = { metric, type: typeFilter ?? "", from, months, ...over };
    const parts = [`metric=${v.metric}`];
    if (v.type) parts.push(`type=${v.type}`);
    parts.push(`from=${encodeURIComponent(v.from)}`, `months=${v.months}`);
    return `/app/payroll/capture?${parts.join("&")}`;
  };
  const metricLink = (m: Metric) => qs({ metric: m });

  return (
    <Layout title="Payroll · Capture" authed section="people" wide>
      <div class="container">
        <div class="row spread">
          <div>
            <h1 style="margin-top:12px">Payroll · Capture</h1>
            <p class="muted" style="margin-top:0">Edit any cell, then Save. Blank means not paid that month.</p>
          </div>
          <a class="btn btn-sm" href="/app/payroll">← Back to report</a>
        </div>

        <SubNav active="capture" />

        {saved ? <div class="callout section-block">✓ Changes saved.</div> : null}
        <p class="muted section-block" style="font-size:12px;margin-bottom:0">
          Rates (CTC, default PAYE, type, status) live in <a href="/app/payroll/staff">Staff setup</a> — click a name to edit it there.
          Months after {lastCaptured ? shortLabel(lastCaptured) : "the last captured month"} prefill from those rates.
          {nDrift > 0 ? (
            <> <a href="/app/payroll/staff#drift">⚠ {nDrift} {nDrift === 1 ? "person's" : "people's"} CTC differs from their last paid month</a> — review and sync there.</>
          ) : null}
        </p>

        <div class="row spread section-block">
          <div class="row" style="gap:10px">
            <div class="segmented">
              <a href={metricLink("gross")} class={metric === "gross" ? "seg active" : "seg"}>Gross</a>
              <a href={metricLink("paye")} class={metric === "paye" ? "seg active" : "seg"}>PAYE</a>
              <a href={metricLink("nett")} class={metric === "nett" ? "seg active" : "seg"}>Nett</a>
            </div>
            <div class="segmented">
              {fyOptions(report).map((y) => {
                const start = `${y - 1}-03`;
                const active = from === start && months === 12;
                return (
                  <a href={qs({ from: start, months: 12 })} class={active ? "seg active" : "seg"} title={fyRangeLabel(y)}>
                    {fyLabel(y)}
                  </a>
                );
              })}
            </div>
            <div class="segmented">
              <a href={qs({ type: "" })} class={typeFilter == null ? "seg active" : "seg"}>All</a>
              {EMPLOYEE_TYPES.map((t) => (
                <a href={qs({ type: t })} class={typeFilter === t ? "seg active" : "seg"} title={TYPE_LABEL[t]}>
                  {t === "za" ? "ZA" : t === "international" ? "Intl" : "Freelance"}
                </a>
              ))}
            </div>
          </div>
          <form method="get" action="/app/payroll/capture" class="row" style="gap:8px">
            <input type="hidden" name="metric" value={metric} />
            {typeFilter ? <input type="hidden" name="type" value={typeFilter} /> : null}
            <label style="margin:0">From</label>
            <input type="text" name="from" value={from} placeholder="YYYY-MM" style="width:110px" />
            <label style="margin:0 0 0 6px">Show</label>
            <input type="number" name="months" value={String(months)} min="1" max="24" style="width:70px" />
            <button class="btn btn-sm" type="submit">Apply</button>
          </form>
        </div>

        {metric === "paye" ? (
          <div class="callout section-block row spread">
            <span>Only <strong>ZA</strong> employees have PAYE. Greyed numbers are each person's <strong>default PAYE</strong> — type over to override, or fill them in bulk.</span>
            <form method="post" action="/app/payroll/paye/fill" style="margin:0">
              <input type="hidden" name="from" value={from} />
              <input type="hidden" name="months" value={String(months)} />
              <button class="btn btn-sm" type="submit">Fill blanks with defaults</button>
            </form>
          </div>
        ) : metric === "nett" ? (
          <div class="callout section-block">Nett = Gross − PAYE. This view is read-only — edit Gross or PAYE to change it.</div>
        ) : null}

        <form method="post" action="/app/payroll/save">
          <input type="hidden" name="metric" value={metric} />
          {typeFilter ? <input type="hidden" name="type" value={typeFilter} /> : null}
          <input type="hidden" name="from" value={from} />
          <input type="hidden" name="months" value={String(months)} />
          <div class="tablewrap section-block">
            <table class="grid fixed" style={`min-width:${500 + gridPeriods.length * 100}px`}>
              <colgroup>
                <col style="width:170px" />
                <col style="width:96px" />
                <col style="width:110px" />
                <col style="width:110px" />
                {gridPeriods.map(() => <col style="width:100px" />)}
              </colgroup>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Type</th>
                  <th>Mentor</th>
                  <th title="From Staff setup — drives planned months">{metric === "paye" ? "Default PAYE" : "CTC"}</th>
                  {gridPeriods.map((p) => <th>{shortLabel(p)}</th>)}
                </tr>
              </thead>
              <tbody>
                {visible.map((e) => {
                  const payeDisabled = metric === "paye" && !hasPaye(e.type);
                  const last = lastPaid.get(e.id);
                  const drift = e.status === "active" ? registerDrift(e, last) : null;
                  const rate = metric === "paye" ? (hasPaye(e.type) ? e.paye_default : null) : metric === "nett" ? (e.ctc != null ? e.ctc - (hasPaye(e.type) ? e.paye_default : 0) : null) : e.ctc;
                  const staffHref = `/app/payroll/staff${e.status === "inactive" ? "?show=inactive" : ""}#e-${e.id}`;
                  return (
                    <tr id={`e-${e.id}`}>
                      <td><a href={staffHref} title="Edit in Staff setup">{e.name}</a>{e.status === "inactive" ? <span class="muted"> · inact</span> : null}</td>
                      <td><TypeBadge type={e.type} /></td>
                      <td class="muted">{e.mentor || "—"}</td>
                      <td class="num">
                        <a href={staffHref} class="muted" style="text-decoration:none">{rate != null ? formatZAR(rate) : "—"}</a>
                        {drift && last ? (
                          <span title={`Last paid ${shortLabel(last.period)}: gross ${formatZAR(last.gross)}${hasPaye(e.type) ? `, PAYE ${formatZAR(last.paye)}` : ""}. Sync it in Staff setup.`} style="color:#f6c453"> ⚠</span>
                        ) : null}
                      </td>
                      {gridPeriods.map((p) => {
                        // Months after an inactive date are closed for capture.
                        if (e.status === "inactive" && e.inactive_date && p > e.inactive_date.slice(0, 7)) {
                          return <td class="muted" style="text-align:center" title={`Inactive from ${e.inactive_date}`}>—</td>;
                        }
                        const c = cellVal(e.id, p);
                        const eff = effective(e, p);
                        if (metric === "nett") {
                          if (c) return <td class="num">{formatZAR(c.gross - c.paye)}</td>;
                          if (eff?.planned) return <td class="num muted">{formatZAR(eff.gross - eff.paye)}</td>;
                          return <td class="num"></td>;
                        }
                        if (payeDisabled) return <td class="muted" style="text-align:center">n/a</td>;
                        const v = c ? (metric === "gross" ? c.gross : c.paye) : undefined;
                        const nm = `${metric === "gross" ? "g" : "t"}_${e.id}_${p}`;
                        // Prefill hints (planned months and paid-but-untaxed cells):
                        // the same values the totals row counts.
                        let hint = "";
                        if (metric === "gross" && (!v || v === 0) && eff?.planned) hint = String(eff.gross);
                        if (metric === "paye" && (!v || v === 0) && e.paye_default > 0 && ((c && c.gross > 0) || eff?.planned)) hint = String(e.paye_default);
                        // A stored gross of 0 is shown as "0" (explicitly paid nothing);
                        // PAYE zeros stay blank so the default hint shows through.
                        const shown = v == null ? "" : metric === "gross" && c ? String(v) : v !== 0 ? String(v) : "";
                        return (
                          <td>
                            <input type="text" inputmode="decimal" name={nm} value={shown} placeholder={hint} autocomplete="off" />
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                <tr class="total">
                  <td>Total {metric}{typeFilter ? ` · ${TYPE_LABEL[typeFilter]}` : ""}</td>
                  <td></td>
                  <td></td>
                  <td></td>
                  {gridPeriods.map((p) => <td class="num">{formatZAR(colTotal(p))}</td>)}
                </tr>
              </tbody>
            </table>
          </div>
          {metric !== "nett" ? (
            <div class="toolbar">
              <button class="btn btn-primary" type="submit">Save {metric}</button>
              <span class="muted" style="font-size:12px">Saving updates only the {metric} figures shown.</span>
            </div>
          ) : null}
        </form>

        <FyTable fy={tableFy} fyChoices={fyOptions(report)} months={fyTable.months} cells={fyTable.cells} people={fyTable.people}
          hrefFor={(y) => qs({ from: `${y - 1}-03`, months: 12 })} />
      </div>
    </Layout>
  );
};

/** Staff setup — the payroll register: names, types, CTC, PAYE defaults, status. */
export const PayrollStaffPage: FC<{
  employees: Employee[];
  show: "active" | "inactive" | "all";
  saved?: boolean;
  importMsg?: string;
  lastCaptured: string;
  lastPaid: Map<string, LastPaid>;
  report: PayrollReport;
  fy: number;
}> = ({ employees, show, saved, importMsg, lastCaptured, lastPaid, report, fy }) => {
  const fyTable = buildFyTable(employees, report, fy, lastCaptured);
  const fyChoices = [...new Set([...fyOptions(report), fy])].sort((a, b) => a - b);
  const nActive = employees.filter((e) => e.status === "active").length;
  const nInactive = employees.length - nActive;
  const visible = show === "all" ? employees : employees.filter((e) => e.status === show);
  const drifted = employees.filter((e) => e.status === "active" && registerDrift(e, lastPaid.get(e.id)));
  return (
  <Layout title="Payroll · Staff setup" authed section="people" wide>
    <div class="container">
      <h1 style="margin-top:12px">Payroll · Staff setup</h1>
      <p class="muted" style="margin-top:0">
        The payroll register behind the <a href="/app/payroll/capture">capture sheet</a>: types, CTC, default PAYE,
        status and paid-through months. HR records live under <a href="/app/hr">Employees</a>.
      </p>
      <SubNav active="staff" />
      {saved ? <div class="callout section-block">✓ Changes saved.</div> : null}
      {importMsg ? <div class="callout section-block">{importMsg}</div> : null}
      <p class="muted section-block" style="font-size:12px;margin-bottom:0">
        One register drives both pages. Changing a CTC or default PAYE here also updates months captured ahead
        of time (after {lastCaptured ? shortLabel(lastCaptured) : "the last captured month"}) that still hold the old figure;
        months already paid never change. Click <strong>Last paid</strong> to open that person on the capture sheet.
      </p>
      {drifted.length > 0 ? (
        <div id="drift" class="callout section-block">
          <strong>⚠ {drifted.length} active {drifted.length === 1 ? "person's" : "people's"} register differs from their last paid month</strong>
          {" "}({drifted.map((e) => e.name).join(", ")}). Tick <strong>Sync</strong> on a row and click
          {" "}<button form="empsync" class="btn btn-sm" type="submit">Use last paid as CTC / PAYE</button>
          {" "}— or type the right CTC and Save employees. Tick <strong>Variable pay</strong> (then Save employees) for people whose pay changes month to month.
        </div>
      ) : null}
      <div class="segmented section-block">
        <a href="/app/payroll/staff" class={show === "active" ? "seg active" : "seg"}>Active ({nActive})</a>
        <a href="/app/payroll/staff?show=inactive" class={show === "inactive" ? "seg active" : "seg"}>Inactive ({nInactive})</a>
        <a href="/app/payroll/staff?show=all" class={show === "all" ? "seg active" : "seg"}>All ({employees.length})</a>
      </div>
      <EmployeeManager employees={visible} show={show} lastPaid={lastPaid} />
      <FyTable fy={fy} fyChoices={fyChoices} months={fyTable.months} cells={fyTable.cells} people={fyTable.people}
        hrefFor={(y) => `/app/payroll/staff?fy=${y}${show !== "active" ? `&show=${show}` : ""}`} />
    </div>
  </Layout>
  );
};

const EmployeeManager: FC<{ employees: Employee[]; show?: string; lastPaid: Map<string, LastPaid> }> = ({ employees, show, lastPaid }) => (
  <div class="section-block card">
    <div class="row spread">
      <h3 style="margin:0">Employees</h3>
      <div class="row" style="gap:10px">
        <a class="btn btn-sm" href="/app/payroll/employees.csv">⬇ Export employees CSV</a>
        <form method="post" action="/app/payroll/employees/import" enctype="multipart/form-data" class="row" style="gap:8px;margin:0">
          <input type="file" name="file" accept=".csv,text/csv" required style="font-size:12px;max-width:220px" />
          <button class="btn btn-sm btn-primary" type="submit">Import CSV</button>
        </form>
      </div>
    </div>
    <p class="muted" style="font-size:12px;margin:8px 0 16px">
      Bulk update: export, edit in Excel, import. Rows match by ID (keep that column), or by Name for new people.
      Fill <strong>Default PAYE</strong> — or leave it blank and fill <strong>Default Nett</strong> and PAYE is
      derived as CTC − nett. Blank cells keep the current value.
    </p>
    <form method="post" action="/app/payroll/employee" class="formgrid" style="margin-bottom:18px">
      <div><label>Name</label><input type="text" name="name" required /></div>
      <div><label>Type</label>
        <select name="type">{EMPLOYEE_TYPES.map((t) => <option value={t}>{TYPE_LABEL[t]}</option>)}</select>
      </div>
      <div><label>Mentor / Director</label><input type="text" name="mentor" /></div>
      <div><label>CTC / gross (monthly)</label><input type="text" inputmode="decimal" name="ctc" /></div>
      <div><label>Default PAYE (ZA only)</label><input type="text" inputmode="decimal" name="paye_default" /></div>
      <div><label>Status</label>
        <select name="status"><option value="active">active</option><option value="inactive">inactive</option></select>
      </div>
      <div><button class="btn btn-primary" type="submit">Add employee</button></div>
    </form>

    {/* Bulk-edit form: inputs below associate via form="empbulk" so per-row
        Delete forms don't nest inside it (nested forms are invalid HTML). */}
    <form id="empbulk" method="post" action="/app/payroll/employees/save"><input type="hidden" name="show" value={show ?? "active"} /></form>
    <form id="empsync" method="post" action="/app/payroll/employees/sync"><input type="hidden" name="show" value={show ?? "active"} /></form>
    <div class="tablewrap">
      <table class="grid">
        <thead>
          <tr><th>Name</th><th>Type</th><th>Mentor</th><th>CTC / gross</th><th>Default PAYE</th><th>Default nett</th><th>Last paid</th><th>Status</th><th></th></tr>
        </thead>
        <tbody>
          {employees.map((e) => {
            const last = lastPaid.get(e.id);
            const drift = e.status === "active" ? registerDrift(e, last) : null;
            const warn = "color:#f6c453";
            return (
            <tr id={`e-${e.id}`}>
              <td><input form="empbulk" type="text" name={`en_${e.id}`} value={e.name} style="text-align:left;width:150px" /></td>
              <td>
                <select form="empbulk" name={`et_${e.id}`} style="padding:4px 8px;font-size:12px;width:auto">
                  {EMPLOYEE_TYPES.map((t) => <option value={t} selected={e.type === t}>{TYPE_LABEL[t]}</option>)}
                </select>
              </td>
              <td><input form="empbulk" type="text" name={`em_${e.id}`} value={e.mentor ?? ""} style="text-align:left;width:100px" /></td>
              <td><input form="empbulk" type="text" inputmode="decimal" name={`ec_${e.id}`} value={e.ctc != null ? String(e.ctc) : ""} /></td>
              <td>
                {hasPaye(e.type) ? (
                  <input form="empbulk" type="text" inputmode="decimal" name={`ep_${e.id}`} value={e.paye_default ? String(e.paye_default) : ""} />
                ) : (
                  <span class="muted">n/a</span>
                )}
              </td>
              <td class="num muted">{e.ctc != null ? formatZAR(e.ctc - (hasPaye(e.type) ? e.paye_default : 0)) : "—"}</td>
              <td class="num">
                {last ? (
                  <a href={`/app/payroll/capture?metric=gross#e-${e.id}`} title="Open on the capture sheet" style="text-decoration:none">
                    <span style={drift?.gross ? warn : ""}>{formatZAR(last.gross)}</span>
                    {hasPaye(e.type) && last.paye > 0 ? <span class="cellhint" style={drift?.paye ? warn : ""}> PAYE {formatZAR(last.paye)}</span> : null}
                    <div class="cellhint">{shortLabel(last.period)}</div>
                  </a>
                ) : (
                  <span class="muted">—</span>
                )}
                {drift ? (
                  <label class="cellhint" style="display:block;margin:2px 0 0;cursor:pointer">
                    <input form="empsync" type="checkbox" name="sync" value={e.id} style="width:auto;margin:0 4px 0 0" />Sync
                  </label>
                ) : null}
                <label class="cellhint" style="display:block;margin:2px 0 0;cursor:pointer" title="Pay varies month to month — don't flag CTC against the last paid month">
                  <input form="empbulk" type="checkbox" name={`ev_${e.id}`} value="1" checked={!!e.variable_pay} style="width:auto;margin:0 4px 0 0" />Variable pay
                </label>
              </td>
              <td>
                <select form="empbulk" name={`es_${e.id}`} style="padding:4px 8px;font-size:12px;width:auto">
                  <option value="active" selected={e.status === "active"}>active</option>
                  <option value="inactive" selected={e.status === "inactive"}>inactive</option>
                </select>
                {/* Last paid month — editable, future months allowed for staff leaving later. */}
                <div class="row" style="gap:6px;align-items:center;margin-top:4px">
                  <input form="empbulk" type="text" name={`ei_${e.id}`}
                    value={e.status === "inactive" && e.inactive_date ? e.inactive_date.slice(0, 7) : ""}
                    placeholder="YYYY-MM" style="width:86px;padding:3px 6px;font-size:11px" />
                  <span class="cellhint">paid through</span>
                </div>
              </td>
              <td>
                <form method="post" action="/app/payroll/employee/delete" style="margin:0"
                  onsubmit="return confirm('Delete this employee and all their pay records?')">
                  <input type="hidden" name="id" value={e.id} />
                  <button class="btn btn-sm btn-danger" type="submit">Delete</button>
                </form>
              </td>
            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    <div class="toolbar">
      <button form="empbulk" class="btn btn-primary" type="submit">Save employees</button>
      <span class="muted" style="font-size:12px">
        Default nett = CTC − default PAYE. Monthly PAYE in the grid pre-fills from the default; per-month values always win.
      </span>
    </div>
  </div>
);
