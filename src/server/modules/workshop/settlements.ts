import { asc, eq } from 'drizzle-orm';
import { getCurrency } from '../../../shared/currencies';
import { formatDateRu } from '../../../shared/dates';
import { WORKSHOP_PAYMENT_LABELS, type WorkshopSettlementQuery } from '../../../shared/schemas/workshop';
import { pointKey, sortDeliveries, type DebtDay } from '../../../shared/workshop/settle';
import type { PointRow, UnpaidShift, WorkshopSettlement } from '../../../shared/workshop/types';
import type { Db } from '../../db/client';
import { first } from '../../db/raw';
import { companies, workshopShifts } from '../../db/schema';
import { exportFileName } from '../../http/export-name';
import { buildXlsx, type XlsxCell } from '../../http/xlsx';
import { minorToDecimal } from '../operations/journal-export';
import { loadLedger } from './ledger';
import { activeBuyer } from './payments';
import { requireWorkshop } from './scope';

export interface WorkshopSettlementsService {
  report(companyId: number, projectId: number, q: WorkshopSettlementQuery): Promise<WorkshopSettlement>;
  exportXlsx(companyId: number, projectId: number, q: WorkshopSettlementQuery): Promise<{ fileName: string; data: Buffer }>;
}

/** «Расчёты»: долг реализатора сейчас и во времени, смены, не закрытые по оплате, точки, оплаты. */
export function createWorkshopSettlements(d: { db: Db; timezone: string; now?: () => Date }): WorkshopSettlementsService {
  const { db } = d;
  const now = d.now ?? (() => new Date());

  async function report(companyId: number, projectId: number, q: WorkshopSettlementQuery): Promise<WorkshopSettlement> {
    const workshop = await requireWorkshop(db, companyId, projectId);
    const { deliveries, payments, allocation } = await loadLedger(db, projectId, d.timezone);
    const shifts = await db
      .select({ id: workshopShifts.id, labelDate: workshopShifts.labelDate, closedAt: workshopShifts.closedAt })
      .from(workshopShifts)
      .where(eq(workshopShifts.projectId, projectId))
      .orderBy(asc(workshopShifts.id));
    const shiftOf = new Map(shifts.map((s) => [s.id, s]));
    const units = sortDeliveries(deliveries).map((u) => ({ ...u, rest: allocation.byDelivery.get(u.key)!.rest }));
    const releases = units.filter((u) => u.shiftId !== null);

    // долг по дням: поставки, оплаты, поправки
    const byDay = new Map<string, Omit<DebtDay, 'balance' | 'date'>>();
    const add = (date: string, key: 'delivered' | 'paid' | 'adjusted', amount: number) => {
      const day = byDay.get(date) ?? { delivered: 0, paid: 0, adjusted: 0 };
      day[key] += amount;
      byDay.set(date, day);
    };
    for (const u of releases) add(u.date, 'delivered', u.amount);
    for (const p of payments) add(p.date, p.kind === 'adjust' ? 'adjusted' : 'paid', p.amount);
    let balance = 0;
    let opening = 0;
    const days: DebtDay[] = [];
    for (const [date, v] of [...byDay].sort(([a], [b]) => (a < b ? -1 : 1))) {
      balance += v.delivered + v.adjusted - v.paid;
      if (date < q.from) opening = balance;
      else if (date <= q.to) days.push({ date, ...v, balance });
    }
    const inPeriod = (date: string) => date >= q.from && date <= q.to;
    const money = payments.filter((p) => p.kind === 'payment' && inPeriod(p.date));
    const total = (f: (v: DebtDay) => number) => days.reduce((s, v) => s + f(v), 0);

    // смены, не закрытые по оплате, — старые первыми
    const groups = new Map<string, typeof units>();
    for (const u of units) groups.set(u.shiftId === null ? u.key : `s${u.shiftId}`, [...(groups.get(u.shiftId === null ? u.key : `s${u.shiftId}`) ?? []), u]);
    const unpaid: UnpaidShift[] = [];
    let running = 0;
    const restByShift = new Map<number, number>();
    for (const own of groups.values()) {
      const sum = (list: typeof own, f: (u: (typeof own)[number]) => number) => list.reduce((s, u) => s + f(u), 0);
      const rest = sum(own, (u) => u.rest);
      const { shiftId, date } = own[0]!;
      if (shiftId !== null) restByShift.set(shiftId, rest);
      if (rest === 0) continue;
      running += rest;
      const points = new Map<string | null, typeof own>();
      for (const u of own) points.set(pointKey(u.who), [...(points.get(pointKey(u.who)) ?? []), u]);
      const line = (list: typeof own) => ({ delivered: sum(list, (u) => u.amount), paid: sum(list, (u) => u.amount - u.rest), rest: sum(list, (u) => u.rest) });
      unpaid.push({
        shiftId,
        date,
        closed: shiftId === null || shiftOf.get(shiftId)!.closedAt !== null,
        ...line(own),
        running,
        points: shiftId === null ? [] : [...points.values()].map((list) => ({ who: list.at(-1)!.who, ...line(list) })),
      });
    }

    // точки: для подсчёта недосдачи
    const points = new Map<string | null, PointRow>();
    const point = (who: string | null): PointRow => {
      const key = pointKey(who);
      const row = points.get(key) ?? { who: null, delivered: 0, paidSelf: 0, rest: 0, restTotal: 0 };
      row.who = key === null ? null : who!.trim();
      points.set(key, row);
      return row;
    };
    for (const u of releases) {
      const row = point(u.who);
      row.restTotal += u.rest;
      if (inPeriod(u.date)) {
        row.delivered += u.amount;
        row.rest += u.rest;
      }
    }
    for (const p of money) if (pointKey(p.who) !== null) point(p.who).paidSelf += p.amount;
    const named = [...points.values()];

    return {
      payer: (await activeBuyer(db, companyId, workshop))?.name ?? null,
      debt: balance,
      period: {
        from: q.from,
        to: q.to,
        opening,
        delivered: total((v) => v.delivered),
        kaspi: money.reduce((s, p) => s + (p.method === 'kaspi' ? p.amount : 0), 0),
        cash: money.reduce((s, p) => s + (p.method === 'cash' ? p.amount : 0), 0),
        adjusted: total((v) => v.adjusted),
        closing: days.at(-1)?.balance ?? opening,
      },
      unpaid,
      points: named.filter((p) => p.delivered !== 0 || p.paidSelf !== 0 || p.restTotal !== 0).sort((a, b) => b.restTotal - a.restTotal || b.delivered - a.delivered),
      days,
      rows: payments
        .filter((p) => inPeriod(p.date))
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id))
        .map((p) => ({ ...p, covered: (allocation.byCredit.get(p.id) ?? []).map((c) => ({ ...c, date: c.shiftId === null ? null : shiftOf.get(c.shiftId)!.labelDate })) })),
      names: named.flatMap((p) => (p.who === null ? [] : [p.who])).sort((a, b) => a.localeCompare(b, 'ru')),
      shifts: [...shifts].reverse().slice(0, 200).map((s) => ({ id: s.id, labelDate: s.labelDate, rest: restByShift.get(s.id) ?? 0 })),
    };
  }

  return {
    report,

    async exportXlsx(companyId, projectId, q) {
      const workshop = await requireWorkshop(db, companyId, projectId);
      const r = await report(companyId, projectId, q);
      const company = (await first(db.select().from(companies).where(eq(companies.id, companyId))))!;
      const units = getCurrency(company.baseCurrency).minorUnits;
      const text = (value: string, bold = false): XlsxCell => ({ kind: 'text', value, bold });
      const money = (v: number): XlsxCell => ({ kind: 'number', value: minorToDecimal(v, units), decimals: units });
      const columns = (titles: string[]) => titles.map((header, i) => ({ header, width: i === 0 ? 28 : 18 }));
      const preamble: XlsxCell[][] = [[text(`Цех: ${workshop.name}`, true)], [text(`Период: ${formatDateRu(q.from)} – ${formatDateRu(q.to)}`)], [text('Долг сейчас'), money(r.debt)]];
      const what = (shiftId: number | null, date: string | null) => (shiftId === null ? 'Долг на начало' : formatDateRu(date!));
      const data = buildXlsx(
        [
          { name: 'Не закрыты по оплате', columns: columns(['Смена', 'Точка', 'Поставлено', 'Оплачено', 'Осталось']), rows: r.unpaid.flatMap((s): XlsxCell[][] => (s.points.length ? s.points : [{ who: null, ...s }]).map((p) => [text(what(s.shiftId, s.date)), text(s.shiftId === null ? '' : (p.who ?? 'Без имени')), money(p.delivered), money(p.paid), money(p.rest)])), preamble },
          { name: 'По точкам', columns: columns(['Точка', 'Забрали', 'Сами оплатили', 'Осталось за период', 'Должны всего']), rows: r.points.map((p): XlsxCell[] => [text(p.who ?? 'Без имени'), money(p.delivered), money(p.paidSelf), money(p.rest), money(p.restTotal)]) },
          {
            name: 'Долг по дням',
            columns: columns(['День', 'Поставлено', 'Оплачено', 'Поправки', 'Долг на конец']),
            rows: [[text('На начало'), null, null, null, money(r.period.opening)], ...r.days.map((v): XlsxCell[] => [text(formatDateRu(v.date)), money(v.delivered), money(v.paid), money(v.adjusted), money(v.balance)])],
          },
          {
            name: 'Оплаты',
            columns: columns(['Дата', 'Сумма', 'Чем', 'От кого', 'Что закрыла', 'Комментарий']),
            rows: r.rows.map((p): XlsxCell[] => [text(formatDateRu(p.date)), money(p.amount), text(p.method ? WORKSHOP_PAYMENT_LABELS[p.method] : 'Поправка долга'), text(p.kind === 'adjust' ? '' : (p.who ?? 'Общая оплата')), text(p.covered.map((c) => what(c.shiftId, c.date)).join(', ')), text(p.comment ?? '')]),
          },
        ],
        { strings: 'shared' },
      );
      return { fileName: exportFileName(company.name, `Расчёты ${workshop.name}`, now(), d.timezone), data };
    },
  };
}
