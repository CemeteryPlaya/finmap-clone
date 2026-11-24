import { afterEach, describe, expect, it } from 'vitest';
import { fullCostOf } from '../../src/server/modules/workshop/reports';
import { loginAs, ORIGIN_HEADERS, seedUser } from '../helpers/test-app';
import { Q, T, workshopWorld, type WorkshopWorld } from '../helpers/workshop';
import { sheetRows } from '../helpers/xlsx-rows';

let w: WorkshopWorld;
afterEach(async () => w?.h.t.cleanup());

const release = (url: string, lines: [number, number][], payment = 'kaspi') => w.post(`${url}/moves`, { kind: 'release', payment, lines: lines.map(([itemId, n]) => ({ itemId, qty: n * Q })) });

/** Смена макета: испечено 236 и 90, отпущено 230 и 88 за минусом внутреннего расхода. Было 12 и 5 — нет: первая смена. */
async function shift() {
  const s = await w.openShift();
  for (const [productId, bases] of [[w.bread, 3600], [w.bread, 3600], [w.patyr, 2 * Q]]) await w.post(`${s.url}/batches`, { productId, bases });
  await w.bake(s.url, [[w.bread, 236], [w.patyr, 90]]);
  await w.h.req('PUT', `${s.url}/wage`, { wage: 20_400 * T });
  await release(s.url, [[w.bread, 220], [w.patyr, 83]]);
  return s;
}
const report = (q: string) => w.get(`${w.ws}/${w.pid}/report?${q}`);

