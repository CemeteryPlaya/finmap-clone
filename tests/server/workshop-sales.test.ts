import { afterEach, describe, expect, it } from 'vitest';
import { loginAs, ORIGIN_HEADERS, seedUser } from '../helpers/test-app';
import { Q, T, workshopWorld, type WorkshopWorld } from '../helpers/workshop';
import { sheetRows } from '../helpers/xlsx-rows';

let w: WorkshopWorld;
afterEach(async () => w?.h.t.cleanup());

const release = (url: string, who: string | null, lines: [number, number][], payment = 'kaspi') => w.post(`${url}/moves`, { kind: 'release', who, payment, lines: lines.map(([itemId, n]) => ({ itemId, qty: n * Q })) });
const sales = (q: string) => w.get(`${w.base}/analytics/workshop-sales?${q}`);
const rowsOf = (q: string) => w.get(`${w.base}/analytics/workshop-sales/rows?${q}`);
const NOV = 'from=2026-11-01&to=2026-11-30';

/** Смена 24.11: лепёшка 100 и 60, патыр 40; возврат 10 лепёшек; внутренний расход не продажа. */
async function night1() {
  const s = await w.openShift();
  for (const [productId, bases] of [[w.bread, 7200], [w.patyr, 2 * Q]]) await w.post(`${s.url}/batches`, { productId, bases });
  await w.h.req('PUT', `${s.url}/outputs`, { outputs: [{ productId: w.bread, packs: 236 * Q }, { productId: w.patyr, packs: 90 * Q }] });
  await release(s.url, 'Машина 1', [[w.bread, 100], [w.patyr, 40]]);
  await release(s.url, 'машина 1', [[w.bread, 60]], 'later');
  await w.post(`${s.url}/moves`, { kind: 'return', productId: w.bread, returnedQty: 10 * Q, replacedQty: 5 * Q, reason: 'unsold' });
  await w.post(`${s.url}/moves`, { kind: 'return', productId: w.bread, returnedQty: 2 * Q, replacedQty: 0, reason: 'defect' });
  await w.post(`${s.url}/moves`, { kind: 'internal', lines: [{ itemId: w.bread, qty: 2 * Q }] });
  await w.post(`${s.url}/close`, { version: 1 });
  return s;
}

/** Смена 25.11: лепёшка 20 без имени, за наличные. */
async function night2(close = true) {
  w.clock('2026-11-24T20:00:00.000Z');
  const s = await w.openShift();
  await release(s.url, null, [[w.bread, 20]], 'cash');
  if (close) await w.post(`${s.url}/close`, { version: 1 });
  return s;
}

