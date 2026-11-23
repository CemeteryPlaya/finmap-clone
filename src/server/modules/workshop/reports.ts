import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { getCurrency } from '../../../shared/currencies';
import { formatDateRu } from '../../../shared/dates';
import { minorToDecimal } from '../operations/journal-export';
import type { WorkshopReportQuery } from '../../../shared/schemas/workshop';
import { formatQty, QTY_SCALE, type StockUnit } from '../../../shared/stock-qty';
import { materialCost, packCost, roundDiv, saleOf, shares, totalCost, type CostTotals, type PackCost, type Shares } from '../../../shared/workshop/cost';
import { deviationBp, outOfTolerance } from '../../../shared/workshop/shift';
import type { Db, Executor } from '../../db/client';
import { first, rows } from '../../db/raw';
import { companies, workshopOutputs, workshopShifts } from '../../db/schema';
import { exportFileName } from '../../http/export-name';
import { buildXlsx, type XlsxCell } from '../../http/xlsx';
import { balanceNow, requireShift } from './core';
import type { LastPrice } from './prices';
import type { ProductDto, WorkshopProductsService } from './products';
import { requireWorkshop, type Workshop } from './scope';
import type { ShiftDto, WorkshopShiftsService } from './shifts';

const ZERO: CostTotals = { materials: 0, wage: 0, overhead: 0, tax: 0 };
const add = (a: CostTotals, b: CostTotals): CostTotals => ({ materials: a.materials + b.materials, wage: a.wage + b.wage, overhead: a.overhead + b.overhead, tax: a.tax + b.tax });
/** Полная себестоимость остатка — без налога: он возникает с продажи (§8). */
const withoutTax = (t: CostTotals) => totalCost(t) - t.tax;

export interface ReportProduct {
  productId: number;
  name: string;
  packNote: string | null;
  baseLabel: string;
  bases: number;
  packs: number;
  norm: number;
  deviationBp: number | null;
  outOfTolerance: boolean;
  cost: CostTotals;
  /** Факт на пачку; выпуска не было — null. */
  pack: PackCost | null;
  shares: Shares | null;
  /** План на пачку по рецептуре сейчас. */
  plan: PackCost | null;
  target: Shares | null;
  released: number;
  revenue: number;
  replaced: number;
  internal: number;
}

export interface WorkshopReport {
  shifts: { id: number; labelDate: string; closedAt: string | null }[];
  baked: CostTotals & { total: number; packs: number };
  sold: { revenue: number; packs: number; kaspi: number; cash: number; later: number; /** Налог с продаж Kaspi (§5). */ tax: number };
  returns: { returned: number; replaced: number; cost: number };
  internal: { packs: number; cost: number };
  products: ReportProduct[];
  stock: BalanceTotals;
}

export interface BalanceTotals {
  /** Материалы по закупу (партии). */
  materials: number;
  packs: number;
  /** Продукция по полной себестоимости без налога. */
  products: number;
  /** Продукция по цене продажи. */
  productsSale: number;
}

export interface WorkshopBalance {
  materials: { itemId: number; name: string; unit: StockUnit; qty: number; last: LastPrice | null; /** Сколько заплачено за остаток. */ value: number; /** Остаток по последней цене. */ lastValue: number }[];
  products: { itemId: number; name: string; packNote: string | null; packs: number; price: number; /** Полная себестоимость без налога. */ full: number; sale: number }[];
  totals: BalanceTotals;
}

export interface WorkshopReportsService {
  report(companyId: number, projectId: number, q: WorkshopReportQuery): Promise<WorkshopReport>;
  balance(companyId: number, projectId: number): Promise<WorkshopBalance>;
  exportXlsx(companyId: number, projectId: number, q: WorkshopReportQuery): Promise<{ fileName: string; data: Buffer }>;
}

/** Полная себестоимость пачек по сменам: `cost` — сумма выпуска `packs` пачек. */
export interface Layer {
  packs: number;
  cost: number;
}

/** Остаток состоит из последних выпусков (первым пришёл — первым ушёл): слои — от новых к старым. */
export function fullCostOf(left: number, layers: readonly Layer[]): number {
  let rest = left;
  let sum = 0;
  for (const l of layers) {
    if (rest <= 0) break;
    const take = Math.min(rest, l.packs);
    if (l.packs > 0) sum += roundDiv(BigInt(l.cost) * BigInt(take), BigInt(l.packs));
    rest -= take;
  }
  return sum;
}

