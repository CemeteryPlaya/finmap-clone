import { and, eq } from 'drizzle-orm';
import type { Executor } from '../../db/client';
import { first } from '../../db/raw';
import { workshopPostings } from '../../db/schema';
import { AppError } from '../../errors';

/**
 * Восстановление удалённого дохода смены («Отмена» в истории, журнал): если смену открыли заново, оплату провели снова или
 * отпуск изменили, прежнюю операцию вернуть нельзя — доход оказался бы в журнале дважды. Вызывается внутри транзакции записи.
 */
export async function assertWorkshopRestorable(ex: Executor, operationId: number): Promise<void> {
  const row = await first(
    ex
      .select({ id: workshopPostings.operationId })
      .from(workshopPostings)
      .where(and(eq(workshopPostings.operationId, operationId), eq(workshopPostings.superseded, true))),
  );
  if (row) throw new AppError(409, 'WORKSHOP_REPLACED', 'Доход этой смены больше не действует — закройте смену или отметьте оплату в «Производстве»');
}
