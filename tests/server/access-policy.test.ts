import { afterEach, describe, expect, it } from 'vitest';
import { isAnalyticsRoute, routeAccess } from '../../src/server/modules/auth/policy';
import { createApi, type ApiHarness } from '../helpers/api';
import { loginAs, ORIGIN_HEADERS, seedUser } from '../helpers/test-app';

let h: ApiHarness;
afterEach(async () => h?.t.cleanup());

type Method = 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** Адрес по шаблону маршрута: компания — `cid`, остальные параметры — 1. */
const fill = (url: string, cid: number) => url.replace(/^(\/api\/v1\/companies\/):[a-z]+/, `$1${cid}`).replace(/:[A-Za-z]+/g, '1');

async function world() {
  h = await createApi();
  const own = await h.company('Своя');
  const foreign = await h.company('Чужая');
  await seedUser(h.t, 'kassir', 'kassir-pass-1', [own]);
  const cookie = await loginAs(h.t, 'kassir', 'kassir-pass-1');
  const call = (method: string, url: string) =>
    h.t.app.inject({ method: method as Method, url, headers: { ...ORIGIN_HEADERS, cookie }, ...(method === 'GET' || method === 'HEAD' || method === 'DELETE' ? {} : { payload: {} }) });
  const upload = (url: string) =>
    h.t.app.inject({ method: 'POST', url, headers: { ...ORIGIN_HEADERS, cookie, 'content-type': 'application/octet-stream', 'x-file-name': 'x.xlsx' }, payload: Buffer.from('x') });
  return { own, foreign, call, upload };
}

describe('политика маршрутов', () => {
  it('доступ решён у каждого маршрута приложения', async () => {
    h = await createApi();
    expect(h.t.app.apiRoutes.length).toBeGreaterThan(150);
    expect(h.t.app.apiRoutes.filter((r) => routeAccess(r.method, r.url) === null)).toEqual([]);
  });

  it('неизвестный маршрут API — не открыт', () => {
    expect(routeAccess('GET', '/api/v1/reports')).toBeNull();
    expect(routeAccess('DELETE', '/api/v1/companies')).toBeNull();
  });

  it('каждый маршрут чужой компании — 404 «Компания не найдена»', async () => {
    const { foreign, call, upload } = await world();
    const before = await h.t.q('SELECT COUNT(*) n FROM audit_log');
    const routes = h.t.app.apiRoutes.filter((r) => routeAccess(r.method, r.url) === 'company');
    for (const r of routes) {
      // загрузка файлов принимает только байты: JSON отклоняется разбором тела (415) раньше проверки доступа
      let res = await call(r.method, fill(r.url, foreign));
      if (res.statusCode === 415) res = await upload(fill(r.url, foreign));
      expect(res.statusCode, `${r.method} ${r.url}: ${res.body}`).toBe(404);
      if (r.method !== 'HEAD') expect(res.json().error.message, `${r.method} ${r.url}`).toBe('Компания не найдена');
    }
    expect(await h.t.q('SELECT COUNT(*) n FROM audit_log')).toEqual(before);
  }, 60_000);

  it('каждый маршрут администратора — 403', async () => {
    const { foreign, call } = await world();
    for (const r of h.t.app.apiRoutes.filter((x) => routeAccess(x.method, x.url) === 'admin')) {
      expect((await call(r.method, fill(r.url, foreign))).statusCode, `${r.method} ${r.url}`).toBe(403);
    }
  });

  it('«Без аналитики»: каждый маршрут «Аналитики» — 403, остальные своей компании — нет', async () => {
    const { own, call, upload } = await world();
    await h.t.q("UPDATE company_access SET role = 'no_analytics'");
    let closed = 0;
    for (const r of h.t.app.apiRoutes.filter((x) => routeAccess(x.method, x.url) === 'company')) {
      let res = await call(r.method, fill(r.url, own));
      if (res.statusCode === 415) res = await upload(fill(r.url, own));
      if (isAnalyticsRoute(r.url)) {
        closed++;
        expect(res.statusCode, `${r.method} ${r.url}`).toBe(403);
        if (r.method !== 'HEAD') expect(res.json().error.message).toBe('Аналитика вам недоступна');
      } else expect(res.statusCode, `${r.method} ${r.url}`).not.toBe(403);
    }
    expect(closed).toBeGreaterThan(30);
    expect(isAnalyticsRoute('/api/v1/companies/:cid/stock/balance')).toBe(false);
    expect(isAnalyticsRoute('/api/v1/companies/:cid/operations')).toBe(false);
  }, 60_000);

  it('обход: экранированный путь, ведущие нули, HEAD', async () => {
    const { own, foreign, call } = await world();
    for (const url of [`/%61pi/v1/companies/${foreign}/accounts`, `/api/v1/companies/00${foreign}/accounts`, `/api/v1/companies/%3${foreign}/accounts`, `/api/v1/companies/${foreign}/accounts?cid=${own}`]) {
      const res = await call('GET', url);
      expect(res.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(res.body).not.toContain('accounts"');
    }
    expect((await call('HEAD', `/api/v1/companies/${foreign}/accounts`)).statusCode).toBe(404);
    expect((await call('GET', `/api/v1/companies/${own}/accounts`)).statusCode).toBe(200);
    expect((await call('GET', '/api/v1/companies/abc/accounts')).statusCode).toBe(404);
  });

  it('без входа — 401 раньше проверки доступа', async () => {
    const { foreign } = await world();
    expect((await h.t.app.inject({ method: 'GET', url: `/api/v1/companies/${foreign}/accounts` })).statusCode).toBe(401);
  });
});
