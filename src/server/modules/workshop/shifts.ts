import { and, desc, eq, inArray } from 'drizzle-orm';
import { batchMaterials, overheadOf, recipeQty, taxOf, wageOf, type CostTotals } from '../../../shared/workshop/cost';
import { deviationBp, labelDate, normOf, outOfTolerance } from '../../../shared/workshop/shift';
import type { StockUnit } from '../../../shared/stock-qty';
import type { WorkshopPayment } from '../../../shared/schemas/workshop';
import { todayInTimezone } from '../../../shared/dates';
import type { Db, Executor } from '../../db/client';
import { first } from '../../db/raw';
import { operations, stockDocLines, stockItems, users, workshopBatches, workshopMoves, workshopOrders, workshopOutputs, workshopPostings, workshopProducts, workshopShifts } from '../../db/schema';
import { AppError } from '../../errors';
import { mutate } from '../audit/mutate';
import type { AuditService } from '../audit/service';
import type { StockDocsService } from '../stock/docs';
import { assertNotNegative, balanceAt, balanceNow, batchesOf, openShiftOf, outputsOf, requireOpenShift, requireShift, sourceRef, sumBatches, syncOutputDoc, type ShiftRow } from './core';
import { lastPrices } from './prices';
import { overheadOfRow, requireProduct, salePrices } from './products';
import { requireWorkshop, type Workshop } from './scope';

export interface ShortageDto {
  itemId: number;
  name: string;
  unit: StockUnit;
  qty: number;
}

export interface BatchDto {
  id: number;
  productId: number;
  bases: number;
  at: string;
  materials: number;
  wage: number;
  missingPrice: boolean;
}

export interface MoveDto {
  id: number;
  kind: 'release' | 'return' | 'internal';
  at: string;
  who: string | null;
  payment: WorkshopPayment | null;
  /** «Оплатит позже» оплачен: доход проведён и не удалён. */
  paid: boolean;
  productId: number | null;
  returnedQty: number | null;
  reason: string | null;
  lines: { itemId: number; name: string; unit: StockUnit; qty: number; amount: number | null }[];
  total: number;
}

/** Строка изделия в смене. Суммы — живые у открытой смены, зафиксированные у закрытой. */
export interface ShiftRowDto {
  productId: number;
  name: string;
  packNote: string | null;
  baseLabel: string;
  price: number;
  ordered: number;
  opening: number;
  bases: number;
  norm: number;
  toleranceBp: number;
  /** null — выход не записан. */
  output: number | null;
  deviationBp: number | null;
  outOfTolerance: boolean;
  released: number;
  revenue: number;
  internal: number;
  returned: number;
  replaced: number;
  /** Остаток на конец смены (у открытой — сейчас). */
  left: number;
  /** Движения не из смены: перемещения, инвентаризации, ручные документы. */
  other: number;
  cost: CostTotals;
}

export interface PostingDto {
  operationId: number;
  moveId: number | null;
  payment: 'kaspi' | 'cash';
  amount: number;
  /** Операция удалена в журнале. */
  deleted: boolean;
}

export interface ShiftListItem {
  id: number;
  labelDate: string;
  openedAt: string;
  closedAt: string | null;
}

export interface ShiftDto extends ShiftListItem {
  projectId: number;
  openedByName: string;
  closedByName: string | null;
  version: number;
  rows: ShiftRowDto[];
  batches: BatchDto[];
  moves: MoveDto[];
  postings: PostingDto[];
  totals: CostTotals & { revenue: number; unpaid: number };
  /** Последняя смена цеха: её можно открыть заново. */
  last: boolean;
}

export interface WorkshopShiftsService {
  list(companyId: number, projectId: number, limit: number): Promise<ShiftListItem[]>;
  get(companyId: number, projectId: number, shiftId: number): Promise<ShiftDto>;
  open(companyId: number, projectId: number, input: { labelDate?: string }, userId: number): Promise<ShiftDto>;
  setDate(companyId: number, projectId: number, shiftId: number, input: { version: number; labelDate: string }, userId: number): Promise<ShiftDto>;
  addBatch(companyId: number, projectId: number, shiftId: number, input: { productId: number; bases: number; at?: string }, userId: number): Promise<{ shift: ShiftDto; shortage: ShortageDto[] }>;
  editBatch(companyId: number, projectId: number, shiftId: number, batchId: number, input: { productId: number; bases: number; at?: string }, userId: number): Promise<{ shift: ShiftDto; shortage: ShortageDto[] }>;
  removeBatch(companyId: number, projectId: number, shiftId: number, batchId: number, userId: number): Promise<ShiftDto>;
  setOutputs(companyId: number, projectId: number, shiftId: number, outputs: { productId: number; packs: number }[], userId: number): Promise<ShiftDto>;
}

