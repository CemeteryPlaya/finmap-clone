import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createAuditService } from '../../src/server/modules/audit/service';
import { dumpDatabase, restoreDatabase } from '../../src/server/modules/backup/dump';
import { createUsersService } from '../../src/server/modules/users/service';
import { createApi, type ApiHarness } from '../helpers/api';
import { loginAs, ORIGIN_HEADERS } from '../helpers/test-app';
import { createTestDb, type TestDb } from '../helpers/test-db';

let h: ApiHarness;
let target: TestDb | null = null;
afterEach(async () => {
  await h?.t.cleanup();
  await target?.cleanup();
  target = null;
});

const PASS = 'kassir-pass-1';
const as = (cookie: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
  h.t.app.inject({ method, url, headers: { ...ORIGIN_HEADERS, cookie }, ...(payload ? { payload } : {}) });
const add = async (body: object = {}) => {
  const res = await h.req('POST', '/api/v1/users', { login: 'kassir', name: 'Кассир', password: PASS, ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().user as { id: number; isAdmin: boolean; companyIds: number[] };
};
const userDiffs = async () =>
  (await h.t.q<{ diff: string }>("SELECT diff FROM audit_log WHERE entity = 'user' AND action = 'update' ORDER BY id")).map((r) => JSON.parse(r.diff));

describe('доступ пользователей к компаниям', () => {
  it('первый пользователь — администратор; новому не открыто ничего; администратору видно всё', async () => {
    h = await createApi();
    const a = await h.company('А');
    expect((await h.req('GET', '/api/v1/auth/me')).json().user.isAdmin).toBe(true);
    expect(await add()).toMatchObject({ isAdmin: false, companyIds: [] });
    const cookie = await loginAs(h.t, 'kassir', PASS);
    expect((await as(cookie, 'GET', '/api/v1/companies')).json().companies).toEqual([]);
    expect((await as(cookie, 'GET', '/api/v1/companies/summary')).json().companies).toEqual([]);
    expect((await as(cookie, 'GET', `/api/v1/companies/${a}/accounts`)).statusCode).toBe(404);
  });

  it('выдача и снятие действуют на открытую сессию сразу; история — один раз, с названиями', async () => {
    h = await createApi();
    const [a, b] = [await h.company('А'), await h.company('Б')];
    const k = await add({ companyIds: [a] });
    const cookie = await loginAs(h.t, 'kassir', PASS);
    const names = async () => ((await as(cookie, 'GET', '/api/v1/companies')).json().companies as { name: string }[]).map((c) => c.name);
    expect(await names()).toEqual(['А']);
    expect((await as(cookie, 'GET', '/api/v1/companies/summary')).json().companies).toHaveLength(1);

    const res = await h.req('PATCH', `/api/v1/users/${k.id}`, { companyIds: [b, b] });
    expect(res.json().user.companyIds).toEqual([b]);
    expect(await names()).toEqual(['Б']);
    expect((await as(cookie, 'GET', `/api/v1/companies/${a}/accounts`)).json().error).toEqual({ code: 'NOT_FOUND', message: 'Компания не найдена' });
    expect((await as(cookie, 'GET', `/api/v1/companies/${b}/accounts`)).statusCode).toBe(200);

    await h.req('PATCH', `/api/v1/users/${k.id}`, { companyIds: [b] });
    expect(await userDiffs()).toEqual([{ before: { companies: ['А'] }, after: { companies: ['Б'] } }]);
  });

  it('доступ изменили, пока окно было открыто — 409, снятое не возвращается; правка имени доступ не трогает', async () => {
    h = await createApi();
    const [a, b] = [await h.company('А'), await h.company('Б')];
    const k = await add({ companyIds: [a, b] });
    await h.req('PATCH', `/api/v1/users/${k.id}`, { companyIds: [b] }); // другой администратор снял «А»
    const stale = await h.req('PATCH', `/api/v1/users/${k.id}`, { name: 'Новое', companyIds: [a], companyIdsWas: [a, b] });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
    const row = async () => ((await h.req('GET', '/api/v1/users')).json().users as { name: string; companyIds: number[] }[])[1]!;
    expect(await row()).toMatchObject({ name: 'Кассир', companyIds: [b] });
    expect((await h.req('PATCH', `/api/v1/users/${k.id}`, { name: 'Новое' })).statusCode).toBe(200);
    expect(await row()).toMatchObject({ name: 'Новое', companyIds: [b] });
    expect((await h.req('PATCH', `/api/v1/users/${k.id}`, { companyIds: [a, b], companyIdsWas: [b] })).statusCode).toBe(200);
  });

  it('«Без аналитики»: действует сразу, в истории, сохраняется при правке списка; только у открытой компании', async () => {
    h = await createApi();
    const [a, b] = [await h.company('А'), await h.company('Б')];
    const k = await add({ companyIds: [a], noAnalyticsIds: [a] });
    const cookie = await loginAs(h.t, 'kassir', PASS);
    const role = async () => ((await as(cookie, 'GET', '/api/v1/companies')).json().companies as { role: string }[]).map((c) => c.role);
    const pnl = () => as(cookie, 'GET', `/api/v1/companies/${a}/analytics/indicators?from=2026-10-01&to=2026-10-31`);
    expect(await role()).toEqual(['no_analytics']);
    expect((await pnl()).json().error).toEqual({ code: 'NO_ANALYTICS', message: 'Аналитика вам недоступна' });
    expect((await as(cookie, 'GET', `/api/v1/companies/${a}/operations`)).statusCode).toBe(200);

    expect((await h.req('PATCH', `/api/v1/users/${k.id}`, { companyIds: [a, b] })).json().user).toMatchObject({ companyIds: [a, b], noAnalyticsIds: [a] });
    expect((await h.req('PATCH', `/api/v1/users/${k.id}`, { noAnalyticsIds: [], noAnalyticsIdsWas: [b] })).statusCode).toBe(409);
    expect((await h.req('PATCH', `/api/v1/users/${k.id}`, { noAnalyticsIds: [], noAnalyticsIdsWas: [a] })).statusCode).toBe(200);
    expect((await pnl()).json().error?.code).not.toBe('NO_ANALYTICS');
    expect(await userDiffs()).toEqual([
      { before: { companies: ['А (без аналитики)'] }, after: { companies: ['А (без аналитики)', 'Б'] } },
      { before: { companies: ['А (без аналитики)', 'Б'] }, after: { companies: ['А', 'Б'] } },
    ]);
    expect((await h.req('PATCH', `/api/v1/users/${k.id}`, { companyIds: [a], noAnalyticsIds: [b] })).statusCode).toBe(400);
  });

  it('неизвестная компания — ошибка поля, прежний доступ не тронут', async () => {
    h = await createApi();
    const a = await h.company('А');
    const k = await add({ companyIds: [a] });
    const res = await h.req('PATCH', `/api/v1/users/${k.id}`, { companyIds: [999] });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.fields.companyIds).toBe('Компания не найдена');
    expect(((await h.req('GET', '/api/v1/users')).json().users as { companyIds: number[] }[])[1]!.companyIds).toEqual([a]);
  });

  it('администратор: назначить, снять; с себя и последнего — нельзя', async () => {
    h = await createApi();
    await h.company('А');
    const me = (await h.req('GET', '/api/v1/auth/me')).json().user as { id: number };
    const k = await add();
    expect((await h.req('PATCH', `/api/v1/users/${me.id}`, { isAdmin: false })).json().error).toMatchObject({
      code: 'USER_LOCKOUT',
      message: 'Нельзя снять права администратора с самого себя',
    });
    expect((await h.req('PATCH', `/api/v1/users/${k.id}`, { isAdmin: true })).json().user.isAdmin).toBe(true);
    const cookie = await loginAs(h.t, 'kassir', PASS);
    expect((await as(cookie, 'GET', '/api/v1/companies')).json().companies).toHaveLength(1);
    expect((await h.req('PATCH', `/api/v1/users/${k.id}`, { isAdmin: false })).statusCode).toBe(200);
    expect((await as(cookie, 'GET', '/api/v1/users')).json().error).toEqual({ code: 'FORBIDDEN', message: 'Доступно только администратору' });

    // последний администратор: отключение от имени другого (сервис напрямую — в интерфейсе второго администратора нет)
    const users = createUsersService(h.t.db, createAuditService(h.t.db));
    await expect(users.update(me.id, { disabled: true }, k.id)).rejects.toMatchObject({ code: 'USER_LOCKOUT' });
    await expect(users.update(me.id, { isAdmin: false }, k.id)).rejects.toMatchObject({ code: 'USER_LOCKOUT' });
  });

  it('пользователь не может сам себе открыть компанию или сбросить чужой пароль', async () => {
    h = await createApi();
    const a = await h.company('А');
    const me = (await h.req('GET', '/api/v1/auth/me')).json().user as { id: number };
    const k = await add();
    const cookie = await loginAs(h.t, 'kassir', PASS);
    for (const [id, body] of [
      [k.id, { companyIds: [a] }],
      [k.id, { isAdmin: true }],
      [me.id, { password: 'stolen-pass-1' }],
    ] as const) {
      expect((await as(cookie, 'PATCH', `/api/v1/users/${id}`, body)).statusCode).toBe(403);
    }
    await loginAs(h.t);
  });

  it('своё имя меняет сам, права в том же запросе не действуют', async () => {
    h = await createApi();
    await add();
    const cookie = await loginAs(h.t, 'kassir', PASS);
    const res = await as(cookie, 'PATCH', '/api/v1/auth/me', { name: 'Айгуль', isAdmin: true, companyIds: [1] });
    expect(res.json().user).toMatchObject({ name: 'Айгуль', isAdmin: false });
    expect((await as(cookie, 'PATCH', '/api/v1/auth/me', { name: ' ' })).statusCode).toBe(400);
  });

  it('консоль: права администратора отключённому — включён и администратор', async () => {
    h = await createApi();
    const k = await add();
    await h.req('PATCH', `/api/v1/users/${k.id}`, { disabled: true });
    const users = createUsersService(h.t.db, createAuditService(h.t.db));
    expect(await users.makeAdminByLogin('KASSIR')).toMatchObject({ isAdmin: true, disabledAt: null });
    await expect(users.makeAdminByLogin('nobody')).rejects.toMatchObject({ status: 404 });
  });

  it('фильтр истории: только те, кто действовал в этой компании', async () => {
    h = await createApi();
    const [a, b] = [await h.company('А'), await h.company('Б')];
    await add({ companyIds: [b] });
    const cookie = await loginAs(h.t, 'kassir', PASS);
    const tag = await as(cookie, 'POST', `/api/v1/companies/${b}/tags`, { name: 'Метка' });
    expect(tag.statusCode, tag.body).toBe(201);
    const names = async (c: number) => ((await h.req('GET', `/api/v1/companies/${c}/audit/users`)).json().users as { name: string }[]).map((u) => u.name);
    expect(await names(a)).toEqual(['Тест']);
    expect(await names(b)).toEqual(['Кассир', 'Тест']);
  });

  it('выгрузка до доступа: после загрузки первый — администратор, остальным открыты все компании', async () => {
    h = await createApi();
    const [a, b] = [await h.company('А'), await h.company('Б')];
    const k = await add();
    const dump = JSON.parse(zlib.gunzipSync(await dumpDatabase(h.t.db)).toString('utf8')) as { tables: Record<string, Record<string, unknown>[]> };
    delete dump.tables.companyAccess;
    for (const u of dump.tables.users!) delete u.isAdmin;
    expect(JSON.stringify(dump.tables)).not.toContain('no_analytics');
    target = await createTestDb();
    await restoreDatabase(target.db, zlib.gzipSync(JSON.stringify(dump)));
    const list = await createUsersService(target.db, createAuditService(target.db)).list();
    expect(list.map((u) => [u.login, u.isAdmin, u.companyIds])).toEqual([
      ['admin', true, []],
      ['kassir', false, [a, b]],
    ]);
    expect(list[1]!.id).toBe(k.id);

    expect((await target.q<{ role: string }>('SELECT role FROM company_access')).map((r) => r.role)).toEqual(['full', 'full']);

    // выгрузка с доступом возвращает ровно то, что было
    const again = await createTestDb();
    try {
      await restoreDatabase(again.db, await dumpDatabase(h.t.db));
      expect((await createUsersService(again.db, createAuditService(again.db)).list()).map((u) => u.companyIds)).toEqual([[], []]);
    } finally {
      await again.cleanup();
    }
  });
});
