import { afterEach, describe, expect, it } from 'vitest';
import { breadBody, Q, T, workshopWorld, type WorkshopWorld } from '../helpers/workshop';

let w: WorkshopWorld;
afterEach(async () => w?.h.t.cleanup());

const products = async (pid = w.pid) => (await w.get(`${w.ws}/${pid}/products`)).products as any[];
const bread = async () => (await products()).find((p) => p.itemId === w.bread);
const patch = (body: object, id = w.bread, pid = w.pid) => w.h.req('PATCH', `${w.ws}/${pid}/products/${id}`, body);

describe('изделия, материалы, рецептура', () => {
  it('план на пачку по рецептуре и последним ценам, доли цены', async () => {
    w = await workshopWorld();
    const p = await bread();
    expect(p).toMatchObject({ name: 'Лепёшка тандырная', packNote: '10 шт', baseLabel: 'мешок', price: 700 * T, materials: 12_920 * T, missing: [], version: 1, target: null });
    expect(p.recipe.map((l: any) => [l.name, l.unit, l.cost])).toEqual([
      ['Мука', 'kg', 11_000 * T],
      ['Дрожжи', 'kg', 990 * T],
      ['Масло', 'l', 858 * T],
      ['Соль', 'kg', 72 * T],
    ]);
    expect(p.plan).toEqual({ materials: 39_152, wage: 6_061, overhead: 3_000, tax: 700, price: 70_000, margin: 21_087 });
    expect(p.shares).toEqual({ materials: 5593, wage: 866, overhead: 429, tax: 100, margin: 3012 });
    expect(await products(w.pid2)).toEqual([]);
  });

  it('новый закуп меняет план; история цен — новые сверху', async () => {
    w = await workshopWorld();
    await w.buy('2026-11-22T06:00:00.000Z', [[w.flour, 100 * Q, 24_000 * T]]);
    expect((await bread()).materials).toBe((12_920 + 1_000) * T);
    const prices = (await w.get(`${w.ws}/materials/${w.flour}/prices`)).prices as any[];
    expect(prices.map((p) => [p.qty, p.amount])).toEqual([
      [100 * Q, 24_000 * T],
      [1000 * Q, 220_000 * T],
    ]);
    const m = ((await w.get(`${w.ws}/materials`)).materials as any[]).find((x) => x.itemId === w.flour);
    expect(m.last).toMatchObject({ amount: 24_000 * T, qty: 100 * Q });
  });

  it('материал без закупа назван; изделие — товар в пачках, материал изделием не становится', async () => {
    w = await workshopWorld();
    const sesame = (await w.post(`${w.ws}/materials`, { name: 'Кунжут', unit: 'kg' })).material.itemId as number;
    const body = breadBody(w);
    expect((await patch({ ...body, version: 1, recipe: [...body.recipe, { itemId: sesame, qty: 500 }] })).json().product.missing).toEqual([sesame]);
    const item = ((await w.get(`${w.stock}/items`)).items as any[]).find((i) => i.id === w.bread);
    expect(item).toMatchObject({ unit: 'pack', salePrice: 700 * T, isCombo: false });
    // изделие в рецептуру не входит: оно не материал
    const bad = await patch({ ...body, version: 2, recipe: [{ itemId: w.patyr, qty: 1000 }] });
    expect(bad.json().error.fields['recipe.0.itemId']).toBe('Материал не найден');
  });

  it('проверки: повтор материала, чужой материал, цель не 100 %, норма 0, чужой цех — отказ', async () => {
    w = await workshopWorld();
    const body = { ...breadBody(w), version: 1 };
    const twice = await patch({ ...body, recipe: [body.recipe[0], body.recipe[0]] });
    expect(twice.statusCode).toBe(400);
    expect((await patch({ ...body, normQty: 0 })).statusCode).toBe(400);
    const target = await patch({ ...body, target: { materials: 5500, wage: 900, overhead: 400, tax: 100, margin: 3000 } });
    expect(target.json().error.fields.target).toBe('Сумма долей должна быть 100 %');
    expect((await patch({ ...body, target: { materials: 5500, wage: 900, overhead: 400, tax: 100, margin: 3100 } })).json().product.target.margin).toBe(3100);
    expect((await patch({ ...body, version: 2 }, w.bread, w.pid2)).statusCode).toBe(404);
    const other = await w.h.company('Другая');
    expect((await w.h.req('GET', `/api/v1/companies/${other}/workshops/${w.pid}/products`)).statusCode).toBe(404);
    expect((await w.h.req('GET', `/api/v1/companies/${other}/workshops/materials/${w.flour}/prices`)).statusCode).toBe(404);
  });

  it('устаревшая правка — 409; цена — с сегодняшней даты; история изменений', async () => {
    w = await workshopWorld();
    const body = breadBody(w);
    const ok = await patch({ ...body, version: 1, price: 750 * T, wage: 2_500 * T });
    expect(ok.json().product).toMatchObject({ price: 750 * T, wage: 2_500 * T, version: 2 });
    expect((await patch({ ...body, version: 1 })).statusCode).toBe(409);
    // без изменений — без истории и новой версии
    await patch({ ...body, version: 2, price: 750 * T, wage: 2_500 * T });
    expect((await bread()).version).toBe(2);
    expect(await w.h.auditCount('workshop_product', 'update')).toBe(1);
    expect(await w.h.auditCount('workshop_product', 'create')).toBe(2);
  });

  it('одноимённый материал — отказ, материал не остаётся без товара; материал в рецептуре не удалить', async () => {
    w = await workshopWorld();
    expect((await w.h.req('POST', `${w.ws}/materials`, { name: 'мука', unit: 'kg' })).statusCode).toBe(400);
    expect((await w.get(`${w.ws}/materials`)).materials).toHaveLength(4);
    const sugar = (await w.post(`${w.ws}/materials`, { name: 'Сахар', unit: 'kg' })).material.itemId as number;
    const body = breadBody(w);
    await patch({ ...body, version: 1, recipe: [{ itemId: sugar, qty: 1000 }] });
    const del = await w.h.req('DELETE', `${w.stock}/items/${sugar}`);
    expect(del.json().error.message).toBe('Материал входит в рецептуру «Лепёшка тандырная» — уберите его из состава');
    await patch({ ...body, version: 2 });
    expect((await w.h.req('DELETE', `${w.stock}/items/${sugar}`)).statusCode).toBe(204);
  });

  it('настройки цеха: чужие ссылки и валютный счёт — ошибки полей; история', async () => {
    w = await workshopWorld();
    const put = (body: object) => w.h.req('PUT', `${w.ws}/${w.pid}/settings`, body);
    const s = ((await w.get(w.ws)).workshops as any[]).find((x) => x.projectId === w.pid).settings;
    const body = { kaspiAccountId: s.kaspiAccountId, cashAccountId: s.cashAccountId, incomeCategoryId: s.incomeCategoryId, buyerId: null, taxBp: 300 };
    expect((await put(body)).json().settings.taxBp).toBe(300);
    const usd = (await w.post(`${w.base}/accounts`, { name: 'USD', currency: 'USD', openedAt: '2026-10-01', startingBalance: 0 })).account.id;
    const other = await w.h.company('Другая');
    const alien = (await w.post(`/api/v1/companies/${other}/accounts`, { name: 'Чужой', currency: 'KZT', openedAt: '2026-10-01', startingBalance: 0 })).account.id;
    const bad = await put({ ...body, kaspiAccountId: usd, cashAccountId: alien, buyerId: 999, incomeCategoryId: 999 });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().error.fields).sort()).toEqual(['buyerId', 'cashAccountId', 'incomeCategoryId', 'kaspiAccountId']);
    expect(await w.h.auditCount('workshop_settings', 'update')).toBe(1);
  });
});
