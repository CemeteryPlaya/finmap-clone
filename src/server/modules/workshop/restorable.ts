import { and, eq, isNotNull } from 'drizzle-orm';
import type { Executor } from '../../db/client';
import { first } from '../../db/raw';
import { workshopPayments } from '../../db/schema';
import { AppError } from '../../errors';

/**
 * Восстановление удалённого дохода оплаты («Отмена» в истории, журнал): оплату удалили в «Расчётах» или её заменила правка
 * отпуска — прежнюю операцию вернуть нельзя, деньги оказались бы в журнале дважды. Вызывается внутри транзакции записи.
 */
export async function assertWorkshopRestorable(ex: Executor, operationId: number): Promise<void> {
  const row = await first(
    ex
      .select({ id: workshopPayments.id })
      .from(workshopPayments)
      .where(and(eq(workshopPayments.operationId, operationId), isNotNull(workshopPayments.removedAt))),
  );
  if (row) throw new AppError(409, 'WORKSHOP_REPLACED', 'Эта оплата удалена или заменена — внесите её в «Производстве», вкладка «Расчёты»');
}