describe('отчёт цеха', () => {
  it('три цифры смены: испечено, продано, остаток — как в макете', async () => {
    w = await workshopWorld();
    const s = await shift();
    await w.post(`${s.url}/close`, { version: 1 });
    const r = await report(`shift=${s.id}`);
    expect(r.baked).toEqual({ materials: 120_924 * T, wage: 20_400 * T, overhead: 9_330 * T, tax: 2_192 * T, total: 152_846 * T, packs: 326 * Q });
    expect(r.sold).toEqual({ revenue: 203_800 * T, packs: 303 * Q, kaspi: 203_800 * T, cash: 0, later: 0, tax: 2_038 * T });
    // зарплата 20 400 ₸ по выпуску: лепёшка 15 374,45, патыр 5 025,55; 16 лепёшек по 489,32 и 7 патыров по 390,84
    expect(r.stock).toMatchObject({ packs: 23 * Q, products: 1_056_493, productsSale: 15_400 * T, materials: (299_500 - 120_924) * T });
    expect(r.products.map((p: any) => [p.name, p.packs, p.pack.margin, p.shares.margin])).toEqual([
      ['Лепёшка тандырная', 236 * Q, 20_368, 2909],
      ['Патыр', 90 * Q, 20_316, 3385],
    ]);
    expect(r.products[0]).toMatchObject({ norm: 237_600, deviationBp: -67, outOfTolerance: false, plan: { margin: 21_087 }, target: null });
  });

  it('открытая смена — живые суммы; период — закрытые смены, сумма совпадает', async () => {
    w = await workshopWorld('2026-11-24T01:00:00.000Z');
    const a = await shift();
    expect((await report(`shift=${a.id}`)).baked.total).toBe(152_846 * T);
    expect((await report('from=2026-11-01&to=2026-11-30')).shifts).toEqual([]);
    await w.post(`${a.url}/close`, { version: 1 });
    w.clock('2026-11-24T20:00:00.000Z');
    const b = await w.openShift();
    await w.post(`${b.url}/batches`, { productId: w.patyr, bases: Q });
    await w.bake(b.url, [[w.patyr, 40]]);
    await release(b.url, [[w.patyr, 10]], 'cash');
    await w.post(`${b.url}/close`, { version: 1 });
    const r = await report('from=2026-11-24&to=2026-11-25');
    expect(r.shifts.map((x: any) => x.labelDate)).toEqual(['2026-11-24', '2026-11-25']);
    const [one, two] = [await report(`shift=${a.id}`), await report(`shift=${b.id}`)];
    for (const k of ['materials', 'wage', 'overhead', 'tax', 'total', 'packs']) expect(r.baked[k], k).toBe(one.baked[k] + two.baked[k]);
    expect(r.sold).toMatchObject({ revenue: 209_800 * T, kaspi: 203_800 * T, cash: 6_000 * T, tax: 2_038 * T });
    expect((await report('from=2026-11-25&to=2026-11-25')).shifts).toHaveLength(1);
    // остаток патыра: 7 − 10 продано из старых, 37 из новых
    expect(r.stock.packs).toBe((16 + 37) * Q);
  });

  it('замена и внутренний расход — по себестоимости последнего выпуска; «в долг» — отдельно, оплаченное Kaspi — в налог', async () => {
    w = await workshopWorld();
    const s = await shift();
    await w.post(`${s.url}/moves`, { kind: 'return', productId: w.bread, returnedQty: 10 * Q, replacedQty: 5 * Q, reason: 'unsold' });
    await w.post(`${s.url}/moves`, { kind: 'internal', lines: [{ itemId: w.bread, qty: 2 * Q }, { itemId: w.flour, qty: Q }] });
    const id = (await release(s.url, [[w.bread, 3]], 'later')).shift.moves.at(-1).id as number;
    await w.post(`${s.url}/close`, { version: 1 });
    let r = await report(`shift=${s.id}`);
    const unit = (93_024 * T + 1_537_445 + 7_080 * T) / 236;
    expect(r.returns).toEqual({ returned: 10 * Q, replaced: 5 * Q, cost: Math.round(unit * 5) });
    expect(r.internal).toEqual({ packs: 2 * Q, cost: Math.round(unit * 2) + 220 * T });
    expect(r.sold).toMatchObject({ later: 2_100 * T, kaspi: 203_800 * T });
    await w.post(`${w.ws}/${w.pid}/payments`, { kind: 'payment', date: '2026-11-24', amount: 2_100 * T, method: 'kaspi', moveId: id });
    r = await report(`shift=${s.id}`);
    expect(r.sold).toMatchObject({ later: 0, kaspi: 205_900 * T, tax: 2_059 * T });
  });

  it('остатки: материалы по закупу и по последней цене, продукция по полной себестоимости', async () => {
    w = await workshopWorld();
    await w.buy('2026-11-22T06:00:00.000Z', [[w.flour, 100 * Q, 30_000 * T]]);
    const b = await w.get(`${w.ws}/${w.pid}/balance`);
    const flour = b.materials.find((m: any) => m.itemId === w.flour);
    expect(flour).toMatchObject({ qty: 1100 * Q, value: 250_000 * T, lastValue: 330_000 * T, last: { amount: 30_000 * T } });
    expect(b.products.map((p: any) => [p.name, p.packs, p.full])).toEqual([['Лепёшка тандырная', 0, 0], ['Патыр', 0, 0]]);
    expect(b.totals.materials).toBe(329_500 * T);
    expect((await w.get(`${w.ws}/${w.pid2}/balance`)).totals.materials).toBe(0);
  });

  it('слои: остаток — из последних выпусков; больше выпусков — без цены', () => {
    const layers = [{ packs: 10, cost: 1000 }, { packs: 10, cost: 500 }];
    expect([fullCostOf(0, layers), fullCostOf(5, layers), fullCostOf(15, layers), fullCostOf(30, layers), fullCostOf(-3, layers)]).toEqual([0, 500, 1250, 1500, 0]);
    expect(fullCostOf(5, [{ packs: 0, cost: 0 }, { packs: 10, cost: 100 }])).toBe(50);
  });

  it('Excel с теми же суммами; проверки запроса; чужой цех — 404; «Без аналитики» отчёт видит', async () => {
    w = await workshopWorld();
    const s = await shift();
    await w.post(`${s.url}/close`, { version: 1 });
    const file = await w.h.req('GET', `${w.ws}/${w.pid}/report.xlsx?shift=${s.id}`);
    expect(file.statusCode).toBe(200);
    expect(JSON.stringify(sheetRows(file.rawPayload))).toContain('93024');
    expect((await w.h.req('GET', `${w.ws}/${w.pid}/report`)).statusCode).toBe(400);
    expect((await w.h.req('GET', `${w.ws}/${w.pid}/report?from=2026-11-30&to=2026-11-01`)).statusCode).toBe(400);
    expect((await w.h.req('GET', `${w.ws}/${w.pid}/report?from=2026-01-01&to=2026-11-30`)).statusCode).toBe(400);
    expect((await w.h.req('GET', `${w.ws}/${w.pid2}/report?shift=${s.id}`)).statusCode).toBe(404);
    const other = await w.h.company('Другая');
    for (const tail of ['report?from=2026-11-01&to=2026-11-30', 'balance', 'orders?date=2026-11-24', 'products', 'shifts']) {
      expect((await w.h.req('GET', `/api/v1/companies/${other}/workshops/${w.pid}/${tail}`)).statusCode, tail).toBe(404);
    }
    await seedUser(w.h.t, 'zam', 'zam-password-1', [w.cid]);
    await w.h.t.q("UPDATE company_access SET role = 'no_analytics'");
    const cookie = await loginAs(w.h.t, 'zam', 'zam-password-1');
    expect((await w.h.t.app.inject({ method: 'GET', url: `${w.ws}/${w.pid}/report?shift=${s.id}`, headers: { ...ORIGIN_HEADERS, cookie } })).statusCode).toBe(200);
  });
});

