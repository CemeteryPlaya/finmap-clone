import { and, eq, gt, sql } from 'drizzle-orm';
import { formatDateRu, todayInTimezone } from '../../../shared/dates';
import type { WorkshopMoveInput } from '../../../shared/schemas/workshop';
import { saleOf } from '../../../shared/workshop/cost';
import type { ShiftDto } from '../../../shared/workshop/types';
import type { Db, Executor } from '../../db/client';
import { first, one } from '../../db/raw';
import { workshopMoves, workshopOutputs, workshopProducts, workshopShifts } from '../../db/schema';
import { AppError } from '../../errors';
import { mutate } from '../audit/mutate';
import type { AuditService } from '../audit/service';
import type { StockDocsService } from '../stock/docs';
import { assertOnHand, balanceNow, batchesOf, outputsOf, requireOpenShift, requireShift, sourceRef, sumBatches, type ShiftRow } from './core';
import { activeBuyer, type WorkshopPaymentsService } from './payments';
import { requireProduct, salePrices } from './products';
import { requireWorkshop, type Workshop } from './scope';
import { productCost, wageShares, type WorkshopShiftsService } from './shifts';


export interface WorkshopCloseService {
  addMove(companyId: number, projectId: number, shiftId: number, input: WorkshopMoveInput, userId: number): Promise<ShiftDto>;
  editMove(companyId: number, projectId: number, shiftId: number, moveId: number, input: WorkshopMoveInput, userId: number): Promise<ShiftDto>;
  removeMove(companyId: number, projectId: number, shiftId: number, moveId: number, userId: number): Promise<ShiftDto>;
  close(companyId: number, projectId: number, shiftId: number, input: { version: number; counted: { productId: number; packs: number }[] }, userId: number): Promise<ShiftDto>;
  reopen(companyId: number, projectId: number, shiftId: number, input: { version: number }, userId: number): Promise<ShiftDto>;
  /** «Отметить оплату» отпуска «Оплатит позже»: доход в журнал один раз. */
}

