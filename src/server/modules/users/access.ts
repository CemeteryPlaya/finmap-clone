import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Executor } from '../../db/client';
import { exec, first } from '../../db/raw';
import { companies, companyAccess, users } from '../../db/schema';
import { AppError } from '../../errors';

/** Доступ пользователей к компаниям (спецификация 2026-11-23-company-access). Администратору открыты все — вне таблицы. */
export type CompanyRole = 'full' | 'no_analytics';

export interface CompanyAccess {
  /** Роль в компании; null — компания не открыта. */
  role(userId: number, companyId: number): Promise<CompanyRole | null>;
  /** Открытые компании и роль в каждой. */
  roles(userId: number): Promise<Map<number, CompanyRole>>;
}

export interface AccessRow {
  id: number;
  name: string;
  role: CompanyRole;
}

export function createCompanyAccess(db: Db): CompanyAccess {
  return {
    async role(userId, companyId) {
      const row = await first(
        db
          .select({ role: companyAccess.role })
          .from(companyAccess)
          .where(and(eq(companyAccess.userId, userId), eq(companyAccess.companyId, companyId))),
      );
      return row?.role ?? null;
    },
    async roles(userId) {
      const rows = await db.select({ id: companyAccess.companyId, role: companyAccess.role }).from(companyAccess).where(eq(companyAccess.userId, userId));
      return new Map(rows.map((r) => [r.id, r.role]));
    },
  };
}

/** Открытые компании пользователя по порядку id. */
export async function accessOf(ex: Executor, userId: number): Promise<AccessRow[]> {
  return ex
    .select({ id: companies.id, name: companies.name, role: companyAccess.role })
    .from(companyAccess)
    .innerJoin(companies, eq(companies.id, companyAccess.companyId))
    .where(eq(companyAccess.userId, userId))
    .orderBy(asc(companies.id));
}

/** Заменить открытые компании; неизвестная компания — ошибка поля. `noAnalytics` — где «Без аналитики». Результат — новый список. */
export async function replaceAccess(ex: Executor, userId: number, ids: readonly number[], noAnalytics: readonly number[]): Promise<AccessRow[]> {
  const wanted = [...new Set(ids)];
  const limited = new Set(noAnalytics);
  if (noAnalytics.some((id) => !wanted.includes(id))) {
    throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { companyIds: '«Без аналитики» — только у открытой компании' });
  }
  if (wanted.length > 0) {
    const known = await ex.select({ id: companies.id }).from(companies).where(inArray(companies.id, wanted));
    if (known.length !== wanted.length) throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { companyIds: 'Компания не найдена' });
  }
  await ex.delete(companyAccess).where(eq(companyAccess.userId, userId));
  if (wanted.length > 0) await ex.insert(companyAccess).values(wanted.map((companyId) => ({ userId, companyId, role: limited.has(companyId) ? ('no_analytics' as const) : ('full' as const) })));
  return accessOf(ex, userId);
}

export async function activeAdmins(ex: Executor): Promise<number> {
  const row = await first(ex.select({ n: count() }).from(users).where(and(eq(users.isAdmin, true), isNull(users.disabledAt))));
  return Number(row?.n ?? 0);
}

/**
 * Загрузка выгрузки, снятой до появления доступа: то же, что делает миграция, — администратор — первый активный
 * пользователь (нет активных — первый), остальным открыты все компании.
 */
export async function backfillAccess(ex: Executor): Promise<void> {
  const active = await first(ex.select({ id: sql<number | null>`MIN(${users.id})` }).from(users).where(isNull(users.disabledAt)));
  const any = await first(ex.select({ id: sql<number | null>`MIN(${users.id})` }).from(users));
  const admin = active?.id ?? any?.id;
  if (admin === null || admin === undefined) return;
  await ex.update(users).set({ isAdmin: true }).where(eq(users.id, Number(admin)));
  await exec(ex, sql`INSERT INTO company_access (user_id, company_id) SELECT u.id, c.id FROM users u CROSS JOIN companies c WHERE u.id <> ${Number(admin)}`);
}
