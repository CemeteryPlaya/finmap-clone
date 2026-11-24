/**
 * Расчёты с реализатором (спецификация 2026-11-24-workshop-settlements): какие поставки закрыты какими оплатами. Ничего не
 * хранится — распределение считается из отпусков и оплат заново, поэтому всегда сходится с ними.
 */

/** Что должны оплатить: отпуск смены или поправка «долг на начало» (shiftId = null). */
export interface Delivery {
  key: string;
  shiftId: number | null;
  moveId: number | null;
  who: string | null;
  date: string;
  amount: number;
}

export type PayMethod = 'kaspi' | 'cash' | 'adjust';

/** Чем гасят: оплата или списание поправкой. */
export interface Credit {
  id: number;
  method: PayMethod;
  who: string | null;
  moveId: number | null;
  shiftIds: readonly number[];
  date: string;
  amount: number;
}

export interface Covered {
  kaspi: number;
  cash: number;
  adjust: number;
  /** Не оплачено. */
  rest: number;
}

export interface Allocation {
  byDelivery: Map<string, Covered>;
  /** Оплата → смены, которые она закрыла (shiftId null — поправка «долг на начало»), по порядку. */
  byCredit: Map<number, { shiftId: number | null; amount: number }[]>;
  /** Заплачено больше, чем поставлено. */
  advance: number;
}

/** Имя точки для сравнения: регистр и пробелы по краям не важны. */
export const pointKey = (who: string | null) => (who === null ? null : who.trim().toLocaleLowerCase('ru') || null);

const byDate = <T extends { date: string }>(a: T, b: T) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/** Поставки — в порядке гашения: сначала старые; поправка раньше отпусков того же дня. */
export function sortDeliveries(list: readonly Delivery[]): Delivery[] {
  return [...list].sort((a, b) => byDate(a, b) || (a.shiftId ?? 0) - (b.shiftId ?? 0) || (a.moveId ?? 0) - (b.moveId ?? 0));
}

/**
 * 1) оплата отпуска — в него; 2) оплата за смены — в эти смены, сначала своей точке; 3) оплата точки без смен — в её отпуски,
 * старые первыми; 4) остальное — в старые поставки первыми. Лишнее — аванс.
 */
export function allocate(deliveries: readonly Delivery[], credits: readonly Credit[]): Allocation {
  const units = sortDeliveries(deliveries);
  const byDelivery = new Map<string, Covered>(units.map((u) => [u.key, { kaspi: 0, cash: 0, adjust: 0, rest: u.amount }]));
  const pays = [...credits].sort((a, b) => byDate(a, b) || a.id - b.id).map((c) => ({ c, left: c.amount }));
  const parts = new Map<number, Map<number | null, number>>();

  const spend = (p: (typeof pays)[number], fits: (u: Delivery) => boolean) => {
    if (p.left <= 0) return;
    for (const u of units) {
      if (p.left <= 0) return;
      const cov = byDelivery.get(u.key)!;
      if (cov.rest <= 0 || !fits(u)) continue;
      const take = Math.min(cov.rest, p.left);
      cov.rest -= take;
      cov[p.c.method] += take;
      p.left -= take;
      const own = parts.get(p.c.id) ?? new Map<number | null, number>();
      own.set(u.shiftId, (own.get(u.shiftId) ?? 0) + take);
      parts.set(p.c.id, own);
    }
  };
  for (const p of pays) if (p.c.moveId !== null) spend(p, (u) => u.moveId === p.c.moveId);
  for (const p of pays) {
    if (p.c.shiftIds.length === 0) continue;
    const shifts = new Set(p.c.shiftIds);
    const who = pointKey(p.c.who);
    if (who !== null) spend(p, (u) => u.shiftId !== null && shifts.has(u.shiftId) && pointKey(u.who) === who);
    spend(p, (u) => u.shiftId !== null && shifts.has(u.shiftId));
  }
  for (const p of pays) {
    const who = pointKey(p.c.who);
    if (who !== null) spend(p, (u) => pointKey(u.who) === who);
  }
  for (const p of pays) spend(p, () => true);

  return {
    byDelivery,
    byCredit: new Map([...parts].map(([id, m]) => [id, [...m].map(([shiftId, amount]) => ({ shiftId, amount }))])),
    advance: pays.reduce((s, p) => s + p.left, 0),
  };
}

/** Шаг таблицы «Долг по времени». */
export const DEBT_STEPS = ['day', 'week', 'month'] as const;
export type DebtStep = (typeof DEBT_STEPS)[number];

export interface DebtDay {
  date: string;
  delivered: number;
  paid: number;
  /** Поправки со знаком. */
  adjusted: number;
  /** Долг на конец дня. */
  balance: number;
}

/** Понедельник недели даты. */
function monday(date: string): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

/** Дни с движением → строки по шагу; `date` — первый день шага. */
export function groupDebt(days: readonly DebtDay[], step: DebtStep): DebtDay[] {
  const out: DebtDay[] = [];
  for (const d of days) {
    const date = step === 'day' ? d.date : step === 'week' ? monday(d.date) : `${d.date.slice(0, 7)}-01`;
    const last = out.at(-1);
    if (last && last.date === date) {
      last.delivered += d.delivered;
      last.paid += d.paid;
      last.adjusted += d.adjusted;
      last.balance = d.balance;
    } else out.push({ ...d, date });
  }
  return out;
}
