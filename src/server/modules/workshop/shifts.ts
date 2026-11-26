import { and, desc, eq, inArray } from 'drizzle-orm';
import { materialsCost, overheadOf, recipeQty, splitWage, taxOf, wageOf, type CostTotals } from '../../../shared/workshop/cost';
import { deviationBp, labelDate, normOf, outOfTolerance } from '../../../shared/workshop/shift';
import { isWholeUnit, QTY_SCALE, type StockUnit } from '../../../shared/stock-qty';
import type { WorkshopBatchInput, WorkshopOutputInput } from '../../../shared/schemas/workshop';
import { addDays, todayInTimezone } from '../../../shared/dates';
import type { BatchLineDto, MoveDto, ShiftDto, ShiftListItem, ShiftRowDto, ShortageDto } from '../../../shared/workshop/types';
import type { Db, Executor } from '../../db/client';
import { first } from '../../db/raw';
import { stockDocLines, stockItems, users, workshopBatches, workshopBatchLines, workshopMaterials, workshopMoves, workshopOrders, workshopOutputEntries, workshopProducts, workshopShifts } from '../../db/schema';
import { AppError } from '../../errors';
import { mutate } from '../audit/mutate';
import type { AuditService } from '../audit/service';
import type { StockDocsService } from '../stock/docs';
import { assertNotNegative, balanceAt, balanceNow, batchesOf, entriesOf, openShiftOf, outputsOf, requireOpenShift, requireShift, sourceRef, sumBatches, syncOutputDoc, syncOutputs, type ShiftRow } from './core';
import { loadLedger, restOfMove, type Ledger } from './ledger';
import { lastPrices } from './prices';
import { overheadOfRow, requireProduct, salePrices, type ProductWithRecipe } from './products';
import { requireWorkshop, type Workshop } from './scope';

export interface WorkshopShiftsService {
  list(companyId: number, projectId: number, limit: number): Promise<ShiftListItem[]>;
  /** `ledger` — уже загруженные расчёты цеха (отчёт за период). */
  get(companyId: number, projectId: number, shiftId: number, ledger?: Ledger): Promise<ShiftDto>;
  open(companyId: number, projectId: number, input: { labelDate?: string }, userId: number): Promise<ShiftDto>;
  setDate(companyId: number, projectId: number, shiftId: number, input: { version: number; labelDate: string }, userId: number): Promise<ShiftDto>;
  addBatch(companyId: number, projectId: number, shiftId: number, input: WorkshopBatchInput, userId: number): Promise<{ shift: ShiftDto; shortage: ShortageDto[] }>;
  editBatch(companyId: number, projectId: number, shiftId: number, batchId: number, input: WorkshopBatchInput, userId: number): Promise<{ shift: ShiftDto; shortage: ShortageDto[] }>;
  removeBatch(companyId: number, projectId: number, shiftId: number, batchId: number, userId: number): Promise<ShiftDto>;
  addOutput(companyId: number, projectId: number, shiftId: number, input: WorkshopOutputInput, userId: number): Promise<ShiftDto>;
  editOutput(companyId: number, projectId: number, shiftId: number, entryId: number, input: WorkshopOutputInput, userId: number): Promise<ShiftDto>;
  removeOutput(companyId: number, projectId: number, shiftId: number, entryId: number, userId: number): Promise<ShiftDto>;
  /** Зарплата за смену — вручную; null — не указана. */
  setWage(companyId: number, projectId: number, shiftId: number, wage: number | null, userId: number): Promise<ShiftDto>;
}

/** Суммы изделия за смену (§5): материалы — замесов, зарплата — доля изделия в зарплате смены, накладные и налог — выхода. */
export function productCost(product: { overheadKind: 'percent' | 'amount'; overheadValue: number }, materials: number, wage: number, packs: number, price: number, taxBp: number): CostTotals {
  return { materials, wage, overhead: overheadOf(overheadOfRow(product), price, packs), tax: taxOf(price, packs, taxBp) };
}