describe('«Продажи изделий»', () => {
  it('по изделиям: пачки, сумма, доля, отпусков, в среднем, меньше и больше всего за раз, за смену, возврат; сумма — как в «Отчётах»', async () => {
    w = await workshopWorld();
    await night1();
    await night2();
    const r = await sales(NOV);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ productId: w.bread, projectId: w.pid, name: 'Лепёшка тандырная', packNote: '10 шт', packs: 180 * Q, revenue: 126_000 * T, sales: 3, avg: 60 * Q, min: 20 * Q, max: 100 * Q, perShift: 90 * Q, returned: 12 * Q, defect: 2 * Q, shareBp: 8400 });
    expect(r.rows[1]).toMatchObject({ productId: w.patyr, packs: 40 * Q, revenue: 24_000 * T, sales: 1, avg: 40 * Q, min: 40 * Q, max: 40 * Q, perShift: 20 * Q, returned: 0, shareBp: 1600 });
    expect(r.totals).toEqual({ packs: 220 * Q, revenue: 150_000 * T, sales: 3, shifts: 2, avgPacks: Math.round((220 * Q) / 3), avgRevenue: 50_000 * T });
    const report = await w.get(`${w.ws}/${w.pid}/report?${NOV}`);
    expect([report.sold.revenue, report.sold.packs]).toEqual([r.totals.revenue, r.totals.packs]);
  });

  it('кому: имена без учёта регистра, без имени — отдельно, по сумме', async () => {
    w = await workshopWorld();
    await night1();
    await night2();
    expect((await sales(NOV)).buyers).toEqual([
      { who: 'Машина 1', sales: 2, packs: 200 * Q, revenue: 136_000 * T },
      { who: null, sales: 1, packs: 20 * Q, revenue: 14_000 * T },
    ]);
  });

  it('открытая смена не входит и названа; изделия без продаж — в списке с нулём; архивное без продаж — нет', async () => {
    w = await workshopWorld();
    await night1();
    const s = await night2(false);
    const r = await sales('from=2026-11-25&to=2026-11-25');
    expect(r.totals).toMatchObject({ packs: 0, sales: 0, shifts: 0, avgPacks: null, avgRevenue: null });
    expect(r.rows.map((x: any) => [x.name, x.packs, x.sales, x.avg, x.perShift, x.shareBp])).toEqual([['Лепёшка тандырная', 0, 0, null, null, null], ['Патыр', 0, 0, null, null, null]]);
    expect(r.openShifts).toEqual([{ id: s.id, projectId: w.pid, labelDate: '2026-11-25' }]);
    await w.post(`${w.stock}/items/${w.patyr}/archive`, {});
    // прошлый период ещё с его продажами — остаётся; без них уходит
    expect((await sales('from=2026-11-25&to=2026-11-25')).rows.map((x: any) => x.name)).toEqual(['Лепёшка тандырная', 'Патыр']);
    expect((await sales('from=2026-11-26&to=2026-11-26')).rows.map((x: any) => x.name)).toEqual(['Лепёшка тандырная']);
    expect((await sales('from=2026-11-24&to=2026-11-24')).rows[1]).toMatchObject({ name: 'Патыр', archived: true, packs: 40 * Q });
  });

  it('прошлый период — рядом; цех — фильтр; чужой цех — 404', async () => {
    w = await workshopWorld();
    await night1();
    await night2();
    const r = await sales('from=2026-11-25&to=2026-11-25');
    expect(r.prev).toMatchObject({ from: '2026-11-24', to: '2026-11-24', packs: 200 * Q, revenue: 136_000 * T, sales: 2 });
    expect(r.rows[0]).toMatchObject({ packs: 20 * Q, prevPacks: 160 * Q });
    expect((await sales(`${NOV}&workshop=${w.pid2}`)).rows).toEqual([]);
    expect((await sales(`${NOV}&workshop=${w.pid}`)).totals.packs).toBe(220 * Q);
    const other = await w.h.company('Другая');
    expect((await w.h.req('GET', `/api/v1/companies/${other}/analytics/workshop-sales?${NOV}&workshop=${w.pid}`)).statusCode).toBe(404);
    expect((await w.get(`/api/v1/companies/${other}/analytics/workshop-sales?${NOV}`)).rows).toEqual([]);
    expect((await w.get(`/api/v1/companies/${other}/analytics/workshop-sales/rows?${NOV}&product=${w.bread}`)).items).toEqual([]);
  });

  it('продажи изделия: новые сверху, дата смены, кому, сколько, сумма; страницы', async () => {
    w = await workshopWorld();
    const a = await night1();
    const b = await night2();
    const page = await rowsOf(`${NOV}&product=${w.bread}`);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((i: any) => [i.shiftId, i.labelDate, i.who, i.qty, i.amount])).toEqual([
      [b.id, '2026-11-25', null, 20 * Q, 14_000 * T],
      [a.id, '2026-11-24', 'машина 1', 60 * Q, 42_000 * T],
      [a.id, '2026-11-24', 'Машина 1', 100 * Q, 70_000 * T],
    ]);
    expect(page.items[0]).toMatchObject({ projectId: w.pid });
    const rest = await rowsOf(`${NOV}&product=${w.bread}&cursor=2`);
    expect(rest.items).toHaveLength(1);
  });

  it('Excel с теми же суммами; проверки запроса; «Без аналитики» — 403', async () => {
    w = await workshopWorld();
    await night1();
    const file = await w.h.req('GET', `${w.base}/analytics/workshop-sales.xlsx?${NOV}`);
    expect(file.statusCode).toBe(200);
    const text = JSON.stringify(sheetRows(file.rawPayload));
    expect(text).toContain('Лепёшка тандырная');
    expect(text).toContain('112000');
    for (const q of ['', 'from=2026-11-30&to=2026-11-01', 'from=2015-01-01&to=2026-11-01', `${NOV}&workshop=x`]) {
      expect((await w.h.req('GET', `${w.base}/analytics/workshop-sales?${q}`)).statusCode, q).toBe(400);
    }
    await seedUser(w.h.t, 'zam', 'zam-password-1', [w.cid]);
    await w.h.t.q("UPDATE company_access SET role = 'no_analytics'");
    const cookie = await loginAs(w.h.t, 'zam', 'zam-password-1');
    for (const tail of ['workshop-sales', 'workshop-sales.xlsx', `workshop-sales/rows`]) {
      expect((await w.h.t.app.inject({ method: 'GET', url: `${w.base}/analytics/${tail}?${NOV}&product=${w.bread}`, headers: { ...ORIGIN_HEADERS, cookie } })).statusCode, tail).toBe(403);
    }
  });

  it('карточка в «Аналитике»: группа цеха есть, плиток у неё нет', async () => {
    w = await workshopWorld();
    const s = await w.get(`${w.base}/analytics-settings`);
    expect(s.groups).toEqual([{ key: 'finance', title: 'Финансы' }, { key: 'workshop', title: 'Производственный цех' }]);
    expect(s.dashboards.groups[1].cards).toEqual([{ key: 'sales', visible: true }]);
    expect(s.tiles).toEqual({});
  });
});
