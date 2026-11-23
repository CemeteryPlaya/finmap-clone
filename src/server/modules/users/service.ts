import { and, asc, count, eq, isNull, ne } from 'drizzle-orm';
import { MIN_PASSWORD } from '../../../shared/schemas/users';
import { cleanName } from '../../../shared/text';
import type { Db, Executor } from '../../db/client';
import { first } from '../../db/raw';
import { companyAccess, sessions, users } from '../../db/schema';
import { AppError } from '../../errors';
import { mutate } from '../audit/mutate';
import type { AuditService } from '../audit/service';
import { accessOf, activeAdmins, replaceAccess, type AccessRow } from './access';
import { hashPassword, verifyPassword } from './passwords';

export { MIN_PASSWORD };

export interface AuthUser {
  id: number;
  login: string;
  name: string;
  isAdmin: boolean;
}

export interface UserRow extends AuthUser {
  createdAt: string;
  disabledAt: string | null;
  /** Открытые компании; администратору открыты все, список не действует. */
  companyIds: number[];
  /** Из открытых — где «Без аналитики». */
  noAnalyticsIds: number[];
}

export interface UsersService {
  /** Первый пользователь пустой базы — администратор. */
  create(input: { login: string; name: string; password: string; isAdmin?: boolean; companyIds?: number[]; noAnalyticsIds?: number[] }, actorId: number | null): Promise<AuthUser>;
  verifyCredentials(login: string, password: string): Promise<AuthUser | null>;
  getActive(id: number): Promise<AuthUser | null>;
  count(): Promise<number>;
  list(): Promise<UserRow[]>;
  get(id: number): Promise<UserRow | null>;
  /** Имя, сброс пароля, отключение/включение, доступ. Сброс и отключение завершают все сессии пользователя. */
  update(id: number, input: { name?: string; password?: string; disabled?: boolean; isAdmin?: boolean; companyIds?: number[]; companyIdsWas?: number[]; noAnalyticsIds?: number[]; noAnalyticsIdsWas?: number[] }, actorId: number): Promise<UserRow>;
  /** Смена своего пароля: проверка текущего; сессии, кроме keepSessionId, завершаются. */
  changeOwnPassword(id: number, currentPassword: string, newPassword: string, keepSessionId: number | null): Promise<void>;
  /** Сброс пароля из консоли (npm run user:passwd): все сессии пользователя завершаются. */
  setPasswordByLogin(login: string, password: string): Promise<UserRow>;
  /** Права администратора из консоли (npm run user:admin): включает и отключённого пользователя. */
  makeAdminByLogin(login: string): Promise<UserRow>;
}

const LOGIN_RE = /^[a-z0-9._-]{3,32}$/;

export function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

const invalid = (fields: Record<string, string>) => new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', fields);

const ids = (rows: readonly { id: number }[]) => rows.map((r) => r.id);
const limitedIds = (rows: readonly Pick<AccessRow, 'id' | 'role'>[]) => ids(rows.filter((r) => r.role === 'no_analytics'));
const sameIds = (a: readonly number[], b: readonly number[]) => [...a].sort((x, y) => x - y).join() === [...b].sort((x, y) => x - y).join();
/** Доступ строкой истории: «ТОО» или «ТОО (без аналитики)». */
const accessText = (rows: readonly AccessRow[]) => rows.map((c) => (c.role === 'no_analytics' ? `${c.name} (без аналитики)` : c.name));

function toRow(r: typeof users.$inferSelect, access: readonly Pick<AccessRow, 'id' | 'role'>[]): UserRow {
  return { id: r.id, login: r.login, name: r.name, isAdmin: r.isAdmin, createdAt: r.createdAt, disabledAt: r.disabledAt, companyIds: ids(access), noAnalyticsIds: limitedIds(access) };
}

