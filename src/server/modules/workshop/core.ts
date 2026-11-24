import crypto from 'node:crypto';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { formatQty } from '../../../shared/stock-qty';
import type { Executor } from '../../db/client';
import { first, rows } from '../../db/raw';
import { workshopBatches, workshopOutputEntries, workshopOutputs, workshopShifts } from '../../db/schema';
import { AppError } from '../../errors';
import type { StockDocsService } from '../stock/docs';
import type { Workshop } from './scope';

export type ShiftRow = typeof workshopShifts.$inferSelect;
export type BatchRow = typeof workshopBatches.$inferSelect;

/** Смена цеха; чужая — 404. */
export async function requireShift(ex: Executor, projectId: number, shiftId: number): Promise<ShiftRow> {
  const row = await first(ex.select().from(workshopShifts).where(and(eq(workshopShifts.id, shiftId), eq(workshopShifts.projectId, projectId))));
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Смена не найдена');
  return row;
}

/** Открытая смена для записи. Читается внутри транзакции записи: закрытие не вклинится между проверкой и изменением. */
export async function requireOpenShift(ex: Executor, projectId: number, shiftId: number): Promise<ShiftRow> {
  const row = await requireShift(ex, projectId, shiftId);
  if (row.closedAt) throw new AppError(422, 'SHIFT_CLOSED', 'Смена закрыта');
  return row;
}

export async function openShiftOf(ex: Executor, projectId: number): Promise<ShiftRow | undefined> {
  return first(
    ex
      .select()
      .from(workshopShifts)
      .where(and(eq(workshopShifts.projectId, projectId), isNull(workshopShifts.closedAt)))
      .orderBy(desc(workshopShifts.id))
      .limit(1),
  );
}

/**
 * Количество товаров на складе по документам: приход и расход до момента (`inclusive` — включая момент). Долг «Нет партии»
 * — минус, поэтому остаток считается по документам, а не по партиям.
 */
export async function balanceAt(ex: Executor, warehouseId: number, at: string, inclusive: boolean, itemIds?: readonly number[]): Promise<Map<number, number>> {
  if (itemIds && itemIds.length === 0) return new Map();
  const found = await rows<{ itemId: number; qty: number }>(
    ex,
    sql`
    SELECT l.item_id AS itemId,
           SUM(CASE WHEN d.type = 'receipt' THEN l.qty
                    WHEN d.type = 'count' THEN l.counted_qty - l.expected_qty
                    WHEN d.type = 'transfer' AND d.to_warehouse_id = ${warehouseId} THEN l.qty
                    ELSE -l.qty END) AS qty
      FROM stock_doc_lines l JOIN stock_docs d ON d.id = l.doc_id
     WHERE (d.warehouse_id = ${warehouseId} OR d.to_warehouse_id = ${warehouseId}) AND d.deleted_at IS NULL AND d.status = 'posted'
       AND ${inclusive ? sql`d.at <= ${at}` : sql`d.at < ${at}`}
       ${itemIds ? sql`AND l.item_id IN (${sql.join(itemIds.map((id) => sql`${id}`), sql`, `)})` : sql.empty()}
     GROUP BY l.item_id`,
  );
  return new Map(found.map((r) => [Number(r.itemId), Number(r.qty)]));
}

/** Позже любого документа: остаток «сейчас» включает документы того же мгновения. */
const FOREVER = '9999-12-31T23:59:59.999Z';
export const balanceNow = (ex: Executor, warehouseId: number, itemIds?: readonly number[]) => balanceAt(ex, warehouseId, FOREVER, true, itemIds);

/** Отпустить, заменить или списать больше остатка нельзя (§6). */
export async function assertOnHand(ex: Executor, warehouseId: number, lines: readonly { itemId: number; qty: number }[]): Promise<void> {
  const have = await balanceNow(ex, warehouseId, lines.map((l) => l.itemId));
  lines.forEach((l, i) => {
    const left = have.get(l.itemId) ?? 0;
    if (l.qty > left) {
      const message = `Остаток ${formatQty(left)}, отпускаете ${formatQty(l.qty)}`;
      throw new AppError(422, 'OUT_OF_STOCK', message, { [`lines.${i}.qty`]: message });
    }
  });
}

/** После правки выхода или замеса остаток изделий не ушёл в минус. */
export async function assertNotNegative(ex: Executor, warehouseId: number, itemIds: readonly number[]): Promise<void> {
  for (const qty of (await balanceNow(ex, warehouseId, itemIds)).values()) {
    if (qty < 0) throw new AppError(422, 'OUT_OF_STOCK', 'Эти пачки уже отпущены — сначала исправьте отпуск');
  }
}

