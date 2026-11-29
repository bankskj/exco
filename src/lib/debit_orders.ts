// Debit-order calendar: when each fixed monthly debit actually leaves the
// bank in a given month, and the balance needed to meet them.

export type DebitOrder = {
  id: string;
  name: string;
  narration: string | null;
  day: number; // 1–31, 31 = last day of the month
  amount: number;
  category: string | null;
  active: number;
  notes: string | null;
};

export type DebitItem = DebitOrder & {
  nominal: string; // YYYY-MM-DD the day falls on before bank-day rules
  date: string; // YYYY-MM-DD expected to leave the bank
  moved: boolean;
  cumulative: number; // total debits for the month up to and including this one
  remaining: number; // this debit plus everything after it in the month
  done: boolean; // date before today
};

export type DebitWeek = {
  label: string; // "1–7 Dec"
  start: string;
  end: string;
  count: number;
  total: number;
  cumulative: number;
  neededAtStart: number; // all debits from this week to month end
  bankAfter: number | null; // modelled bank after this week's debits (current month only)
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m0: number, d: number) => new Date(Date.UTC(y, m0, d));

/** Easter Sunday (Gregorian, anonymous algorithm). */
function easter(y: number): Date {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(y, month - 1, day);
}

/** South African public holidays for a year (Sunday holidays move to Monday). */
export function saHolidays(y: number): Set<string> {
  const fixed: [number, number][] = [[1, 1], [3, 21], [4, 27], [5, 1], [6, 16], [8, 9], [9, 24], [12, 16], [12, 25], [12, 26]];
  const out = new Set<string>();
  for (const [m, d] of fixed) {
    const dt = utc(y, m - 1, d);
    out.add(iso(dt));
    if (dt.getUTCDay() === 0) out.add(iso(utc(y, m - 1, d + 1)));
  }
  const e = easter(y);
  out.add(iso(utc(y, e.getUTCMonth(), e.getUTCDate() - 2))); // Good Friday
  out.add(iso(utc(y, e.getUTCMonth(), e.getUTCDate() + 1))); // Family Day
  return out;
}

/**
 * Date a debit order runs in `month` (YYYY-MM). Days past month end use the
 * last day. A Sunday or public holiday moves to the next day that is neither;
 * if that would spill into next month it moves back instead. Saturdays stand:
 * FNB runs magtape debits on Saturdays.
 */
export function debitDate(day: number, month: string): { nominal: string; date: string } {
  const [y, m] = month.split("-").map(Number);
  const last = utc(y, m, 0).getUTCDate();
  const nominal = utc(y, m - 1, Math.min(Math.max(1, day), last));
  const hol = saHolidays(y);
  const closed = (d: Date) => d.getUTCDay() === 0 || hol.has(iso(d));
  let d = new Date(nominal);
  while (closed(d)) d = utc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  if (d.getUTCMonth() !== m - 1) {
    d = new Date(nominal);
    while (closed(d)) d = utc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - 1);
  }
  return { nominal: iso(nominal), date: iso(d) };
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Lay a month's debit orders out by date with cumulative and remaining
 * totals, and group them into weeks (Mon–Sun, clipped to the month).
 * `bank` is today's modelled balance; it is only applied when `month` is the
 * current month, to show what's left after the debits still to come.
 */
export function buildDebitMonth(orders: DebitOrder[], month: string, today: string, bank: number | null) {
  const placed = orders
    .filter((o) => o.active && o.amount > 0)
    .map((o) => ({ ...o, ...debitDate(o.day, month) }))
    .sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
  const total = placed.reduce((s, o) => s + o.amount, 0);
  let cum = 0;
  const items: DebitItem[] = placed.map((o) => {
    const remaining = total - cum;
    cum += o.amount;
    return { ...o, moved: o.date !== o.nominal, cumulative: cum, remaining, done: o.date < today };
  });

  const isCurrent = today.slice(0, 7) === month;
  const stillToGo = items.filter((i) => !i.done).reduce((s, i) => s + i.amount, 0);
  const [y, m] = month.split("-").map(Number);
  const last = utc(y, m, 0).getUTCDate();
  const weeks: DebitWeek[] = [];
  let startDay = 1, wcum = 0, bankRun = isCurrent && bank != null ? bank : null;
  while (startDay <= last) {
    const dow = utc(y, m - 1, startDay).getUTCDay(); // 0 Sun
    const endDay = Math.min(last, startDay + ((7 - dow) % 7)); // through Sunday
    const start = iso(utc(y, m - 1, startDay)), end = iso(utc(y, m - 1, endDay));
    const inWeek = items.filter((i) => i.date >= start && i.date <= end);
    const wTotal = inWeek.reduce((s, i) => s + i.amount, 0);
    const neededAtStart = total - wcum;
    wcum += wTotal;
    if (bankRun != null) bankRun -= inWeek.filter((i) => !i.done).reduce((s, i) => s + i.amount, 0);
    weeks.push({
      label: startDay === endDay ? `${startDay} ${MON[m - 1]}` : `${startDay}–${endDay} ${MON[m - 1]}`,
      start, end, count: inWeek.length, total: wTotal, cumulative: wcum, neededAtStart,
      bankAfter: bankRun != null && end >= today ? bankRun : null,
    });
    startDay = endDay + 1;
  }
  return { items, weeks, total, stillToGo, isCurrent, bankAfterAll: isCurrent && bank != null ? bank - stillToGo : null };
}
