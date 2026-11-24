import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { todayInTimezone } from '../../../shared/dates';
import type { WorkshopMethod } from '../../../shared/schemas/workshop';
import { allocate, type Allocation, type Credit, type Delivery } from '../../../shared/workshop/settle';
import type { Executor } from '../../db/client';
import { rows } from '../../db/raw';
import { operations, workshopPayments, workshopPaymentShifts } from '../../db/schema';

/** Действующая оплата или поправка: у оплаты сумма и дата — операции журнала. */
export interface LedgerPayment {
  id: number;
  kind: 'payment' | 'adjust';
  date: string;
  /** Поправка — со знаком. */
  amount: number;
  method: WorkshopMethod | null;
  who: string | null;
  moveId: number | null;
  shiftIds: number[];
  comment: string | null;
  operationId: number | null;
  version: number;
}

export interface Ledger {
  deliveries: Delivery[];
  payments: LedgerPayment[];
  allocation: Allocation;
}

export const moveUnit = (moveId: number) => `m${moveId}`;

/** Поставки и оплаты цеха; оплата, чей доход удалён в журнале (или стал переводом), не считается. */
export async function loadLedger(ex: Executor, projectId: number, timezone: string): Promise<Ledger> {
  const moves = await rows<{ moveId: number; shiftId: number; who: string | null; date: string; amount: number }>(
    ex,
    sql`
    SELECT m.id AS moveId, s.id AS shiftId, m.who AS who, s.label_date AS date, COALESCE(SUM(l.amount), 0) AS amount
      FROM workshop_moves m JOIN workshop_shifts s ON s.id = m.shift_id JOIN stock_doc_lines l ON l.doc_id = m.doc_id
     WHERE s.project_id = ${projectId} AND m.kind = 'release'
     GROUP BY m.id, s.id, m.who, s.label_date`,
  );
  const deliveries: Delivery[] = moves.map((m) => ({ key: moveUnit(Number(m.moveId)), shiftId: Number(m.shiftId), moveId: Number(m.moveId), who: m.who, date: m.date, amount: Number(m.amount) }));

  const found = await ex
    .select({ p: workshopPayments, paidAt: operations.paidAt, baseAmount: operations.baseAmount, type: operations.type, deletedAt: operations.deletedAt })
    .from(workshopPayments)
    .leftJoin(operations, eq(operations.id, workshopPayments.operationId))
    .where(and(eq(workshopPayments.projectId, projectId), isNull(workshopPayments.removedAt)))
    .orderBy(asc(workshopPayments.id));
  const links = await ex
    .select({ paymentId: workshopPaymentShifts.paymentId, shiftId: workshopPaymentShifts.shiftId })
    .from(workshopPaymentShifts)
    .innerJoin(workshopPayments, eq(workshopPayments.id, workshopPaymentShifts.paymentId))
    .where(eq(workshopPayments.projectId, projectId))
    .orderBy(asc(workshopPaymentShifts.shiftId));
  const shiftsOf = new Map<number, number[]>();
  for (const l of links) shiftsOf.set(l.paymentId, [...(shiftsOf.get(l.paymentId) ?? []), l.shiftId]);

  const payments: LedgerPayment[] = [];
  for (const { p, paidAt, baseAmount, type, deletedAt } of found) {
    const common = { id: p.id, method: p.method, who: p.who, moveId: p.moveId, shiftIds: shiftsOf.get(p.id) ?? [], comment: p.comment, operationId: p.operationId, version: p.version };
    if (p.kind === 'adjust') payments.push({ ...common, kind: 'adjust', date: p.date!, amount: p.amount! });
    else if (paidAt !== null && deletedAt === null && type === 'income') payments.push({ ...common, kind: 'payment', date: todayInTimezone(timezone, new Date(paidAt)), amount: baseAmount! });
  }
  const credits: Credit[] = [];
  for (const p of payments) {
    if (p.kind === 'adjust' && p.amount > 0) deliveries.push({ key: `a${p.id}`, shiftId: null, moveId: null, who: null, date: p.date, amount: p.amount });
    else credits.push({ id: p.id, method: p.kind === 'adjust' ? 'adjust' : p.method!, who: p.who, moveId: p.moveId, shiftIds: p.shiftIds, date: p.date, amount: Math.abs(p.amount) });
  }
  return { deliveries, payments, allocation: allocate(deliveries, credits) };
}

/** Сколько отпуска ещё не оплачено. */
export const restOfMove = (ledger: Ledger, moveId: number) => ledger.allocation.byDelivery.get(moveUnit(moveId))?.rest ?? 0;
