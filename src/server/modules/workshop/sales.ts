import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { previousRange } from '../../../shared/club-analytics/columns';
import { getCurrency } from '../../../shared/currencies';
import { formatDateRu, todayInTimezone } from '../../../shared/dates';
import type { WorkshopSalesQuery, WorkshopSalesRowsQuery } from '../../../shared/schemas/workshop';
import { qtyInputText } from '../../../shared/stock-qty';
import { roundDiv } from '../../../shared/workshop/cost';
import type { SalesBuyer, SalesLine, SalesRow, WorkshopSales } from '../../../shared/workshop/types';
import type { Db } from '../../db/client';
import { first, rows } from '../../db/raw';
import { companies, stockItems, workshopProducts } from '../../db/schema';
import { AppError } from '../../errors';
import { exportFileName } from '../../http/export-name';
import { buildXlsx, type XlsxCell } from '../../http/xlsx';
import { minorToDecimal } from '../operations/journal-export';
import { listWorkshops, type Workshop } from './scope';

export interface WorkshopSalesService {
  report(companyId: number, q: WorkshopSalesQuery): Promise<WorkshopSales>;
  rows(companyId: number, q: WorkshopSalesRowsQuery): Promise<{ items: SalesLine[]; nextCursor: number | null }>;
  exportXlsx(companyId: number, q: WorkshopSalesQuery): Promise<{ fileName: string; data: Buffer }>;
}

const PAGE = 50;
const sum = <X>(list: readonly X[], f: (x: X) => number) => list.reduce((s, x) => s + f(x), 0);
const ratio = (a: number, b: number): number | null => (b === 0 ? null : roundDiv(BigInt(a), BigInt(b)));
const distinct = (list: readonly SalesLine[]) => new Set(list.map((l) => l.moveId)).size;

/** Строки по ключу — одним проходом: за годы их десятки тысяч. */
function groupBy<X, K>(list: readonly X[], key: (x: X) => K): Map<K, X[]> {
  const out = new Map<K, X[]>();
  for (const x of list) {
    const k = key(x);
    const own = out.get(k);
    if (own) own.push(x);
    else out.set(k, [x]);
  }
  return out;
}

/**
 * «Продажи изделий» («Аналитика»): строки отпусков закрытых смен за период по дате смены — те же смены и суммы, что у
 * «Отчётов» цеха за период. «За раз» — сколько пачек изделия забрали одним отпуском.
 */