export function createWorkshopReports(d: { db: Db; products: WorkshopProductsService; shifts: WorkshopShiftsService; timezone: string; now?: () => Date }): WorkshopReportsService {
  const { db, products, shifts } = d;
  const now = d.now ?? (() => new Date());

  async function picked(companyId: number, projectId: number, q: WorkshopReportQuery): Promise<ShiftDto[]> {
    if (q.shift !== undefined) {
      await requireShift(db, projectId, q.shift);
      return [await shifts.get(companyId, projectId, q.shift)];
    }
    const ids = await db
      .select({ id: workshopShifts.id })
      .from(workshopShifts)
      .where(and(eq(workshopShifts.projectId, projectId), isNotNull(workshopShifts.closedAt), gte(workshopShifts.labelDate, q.from!), lte(workshopShifts.labelDate, q.to!)))
      .orderBy(asc(workshopShifts.labelDate), asc(workshopShifts.id));
    const out: ShiftDto[] = [];
    for (const { id } of ids) out.push(await shifts.get(companyId, projectId, id));
    return out;
  }

  /** Выпуски изделий от новых к старым; у открытой смены — живые суммы. */
  async function layersOf(ex: Executor, workshop: Workshop, live: ShiftDto | null, productIds: readonly number[]): Promise<Map<number, Layer[]>> {
    const list = await ex
      .select({ o: workshopOutputs })
      .from(workshopOutputs)
      .innerJoin(workshopShifts, eq(workshopShifts.id, workshopOutputs.shiftId))
      .where(and(eq(workshopShifts.projectId, workshop.projectId), inArray(workshopOutputs.productId, [...productIds, -1])))
      .orderBy(desc(workshopShifts.id));
    const out = new Map<number, Layer[]>();
    for (const { o } of list) {
      const fixed = o.materials !== null;
      const cost = fixed ? o.materials! + o.wage! + o.overhead! : live && live.id === o.shiftId ? withoutTax(live.rows.find((r) => r.productId === o.productId)?.cost ?? ZERO) : 0;
      out.set(o.productId, [...(out.get(o.productId) ?? []), { packs: o.packs, cost }]);
    }
    return out;
  }

  async function openShift(companyId: number, projectId: number): Promise<ShiftDto | null> {
    const latest = (await shifts.list(companyId, projectId, 1))[0];
    return latest && latest.closedAt === null ? shifts.get(companyId, projectId, latest.id) : null;
  }

  async function balanceOf(companyId: number, workshop: Workshop, all: readonly ProductDto[]): Promise<WorkshopBalance> {
    const qty = await balanceNow(db, workshop.warehouseId);
    const values = new Map(
      (
        await rows<{ itemId: number; value: number }>(db, sql`SELECT item_id AS itemId, SUM(cost_left) AS value FROM stock_batches WHERE warehouse_id = ${workshop.warehouseId} GROUP BY item_id`)
      ).map((r) => [Number(r.itemId), Number(r.value)]),
    );
    const layers = await layersOf(db, workshop, await openShift(companyId, workshop.projectId), all.map((p) => p.itemId));
    const materials = (await products.materials(companyId))
      .filter((m) => !m.archivedAt || (qty.get(m.itemId) ?? 0) !== 0)
      .map((m) => {
        const q = qty.get(m.itemId) ?? 0;
        return { itemId: m.itemId, name: m.name, unit: m.unit, qty: q, last: m.last, value: values.get(m.itemId) ?? 0, lastValue: materialCost(Math.max(q, 0), m.last) };
      });
    const packs = all
      .filter((p) => !p.archivedAt || (qty.get(p.itemId) ?? 0) !== 0)
      .map((p) => {
        const left = qty.get(p.itemId) ?? 0;
        return { itemId: p.itemId, name: p.name, packNote: p.packNote, packs: left, price: p.price, full: fullCostOf(left, layers.get(p.itemId) ?? []), sale: saleOf(p.price, Math.max(left, 0)) };
      });
    const sum = (f: (p: (typeof packs)[number]) => number) => packs.reduce((s, p) => s + f(p), 0);
    return { materials, products: packs, totals: { materials: materials.reduce((s, m) => s + m.value, 0), packs: sum((p) => p.packs), products: sum((p) => p.full), productsSale: sum((p) => p.sale) } };
  }

  async function build(companyId: number, projectId: number, q: WorkshopReportQuery): Promise<WorkshopReport> {
    const workshop = await requireWorkshop(db, companyId, projectId);
    const list = await picked(companyId, projectId, q);
    const all = await products.list(companyId, projectId);
    const layers = await layersOf(db, workshop, await openShift(companyId, projectId), all.map((p) => p.itemId));
    /** Цена пачки в отходах: последний выпуск изделия. */
    const unit = (id: number, packs: number) => {
      const last = (layers.get(id) ?? []).find((l) => l.packs > 0);
      return last ? roundDiv(BigInt(last.cost) * BigInt(packs), BigInt(last.packs)) : 0;
    };
    const out: ReportProduct[] = [];
    for (const p of all) {
      const own = list.flatMap((s) => s.rows.filter((r) => r.productId === p.itemId));
      const cost = own.reduce((c, r) => add(c, r.cost), ZERO);
      const sum = (f: (r: (typeof own)[number]) => number) => own.reduce((s, r) => s + f(r), 0);
      const packs = sum((r) => r.output ?? 0);
      const [released, replaced, internal] = [sum((r) => r.released), sum((r) => r.replaced), sum((r) => r.internal)];
      const bases = sum((r) => r.bases);
      if (packs === 0 && released === 0 && replaced === 0 && internal === 0 && bases === 0) continue;
      const norm = sum((r) => r.norm);
      // цена периода — средневзвешенная по выпуску
      const price = packs > 0 ? roundDiv(BigInt(own.reduce((s, r) => s + saleOf(r.price, r.output ?? 0), 0)) * BigInt(QTY_SCALE), BigInt(packs)) : p.price;
      const pack = packCost(cost, packs, price);
      const deviation = bases > 0 ? deviationBp(packs, norm) : null;
      out.push({
        productId: p.itemId,
        name: p.name,
        packNote: p.packNote,
        baseLabel: p.baseLabel,
        bases,
        packs,
        norm,
        deviationBp: deviation,
        outOfTolerance: outOfTolerance(deviation, p.toleranceBp),
        cost,
        pack,
        shares: pack ? shares(pack) : null,
        plan: p.plan,
        target: p.target,
        released,
        revenue: sum((r) => r.revenue),
        replaced,
        internal,
      });
    }
    const baked = out.reduce((c, p) => add(c, p.cost), ZERO);
    const moves = list.flatMap((s) => s.moves.map((m) => ({ ...m, paidBy: s.postings.find((x) => x.moveId === m.id && !x.deleted)?.payment ?? null })));
    const paidAs = (kind: 'kaspi' | 'cash') => moves.filter((m) => m.kind === 'release' && (m.payment === kind || (m.payment === 'later' && m.paidBy === kind))).reduce((s, m) => s + m.total, 0);
    const [kaspi, cash, revenue] = [paidAs('kaspi'), paidAs('cash'), out.reduce((s, p) => s + p.revenue, 0)];
    const materialsUsed = await rows<{ cost: number }>(
      db,
      sql`SELECT COALESCE(SUM(a.cost), 0) AS cost FROM stock_allocations a JOIN stock_doc_lines l ON l.id = a.line_id
            JOIN workshop_moves m ON m.doc_id = l.doc_id JOIN workshop_materials w ON w.item_id = l.item_id
           WHERE m.kind = 'internal' AND m.shift_id IN (${sql.join([...list.map((s) => sql`${s.id}`), sql`-1`], sql`, `)})`,
    );
    return {
      shifts: list.map(({ id, labelDate, closedAt }) => ({ id, labelDate, closedAt })),
      baked: { ...baked, total: totalCost(baked), packs: out.reduce((s, p) => s + p.packs, 0) },
      sold: { revenue, packs: out.reduce((s, p) => s + p.released, 0), kaspi, cash, later: revenue - kaspi - cash, tax: roundDiv(BigInt(kaspi) * BigInt(workshop.settings.taxBp), 10_000n) },
      returns: {
        returned: list.reduce((s, x) => s + x.rows.reduce((t, r) => t + r.returned, 0), 0),
        replaced: out.reduce((s, p) => s + p.replaced, 0),
        cost: out.reduce((s, p) => s + unit(p.productId, p.replaced), 0),
      },
      internal: { packs: out.reduce((s, p) => s + p.internal, 0), cost: out.reduce((s, p) => s + unit(p.productId, p.internal), 0) + Number(materialsUsed[0]?.cost ?? 0) },
      products: out,
      stock: (await balanceOf(companyId, workshop, all)).totals,
    };
  }

  return {
    report: build,

    async balance(companyId, projectId) {
      const workshop = await requireWorkshop(db, companyId, projectId);
      return balanceOf(companyId, workshop, await products.list(companyId, projectId));
    },

    async exportXlsx(companyId, projectId, q) {
      const workshop = await requireWorkshop(db, companyId, projectId);
      const report = await build(companyId, projectId, q);
      const company = (await first(db.select().from(companies).where(eq(companies.id, companyId))))!;
      const units = getCurrency(company.baseCurrency).minorUnits;
      const text = (value: string, bold = false): XlsxCell => ({ kind: 'text', value, bold });
      const money = (v: number | null, bold = false): XlsxCell => (v === null ? null : { kind: 'number', value: minorToDecimal(v, units), decimals: units, bold });
      const qty = (v: number): XlsxCell => ({ kind: 'number', value: formatQty(v).replace(/ /g, '').replace(',', '.'), decimals: 3 });
      const pct = (bp: number | null): XlsxCell => (bp === null ? null : { kind: 'number', value: (bp / 100).toFixed(2), decimals: 2 });
      const titles = ['Изделие', 'Мешков', 'Выход, пачек', 'Норма', 'Отклонение, %', 'Материалы', 'Зарплата', 'Накладные', 'Налог', 'Испечено на', 'Себестоимость пачки', 'Цена', 'Маржа, %', 'Цель, %', 'Отпущено', 'Продано на', 'Замена', 'Внутренний расход'];
      const body: XlsxCell[][] = report.products.map((p) => [
        text(p.name),
        qty(p.bases),
        qty(p.packs),
        qty(p.norm),
        pct(p.deviationBp),
        money(p.cost.materials),
        money(p.cost.wage),
        money(p.cost.overhead),
        money(p.cost.tax),
        money(totalCost(p.cost)),
        money(p.pack ? totalCost(p.pack) : null),
        money(p.pack?.price ?? null),
        pct(p.shares?.margin ?? null),
        pct(p.target?.margin ?? null),
        qty(p.released),
        money(p.revenue),
        qty(p.replaced),
        qty(p.internal),
      ]);
      const summary: [string, number][] = [
        ['Испечено на', report.baked.total],
        ['Материалы', report.baked.materials],
        ['Зарплата', report.baked.wage],
        ['Накладные', report.baked.overhead],
        ['Налог (оценка)', report.baked.tax],
        ['Продано на', report.sold.revenue],
        ['Kaspi', report.sold.kaspi],
        ['Наличные', report.sold.cash],
        ['Оплатят позже', report.sold.later],
        ['Налог с Kaspi', report.sold.tax],
        ['Замена по возврату', report.returns.cost],
        ['Внутренний расход', report.internal.cost],
        ['Остаток материалов', report.stock.materials],
        ['Остаток продукции по себестоимости', report.stock.products],
        ['Остаток продукции по цене продажи', report.stock.productsSale],
      ];
      const period = q.shift !== undefined ? `Смена ${report.shifts[0] ? formatDateRu(report.shifts[0].labelDate) : ''}` : `Период: ${formatDateRu(q.from!)} – ${formatDateRu(q.to!)}`;
      const data = buildXlsx(
        [
          { name: 'Изделия', columns: titles.map((header, i) => ({ header, width: i === 0 ? 32 : 16 })), rows: body, preamble: [[text(`Цех: ${workshop.name}`, true)], [text(period)]] },
          { name: 'Итоги', columns: [{ header: 'Показатель', width: 38 }, { header: 'Сумма', width: 18 }], rows: summary.map(([label, v]): XlsxCell[] => [text(label), money(v)]) },
        ],
        { strings: 'shared' },
      );
      return { fileName: exportFileName(company.name, `Производство ${workshop.name}`, now(), d.timezone), data };
    },
  };
}
