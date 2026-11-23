import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { formatDateRu, todayInTimezone } from '../../../shared/dates';
import type { WorkshopMoveInput } from '../../../shared/schemas/workshop';
import { saleOf } from '../../../shared/workshop/cost';
import type { ShiftDto } from '../../../shared/workshop/types';
import type { Db, Executor } from '../../db/client';
import { first, one } from '../../db/raw';
import { accounts, categories, counterparties, operations, workshopMoves, workshopOutputs, workshopPostings, workshopProducts, workshopShifts } from '../../db/schema';
import { AppError } from '../../errors';
import { mutate } from '../audit/mutate';
import type { AuditService } from '../audit/service';
import type { OperationsService } from '../operations/service';
import type { StockDocsService } from '../stock/docs';
import { assertOnHand, balanceNow, batchesOf, outputsOf, requireOpenShift, requireShift, sourceRef, sumBatches, type ShiftRow } from './core';
import { requireProduct, salePrices } from './products';
import { requireWorkshop, type Workshop } from './scope';
import { productCost, type WorkshopShiftsService } from './shifts';

type Payment = 'kaspi' | 'cash';
const PAYMENT_NAME: Record<Payment, string> = { kaspi: 'Kaspi', cash: 'наличных' };

export interface WorkshopCloseService {
  addMove(companyId: number, projectId: number, shiftId: number, input: WorkshopMoveInput, userId: number): Promise<ShiftDto>;
  editMove(companyId: number, projectId: number, shiftId: number, moveId: number, input: WorkshopMoveInput, userId: number): Promise<ShiftDto>;
  removeMove(companyId: number, projectId: number, shiftId: number, moveId: number, userId: number): Promise<ShiftDto>;
  close(companyId: number, projectId: number, shiftId: number, input: { version: number; counted: { productId: number; packs: number }[] }, userId: number): Promise<ShiftDto>;
  reopen(companyId: number, projectId: number, shiftId: number, input: { version: number }, userId: number): Promise<ShiftDto>;
  /** «Отметить оплату» отпуска «Оплатит позже»: доход в журнал один раз. */
  markPaid(companyId: number, projectId: number, shiftId: number, moveId: number, payment: Payment, userId: number): Promise<ShiftDto>;
}