export function createUsersService(db: Db, audit: AuditService, now: () => Date = () => new Date()): UsersService {
  let dummyHash: Promise<string> | null = null;
  const getDummy = () => (dummyHash ??= hashPassword('dummy-password-for-timing'));

  async function requireUser(id: number): Promise<typeof users.$inferSelect> {
    const row = await first(db.select().from(users).where(eq(users.id, id)));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Пользователь не найден');
    return row;
  }

  async function rowOf(ex: Executor, r: typeof users.$inferSelect): Promise<UserRow> {
    return toRow(r, await accessOf(ex, r.id));
  }

  const svc: UsersService = {
    async create(input, actorId) {
      const login = normalizeLogin(input.login);
      const name = cleanName(input.name);
      const fields: Record<string, string> = {};
      if (!LOGIN_RE.test(login)) fields.login = 'Логин: 3–32 символа, латиница, цифры, точка, дефис, подчёркивание';
      if (name.length < 1 || name.length > 100) fields.name = 'Имя: от 1 до 100 символов';
      if (input.password.length < MIN_PASSWORD) fields.password = `Пароль должен быть не короче ${MIN_PASSWORD} символов`;
      if (Object.keys(fields).length) throw invalid(fields);

      // дорогой хэш — до проверки уникальности; проверка и вставка — в одной транзакции записи,
      // поэтому параллельный запрос с тем же логином не вклинится и не уронит вставку уникальным индексом
      const passwordHash = await hashPassword(input.password);
      return mutate(db, audit, async (tx, record) => {
        const exists = await first(tx.select({ id: users.id }).from(users).where(eq(users.login, login)));
        if (exists) throw invalid({ login: 'Логин уже занят' });
        const isAdmin = input.isAdmin === true || Number((await first(tx.select({ n: count() }).from(users)))?.n ?? 0) === 0;
        const [row] = await tx.insert(users).values({ login, name, passwordHash, isAdmin, createdAt: now().toISOString() }).returning({ id: users.id });
        const opened = await replaceAccess(tx, row!.id, input.companyIds ?? [], input.noAnalyticsIds ?? []);
        await record({ userId: actorId, entity: 'user', entityId: row!.id, action: 'create', diff: { login, name, isAdmin, companies: accessText(opened) } });
        return { id: row!.id, login, name, isAdmin };
      });
    },

    async verifyCredentials(login, password) {
      const row = await first(db.select().from(users).where(eq(users.login, normalizeLogin(login))));
      if (!row) {
        await verifyPassword(await getDummy(), password);
        return null;
      }
      const ok = await verifyPassword(row.passwordHash, password);
      if (!ok || row.disabledAt) return null;
      return { id: row.id, login: row.login, name: row.name, isAdmin: row.isAdmin };
    },

    async getActive(id) {
      const row = await first(db.select().from(users).where(eq(users.id, id)));
      if (!row || row.disabledAt) return null;
      return { id: row.id, login: row.login, name: row.name, isAdmin: row.isAdmin };
    },

    async count() {
      return Number((await first(db.select({ n: count() }).from(users)))?.n ?? 0);
    },

    async list() {
      const opened = new Map<number, { id: number; role: AccessRow['role'] }[]>();
      for (const a of await db.select().from(companyAccess).orderBy(asc(companyAccess.companyId))) {
        opened.set(a.userId, [...(opened.get(a.userId) ?? []), { id: a.companyId, role: a.role }]);
      }
      return (await db.select().from(users).orderBy(asc(users.id))).map((r) => toRow(r, opened.get(r.id) ?? []));
    },

    async get(id) {
      const row = await first(db.select().from(users).where(eq(users.id, id)));
      return row ? rowOf(db, row) : null;
    },

    async update(id, input, actorId) {
      await requireUser(id); // 404 до дорогого хэша
      const name = input.name !== undefined ? cleanName(input.name) : undefined;
      const fields: Record<string, string> = {};
      if (name !== undefined && (name.length < 1 || name.length > 100)) fields.name = 'Имя: от 1 до 100 символов';
      if (input.password !== undefined) {
        if (id === actorId) fields.password = 'Свой пароль меняйте в профиле — нужен текущий пароль';
        else if (input.password.length < MIN_PASSWORD) fields.password = `Пароль должен быть не короче ${MIN_PASSWORD} символов`;
      }
      if (Object.keys(fields).length) throw invalid(fields);
      if (input.disabled === true && id === actorId) throw new AppError(422, 'USER_LOCKOUT', 'Нельзя отключить самого себя');
      if (input.isAdmin === false && id === actorId) throw new AppError(422, 'USER_LOCKOUT', 'Нельзя снять права администратора с самого себя');
      const passwordHash = input.password !== undefined ? await hashPassword(input.password) : undefined;

      // состояние читаем и проверяем внутри транзакции, уже после await: два параллельных взаимных отключения
      // не оставят экземпляр без активных пользователей (тот же принцип, что у уникальности логина в create)
      return mutate(db, audit, async (tx, record) => {
        const before = await first(tx.select().from(users).where(eq(users.id, id)));
        if (!before) throw new AppError(404, 'NOT_FOUND', 'Пользователь не найден');
        const disable = input.disabled === true && before.disabledAt === null;
        const enable = input.disabled === false && before.disabledAt !== null;
        if (disable) {
          const active = Number((await first(tx.select({ n: count() }).from(users).where(isNull(users.disabledAt))))?.n ?? 0);
          if (active <= 1) throw new AppError(422, 'USER_LOCKOUT', 'Нельзя отключить последнего активного пользователя');
        }
        const isAdmin = input.isAdmin ?? before.isAdmin;
        // без активного администратора некому выдать доступ: проверка в той же транзакции, что и запись
        if (before.isAdmin && before.disabledAt === null && (disable || !isAdmin) && (await activeAdmins(tx)) <= 1) {
          throw new AppError(422, 'USER_LOCKOUT', 'Нельзя снять последнего администратора');
        }
        const set: Partial<typeof users.$inferInsert> = {};
        const diff = { before: {} as Record<string, unknown>, after: {} as Record<string, unknown> };
        if (name !== undefined && name !== before.name) {
          set.name = name;
          diff.before.name = before.name;
          diff.after.name = name;
        }
        if (disable || enable) {
          set.disabledAt = disable ? now().toISOString() : null;
          diff.before.disabled = !disable;
          diff.after.disabled = disable;
        }
        if (isAdmin !== before.isAdmin) {
          set.isAdmin = isAdmin;
          diff.before.isAdmin = before.isAdmin;
          diff.after.isAdmin = isAdmin;
        }
        if (input.companyIds !== undefined || input.noAnalyticsIds !== undefined) {
          const was = await accessOf(tx, id);
          if ((input.companyIdsWas && !sameIds(ids(was), input.companyIdsWas)) || (input.noAnalyticsIdsWas && !sameIds(limitedIds(was), input.noAnalyticsIdsWas))) {
            throw new AppError(409, 'VERSION_CONFLICT', 'Доступ пользователя только что изменили — откройте окно заново');
          }
          const open = input.companyIds ?? ids(was);
          // без списка «Без аналитики» роли остающихся компаний прежние
          const next = await replaceAccess(tx, id, open, input.noAnalyticsIds ?? limitedIds(was).filter((x) => open.includes(x)));
          if (accessText(was).join() !== accessText(next).join() || !sameIds(ids(was), ids(next))) {
            diff.before.companies = accessText(was);
            diff.after.companies = accessText(next);
          }
        }
        if (passwordHash !== undefined) set.passwordHash = passwordHash;
        // пустой набор колонок не пишем: ничего не меняется или менялись только компании
        const row = Object.keys(set).length === 0 ? before : (await tx.update(users).set(set).where(eq(users.id, id)).returning())[0];
        if (passwordHash !== undefined || disable) await tx.delete(sessions).where(eq(sessions.userId, id));
        if (Object.keys(diff.after).length > 0) await record({ userId: actorId, entity: 'user', entityId: id, action: 'update', diff });
        if (passwordHash !== undefined) await record({ userId: actorId, entity: 'user', entityId: id, action: 'password_change', diff: { reset: true } });
        return rowOf(tx, row!);
      });
    },

    async changeOwnPassword(id, currentPassword, newPassword, keepSessionId) {
      const row = await requireUser(id);
      if (row.disabledAt) throw new AppError(404, 'NOT_FOUND', 'Пользователь не найден');
      if (!(await verifyPassword(row.passwordHash, currentPassword))) throw invalid({ currentPassword: 'Неверный текущий пароль' });
      if (newPassword.length < MIN_PASSWORD) throw invalid({ newPassword: `Пароль должен быть не короче ${MIN_PASSWORD} символов` });
      if (newPassword === currentPassword) throw invalid({ newPassword: 'Новый пароль совпадает с текущим' });
      const passwordHash = await hashPassword(newPassword);
      await mutate(db, audit, async (tx, record) => {
        // пока шёл хэш, администратор мог сбросить пароль или отключить пользователя — его решение не перезаписываем
        const fresh = await first(tx.select({ passwordHash: users.passwordHash, disabledAt: users.disabledAt }).from(users).where(eq(users.id, id)));
        if (!fresh || fresh.disabledAt || fresh.passwordHash !== row.passwordHash) {
          throw new AppError(409, 'VERSION_CONFLICT', 'Пароль только что изменили — войдите заново и повторите');
        }
        await tx.update(users).set({ passwordHash }).where(eq(users.id, id));
        await tx.delete(sessions).where(keepSessionId === null ? eq(sessions.userId, id) : and(eq(sessions.userId, id), ne(sessions.id, keepSessionId)));
        await record({ userId: id, entity: 'user', entityId: id, action: 'password_change' });
      });
    },

    async setPasswordByLogin(login, password) {
      if (password.length < MIN_PASSWORD) throw invalid({ password: `Пароль должен быть не короче ${MIN_PASSWORD} символов` });
      const row = await first(db.select().from(users).where(eq(users.login, normalizeLogin(login))));
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Пользователь не найден');
      const passwordHash = await hashPassword(password);
      await mutate(db, audit, async (tx, record) => {
        await tx.update(users).set({ passwordHash }).where(eq(users.id, row.id));
        await tx.delete(sessions).where(eq(sessions.userId, row.id));
        await record({ userId: null, entity: 'user', entityId: row.id, action: 'password_change', diff: { reset: true, via: 'console' } });
      });
      return rowOf(db, row); // disabledAt — чтобы скрипт предупредил: отключённый пользователь всё равно не войдёт
    },

    async makeAdminByLogin(login) {
      const found = await first(db.select().from(users).where(eq(users.login, normalizeLogin(login))));
      if (!found) throw new AppError(404, 'NOT_FOUND', 'Пользователь не найден');
      return mutate(db, audit, async (tx, record) => {
        const [row] = await tx.update(users).set({ isAdmin: true, disabledAt: null }).where(eq(users.id, found.id)).returning();
        await record({
          userId: null,
          entity: 'user',
          entityId: found.id,
          action: 'update',
          diff: { before: { isAdmin: found.isAdmin, disabled: found.disabledAt !== null }, after: { isAdmin: true, disabled: false }, via: 'console' },
        });
        return rowOf(tx, row!);
      });
    },
  };
  return svc;
}