/** Доли изделий в зарплате смены — в постоянном порядке, чтобы остаток округления не прыгал. */
export const wageShares = (wage: number | null, outputs: readonly { productId: number; packs: number }[], priceOf: (productId: number) => number) =>
  splitWage(
    wage ?? 0,
    [...outputs].sort((a, b) => a.productId - b.productId).map((o) => ({ productId: o.productId, packs: o.packs, price: priceOf(o.productId) })),
  );

export function createWorkshopShifts(d: { db: Db; audit: AuditService; docs: StockDocsService; timezone: string; now?: () => Date }): WorkshopShiftsService {
  const { db, audit, docs } = d;
  const now = d.now ?? (() => new Date());
  const today = () => todayInTimezone(d.timezone, now());

  async function movesOf(ex: Executor, shift: ShiftRow, ledger: Ledger): Promise<MoveDto[]> {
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
        rest: m.kind === 'release' ? restOfMove(ledger, m.id) : 0,
        paidAtOnce: m.payment === 'kaspi' || m.payment === 'cash' ? ledger.payments.reduce((s, p) => s + (p.kind === 'payment' && p.moveId === m.id ? p.amount : 0), 0) : 0,
        productId: m.productId,
        returnedQty: m.returnedQty,
        reason: m.reason,
        lines: own,
        total: own.reduce((s, l) => s + (l.amount ?? 0), 0),
      };
    });
  }

  /** Строки материалов замесов смены. */
  async function batchLinesOf(ex: Executor, batchIds: readonly number[]): Promise<(BatchLineDto & { batchId: number })[]> {
    return ex
      .select({ batchId: workshopBatchLines.batchId, itemId: workshopBatchLines.itemId, name: stockItems.name, unit: stockItems.unit, qty: workshopBatchLines.qty, cost: workshopBatchLines.cost })
      .from(workshopBatchLines)
      .innerJoin(stockItems, eq(stockItems.id, workshopBatchLines.itemId))
      .where(inArray(workshopBatchLines.batchId, [...batchIds, -1]))
      .orderBy(workshopBatchLines.batchId, workshopBatchLines.position);
  }

  async function dto(ex: Executor, workshop: Workshop, shift: ShiftRow, known?: Ledger): Promise<ShiftDto> {
    const ledger = known ?? (await loadLedger(ex, workshop.projectId, d.timezone));
    const batches = await batchesOf(ex, [shift.id]);
    const lines = await batchLinesOf(ex, batches.map((b) => b.id));
    const outputs = await outputsOf(ex, [shift.id]);
    const entries = await entriesOf(ex, shift.id);
    const moves = await movesOf(ex, shift, ledger);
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
    const priceOf = (id: number) => outputs.find((o) => o.productId === id)?.price ?? prices.get(id) ?? 0;
    const wages = wageShares(shift.wage, outputs, priceOf);
    const sumLines = (kind: MoveDto['kind'], itemId: number, field: 'qty' | 'amount') =>
      moves.filter((m) => m.kind === kind).reduce((s, m) => s + m.lines.filter((l) => l.itemId === itemId).reduce((x, l) => x + (l[field] ?? 0), 0), 0);

    const rows: ShiftRowDto[] = [];
    for (const p of products) {
      const id = p.row.itemId;
      const out = outputs.find((o) => o.productId === id);
      const sum = sums.get(id);
      const packs = out?.packs ?? 0;
      const price = priceOf(id);
      const fixed = out?.materials !== undefined && out.materials !== null;
      const norm = sum?.normed ? normOf(p.row.normQty, sum.bases) : 0;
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
        batches: sum?.batches ?? 0,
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
        cost: fixed ? { materials: out!.materials!, wage: out!.wage!, overhead: out!.overhead!, tax: out!.tax! } : productCost(p.row, sum?.materials ?? 0, wages.get(id) ?? 0, packs, price, workshop.settings.taxBp),
      };
      const touched = row.batches > 0 || out || row.released || row.internal || row.returned || row.opening || row.ordered || row.left;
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
      batches: batches.map((b) => {
        const own = entries.filter((e) => e.batchId === b.id);
        return {
          id: b.id,
          productId: b.productId,
          bases: b.bases,
          at: b.at,
          materials: b.materials,
          missingPrice: b.missingPrice,
          lines: lines.filter((l) => l.batchId === b.id).map(({ batchId: _b, ...l }) => l),
          packs: own.length === 0 ? null : own.reduce((t, e) => t + e.packs, 0),
        };
      }),
      outputs: entries.map(({ id, productId, batchId, packs, at }) => ({ id, productId, batchId, packs, at })),
      materials: totalLines(lines),
      wage: shift.wage,
      wageByRates: [...sums.values()].reduce((t, x) => t + x.wage, 0),
      moves,
      totals: {
        materials: total('materials'),
        wage: shift.wage ?? 0,
        overhead: total('overhead'),
        tax: total('tax'),
        revenue: moves.reduce((s, m) => s + (m.kind === 'release' ? m.total : 0), 0),
        unpaid: moves.reduce((s, m) => s + m.rest, 0),
      },
      last: newest?.id === shift.id,
    };
  }

  /** Строки замеса: сколько ушло; не указаны — шаблон изделия на мешки. Материалы этой компании, в архиве — только уже бывшие. */
  async function resolveLines(tx: Executor, companyId: number, product: ProductWithRecipe, input: WorkshopBatchInput, prev: ReadonlySet<number>) {
    if (!input.lines && product.recipe.length === 0) throw new AppError(422, 'NO_RECIPE', `У изделия «${product.name}» нет рецептуры — укажите материалы замеса`);
    const wanted = input.lines ?? product.recipe.map((l) => ({ itemId: l.itemId, qty: recipeQty(l, input.bases) })).filter((l) => l.qty > 0);
    const known = new Map(
      (
        await tx
          .select({ id: stockItems.id, name: stockItems.name, unit: stockItems.unit, archivedAt: stockItems.archivedAt })
          .from(workshopMaterials)
          .innerJoin(stockItems, eq(stockItems.id, workshopMaterials.itemId))
          .where(and(eq(stockItems.companyId, companyId), inArray(stockItems.id, wanted.map((l) => l.itemId))))
      ).map((m) => [m.id, m]),
    );
    const invalid = (i: number, field: string, message: string) => new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { [`lines.${i}.${field}`]: message });
    return wanted.map((l, i) => {
      const m = known.get(l.itemId);
      if (!m) throw invalid(i, 'itemId', 'Материал не найден');
      if (input.lines && m.archivedAt && !prev.has(m.id)) throw new AppError(422, 'ARCHIVED_REFERENCE', `Материал «${m.name}» в архиве — выберите другой`);
      if (isWholeUnit(m.unit) && l.qty % QTY_SCALE !== 0) throw invalid(i, 'qty', 'Только целое количество');
      return { ...l, name: m.name, unit: m.unit };
    });
  }

  /** Записать или переписать замес: материалы — со склада, цены — на момент замеса. */
  async function writeBatch(
    tx: Executor,
    companyId: number,
    workshop: Workshop,
    shift: ShiftRow,
    input: WorkshopBatchInput & { at: string },
    userId: number,
    existing: typeof workshopBatches.$inferSelect | null,
  ): Promise<{ id: number; shortage: ShortageDto[]; diff: Record<string, unknown> }> {
    const product = await requireProduct(tx, workshop.projectId, input.productId);
    if (product.archivedAt) throw new AppError(422, 'ARCHIVED_REFERENCE', `Изделие «${product.name}» в архиве`);
    const prev = new Set(existing ? (await batchLinesOf(tx, [existing.id])).map((l) => l.itemId) : []);
    const used = await resolveLines(tx, companyId, product, input, prev);
    const prices = await lastPrices(tx, companyId, used.map((l) => l.itemId), input.at);
    const cost = materialsCost(used, prices);
    const lines = used.map((l) => ({ itemId: l.itemId, qty: l.qty, amount: null }));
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
    await tx.delete(workshopBatchLines).where(eq(workshopBatchLines.batchId, id!));
    await tx.insert(workshopBatchLines).values(used.map((l, position) => ({ batchId: id!, itemId: l.itemId, qty: l.qty, cost: cost.costs[position]!, position })));
    const names = new Map(used.map((l) => [l.itemId, l]));
    return {
      id: id!,
      shortage: doc.lines.filter((l) => l.uncovered > 0).map((l) => ({ itemId: l.itemId, name: names.get(l.itemId)!.name, unit: names.get(l.itemId)!.unit, qty: l.uncovered })),
      diff: { product: product.name, bases: input.bases, materials: cost.total, lines: used.map((l) => `${l.name} ${l.qty / QTY_SCALE}`).join('; ') },
    };
  }

  /** Запись выхода: изделие замеса; «все замесы» — изделие с замесами в смене. Пачки — целые. */
  async function checkOutput(tx: Executor, projectId: number, shiftId: number, input: WorkshopOutputInput): Promise<void> {
    const product = await requireProduct(tx, projectId, input.productId);
    if (input.batchId !== null) {
      const batch = await requireBatch(tx, shiftId, input.batchId);
      if (batch.productId !== input.productId) throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { productId: 'Замес другого изделия' });
    } else if (!sumBatches(await batchesOf(tx, [shiftId])).has(input.productId)) throw new AppError(422, 'NO_BATCH', `Сначала запишите замес: ${product.name}`);
    if (input.packs % QTY_SCALE !== 0) throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { packs: 'Пачки — целым числом' });
  }

  async function requireEntry(ex: Executor, shiftId: number, id: number) {
    const row = await first(ex.select().from(workshopOutputEntries).where(and(eq(workshopOutputEntries.id, id), eq(workshopOutputEntries.shiftId, shiftId))));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Запись выхода не найдена');
    return row;
  }

  /** После правки замесов или выхода: сумма записей, «Поступление» пачек, остаток не ушёл в минус. */
  async function afterOutputs(tx: Executor, companyId: number, workshop: Workshop, shift: ShiftRow, userId: number, productIds: readonly number[]): Promise<void> {
    await syncOutputs(tx, shift.id);
    await syncOutputDoc(tx, docs, companyId, workshop, shift, userId, now().toISOString());
    await assertNotNegative(tx, workshop.warehouseId, productIds);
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

  /** Дата смены — не позже завтрашнего дня: ночная смена после полудня уже идёт завтрашней датой. */
  function assertLabelDate(date: string): void {
    if (date > addDays(today(), 1)) throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { labelDate: 'Не позже завтрашнего дня' });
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

    async get(companyId, projectId, shiftId, ledger) {
      const workshop = await requireWorkshop(db, companyId, projectId);
      return dto(db, workshop, await requireShift(db, projectId, shiftId), ledger);
    },

    open(companyId, projectId, input, userId) {
      return mutate(
        db,
        audit,
        async (tx, record) => {
          const workshop = await requireWorkshop(tx, companyId, projectId, { writable: true });
          if (await openShiftOf(tx, projectId)) throw new AppError(422, 'SHIFT_OPEN', 'Смена этого цеха уже открыта');
          if (input.labelDate) assertLabelDate(input.labelDate);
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
        assertLabelDate(input.labelDate);
        await tx.update(workshopShifts).set({ labelDate: input.labelDate, version: shift.version + 1 }).where(eq(workshopShifts.id, shiftId));
        return { result: null, diff: { before: { date: shift.labelDate }, after: { date: input.labelDate } } };
      });
      return out.shift;
    },

    async addBatch(companyId, projectId, shiftId, input, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const at = input.at ? new Date(input.at).toISOString() : now().toISOString();
        const b = await writeBatch(tx, companyId, workshop, shift, { ...input, at }, userId, null);
        await afterOutputs(tx, companyId, workshop, shift, userId, []);
        return { result: b.shortage, diff: { batch: b.diff } };
      });
      return { shift: out.shift, shortage: out.result };
    },

    async editBatch(companyId, projectId, shiftId, batchId, input, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const before = await requireBatch(tx, shiftId, batchId);
        const at = input.at ? new Date(input.at).toISOString() : before.at;
        const b = await writeBatch(tx, companyId, workshop, shift, { ...input, at }, userId, before);
        // выход этого замеса — того же изделия, что и замес
        await tx.update(workshopOutputEntries).set({ productId: input.productId }).where(eq(workshopOutputEntries.batchId, batchId));
        await afterOutputs(tx, companyId, workshop, shift, userId, [before.productId, input.productId]);
        return { result: b.shortage, diff: { batch: { before: { productId: before.productId, bases: before.bases, materials: before.materials }, after: b.diff } } };
      });
      return { shift: out.shift, shortage: out.result };
    },

    async removeBatch(companyId, projectId, shiftId, batchId, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const before = await requireBatch(tx, shiftId, batchId);
        await tx.update(workshopOutputEntries).set({ batchId: null }).where(eq(workshopOutputEntries.batchId, batchId));
        await tx.delete(workshopBatches).where(eq(workshopBatches.id, batchId));
        await docs.removeFor(companyId, before.docId, userId);
        await afterOutputs(tx, companyId, workshop, shift, userId, [before.productId]);
        return { result: null, diff: { batchRemoved: { productId: before.productId, bases: before.bases, materials: before.materials } } };
      });
      return out.shift;
    },

    async addOutput(companyId, projectId, shiftId, input, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        await checkOutput(tx, projectId, shiftId, input);
        await tx.insert(workshopOutputEntries).values({ shiftId, ...input, at: now().toISOString(), createdBy: userId });
        await afterOutputs(tx, companyId, workshop, shift, userId, [input.productId]);
        return { result: null, diff: { output: input } };
      });
      return out.shift;
    },

    async editOutput(companyId, projectId, shiftId, entryId, input, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const before = await requireEntry(tx, shiftId, entryId);
        await checkOutput(tx, projectId, shiftId, input);
        await tx.update(workshopOutputEntries).set(input).where(eq(workshopOutputEntries.id, entryId));
        await afterOutputs(tx, companyId, workshop, shift, userId, [before.productId, input.productId]);
        return { result: null, diff: { output: { before: { productId: before.productId, packs: before.packs }, after: input } } };
      });
      return out.shift;
    },

    async removeOutput(companyId, projectId, shiftId, entryId, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const before = await requireEntry(tx, shiftId, entryId);
        await tx.delete(workshopOutputEntries).where(eq(workshopOutputEntries.id, entryId));
        await afterOutputs(tx, companyId, workshop, shift, userId, [before.productId]);
        return { result: null, diff: { outputRemoved: { productId: before.productId, packs: before.packs } } };
      });
      return out.shift;
    },

    async setWage(companyId, projectId, shiftId, wage, userId) {
      const out = await change(companyId, projectId, shiftId, userId, async (tx, _w, shift) => {
        if (shift.wage === wage) return { result: null, diff: null };
        await tx.update(workshopShifts).set({ wage }).where(eq(workshopShifts.id, shiftId));
        return { result: null, diff: { before: { wage: shift.wage }, after: { wage } } };
      });
      return out.shift;
    },
  };

  return svc;
}

/** Общий расход материалов: строки замесов по материалу. */
function totalLines(lines: readonly BatchLineDto[]): BatchLineDto[] {
  const out = new Map<number, BatchLineDto>();
  for (const { itemId, name, unit, qty, cost } of lines) {
    const t = out.get(itemId) ?? { itemId, name, unit, qty: 0, cost: 0 };
    out.set(itemId, { ...t, qty: t.qty + qty, cost: t.cost + cost });
  }
  return [...out.values()].sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name, 'ru'));
}