export function createWorkshopClose(d: {
  db: Db;
  audit: AuditService;
  docs: StockDocsService;
  payments: WorkshopPaymentsService;
  shifts: WorkshopShiftsService;
  timezone: string;
  now?: () => Date;
}): WorkshopCloseService {
  const { db, audit, docs, payments, shifts } = d;
  const now = d.now ?? (() => new Date());

  /** Документ и поля движения (§6): отпуск — «Продажа», возврат — «Списание» замены, внутренний расход — «Списание». */
  async function writeMove(tx: Executor, companyId: number, workshop: Workshop, shift: ShiftRow, input: WorkshopMoveInput, userId: number, at: string) {
    const src = { source: 'workshop' as const, sourceRef: sourceRef(input.kind, shift.id) };
    const doc = { at, warehouseId: workshop.warehouseId, toWarehouseId: null, counterpartyId: null };
    if (input.kind === 'release') {
      for (const l of input.lines) await requireProduct(tx, workshop.projectId, l.itemId);
      await assertOnHand(tx, workshop.warehouseId, input.lines);
      const prices = await salePrices(tx, input.lines.map((l) => l.itemId), todayInTimezone(d.timezone, new Date(at)));
      const buyer = (await activeBuyer(tx, companyId, workshop))?.id ?? null;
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

  async function requireMove(ex: Executor, shiftId: number, id: number) {
    const row = await first(ex.select().from(workshopMoves).where(and(eq(workshopMoves.id, id), eq(workshopMoves.shiftId, shiftId))));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Движение не найдено');
    return row;
  }

  const shiftName = (workshop: Workshop, shift: ShiftRow) => `Смена ${formatDateRu(shift.labelDate)}, ${workshop.name}`;

  const docTotal = async (ex: Executor, docId: number) => Number((await one<{ total: number }>(ex, sql`SELECT COALESCE(SUM(amount), 0) AS total FROM stock_doc_lines WHERE doc_id = ${docId}`))?.total ?? 0);

  /** «Оплачено сразу» — оплата на сумму, которую дали, или на всю сумму отпуска. */
  async function payAtOnce(tx: Executor, companyId: number, workshop: Workshop, move: { id: number; shiftId: number; who: string | null; docId: number | null }, input: WorkshopMoveInput, userId: number): Promise<void> {
    if (input.kind !== 'release' || input.payment === 'later') return;
    await payments.payMove(tx, companyId, workshop, { ...move, total: await docTotal(tx, move.docId!) }, input.payment, input.paid, userId);
  }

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
        const [row] = await tx.insert(workshopMoves).values({ shiftId, kind: input.kind, at, createdBy: userId, ...values }).returning({ id: workshopMoves.id });
        await payAtOnce(tx, companyId, workshop, { id: row!.id, shiftId, who: values.who, docId: values.docId }, input, userId);
        return { move: input };
      });
    },

    editMove(companyId, projectId, shiftId, moveId, input, userId) {
      return change(companyId, projectId, shiftId, userId, async (tx, workshop, shift) => {
        const before = await requireMove(tx, shiftId, moveId);
        if (before.kind !== input.kind) throw new AppError(422, 'VALIDATION', 'Вид движения не меняется');
        if (before.payment === 'kaspi' || before.payment === 'cash') await payments.dropOfMove(tx, companyId, moveId, userId);
        // прежний документ снимается до проверки остатка: правка вниз и вверх считается от остатка без этого движения
        await tx.update(workshopMoves).set({ docId: null }).where(eq(workshopMoves.id, moveId));
        if (before.docId !== null) await docs.removeFor(companyId, before.docId, userId);
        const values = await writeMove(tx, companyId, workshop, shift, input, userId, before.at);
        await tx.update(workshopMoves).set(values).where(eq(workshopMoves.id, moveId));
        await payAtOnce(tx, companyId, workshop, { id: moveId, shiftId, who: values.who, docId: values.docId }, input, userId);
        return { moveEdited: input };
      });
    },

    removeMove(companyId, projectId, shiftId, moveId, userId) {
      return change(companyId, projectId, shiftId, userId, async (tx) => {
        const before = await requireMove(tx, shiftId, moveId);
        // «оплачено сразу» уходит вместе с отпуском, отдельная оплата остаётся оплатой смены
        if (before.payment === 'kaspi' || before.payment === 'cash') await payments.dropOfMove(tx, companyId, moveId, userId);
        await payments.detachMove(tx, { id: moveId, shiftId });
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
          const wages = wageShares(shift.wage, outputs, (id) => prices.get(id) ?? 0);
          for (const o of outputs) {
            const product = (await first(tx.select().from(workshopProducts).where(eq(workshopProducts.itemId, o.productId))))!;
            const price = prices.get(o.productId) ?? 0;
            await tx
              .update(workshopOutputs)
              .set({ price, ...productCost(product, sums.get(o.productId)?.materials ?? 0, wages.get(o.productId) ?? 0, o.packs, price, workshop.settings.taxBp) })
              .where(and(eq(workshopOutputs.shiftId, shiftId), eq(workshopOutputs.productId, o.productId)));
          }

          await tx.update(workshopShifts).set({ closedAt: at, closedBy: userId, countDocId, version: shift.version + 1 }).where(eq(workshopShifts.id, shiftId));
          await record({ companyId, userId, entity: 'workshop_shift', entityId: shiftId, action: 'post', diff: { workshop: workshop.name, date: shift.labelDate, counted: off.length } });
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
          await tx.update(workshopShifts).set({ closedAt: null, closedBy: null, countDocId: null, version: shift.version + 1 }).where(eq(workshopShifts.id, shiftId));
          if (shift.countDocId !== null) await docs.removeFor(companyId, shift.countDocId, userId);
          await tx.update(workshopOutputs).set({ price: null, materials: null, wage: null, overhead: null, tax: null }).where(eq(workshopOutputs.shiftId, shiftId));
          await record({ companyId, userId, entity: 'workshop_shift', entityId: shiftId, action: 'undo', diff: { workshop: workshop.name, date: shift.labelDate } });
          return shifts.get(companyId, projectId, shiftId);
        },
        { behavior: 'immediate' },
      );
    },
  };
}
