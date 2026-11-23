import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '../../src/server/errors';
import { createAuditService } from '../../src/server/modules/audit/service';
import { createUsersService, normalizeLogin } from '../../src/server/modules/users/service';
import { users } from '../../src/server/db/schema';
import { hashPassword } from '../../src/server/modules/users/passwords';
import { createTestDb, type TestDb } from '../helpers/test-db';

let t: TestDb;
afterEach(() => t?.cleanup());

async function setup() {
  t = await createTestDb();
  const audit = createAuditService(t.db);
  return { audit, svc: createUsersService(t.db, audit) };
}

describe('users', () => {
  it('normalizeLogin обрезает пробелы и приводит к нижнему регистру', () => {
    expect(normalizeLogin('  Admin ')).toBe('admin');
  });

  it('создаёт пользователя, хранит argon2id-хэш и пишет историю', async () => {
    const { svc, audit } = await setup();
    const u = await svc.create({ login: ' Admin ', name: 'Владелец', password: 'correct-horse-1' }, null);
    expect(u).toEqual({ id: u.id, login: 'admin', name: 'Владелец', isAdmin: true });
    const row = (await t.db.select().from(users))[0]!;
    expect(row.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect((await audit.list({ companyId: null }))[0]).toMatchObject({ entity: 'user', action: 'create', diff: { login: 'admin', name: 'Владелец' } });
  });

  it('вход нечувствителен к регистру и пробелам логина (Review Focus 1)', async () => {
    const { svc } = await setup();
    await svc.create({ login: 'admin', name: 'В', password: 'correct-horse-1' }, null);
    expect(await svc.verifyCredentials(' ADMIN ', 'correct-horse-1')).toMatchObject({ login: 'admin' });
    expect(await svc.verifyCredentials('admin', 'wrong-password')).toBeNull();
    expect(await svc.verifyCredentials('nobody', 'correct-horse-1')).toBeNull();
  });

  it('отклоняет короткий пароль, плохой логин и дубликат', async () => {
    const { svc } = await setup();
    await expect(svc.create({ login: 'admin', name: 'В', password: 'short' }, null)).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION',
      fields: { password: 'Пароль должен быть не короче 10 символов' },
    });
    await expect(svc.create({ login: 'а б', name: 'В', password: 'correct-horse-1' }, null)).rejects.toBeInstanceOf(AppError);
    await svc.create({ login: 'admin', name: 'В', password: 'correct-horse-1' }, null);
    await expect(svc.create({ login: 'ADMIN', name: 'Д', password: 'correct-horse-1' }, null)).rejects.toMatchObject({
      fields: { login: 'Логин уже занят' },
    });
  });

  it('отключённый пользователь не входит и не считается активным', async () => {
    const { svc } = await setup();
    const u = await svc.create({ login: 'admin', name: 'В', password: 'correct-horse-1' }, null);
    await t.q('UPDATE users SET disabled_at = ? WHERE id = ?', new Date().toISOString(), u.id);
    expect(await svc.verifyCredentials('admin', 'correct-horse-1')).toBeNull();
    expect(await svc.getActive(u.id)).toBeNull();
    expect(await svc.count()).toBe(1);
  });

  it('одновременное создание одного логина: один успех, второй — ошибка поля, а не 500 (Review Focus 1)', async () => {
    const { svc } = await setup();
    const results = await Promise.allSettled([
      svc.create({ login: 'twin', name: 'А', password: 'correct-horse-1' }, null),
      svc.create({ login: 'TWIN', name: 'Б', password: 'correct-horse-1' }, null),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ status: 400, fields: { login: 'Логин уже занят' } });
  });

  it('нельзя отключить последнего активного пользователя', async () => {
    const { svc } = await setup();
    const a = await svc.create({ login: 'alpha', name: 'А', password: 'correct-horse-1' }, null);
    const b = await svc.create({ login: 'beta', name: 'Б', password: 'correct-horse-1' }, null);
    await svc.update(b.id, { disabled: true }, a.id);
    // действие из консоли или от несуществующего актора: a — последний активный
    await expect(svc.update(a.id, { disabled: true }, 999)).rejects.toMatchObject({
      status: 422,
      code: 'USER_LOCKOUT',
      message: 'Нельзя отключить последнего активного пользователя',
    });
  });

  it('параллельное взаимное отключение с паролем не оставляет экземпляр без активных пользователей', async () => {
    const { svc } = await setup();
    const a = await svc.create({ login: 'alpha', name: 'А', password: 'correct-horse-1' }, null);
    const b = await svc.create({ login: 'beta', name: 'Б', password: 'correct-horse-1' }, null);
    // await hashPassword внутри update — окно, в котором раньше обе проверки «активных > 1» проходили
    const results = await Promise.allSettled([
      svc.update(b.id, { disabled: true, password: 'reset-pass-11' }, a.id),
      svc.update(a.id, { disabled: true, password: 'reset-pass-22' }, b.id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: 'USER_LOCKOUT' });
    expect((await svc.list()).filter((u) => u.disabledAt === null)).toHaveLength(1);
  });

  it('смена своего пароля: если администратор сбросил пароль, пока шёл хэш, — 409 и сброс не затирается', async () => {
    const { svc } = await setup();
    const a = await svc.create({ login: 'alpha', name: 'А', password: 'correct-horse-1' }, null);
    const resetHash = await hashPassword('admin-reset-1');
    // changeOwnPassword читает строку и уходит в await verifyPassword (argon2 в пуле потоков): после одного тика setImmediate
    // строка уже прочитана, а проверка пароля ещё идёт — подмена хэша попадает в окно между чтением и транзакцией
    const pending = svc.changeOwnPassword(a.id, 'correct-horse-1', 'self-chosen-pass-1', null);
    await new Promise((r) => setImmediate(r));
    await t.q('UPDATE users SET password_hash = ? WHERE id = ?', resetHash, a.id);
    await expect(pending).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    expect(await svc.verifyCredentials('alpha', 'admin-reset-1')).toMatchObject({ id: a.id });
    expect(await svc.verifyCredentials('alpha', 'self-chosen-pass-1')).toBeNull();
  });

  it('setPasswordByLogin (user:passwd): новый пароль, все сессии пользователя завершены', async () => {
    const { svc } = await setup();
    const u = await svc.create({ login: 'admin', name: 'А', password: 'correct-horse-1' }, null);
    await t.q("INSERT INTO sessions (token_hash, user_id, remember, created_at, expires_at, last_seen_at) VALUES ('h', ?, FALSE, 'x', 'x', 'x')", u.id);
    expect(await svc.setPasswordByLogin(' ADMIN ', 'console-pass-1')).toMatchObject({ login: 'admin', disabledAt: null });
    expect(await svc.verifyCredentials('admin', 'console-pass-1')).toMatchObject({ id: u.id });
    expect(((await t.q('SELECT COUNT(*) n FROM sessions'))[0] as { n: number }).n).toBe(0);
    await expect(svc.setPasswordByLogin('nobody', 'console-pass-1')).rejects.toMatchObject({ status: 404 });
    await expect(svc.setPasswordByLogin('admin', 'short')).rejects.toMatchObject({ status: 400 });
  });
});
