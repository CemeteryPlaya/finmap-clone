import { afterEach, describe, expect, it } from 'vitest';
import { Q, T, workshopWorld, type WorkshopWorld } from '../helpers/workshop';

let w: WorkshopWorld;
afterEach(async () => w?.h.t.cleanup());

const pnl = async (query: string, base = w.base) => (await w.get(`${base}/analytics/pnl?${query}`)) as { rows: any[] };
const find = (rows: any[], id: string): any => rows.flatMap((r) => [r, ...(r.children ?? [])]).find((r) => r.id === id);
const PERIOD = 'from=2026-11-01&to=2026-11-30&step=month&stock=1';

const bake = async (url: string, productId: number, bases: number, packs: number) => {
  await w.post(`${url}/batches`, { productId, bases });
  const res = await w.h.req('PUT', `${url}/outputs`, { outputs: [{ productId, packs: packs * Q }] });
  if (res.statusCode !== 200) throw new Error(res.body);
};
const sell = (url: string, productId: number, n: number) => w.post(`${url}/moves`, { kind: 'release', payment: 'kaspi', lines: [{ itemId: productId, qty: n * Q }] });

describe('«Прибыль» со складом и цех', () => {
  it('«Подорожание материалов»: 100 кг по 200 ₸ и 10 кг по 300 ₸ — пачки на 33 000 ₸, строка −10 000 ₸', async () => {
    w = await workshopWorld();
    const sugar = (await w.post(`${w.ws}/materials`, { name: 'Сахар', unit: 'kg' })).material.itemId as number;
    const bun = (await w.post(`${w.ws}/${w.pid}/products`, { name: 'Булка', normQty: Q, price: 1000 * T, recipe: [{ itemId: sugar, qty: 110 * Q }] })).product.itemId as number;
    await w.buy('2026-11-21T06:00:00.000Z', [[sugar, 100 * Q, 20_000 * T]]);
    await w.buy('2026-11-22T06:00:00.000Z', [[sugar, 10 * Q, 3_000 * T]]);
    const s = await w.openShift();
    await bake(s.url, bun, Q, 10);
    // открытая смена в «Прибыль» не входит
    expect(find((await pnl(PERIOD)).rows, 'expense:stock:materialPrice')).toBeUndefined();
    await w.post(`${s.url}/close`, { version: 1 });
    const { rows } = await pnl(PERIOD);
    expect(find(rows, 'expense:stock:materialPrice')).toMatchObject({ label: 'Подорожание материалов', total: -10_000 * T });
    expect(find(rows, 'expense:stock:writeoff')?.total ?? 0).toBe(0);
  });

  it('смена через полночь: замес 23-го, выход 24-го — по дням без всплесков, всё датой закрытия', async () => {
    w = await workshopWorld('2026-11-23T16:00:00.000Z');
    const s = await w.openShift();
    await w.post(`${s.url}/batches`, { productId: w.bread, bases: Q });
    w.clock('2026-11-24T01:00:00.000Z');
    await w.h.req('PUT', `${s.url}/outputs`, { outputs: [{ productId: w.bread, packs: 33 * Q }] });
    await sell(s.url, w.bread, 20);
    await w.post(`${s.url}/close`, { version: 1 });
    const { rows } = await pnl('from=2026-11-23&to=2026-11-24&step=day&stock=1');
    const profit = find(rows, 'profit').values as number[];
    const cogs = Math.floor((12_920 * T * 20) / 33);
    expect(profit).toEqual([0, 14_000 * T - cogs]);
    expect(find(rows, 'expense:stock:cogs').values).toEqual([0, cogs]);
    expect(find(rows, 'expense:stock:materialPrice')?.total ?? 0).toBe(0);
  });

  it('деньги сходятся: прибыль = доход − оплаченный закуп + остаток склада', async () => {
    w = await workshopWorld();
    const supplier = (await w.post(`${w.base}/counterparties`, { type: 'supplier', name: 'Мельница' })).counterparty.id as number;
    const st = ((await w.get(w.ws)).workshops as any[]).find((x) => x.projectId === w.pid).settings;
    const doc = (await w.post(`${w.stock}/docs`, { type: 'receipt', at: '2026-11-21T06:00:00.000Z', warehouseId: w.wh, counterpartyId: supplier, lines: [{ itemId: w.flour, qty: 100 * Q, amount: 30_000 * T }] })).doc;
    const cat = (await w.get(`${w.base}/categories`)).expense.find((c: any) => c.name === 'Материалы').id as number;
    await w.post(`${w.base}/operations`, { type: 'expense', paidAt: '2026-11-24T00:30:00Z', accountId: st.cashAccountId, amount: 30_000 * T, counterpartyId: supplier, lines: [{ categoryId: cat, projectId: w.pid, amount: 30_000 * T }], stockPayments: [{ docId: doc.id, amount: 30_000 * T }] });
    const s = await w.openShift();
    await bake(s.url, w.bread, 21.5 * Q, 700);
    await sell(s.url, w.bread, 500);
    await w.post(`${s.url}/moves`, { kind: 'return', productId: w.bread, returnedQty: 10 * Q, replacedQty: 5 * Q, reason: 'unsold' });
    await w.post(`${s.url}/moves`, { kind: 'internal', lines: [{ itemId: w.bread, qty: 3 * Q }, { itemId: w.salt, qty: 500 }] });
    await w.post(`${s.url}/close`, { version: 1, counted: [{ productId: w.bread, packs: 190 * Q }] });
    const profit = find((await pnl(PERIOD)).rows, 'profit').total as number;
    const value = (await w.get(`${w.stock}/value`)).total as number;
    // первый закуп (299 500 ₸) денег не потратил — он в складе как подарок, поэтому вычитаем его из остатка
    const bought = (220_000 + 36_000 + 39_000 + 4_500 + 30_000) * T;
    expect(profit).toBe(350_000 * T - bought + value);
  });

  it('левая панель: у цеха материалы и продукция отдельно', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    await bake(s.url, w.bread, Q, 33);
    const own = (await w.get(`${w.stock}/value`)).warehouses.find((x: any) => x.projectId === w.pid);
    expect(own).toMatchObject({ value: 299_500 * T, parts: { materials: (299_500 - 12_920) * T, products: 12_920 * T } });
  });
});