/** Суммы изделия за смену (§5): материалы и зарплата — замесов, накладные и налог — выхода. */
export function productCost(
  product: { overheadKind: 'percent' | 'amount'; overheadValue: number },
  sum: { materials: number; wage: number } | undefined,
  packs: number,
  price: number,
  taxBp: number,
): CostTotals {
  return {
    materials: sum?.materials ?? 0,
    wage: sum?.wage ?? 0,
    overhead: overheadOf(overheadOfRow(product), price, packs),
    tax: taxOf(price, packs, taxBp),
  };
}

export function createWorkshopShifts(d: { db: Db; audit: AuditService; docs: StockDocsService; timezone: string; now?: () => Date }): WorkshopShiftsService {
  const { db, audit, docs } = d;
  const now = d.now ?? (() => new Date());
  const today = () => todayInTimezone(d.timezone, now());

  async function movesOf(ex: Executor, shift: ShiftRow, paid: ReadonlySet<number>): Promise<MoveDto[]> {
    const moves = await ex.select().from(workshopMoves).where(eq(workshopMoves.shiftId, shift.id)).orderBy(workshopMoves.at, workshopMoves.id);
    const docIds = moves.map((m) => m.docId).filter((id): id is number => id !== null);
    const lines = await ex
      .select({ docId: stockDocLines.docId, itemId: stockDocLines.itemId, qty: stockDocLines.qty, amount: stockDocLines.amount, name: stockItems.name, unit: stockItems.unit })
      .from(stockDocLines)
      .innerJoin(stockItems, eq(stockItems.id, stockDocLines.itemId))
      .where(inArray(stockDocLines.docId, [...docIds, -1]))
      .orderBy(stockDocLines.position);
    return moves.map((m) => {
      const own = lines.filter((l) => l.docId === m.docId).map(({ docId: _d, ...l }) => l);
      return {
        id: m.id,
        kind: m.kind,
        at: m.at,
        who: m.who,
        payment: m.payment,
        paid: paid.has(m.id),
        productId: m.productId,
        returnedQty: m.returnedQty,
        reason: m.reason,
        lines: own,
        total: own.reduce((s, l) => s + (l.amount ?? 0), 0),
      };
    });
  }

  async function postingsOf(ex: Executor, shiftId: number): Promise<PostingDto[]> {
    const list = await ex
      .select({ operationId: workshopPostings.operationId, moveId: workshopPostings.moveId, payment: workshopPostings.payment, amount: operations.amount, deletedAt: operations.deletedAt })
      .from(workshopPostings)
      .innerJoin(operations, eq(operations.id, workshopPostings.operationId))
      .where(and(eq(workshopPostings.shiftId, shiftId), eq(workshopPostings.superseded, false)))
      .orderBy(workshopPostings.operationId);
    return list.map(({ deletedAt, ...p }) => ({ ...p, deleted: deletedAt !== null }));
  }

  async function dto(ex: Executor, workshop: Workshop, shift: ShiftRow): Promise<ShiftDto> {
    const [batches, outputs, postings] = [await batchesOf(ex, [shift.id]), await outputsOf(ex, [shift.id]), await postingsOf(ex, shift.id)];
    const moves = await movesOf(ex, shift, new Set(postings.filter((p) => p.moveId !== null && !p.deleted).map((p) => p.moveId!)));
    const products = await ex
      .select({ row: workshopProducts, name: stockItems.name, nameKey: stockItems.nameKey, archivedAt: stockItems.archivedAt })
      .from(workshopProducts)
      .innerJoin(stockItems, eq(stockItems.id, workshopProducts.itemId))
      .where(eq(workshopProducts.projectId, workshop.projectId))
      .orderBy(stockItems.nameKey, stockItems.id);
    const ids = products.map((p) => p.row.itemId);
    const opening = await balanceAt(ex, workshop.warehouseId, shift.openedAt, false, ids);
    const left = shift.closedAt ? await balanceAt(ex, workshop.warehouseId, shift.closedAt, true, ids) : await balanceNow(ex, workshop.warehouseId, ids);
    const ordered = new Map<number, number>();
    for (const o of await ex.select().from(workshopOrders).where(and(eq(workshopOrders.projectId, workshop.projectId), eq(workshopOrders.date, shift.labelDate)))) {
      ordered.set(o.productId, (ordered.get(o.productId) ?? 0) + o.packs);
    }
    const prices = await salePrices(ex, ids, today());
    const sums = sumBatches(batches);
    const sumLines = (kind: MoveDto['kind'], itemId: number, field: 'qty' | 'amount') =>
      moves.filter((m) => m.kind === kind).reduce((s, m) => s + m.lines.filter((l) => l.itemId === itemId).reduce((x, l) => x + (l[field] ?? 0), 0), 0);

    const rows: ShiftRowDto[] = [];
    for (const p of products) {
      const id = p.row.itemId;
      const out = outputs.find((o) => o.productId === id);
      const sum = sums.get(id);
      const packs = out?.packs ?? 0;
      const price = out?.price ?? prices.get(id) ?? 0;
      const fixed = out?.materials !== undefined && out.materials !== null;
      const norm = normOf(p.row.normQty, sum?.bases ?? 0);
      const deviation = out ? deviationBp(packs, norm) : null;
      const released = sumLines('release', id, 'qty');
      const internal = sumLines('internal', id, 'qty');
      const replaced = sumLines('return', id, 'qty');
      const open = opening.get(id) ?? 0;
      const end = left.get(id) ?? 0;
      const row: ShiftRowDto = {
        productId: id,
        name: p.name,
        packNote: p.row.packNote,
        baseLabel: p.row.baseLabel,
        price,
        ordered: ordered.get(id) ?? 0,
        opening: open,
        bases: sum?.bases ?? 0,
        norm,
        toleranceBp: p.row.toleranceBp,
        output: out ? packs : null,
        deviationBp: deviation,
        outOfTolerance: outOfTolerance(deviation, p.row.toleranceBp),
        released,
        revenue: sumLines('release', id, 'amount'),
        internal,
        returned: moves.filter((m) => m.kind === 'return' && m.productId === id).reduce((s, m) => s + (m.returnedQty ?? 0), 0),
        replaced,
        left: end,
        other: end - (open + packs - released - internal - replaced),
        cost: fixed ? { materials: out!.materials!, wage: out!.wage!, overhead: out!.overhead!, tax: out!.tax! } : productCost(p.row, sum, packs, price, workshop.settings.taxBp),
      };
      const touched = row.bases > 0 || out || row.released || row.internal || row.returned || row.opening || row.ordered || row.left;
      if (touched || (!shift.closedAt && !p.archivedAt)) rows.push(row);
    }

    const names = new Map(
      (await ex.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [shift.openedBy, shift.closedBy ?? -1]))).map((u) => [u.id, u.name]),
    );
    const newest = await first(ex.select({ id: workshopShifts.id }).from(workshopShifts).where(eq(workshopShifts.projectId, workshop.projectId)).orderBy(desc(workshopShifts.id)).limit(1));
    const total = (key: keyof CostTotals) => rows.reduce((s, r) => s + r.cost[key], 0);
    return {
      id: shift.id,
      projectId: shift.projectId,
      labelDate: shift.labelDate,
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
      openedByName: names.get(shift.openedBy) ?? '',
      closedByName: shift.closedBy === null ? null : (names.get(shift.closedBy) ?? ''),
      version: shift.version,
      rows,
      batches: batches.map(({ shiftId: _s, docId: _d, ...b }) => b),
      moves,
      postings,
      totals: {
        materials: total('materials'),
        wage: total('wage'),
        overhead: total('overhead'),
        tax: total('tax'),
        revenue: moves.reduce((s, m) => s + (m.kind === 'release' ? m.total : 0), 0),
        unpaid: moves.reduce((s, m) => s + (m.payment === 'later' && !m.paid ? m.total : 0), 0),
      },
      last: newest?.id === shift.id,
    };
  }

  /** Записать или переписать замес: материалы — со склада по рецептуре, цены — на момент замеса. */
  async function writeBatch(
    tx: Executor,
    companyId: number,
    workshop: Workshop,
    shift: ShiftRow,
    input: { productId: number; bases: number; at: string },
    userId: number,
    existing: typeof workshopBatches.$inferSelect | null,
  ): Promise<{ id: number; shortage: ShortageDto[]; diff: Record<string, unknown> }> {
    const product = await requireProduct(tx, workshop.projectId, input.productId);
    if (product.archivedAt) throw new AppError(422, 'ARCHIVED_REFERENCE', `Изделие «${product.name}» в архиве`);
    if (product.recipe.length === 0) throw new AppError(422, 'NO_RECIPE', `У изделия «${product.name}» нет рецептуры — добавьте состав в карточке`);
    const prices = await lastPrices(tx, companyId, product.recipe.map((l) => l.itemId), input.at);
    const cost = batchMaterials(product.recipe, input.bases, prices);
    const lines = product.recipe.map((l) => ({ itemId: l.itemId, qty: recipeQty(l, input.bases), amount: null })).filter((l) => l.qty > 0);
    const doc = existing
      ? await docs.updateFor(companyId, existing.docId, { at: input.at, lines }, userId)
      : await docs.createFor(
          companyId,
          { type: 'writeoff', at: input.at, warehouseId: workshop.warehouseId, toWarehouseId: null, counterpartyId: null, reason: 'production', comment: `Замес: ${product.name}`, lines },
          userId,
          { source: 'workshop', sourceRef: sourceRef('batch', shift.id) },
        );
    const values = { productId: input.productId, bases: input.bases, at: input.at, materials: cost.total, wage: wageOf(product.row.wage, input.bases), missingPrice: cost.missing.length > 0 };
    let id = existing?.id;
    if (existing) await tx.update(workshopBatches).set(values).where(eq(workshopBatches.id, existing.id));
    else id = (await tx.insert(workshopBatches).values({ shiftId: shift.id, docId: doc.id, ...values }).returning({ id: workshopBatches.id }))[0]!.id;
    const names = new Map(product.recipe.map((l) => [l.itemId, l]));
    return {
      id: id!,
      shortage: doc.lines.filter((l) => l.uncovered > 0).map((l) => ({ itemId: l.itemId, name: names.get(l.itemId)!.name, unit: names.get(l.itemId)!.unit, qty: l.uncovered })),
      diff: { product: product.name, bases: input.bases, materials: cost.total },
    };
  }

  async function requireBatch(ex: Executor, shiftId: number, id: number) {
    const row = await first(ex.select().from(workshopBatches).where(and(eq(workshopBatches.id, id), eq(workshopBatches.shiftId, shiftId))));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Замес не найден');
    return row;
  }

  /** Изменение открытой смены одной транзакцией с историей. */
  function change<R>(
    companyId: number,
    projectId: number,
    shiftId: number,
    userId: number,
    fn: (tx: Executor, workshop: Workshop, shift: ShiftRow) => Promise<{ result: R; diff: Record<string, unknown> | null }>,
  ): Promise<{ shift: ShiftDto; result: R }> {
    return mutate(
      db,
      audit,
      async (tx, record) => {
        const workshop = await requireWorkshop(tx, companyId, projectId, { writable: true });
        const shift = await requireOpenShift(tx, projectId, shiftId);
        const { result, diff } = await fn(tx, workshop, shift);
        if (diff) await record({ companyId, userId, entity: 'workshop_shift', entityId: shiftId, action: 'update', diff: { date: shift.labelDate, ...diff } });
        return { shift: await dto(tx, workshop, await requireShift(tx, projectId, shiftId)), result };
      },
      { behavior: 'immediate' },
    );
  }

  const svc: WorkshopShiftsService = {
    async list(companyId, projectId, limit) {
      await requireWorkshop(db, companyId, projectId);
      return db
        .select({ id: workshopShifts.id, labelDate: workshopShifts.labelDate, openedAt: workshopShifts.openedAt, closedAt: workshopShifts.closedAt })
        .from(workshopShifts)
        .where(eq(workshopShifts.projectId, projectId))
        .orderBy(desc(workshopShifts.id))
        .limit(limit);
    },

    async get(companyId, projectId, shiftId) {
      const workshop = await requireWorkshop(db, companyId, projectId);
      return dto(db, workshop, await requireShift(db, projectId, shiftId));
    },

    open(companyId, projectId, input, userId) {
      return mutate(
        db,
        audit,
        async (tx, record) => {
          const workshop = await requireWorkshop(tx, companyId, projectId, { writable: true });
          if (await openShiftOf(tx, projectId)) throw new AppError(422, 'SHIFT_OPEN', 'Смена этого цеха уже открыта');
          const t = now();
          const [row] = await tx
            .insert(workshopShifts)
            .values({ projectId, labelDate: input.labelDate ?? labelDate(t, d.timezone), openedAt: t.toISOString(), openedBy: userId })
            .returning();
          await record({ companyId, userId, entity: 'workshop_shift', entityId: row!.id, action: 'create', diff: { workshop: workshop.name, date: row!.labelDate } });
          return dto(tx, workshop, row!);
        },
        { behavior: 'immediate' },
      );
    },

    async setDate(companyId, projectId, shiftId, input, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, _w, shift) => {
        if (shift.version !== input.version) throw new AppError(409, 'VERSION_CONFLICT', 'Смена изменена другим пользователем');
        if (shift.labelDate === input.labelDate) return { result: null, diff: null };
        await tx.update(workshopShifts).set({ labelDate: input.labelDate, version: shift.version + 1 }).where(eq(workshopShifts.id, shiftId));
        return { result: null, diff: { before: { date: shift.labelDate }, after: { date: input.labelDate } } };
      });
      return out.shift;
    },

    async addBatch(companyId, projectId, shiftId, input, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const at = input.at ? new Date(input.at).toISOString() : now().toISOString();
        const b = await writeBatch(tx, companyId, workshop, shift, { ...input, at }, userId, null);
        await syncOutputDoc(tx, docs, companyId, workshop, shift, userId, now().toISOString());
        return { result: b.shortage, diff: { batch: b.diff } };
      });
      return { shift: out.shift, shortage: out.result };
    },

    async editBatch(companyId, projectId, shiftId, batchId, input, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const before = await requireBatch(tx, shiftId, batchId);
        const at = input.at ? new Date(input.at).toISOString() : before.at;
        const b = await writeBatch(tx, companyId, workshop, shift, { ...input, at }, userId, before);
        await dropOrphanOutputs(tx, shiftId);
        await syncOutputDoc(tx, docs, companyId, workshop, shift, userId, now().toISOString());
        await assertNotNegative(tx, workshop.warehouseId, [before.productId, input.productId]);
        return { result: b.shortage, diff: { batch: { before: { productId: before.productId, bases: before.bases }, after: b.diff } } };
      });
      return { shift: out.shift, shortage: out.result };
    },

    async removeBatch(companyId, projectId, shiftId, batchId, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const before = await requireBatch(tx, shiftId, batchId);
        await tx.delete(workshopBatches).where(eq(workshopBatches.id, batchId));
        await docs.removeFor(companyId, before.docId, userId);
        await dropOrphanOutputs(tx, shiftId);
        await syncOutputDoc(tx, docs, companyId, workshop, shift, userId, now().toISOString());
        await assertNotNegative(tx, workshop.warehouseId, [before.productId]);
        return { result: null, diff: { batchRemoved: { productId: before.productId, bases: before.bases } } };
      });
      return out.shift;
    },

    async setOutputs(companyId, projectId, shiftId, list, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const sums = sumBatches(await batchesOf(tx, [shiftId]));
        for (const o of list) {
          const product = await requireProduct(tx, projectId, o.productId);
          if (!sums.has(o.productId)) throw new AppError(422, 'NO_BATCH', `Сначала запишите замес: ${product.name}`);
          const qtyProblem = o.packs % 1000 !== 0;
          if (qtyProblem) throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { outputs: 'Пачки — целым числом' });
          const set = { packs: o.packs, price: null, materials: null, wage: null, overhead: null, tax: null };
          await tx
            .insert(workshopOutputs)
            .values({ shiftId, productId: o.productId, ...set })
            .onConflictDoUpdate({ target: [workshopOutputs.shiftId, workshopOutputs.productId], set });
        }
        await syncOutputDoc(tx, docs, companyId, workshop, shift, userId, now().toISOString());
        await assertNotNegative(tx, workshop.warehouseId, list.map((o) => o.productId));
        return { result: null, diff: { output: list } };
      });
      return out.shift;
    },
  };

  /** Изделие без замесов в смене выхода не имеет (§6). */
  async function dropOrphanOutputs(tx: Executor, shiftId: number): Promise<void> {
    const sums = sumBatches(await batchesOf(tx, [shiftId]));
    for (const o of await outputsOf(tx, [shiftId])) {
      if (!sums.has(o.productId)) await tx.delete(workshopOutputs).where(and(eq(workshopOutputs.shiftId, shiftId), eq(workshopOutputs.productId, o.productId)));
    }
  }

  return svc;
}
