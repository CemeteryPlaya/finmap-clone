import { afterEach, describe, expect, it } from 'vitest';
import { stockWorld, type StockWorld } from '../helpers/stock';

let w: StockWorld;
afterEach(async () => w?.h.t.cleanup());

/** Клуб и цех в одной компании: отчёты клуба — те же, что без цеха (спецификация 2026-11-24-workshop, §11). */
describe('клуб не замечает цеха', () => {
  it('«Прибыль» по проекту, остатки, стоимость, аналитика склада одинаковы до и после цеха со сменой', async () => {
    w = await stockWorld('2026-10-20T12:00:00.000Z');
    await w.receipt('2026-10-02T10:00:00.000Z', [[w.cola, 10_000, 100_000], [w.chips, 5_000, 90_000]]);
    await w.sale('2026-10-03T10:00:00.000Z', [[w.cola, 3_000, 150_000]]);
    await w.writeoff('2026-10-04T10:00:00.000Z', [[w.chips, 1_000]]);
    await w.post(w.ops, { type: 'income', paidAt: '2026-10-03T10:00:00Z', accountId: w.kzt, amount: 150_000, lines: [{ categoryId: w.income, projectId: w.project, amount: 150_000 }] });
    const base = `/api/v1/companies/${w.cid}`;
    const get = async (url: string) => (await w.h.req('GET', url)).json();
    const period = 'from=2026-10-01&to=2026-10-31';
    const view = async () => ({
      // новая категория шаблона цеха — нулевая строка компании, не цифра клуба
      pnl: JSON.parse(JSON.stringify(await get(`${base}/analytics/pnl?${period}&step=month&stock=1&projects=${w.project}`)), (_k, v) => (Array.isArray(v) ? v.filter((r) => !(r && r.kind === 'category' && r.total === 0)) : v)),
      balance: await get(`${w.stock}/balance?warehouse=${w.wh}`),
      value: (await get(`${w.stock}/value`)).warehouses.filter((x: any) => x.warehouseId === w.wh || x.warehouseId === w.wh2),
      items: await get(`${w.stock}/analytics/items?${period}&warehouse=${w.wh}`),
      allItems: await get(`${w.stock}/analytics/items?${period}`),
      lists: await get(`${w.stock}/analytics/lists?days=1`),
      docs: (await get(`${w.stock}/docs?warehouse=${w.wh}`)).docs,
    });
    const before = await view();
    expect(before.value[0]).not.toHaveProperty('parts');
    expect(JSON.stringify(before.pnl)).not.toContain('Подорожание');

    const pid = (await w.post(`${base}/projects`, { name: 'Цех', templateKey: 'workshop', templateParams: {} })).project.id as number;
    const ws = `${base}/workshops`;
    const wh = (await get(ws)).workshops[0].warehouseId as number;
    const flour = (await w.post(`${ws}/materials`, { name: 'Мука', unit: 'kg' })).material.itemId as number;
    const bread = (await w.post(`${ws}/${pid}/products`, { name: 'Лепёшка', normQty: 10_000, price: 70_000, recipe: [{ itemId: flour, qty: 50_000 }] })).product.itemId as number;
    await w.post(`${w.stock}/docs`, { type: 'receipt', at: '2026-10-05T10:00:00.000Z', warehouseId: wh, lines: [{ itemId: flour, qty: 100_000, amount: 2_200_000 }] });
    const sid = (await w.post(`${ws}/${pid}/shifts`, {})).shift.id as number;
    const url = `${ws}/${pid}/shifts/${sid}`;
    await w.post(`${url}/batches`, { productId: bread, bases: 1000 });
    expect((await w.h.req('PUT', `${url}/outputs`, { outputs: [{ productId: bread, packs: 10_000 }] })).statusCode).toBe(200);
    await w.post(`${url}/moves`, { kind: 'release', payment: 'kaspi', lines: [{ itemId: bread, qty: 5_000 }] });
    await w.post(`${url}/close`, { version: 1 });

    expect(await view()).toEqual(before);
    // и наоборот: цех клубного не содержит
    const shop = await get(`${base}/analytics/pnl?${period}&step=month&stock=1&projects=${pid}`);
    expect(JSON.stringify(shop)).not.toContain('150000');
  });
});