export interface ProductSum {
  batches: number;
  /** Мешки указаны у всех замесов — норма есть. */
  normed: boolean;
  bases: number;
  materials: number;
  /** Мешки по ставке карточки — подсказка к зарплате смены. */
  wage: number;
}

/** Замесы смены по изделиям. */
export function sumBatches(batches: readonly BatchRow[]): Map<number, ProductSum> {
  const out = new Map<number, ProductSum>();
  for (const b of batches) {
    const s = out.get(b.productId) ?? { batches: 0, normed: true, bases: 0, materials: 0, wage: 0 };
    out.set(b.productId, { batches: s.batches + 1, normed: s.normed && b.bases > 0, bases: s.bases + b.bases, materials: s.materials + b.materials, wage: s.wage + b.wage });
  }
  return out;
}

export function batchesOf(ex: Executor, shiftIds: readonly number[]): Promise<BatchRow[]> {
  return ex.select().from(workshopBatches).where(inArray(workshopBatches.shiftId, [...shiftIds, -1])).orderBy(workshopBatches.at, workshopBatches.id);
}

export function outputsOf(ex: Executor, shiftIds: readonly number[]): Promise<(typeof workshopOutputs.$inferSelect)[]> {
  return ex.select().from(workshopOutputs).where(inArray(workshopOutputs.shiftId, [...shiftIds, -1]));
}

export function entriesOf(ex: Executor, shiftId: number): Promise<(typeof workshopOutputEntries.$inferSelect)[]> {
  return ex.select().from(workshopOutputEntries).where(eq(workshopOutputEntries.shiftId, shiftId)).orderBy(workshopOutputEntries.at, workshopOutputEntries.id);
}

/** Выход изделий — сумма записей; записи изделия без замесов снимаются (§6). */
export async function syncOutputs(tx: Executor, shiftId: number): Promise<void> {
  const sums = sumBatches(await batchesOf(tx, [shiftId]));
  const totals = new Map<number, number>();
  for (const e of await entriesOf(tx, shiftId)) {
    if (sums.has(e.productId)) totals.set(e.productId, (totals.get(e.productId) ?? 0) + e.packs);
    else await tx.delete(workshopOutputEntries).where(eq(workshopOutputEntries.id, e.id));
  }
  await tx.delete(workshopOutputs).where(eq(workshopOutputs.shiftId, shiftId));
  if (totals.size > 0) await tx.insert(workshopOutputs).values([...totals].map(([productId, packs]) => ({ shiftId, productId, packs })));
}

/**
 * «Поступление» выхода смены (§6): по строке на изделие с выходом, сумма — материалы его замесов. Выхода нет — документа
 * тоже нет. Вызывается после каждой правки замеса или выхода.
 */
export async function syncOutputDoc(tx: Executor, docs: StockDocsService, companyId: number, workshop: Workshop, shift: ShiftRow, userId: number, at: string): Promise<void> {
  const sums = sumBatches(await batchesOf(tx, [shift.id]));
  const lines = (await outputsOf(tx, [shift.id]))
    .filter((o) => o.packs > 0)
    .sort((a, b) => a.productId - b.productId)
    .map((o) => ({ itemId: o.productId, qty: o.packs, amount: sums.get(o.productId)?.materials ?? 0 }));
  const current = (await requireShift(tx, workshop.projectId, shift.id)).outputDocId;
  if (lines.length === 0) {
    if (current === null) return;
    await tx.update(workshopShifts).set({ outputDocId: null }).where(eq(workshopShifts.id, shift.id));
    await docs.removeFor(companyId, current, userId);
  } else if (current === null) {
    const doc = await docs.createFor(
      companyId,
      { type: 'receipt', at, warehouseId: workshop.warehouseId, toWarehouseId: null, counterpartyId: null, reason: null, comment: `Выход смены ${shift.labelDate}`, lines },
      userId,
      { source: 'workshop', sourceRef: sourceRef('output', shift.id) },
    );
    await tx.update(workshopShifts).set({ outputDocId: doc.id }).where(eq(workshopShifts.id, shift.id));
  } else {
    await docs.updateFor(companyId, current, { lines }, userId);
  }
}

/** Ключ источника документа: удалённый документ ключ не освобождает, поэтому каждый — новый. */
export const sourceRef = (kind: string, shiftId: number) => `${kind}:${shiftId}:${crypto.randomUUID()}`;