export function createWorkshopSales(d: { db: Db; timezone: string; now?: () => Date }): WorkshopSalesService {
  const { db } = d;
  const now = d.now ?? (() => new Date());

  async function picked(companyId: number, workshop: number | undefined): Promise<Workshop[]> {
    const all = await listWorkshops(db, companyId);
    if (workshop === undefined) return all;
    const found = all.filter((w) => w.projectId === workshop);
    if (found.length === 0) throw new AppError(404, 'NOT_FOUND', 'Цех не найден');
    return found;
  }

  const inPeriod = (list: readonly Workshop[], from: string, to: string): SQL =>
    sql`s.project_id IN (${sql.join([...list.map((w) => sql`${w.projectId}`), sql`-1`], sql`, `)}) AND s.label_date >= ${from} AND s.label_date <= ${to}`;

  /** Строки отпусков, новые сверху. */
  async function lines(list: readonly Workshop[], from: string, to: string, product?: number): Promise<SalesLine[]> {
    const found = await rows<SalesLine>(
      db,
      sql`
      SELECT m.id AS moveId, s.id AS shiftId, s.project_id AS projectId, s.label_date AS labelDate, m.at AS at, m.who AS who,
             l.item_id AS productId, l.qty AS qty, l.amount AS amount
        FROM workshop_moves m
        JOIN workshop_shifts s ON s.id = m.shift_id
        JOIN stock_doc_lines l ON l.doc_id = m.doc_id
       WHERE m.kind = 'release' AND s.closed_at IS NOT NULL AND ${inPeriod(list, from, to)}
         ${product === undefined ? sql`` : sql`AND l.item_id = ${product}`}
       ORDER BY s.label_date DESC, m.at DESC, m.id DESC, l.position`,
    );
    return found.map((l) => ({ ...l, qty: Number(l.qty), amount: Number(l.amount ?? 0) }));
  }

  async function build(companyId: number, q: WorkshopSalesQuery) {
    const workshops = await picked(companyId, q.workshop);
    const range = previousRange(q.from, q.to, todayInTimezone(d.timezone, now()));
    const list = await lines(workshops, q.from, q.to);
    const before = await lines(workshops, range.from, range.to);
    const shifts = await rows<{ id: number; projectId: number; labelDate: string; closedAt: string | null }>(
      db,
      sql`SELECT s.id AS id, s.project_id AS projectId, s.label_date AS labelDate, s.closed_at AS closedAt FROM workshop_shifts s WHERE ${inPeriod(workshops, q.from, q.to)} ORDER BY s.id`,
    );
    const closed = shifts.filter((s) => s.closedAt !== null);
    const returns = await rows<{ productId: number; reason: string; qty: number }>(
      db,
      sql`SELECT m.product_id AS productId, m.reason AS reason, SUM(m.returned_qty) AS qty
            FROM workshop_moves m JOIN workshop_shifts s ON s.id = m.shift_id
           WHERE m.kind = 'return' AND s.closed_at IS NOT NULL AND ${inPeriod(workshops, q.from, q.to)}
           GROUP BY m.product_id, m.reason`,
    );
    const products = await db
      .select({ productId: workshopProducts.itemId, projectId: workshopProducts.projectId, packNote: workshopProducts.packNote, name: stockItems.name, archivedAt: stockItems.archivedAt })
      .from(workshopProducts)
      .innerJoin(stockItems, eq(stockItems.id, workshopProducts.itemId))
      .where(and(eq(stockItems.companyId, companyId), inArray(workshopProducts.projectId, [...workshops.map((w) => w.projectId), -1])))
      .orderBy(asc(stockItems.nameKey), asc(stockItems.id));
    const revenue = sum(list, (l) => l.amount);
    const packs = sum(list, (l) => l.qty);
    const byProduct = groupBy(list, (l) => l.productId);
    const beforeByProduct = groupBy(before, (l) => l.productId);
    const out: SalesRow[] = [];
    for (const p of products) {
      const own = byProduct.get(p.productId) ?? [];
      const back = returns.filter((r) => r.productId === p.productId);
      const returned = sum(back, (r) => Number(r.qty));
      const prevPacks = sum(beforeByProduct.get(p.productId) ?? [], (l) => l.qty);
      // архивное изделие — только со своими числами
      if (p.archivedAt !== null && own.length === 0 && returned === 0 && prevPacks === 0) continue;
      const total = sum(own, (l) => l.qty);
      const amount = sum(own, (l) => l.amount);
      const times = distinct(own);
      out.push({
        productId: p.productId,
        projectId: p.projectId,
        name: p.name,
        packNote: p.packNote,
        archived: p.archivedAt !== null,
        packs: total,
        prevPacks,
        revenue: amount,
        shareBp: revenue === 0 ? null : roundDiv(BigInt(amount) * 10_000n, BigInt(revenue)),
        sales: times,
        avg: ratio(total, times),
        min: own.length === 0 ? null : own.reduce((m, l) => Math.min(m, l.qty), Infinity),
        max: own.length === 0 ? null : own.reduce((m, l) => Math.max(m, l.qty), 0),
        perShift: ratio(total, closed.filter((s) => s.projectId === p.projectId).length),
        returned,
        defect: sum(back.filter((r) => r.reason === 'defect'), (r) => Number(r.qty)),
      });
    }
    out.sort((a, b) => b.packs - a.packs || b.revenue - a.revenue);
    // имя — без учёта регистра, в написании первого отпуска периода (строки — новые сверху)
    const buyers: SalesBuyer[] = [...groupBy(list, (l) => (l.who === null ? null : l.who.toLocaleLowerCase('ru'))).values()].map((own) => ({
      who: own.at(-1)!.who,
      sales: distinct(own),
      packs: sum(own, (l) => l.qty),
      revenue: sum(own, (l) => l.amount),
    }));
    buyers.sort((a, b) => b.revenue - a.revenue);
    const times = distinct(list);
    const report: WorkshopSales = {
      rows: out,
      buyers,
      totals: { packs, revenue, sales: times, shifts: closed.length, avgPacks: ratio(packs, times), avgRevenue: ratio(revenue, times) },
      prev: { ...range, packs: sum(before, (l) => l.qty), revenue: sum(before, (l) => l.amount), sales: distinct(before) },
      openShifts: shifts.filter((s) => s.closedAt === null).map(({ closedAt: _c, ...s }) => s),
    };
    return { workshops, list, report };
  }

  return {
    report: async (companyId, q) => (await build(companyId, q)).report,

    async rows(companyId, q) {
      const list = await lines(await picked(companyId, q.workshop), q.from, q.to, q.product);
      const end = q.cursor + PAGE;
      return { items: list.slice(q.cursor, end), nextCursor: end < list.length ? end : null };
    },

    async exportXlsx(companyId, q) {
      const { report, list, workshops } = await build(companyId, q);
      const company = (await first(db.select().from(companies).where(eq(companies.id, companyId))))!;
      const units = getCurrency(company.baseCurrency).minorUnits;
      const text = (value: string, bold = false): XlsxCell => ({ kind: 'text', value, bold });
      const money = (v: number): XlsxCell => ({ kind: 'number', value: minorToDecimal(v, units), decimals: units });
      const number = (v: number): XlsxCell => ({ kind: 'number', value: String(v), decimals: 0 });
      const qty = (v: number | null): XlsxCell => (v === null ? null : { kind: 'number', value: qtyInputText(v).replace(',', '.'), decimals: 3 });
      const pct = (bp: number | null): XlsxCell => (bp === null ? null : { kind: 'number', value: (bp / 100).toFixed(2), decimals: 2 });
      const columns = (headers: string[]) => headers.map((header, i) => ({ header, width: i === 0 ? 32 : 16 }));
      const name = new Map(report.rows.map((r) => [r.productId, r.name]));
      const data = buildXlsx(
        [
          {
            name: 'Изделия',
            columns: columns(['Изделие', 'Продано, пачек', 'Прошлый период, пачек', 'Продано на', 'Доля, %', 'Отпусков', 'В среднем за раз', 'Меньше всего за раз', 'Больше всего за раз', 'В среднем за смену', 'Вернули', 'Из них брак']),
            rows: report.rows.map((r): XlsxCell[] => [text(r.name), qty(r.packs), qty(r.prevPacks), money(r.revenue), pct(r.shareBp), number(r.sales), qty(r.avg), qty(r.min), qty(r.max), qty(r.perShift), qty(r.returned), qty(r.defect)]),
            preamble: [
              [text(q.workshop === undefined ? 'Продажи изделий' : `Продажи изделий: ${workshops[0]!.name}`, true)],
              [text(`Период: ${formatDateRu(q.from)} – ${formatDateRu(q.to)}, закрытых смен: ${report.totals.shifts}`)],
            ],
          },
          { name: 'Кому', columns: columns(['Кому', 'Отпусков', 'Пачек', 'Продано на']), rows: report.buyers.map((b): XlsxCell[] => [text(b.who ?? 'Без имени'), number(b.sales), qty(b.packs), money(b.revenue)]) },
          { name: 'Отпуски', columns: columns(['Изделие', 'Смена', 'Кому', 'Пачек', 'Сумма']), rows: list.map((l): XlsxCell[] => [text(name.get(l.productId) ?? ''), text(formatDateRu(l.labelDate)), text(l.who ?? ''), qty(l.qty), money(l.amount)]) },
        ],
        { strings: 'shared' },
      );
      return { fileName: exportFileName(company.name, 'Продажи изделий', now(), d.timezone), data };
    },
  };
}
