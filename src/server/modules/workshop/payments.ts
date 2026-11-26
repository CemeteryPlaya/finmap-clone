import { and, eq, inArray, isNull } from 'drizzle-orm';
import { formatDateRu, startOfDayUtc, todayInTimezone } from '../../../shared/dates';
import type { WorkshopMethod, WorkshopPaymentInput } from '../../../shared/schemas/workshop';
import type { Db, Executor } from '../../db/client';
import { first } from '../../db/raw';
import { accounts, categories, counterparties, operations, workshopMoves, workshopPayments, workshopPaymentShifts, workshopShifts } from '../../db/schema';
import { AppError } from '../../errors';
import { mutate } from '../audit/mutate';
import type { AuditService } from '../audit/service';
import type { OperationsService } from '../operations/service';
import { loadLedger, restOfMove } from './ledger';
import { requireWorkshop, type Workshop } from './scope';

type PaymentRow = typeof workshopPayments.$inferSelect;
type Money = Extract<WorkshopPaymentInput, { kind: 'payment' }>;
const METHOD_NAME: Record<WorkshopMethod, string> = { kaspi: 'Kaspi', cash: 'наличных' };

/** Реализатор из настроек; архивный или удалённый — без контрагента. */
export async function activeBuyer(ex: Executor, companyId: number, workshop: Workshop): Promise<{ id: number; name: string } | null> {
  if (workshop.settings.buyerId === null) return null;
  const b = await first(ex.select().from(counterparties).where(and(eq(counterparties.id, workshop.settings.buyerId), eq(counterparties.companyId, companyId))));
  return b && !b.archivedAt ? { id: b.id, name: b.name } : null;
}

export interface WorkshopPaymentsService {
  add(companyId: number, projectId: number, input: WorkshopPaymentInput, userId: number): Promise<void>;
  edit(companyId: number, projectId: number, id: number, input: WorkshopPaymentInput, version: number, userId: number): Promise<void>;
  remove(companyId: number, projectId: number, id: number, userId: number): Promise<void>;
  /**
   * Внутри транзакции отпуска: «оплачено сразу» — `paid` (сколько дали) или недостающая сумма отпуска. Меньше — остаток отпуска
   * в долг, больше — лишнее гасит долг: сначала этой точки, потом старые смены.
   */
  payMove(tx: Executor, companyId: number, workshop: Workshop, move: { id: number; shiftId: number; who: string | null; total: number }, method: WorkshopMethod, paid: number | null, userId: number): Promise<void>;
  /** Внутри транзакции отпуска: снять оплаты «сразу» этого отпуска. */
  dropOfMove(tx: Executor, companyId: number, moveId: number, userId: number): Promise<void>;
  /** Внутри транзакции: отпуск удаляют, его отдельная оплата остаётся оплатой смены. */
  detachMove(tx: Executor, move: { id: number; shiftId: number }): Promise<void>;
}