export function createWorkshopClose(d: {
  db: Db;
  audit: AuditService;
  docs: StockDocsService;
  operations: OperationsService;
  shifts: WorkshopShiftsService;
  timezone: string;
  now?: () => Date;
}): WorkshopCloseService {
  const { db, audit, docs, operations: ops, shifts } = d;
  const now = d.now ?? (() => new Date());

  /** Документ и поля движения (§6): отпуск — «Продажа», возврат — «Списание» замены, внутренний расход — «Списание». */
  async function writeMove(tx: Executor, companyId: number, workshop: Workshop, shift: ShiftRow, input: WorkshopMoveInput, userId: number, at: string) {
    const src = { source: 'workshop' as const, sourceRef: sourceRef(input.kind, shift.id) };
    const doc = { at, warehouseId: workshop.warehouseId, toWarehouseId: null, counterpartyId: null };
    if (input.kind === 'release') {
      for (const l of input.lines) await requireProduct(tx, workshop.projectId, l.itemId);
      await assertOnHand(tx, workshop.warehouseId, input.lines);
      const prices = await salePrices(tx, input.lines.map((l) => l.itemId), todayInTimezone(d.timezone, new Date(at)));
      const buyer = await activeBuyer(tx, companyId, workshop);
      const created = await docs.createFor(
        companyId,
        {
          ...doc,
          type: 'sale',
          counterpartyId: buyer,
          reason: null,
          comment: input.who ? `Отпуск: ${input.who}` : 'Отпуск',
          lines: input.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, amount: saleOf(prices.get(l.itemId) ?? 0, l.qty) })),
        },
        userId,
        src,
      );
      return { docId: created.id, who: input.who, payment: input.payment, productId: null, returnedQty: null, reason: null };
    }
    if (input.kind === 'return') {
      const product = await requireProduct(tx, workshop.projectId, input.productId);
      let docId: number | null = null;
      if (input.replacedQty > 0) {
        const lines = [{ itemId: input.productId, qty: input.replacedQty, amount: null }];
        await assertOnHand(tx, workshop.warehouseId, lines);
        docId = (await docs.createFor(companyId, { ...doc, type: 'writeoff', reason: 'replacement', comment: `Возврат: ${product.name}`, lines }, userId, src)).id;
      }
      return { docId, who: input.who, payment: null, productId: input.productId, returnedQty: input.returnedQty, reason: input.reason };
    }
    await assertOnHand(tx, workshop.warehouseId, input.lines);
    const created = await docs.createFor(
      companyId,
      { ...doc, type: 'writeoff', reason: 'own_use', comment: input.who ? `Внутренний расход: ${input.who}` : 'Внутренний расход', lines: input.lines.map((l) => ({ ...l, amount: null })) },
      userId,
      src,
    );
    return { docId: created.id, who: input.who, payment: null, productId: null, returnedQty: null, reason: 'own_use' as const };
  }

  /** Реализатор из настроек; архивный или удалённый — без контрагента. */
  async function activeBuyer(ex: Executor, companyId: number, workshop: Workshop): Promise<number | null> {
    if (workshop.settings.buyerId === null) return null;
    const b = await first(ex.select().from(counterparties).where(and(eq(counterparties.id, workshop.settings.buyerId), eq(counterparties.companyId, companyId))));
    return b && !b.archivedAt ? b.id : null;
  }

  async function requireMove(ex: Executor, shiftId: number, id: number) {
    const row = await first(ex.select().from(workshopMoves).where(and(eq(workshopMoves.id, id), eq(workshopMoves.shiftId, shiftId))));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Движение не найдено');
    return row;
  }

  async function livePosting(ex: Executor, moveId: number) {
    return first(
      ex
        .select({ operationId: workshopPostings.operationId })
        .from(workshopPostings)
        .innerJoin(operations, and(eq(operations.id, workshopPostings.operationId), isNull(operations.deletedAt)))
        .where(and(eq(workshopPostings.moveId, moveId), eq(workshopPostings.superseded, false))),
    );
  }

  /** Прежние доходы отпуска больше не действуют: их операции не восстановить. */
  async function supersede(tx: Executor, moveId: number, detach = false): Promise<void> {
    await tx.update(workshopPostings).set({ superseded: true, ...(detach ? { moveId: null } : {}) }).where(eq(workshopPostings.moveId, moveId));
  }

  /** Счёт и категория дохода из настроек; не заданы, удалены или в архиве — отказ с подсказкой, ничего не записано. */
  async function target(ex: Executor, companyId: number, workshop: Workshop, payment: Payment): Promise<{ accountId: number; categoryId: number }> {
    const hint = (what: string) => new AppError(422, 'WORKSHOP_SETTINGS', `Укажите ${what} в настройках цеха «${workshop.name}»`);
    const id = payment === 'kaspi' ? workshop.settings.kaspiAccountId : workshop.settings.cashAccountId;
    const what = `счёт для ${PAYMENT_NAME[payment]}`;
    const account = id === null ? undefined : await first(ex.select().from(accounts).where(and(eq(accounts.id, id), eq(accounts.companyId, companyId))));
    if (!account) throw hint(what);
    if (account.archivedAt) throw new AppError(422, 'ARCHIVED_REFERENCE', `Счёт «${account.name}» в архиве — верните его или выберите другой в настройках цеха`);
    const catId = workshop.settings.incomeCategoryId;
    const category = catId === null ? undefined : await first(ex.select().from(categories).where(and(eq(categories.id, catId), eq(categories.companyId, companyId))));
    if (!category) throw hint('категорию дохода');
    if (category.archivedAt) throw new AppError(422, 'ARCHIVED_REFERENCE', `Категория «${category.name}» в архиве — верните её или выберите другую в настройках цеха`);
    return { accountId: account.id, categoryId: category.id };
  }

  async function postIncome(tx: Executor, companyId: number, workshop: Workshop, shift: ShiftRow, v: { payment: Payment; amount: number; moveId: number | null; comment: string }, userId: number): Promise<number> {
    const { accountId, categoryId } = await target(tx, companyId, workshop, v.payment);
    const op = await ops.create(
      companyId,
      {
        type: 'income',
        paidAt: now().toISOString(),
        accrualDate: null,
        accountId,
        amount: v.amount,
        toAccountId: null,
        toAmount: null,
        counterpartyId: await activeBuyer(tx, companyId, workshop),
        comment: v.comment,
        lines: [{ categoryId, projectId: workshop.projectId, amount: v.amount }],
        tagIds: [],
        stockPayments: [],
      },
      userId,
    );
    await tx.insert(workshopPostings).values({ operationId: op.id, shiftId: shift.id, moveId: v.moveId, payment: v.payment });
    return op.id;
  }

  const shiftName = (workshop: Workshop, shift: ShiftRow) => `Смена ${formatDateRu(shift.labelDate)}, ${workshop.name}`;

  const docTotal = async (ex: Executor, docId: number) => Number((await one<{ total: number }>(ex, sql`SELECT COALESCE(SUM(amount), 0) AS total FROM stock_doc_lines WHERE doc_id = ${docId}`))?.total ?? 0);

  /** Изменение движений открытой смены одной транзакцией с историей. */
  function change(companyId: number, projectId: number, shiftId: number, userId: number, fn: (tx: Executor, workshop: Workshop, shift: ShiftRow) => Promise<Record<string, unknown>>): Promise<ShiftDto> {
    return mutate(
      db,
      audit,
      async (tx, record) => {
        const workshop = await requireWorkshop(tx, companyId, projectId, { writable: true });
        const shift = await requireOpenShift(tx, projectId, shiftId);
        const diff = await fn(tx, workshop, shift);
        await record({ companyId, userId, entity: 'workshop_shift', entityId: shiftId, action: 'update', diff: { date: shift.labelDate, ...diff } });
        return shifts.get(companyId, projectId, shiftId);
      },
      { behavior: 'immediate' },
    );
  }

  return {
    addMove(companyId, projectId, shiftId, input, userId) {
      return change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const at = now().toISOString();
        const values = await writeMove(tx, companyId, workshop, shift, input, userId, at);
        await tx.insert(workshopMoves).values({ shiftId, kind: input.kind, at, createdBy: userId, ...values });
        return { move: input };
      });
    },

    editMove(companyId, projectId, shiftId, moveId, input, userId) {
      return change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const before = await requireMove(tx, shiftId, moveId);
        if (before.kind !== input.kind) throw new AppError(422, 'VALIDATION', 'Вид движения не меняется');
        if (await livePosting(tx, moveId)) throw new AppError(422, 'MOVE_PAID', 'Оплата уже проведена в журнал — сначала удалите её там');
        await supersede(tx, moveId);
        // прежний документ снимается до проверки остатка: правка вниз и вверх считается от остатка без этого движения
        await tx.update(workshopMoves).set({ docId: null }).where(eq(workshopMoves.id, moveId));
        if (before.docId !== null) await docs.removeFor(companyId, before.docId, userId);
        const values = await writeMove(tx, companyId, workshop, shift, input, userId, before.at);
        await tx.update(workshopMoves).set(values).where(eq(workshopMoves.id, moveId));
        return { moveEdited: input };
      });
    },

    removeMove(companyId, projectId, shiftId, moveId, userId) {
      return change(companyId, projectId, shiftId, userId, async (tx) => {
        const before = await requireMove(tx, shiftId, moveId);
        if (await livePosting(tx, moveId)) throw new AppError(422, 'MOVE_PAID', 'Оплата уже проведена в журнал — сначала удалите её там');
        await supersede(tx, moveId, true);
        await tx.delete(workshopMoves).where(eq(workshopMoves.id, moveId));
        if (before.docId !== null) await docs.removeFor(companyId, before.docId, userId);
        return { moveRemoved: { kind: before.kind, who: before.who } };
      });
    },

    close(companyId, projectId, shiftId, input, userId) {
      return mutate(
        db,
        audit,
        async (tx, record) => {
          const workshop = await requireWorkshop(tx, companyId, projectId, { writable: true });
          const shift = await requireOpenShift(tx, projectId, shiftId);
          if (shift.version !== input.version) throw new AppError(409, 'VERSION_CONFLICT', 'Смена изменена другим пользователем');
          const sums = sumBatches(await batchesOf(tx, [shiftId]));
          const outputs = await outputsOf(tx, [shiftId]);
          const missing = [...sums.keys()].filter((id) => !outputs.some((o) => o.productId === id));
          if (missing.length > 0) {
            throw new AppError(422, 'NO_OUTPUT', `Запишите выход: ${(await requireProduct(tx, projectId, missing[0]!)).name}`);
          }
          const at = now().toISOString();

          // пересчёт полки: инвентаризация только разошедшихся изделий
          const have = await balanceNow(tx, workshop.warehouseId);
          const off: { itemId: number; countedQty: number }[] = [];
          for (const c of input.counted) {
            await requireProduct(tx, projectId, c.productId);
            if ((have.get(c.productId) ?? 0) !== c.packs) off.push({ itemId: c.productId, countedQty: c.packs });
          }
          let countDocId: number | null = null;
          if (off.length > 0) {
            const doc = await docs.countFor(companyId, { at, warehouseId: workshop.warehouseId, comment: shiftName(workshop, shift), lines: off }, userId, { source: 'workshop', sourceRef: sourceRef('count', shiftId) });
            countDocId = doc.id;
          }

          // себестоимость фиксируется: дальше её не меняют ни цены, ни карточка изделия
          const ids = outputs.map((o) => o.productId);
          const prices = await salePrices(tx, ids, todayInTimezone(d.timezone, now()));
          for (const o of outputs) {
            const product = (await first(tx.select().from(workshopProducts).where(eq(workshopProducts.itemId, o.productId))))!;
            const price = prices.get(o.productId) ?? 0;
            await tx
              .update(workshopOutputs)
              .set({ price, ...productCost(product, sums.get(o.productId), o.packs, price, workshop.settings.taxBp) })
              .where(and(eq(workshopOutputs.shiftId, shiftId), eq(workshopOutputs.productId, o.productId)));
          }

          const income: Record<Payment, number> = { kaspi: 0, cash: 0 };
          for (const m of await tx.select().from(workshopMoves).where(and(eq(workshopMoves.shiftId, shiftId), eq(workshopMoves.kind, 'release')))) {
            if (m.payment === 'kaspi' || m.payment === 'cash') income[m.payment] += await docTotal(tx, m.docId!);
          }
          for (const payment of ['kaspi', 'cash'] as const) {
            if (income[payment] > 0) await postIncome(tx, companyId, workshop, shift, { payment, amount: income[payment], moveId: null, comment: shiftName(workshop, shift) }, userId);
          }
          await tx.update(workshopShifts).set({ closedAt: at, closedBy: userId, countDocId, version: shift.version + 1 }).where(eq(workshopShifts.id, shiftId));
          await record({ companyId, userId, entity: 'workshop_shift', entityId: shiftId, action: 'post', diff: { workshop: workshop.name, date: shift.labelDate, kaspi: income.kaspi, cash: income.cash, counted: off.length } });
          return shifts.get(companyId, projectId, shiftId);
        },
        { behavior: 'immediate' },
      );
    },

    reopen(companyId, projectId, shiftId, input, userId) {
      return mutate(
        db,
        audit,
        async (tx, record) => {
          const workshop = await requireWorkshop(tx, companyId, projectId, { writable: true });
          const shift = await requireShift(tx, projectId, shiftId);
          if (!shift.closedAt) throw new AppError(422, 'VALIDATION', 'Смена и так открыта');
          if (shift.version !== input.version) throw new AppError(409, 'VERSION_CONFLICT', 'Смена изменена другим пользователем');
          const newer = await first(tx.select({ id: workshopShifts.id }).from(workshopShifts).where(and(eq(workshopShifts.projectId, projectId), gt(workshopShifts.id, shiftId))));
          if (newer) throw new AppError(422, 'SHIFT_NOT_LAST', 'Открыть заново можно только последнюю смену цеха');
          const posted = await tx
            .select({ operationId: workshopPostings.operationId, deletedAt: operations.deletedAt })
            .from(workshopPostings)
            .innerJoin(operations, eq(operations.id, workshopPostings.operationId))
            .where(and(eq(workshopPostings.shiftId, shiftId), isNull(workshopPostings.moveId), eq(workshopPostings.superseded, false)));
          for (const p of posted) if (!p.deletedAt) await ops.remove(companyId, p.operationId, userId);
          await tx.update(workshopPostings).set({ superseded: true }).where(and(eq(workshopPostings.shiftId, shiftId), isNull(workshopPostings.moveId)));
          await tx.update(workshopShifts).set({ closedAt: null, closedBy: null, countDocId: null, version: shift.version + 1 }).where(eq(workshopShifts.id, shiftId));
          if (shift.countDocId !== null) await docs.removeFor(companyId, shift.countDocId, userId);
          await tx.update(workshopOutputs).set({ price: null, materials: null, wage: null, overhead: null, tax: null }).where(eq(workshopOutputs.shiftId, shiftId));
          await record({ companyId, userId, entity: 'workshop_shift', entityId: shiftId, action: 'undo', diff: { workshop: workshop.name, date: shift.labelDate } });
          return shifts.get(companyId, projectId, shiftId);
        },
        { behavior: 'immediate' },
      );
    },

    markPaid(companyId, projectId, shiftId, moveId, payment, userId) {
      return mutate(
        db,
        audit,
        async (tx, record) => {
          const workshop = await requireWorkshop(tx, companyId, projectId, { writable: true });
          const shift = await requireShift(tx, projectId, shiftId);
          const move = await requireMove(tx, shiftId, moveId);
          if (move.kind !== 'release' || move.payment !== 'later') throw new AppError(422, 'VALIDATION', 'Отметить оплату можно только у отпуска «Оплатит позже»');
          if (await livePosting(tx, moveId)) throw new AppError(422, 'MOVE_PAID', 'Оплата уже отмечена');
          await supersede(tx, moveId);
          const amount = await docTotal(tx, move.docId!);
          const operationId = await postIncome(tx, companyId, workshop, shift, { payment, amount, moveId, comment: `${shiftName(workshop, shift)}${move.who ? `, ${move.who}` : ''}` }, userId);
          await record({ companyId, userId, entity: 'workshop_shift', entityId: shiftId, action: 'post', diff: { workshop: workshop.name, date: shift.labelDate, paid: amount, operationId } });
          return shifts.get(companyId, projectId, shiftId);
        },
        { behavior: 'immediate' },
      );
    },
  };
}