describe('заявки', () => {
  const add = (body: object) => w.h.req('POST', `${w.ws}/${w.pid}/orders`, { date: '2026-11-24', who: null, ...body });
  const get = () => w.get(`${w.ws}/${w.pid}/orders?date=2026-11-24`);

  it('строки на дату, итог, мешки по норме с учётом остатка, нехватка материалов; видна в смене', async () => {
    w = await workshopWorld();
    await add({ productId: w.bread, packs: 200 * Q, who: 'Машина 1' });
    await add({ productId: w.bread, packs: 40 * Q });
    await add({ productId: w.patyr, packs: 900 * Q });
    const r = await get();
    expect(r.orders.map((o: any) => [o.name, o.packs, o.who])).toEqual([['Лепёшка тандырная', 200 * Q, 'Машина 1'], ['Лепёшка тандырная', 40 * Q, null], ['Патыр', 900 * Q, null]]);
    expect(r.plan.products).toMatchObject([{ ordered: 240 * Q, left: 0, bases: 7300 }, { ordered: 900 * Q, bases: 20 * Q }]);
    expect(r.plan.shortage).toEqual([{ itemId: w.flour, name: 'Мука', unit: 'kg', need: 1565 * Q, have: 1000 * Q }]);
    const s = await w.openShift();
    expect(await w.row(s.url, w.bread)).toMatchObject({ ordered: 240 * Q });
  });

  it('правка, удаление, перенос на другую дату; дробные пачки, чужое изделие — отказ; история', async () => {
    w = await workshopWorld();
    const id = (await add({ productId: w.bread, packs: 10 * Q })).json().orders[0].id as number;
    const url = `${w.ws}/${w.pid}/orders/${id}`;
    expect((await w.h.req('PATCH', url, { date: '2026-11-25', productId: w.patyr, packs: 5 * Q })).json().orders).toMatchObject([{ productId: w.patyr, date: '2026-11-25' }]);
    expect((await get()).orders).toEqual([]);
    expect((await add({ productId: w.bread, packs: 1500 })).statusCode).toBe(400);
    expect((await add({ productId: w.flour, packs: Q })).statusCode).toBe(404);
    expect((await w.h.req('DELETE', `${w.ws}/${w.pid2}/orders/${id}`)).statusCode).toBe(404);
    expect((await w.h.req('DELETE', url)).json().orders).toEqual([]);
    expect([await w.h.auditCount('workshop_order', 'create'), await w.h.auditCount('workshop_order', 'update'), await w.h.auditCount('workshop_order', 'delete')]).toEqual([1, 1, 1]);
  });
});