/** Оплаты реализатора (спецификация 2026-11-24-workshop-settlements): каждая — доход журнала датой оплаты. */
export function createWorkshopPayments(d: { db: Db; audit: AuditService; operations: OperationsService; timezone: string; now?: () => Date }): WorkshopPaymentsService {
  const { db, audit, operations: ops } = d;
  const now = d.now ?? (() => new Date());
  const today = () => todayInTimezone(d.timezone, now());
  /** Момент оплаты: сегодня — сейчас, прошлый день — полдень. */
  const momentOf = (date: string) => (date === today() ? now().toISOString() : new Date(Date.parse(startOfDayUtc(date, d.timezone)) + 12 * 3_600_000).toISOString());

  /** Счёт и категория дохода из настроек; не заданы, удалены или в архиве — отказ с подсказкой, ничего не записано. */
  async function target(ex: Executor, companyId: number, workshop: Workshop, method: WorkshopMethod): Promise<{ accountId: number; categoryId: number }> {
    const hint = (what: string) => new AppError(422, 'WORKSHOP_SETTINGS', `Укажите ${what} в настройках цеха «${workshop.name}»`);
    const id = method === 'kaspi' ? workshop.settings.kaspiAccountId : workshop.settings.cashAccountId;
    const account = id === null ? undefined : await first(ex.select().from(accounts).where(and(eq(accounts.id, id), eq(accounts.companyId, companyId))));
    if (!account) throw hint(`счёт для ${METHOD_NAME[method]}`);
    if (account.archivedAt) throw new AppError(422, 'ARCHIVED_REFERENCE', `Счёт «${account.name}» в архиве — верните его или выберите другой в настройках цеха`);
    const catId = workshop.settings.incomeCategoryId;
    const category = catId === null ? undefined : await first(ex.select().from(categories).where(and(eq(categories.id, catId), eq(categories.companyId, companyId))));
    if (!category) throw hint('категорию дохода');
    if (category.archivedAt) throw new AppError(422, 'ARCHIVED_REFERENCE', `Категория «${category.name}» в архиве — верните её или выберите другую в настройках цеха`);
    return { accountId: account.id, categoryId: category.id };
  }

  /** «Оплата: Машина 1, смены 23.11.2026, 24.11.2026. Лепёшечный». */
  async function commentOf(ex: Executor, workshop: Workshop, input: Pick<Money, 'who' | 'shiftIds' | 'comment'>): Promise<string> {
    const shifts = input.shiftIds.length
      ? await ex.select({ date: workshopShifts.labelDate }).from(workshopShifts).where(inArray(workshopShifts.id, input.shiftIds)).orderBy(workshopShifts.labelDate, workshopShifts.id)
      : [];
    const named = shifts.length > 3 ? `смен: ${shifts.length}` : shifts.map((s) => `смена ${formatDateRu(s.date)}`).join(', ');
    return [`Оплата${input.who ? `: ${input.who}` : ' реализатора'}`, named, workshop.name, input.comment].filter(Boolean).join(', ').slice(0, 500);
  }

  async function assertShifts(ex: Executor, projectId: number, shiftIds: readonly number[]): Promise<void> {
    if (shiftIds.length === 0) return;
    const found = await ex.select({ id: workshopShifts.id }).from(workshopShifts).where(and(eq(workshopShifts.projectId, projectId), inArray(workshopShifts.id, [...shiftIds])));
    if (found.length !== shiftIds.length) throw new AppError(404, 'NOT_FOUND', 'Смена не найдена');
  }

  function assertDate(date: string): void {
    if (date > today()) throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { date: 'Дата оплаты — не позже сегодня' });
  }

  async function writeShifts(tx: Executor, paymentId: number, shiftIds: readonly number[]): Promise<void> {
    await tx.delete(workshopPaymentShifts).where(eq(workshopPaymentShifts.paymentId, paymentId));
    if (shiftIds.length > 0) await tx.insert(workshopPaymentShifts).values(shiftIds.map((shiftId) => ({ paymentId, shiftId })));
  }

  /** `links` — смены, к которым отнесена оплата; по умолчанию — смены из ввода (они же в комментарии). */
  async function createMoney(tx: Executor, companyId: number, workshop: Workshop, input: Money, userId: number, links: readonly number[] = input.shiftIds): Promise<number> {
    const { accountId, categoryId } = await target(tx, companyId, workshop, input.method);
    const op = await ops.create(
      companyId,
      {
        type: 'income',
        paidAt: momentOf(input.date),
        accrualDate: null,
        accountId,
        amount: input.amount,
        toAccountId: null,
        toAmount: null,
        counterpartyId: (await activeBuyer(tx, companyId, workshop))?.id ?? null,
        comment: await commentOf(tx, workshop, input),
        lines: [{ categoryId, projectId: workshop.projectId, amount: input.amount }],
        tagIds: [],
        stockPayments: [],
      },
      userId,
    );
    const [row] = await tx
      .insert(workshopPayments)
      .values({ projectId: workshop.projectId, kind: 'payment', operationId: op.id, method: input.method, who: input.who, moveId: input.moveId, comment: input.comment, createdBy: userId, createdAt: now().toISOString() })
      .returning({ id: workshopPayments.id });
    await writeShifts(tx, row!.id, links);
    return row!.id;
  }

  async function requirePayment(ex: Executor, projectId: number, id: number): Promise<PaymentRow> {
    const row = await first(ex.select().from(workshopPayments).where(and(eq(workshopPayments.id, id), eq(workshopPayments.projectId, projectId), isNull(workshopPayments.removedAt))));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Оплата не найдена');
    return row;
  }

  /** Снять оплату: доход журнала удаляется, восстановить его уже нельзя. */
  async function drop(tx: Executor, companyId: number, row: PaymentRow, userId: number): Promise<void> {
    if (row.operationId !== null) {
      const op = await first(tx.select({ deletedAt: operations.deletedAt }).from(operations).where(eq(operations.id, row.operationId)));
      if (op && op.deletedAt === null) await ops.remove(companyId, row.operationId, userId);
    }
    await tx.update(workshopPayments).set({ removedAt: now().toISOString(), version: row.version + 1 }).where(eq(workshopPayments.id, row.id));
  }

  const ofMove = (ex: Executor, moveId: number) => ex.select().from(workshopPayments).where(and(eq(workshopPayments.moveId, moveId), isNull(workshopPayments.removedAt)));

  function change(companyId: number, projectId: number, userId: number, action: 'create' | 'update' | 'delete', fn: (tx: Executor, workshop: Workshop) => Promise<{ id: number; diff: Record<string, unknown> }>): Promise<void> {
    return mutate(
      db,
      audit,
      async (tx, record) => {
        const workshop = await requireWorkshop(tx, companyId, projectId, { writable: true });
        const { id, diff } = await fn(tx, workshop);
        await record({ companyId, userId, entity: 'workshop_payment', entityId: id, action, diff: { workshop: workshop.name, ...diff } });
      },
      { behavior: 'immediate' },
    );
  }

  const shown = (p: WorkshopPaymentInput) => ({ kind: p.kind, date: p.date, amount: p.amount, ...(p.kind === 'payment' ? { method: p.method, who: p.who } : {}), comment: p.comment });

  return {
    add(companyId, projectId, input, userId) {
      return change(companyId, projectId, userId, 'create', async (tx, workshop) => {
        if (input.kind === 'adjust') {
          const [row] = await tx
            .insert(workshopPayments)
            .values({ projectId, kind: 'adjust', date: input.date, amount: input.amount, comment: input.comment, createdBy: userId, createdAt: now().toISOString() })
            .returning({ id: workshopPayments.id });
          return { id: row!.id, diff: shown(input) };
        }
        assertDate(input.date);
        await assertShifts(tx, projectId, input.shiftIds);
        if (input.moveId !== null) {
          const move = await first(
            tx
              .select({ kind: workshopMoves.kind, payment: workshopMoves.payment })
              .from(workshopMoves)
              .innerJoin(workshopShifts, and(eq(workshopShifts.id, workshopMoves.shiftId), eq(workshopShifts.projectId, projectId)))
              .where(eq(workshopMoves.id, input.moveId)),
          );
          if (!move || move.kind !== 'release') throw new AppError(404, 'NOT_FOUND', 'Отпуск не найден');
          const rest = restOfMove(await loadLedger(tx, projectId, d.timezone), input.moveId);
          if (rest === 0) throw new AppError(422, 'MOVE_PAID', 'Этот отпуск уже оплачен');
          if (input.amount > rest) throw new AppError(422, 'MOVE_PAID', 'Больше, чем осталось оплатить за этот отпуск');
          // оплата отдельная, не «сразу»: правка отпуска её не тронет
          await tx.update(workshopMoves).set({ payment: 'later' }).where(eq(workshopMoves.id, input.moveId));
        }
        return { id: await createMoney(tx, companyId, workshop, input, userId), diff: shown(input) };
      });
    },

    edit(companyId, projectId, id, input, version, userId) {
      return change(companyId, projectId, userId, 'update', async (tx, workshop) => {
        const row = await requirePayment(tx, projectId, id);
        if (row.version !== version) throw new AppError(409, 'VERSION_CONFLICT', 'Оплата изменена другим пользователем');
        if (row.kind !== input.kind) throw new AppError(422, 'VALIDATION', 'Вид записи не меняется');
        if (input.kind === 'adjust') {
          await tx.update(workshopPayments).set({ date: input.date, amount: input.amount, comment: input.comment, version: version + 1 }).where(eq(workshopPayments.id, id));
          return { id, diff: { before: { date: row.date, amount: row.amount, comment: row.comment }, after: shown(input) } };
        }
        assertDate(input.date);
        await assertShifts(tx, projectId, input.shiftIds);
        const op = await ops.get(companyId, row.operationId!);
        if (op.deletedAt !== null || op.type !== 'income') throw new AppError(422, 'VALIDATION', 'Доход этой оплаты изменён в журнале');
        const { accountId, categoryId } = await target(tx, companyId, workshop, input.method);
        const sameDay = todayInTimezone(d.timezone, new Date(op.paidAt)) === input.date;
        await ops.update(
          companyId,
          op.id,
          {
            version: op.version,
            paidAt: sameDay ? op.paidAt : momentOf(input.date),
            accountId: input.method === row.method ? op.accountId : accountId,
            amount: input.amount,
            comment: await commentOf(tx, workshop, input),
            lines: [{ categoryId, projectId, amount: input.amount }],
          },
          userId,
        );
        await tx.update(workshopPayments).set({ method: input.method, who: input.who, comment: input.comment, version: version + 1 }).where(eq(workshopPayments.id, id));
        await writeShifts(tx, id, input.shiftIds);
        return { id, diff: { before: { date: todayInTimezone(d.timezone, new Date(op.paidAt)), amount: op.amount, method: row.method, who: row.who, comment: row.comment }, after: shown(input) } };
      });
    },

    remove(companyId, projectId, id, userId) {
      return change(companyId, projectId, userId, 'delete', async (tx) => {
        const row = await requirePayment(tx, projectId, id);
        await drop(tx, companyId, row, userId);
        // оплату «сразу» сняли — отпуск снова в долг
        if (row.moveId !== null) await tx.update(workshopMoves).set({ payment: 'later' }).where(eq(workshopMoves.id, row.moveId));
        return { id, diff: { kind: row.kind, who: row.who, comment: row.comment } };
      });
    },

    async payMove(tx, companyId, workshop, move, method, paid, userId) {
      const own = new Set((await ofMove(tx, move.id)).map((p) => p.id));
      const before = (await loadLedger(tx, workshop.projectId, d.timezone)).payments.reduce((s, p) => s + (own.has(p.id) ? p.amount : 0), 0);
      const amount = paid ?? move.total - before;
      if (amount <= 0) return;
      // смена — только в комментарии: лишнее идёт в долг точки и старые смены, а не другим точкам этой смены
      await createMoney(tx, companyId, workshop, { kind: 'payment', date: today(), amount, method, who: move.who, shiftIds: [move.shiftId], moveId: move.id, comment: null }, userId, []);
    },

    async dropOfMove(tx, companyId, moveId, userId) {
      for (const p of await ofMove(tx, moveId)) await drop(tx, companyId, p, userId);
    },

    async detachMove(tx, move) {
      for (const p of await ofMove(tx, move.id)) await writeShifts(tx, p.id, [move.shiftId]);
      await tx.update(workshopPayments).set({ moveId: null }).where(eq(workshopPayments.moveId, move.id));
    },
  };
}
