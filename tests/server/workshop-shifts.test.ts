import { afterEach, describe, expect, it } from 'vitest';
import { breadBody, Q, T, workshopWorld, type WorkshopWorld } from '../helpers/workshop';

let w: WorkshopWorld;
afterEach(async () => w?.h.t.cleanup());

const batch = (url: string, productId: number, bases: number) => w.h.req('POST', `${url}/batches`, { productId, bases });
const outputs = async (url: string, list: [number, number][]) => {
  let res: any;
  for (const [productId, n] of list) res = await w.h.req('POST', `${url}/outputs`, { productId, packs: n * Q });
  return res;
};
const left = async (item: number) => Number((await w.h.t.q('SELECT COALESCE(SUM(qty_left), 0) n FROM stock_batches WHERE item_id = ?', item))[0]!.n);
const productCost = async (item: number) => Number((await w.h.t.q('SELECT COALESCE(SUM(cost_in), 0) n FROM stock_batches WHERE item_id = ?', item))[0]!.n);

describe('смена: открытие', () => {
  it('одна открытая на цех; другой цех — своя; дата — по времени открытия, поправляется до закрытия', async () => {
    w = await workshopWorld('2026-11-23T16:10:00.000Z');
    const s = await w.openShift();
    expect(await w.shift(s.url)).toMatchObject({ labelDate: '2026-11-24', openedByName: 'Тест', closedAt: null, last: true, version: 1 });
    expect((await w.h.req('POST', `${w.ws}/${w.pid}/shifts`, {})).json().error.message).toBe('Смена этого цеха уже открыта');
    expect((await w.h.req('POST', `${w.ws}/${w.pid2}/shifts`, {})).statusCode).toBe(201);
    expect((await w.h.req('PATCH', s.url, { version: 1, labelDate: '2026-11-23' })).json().shift).toMatchObject({ labelDate: '2026-11-23', version: 2 });
    expect((await w.h.req('PATCH', s.url, { version: 1, labelDate: '2026-11-25' })).statusCode).toBe(409);
    expect((await w.get(`${w.ws}/${w.pid}/shifts`)).shifts).toHaveLength(1);
  });

  it('дату выбирают при открытии: прошлый день — можно, позже завтрашнего — нет', async () => {
    w = await workshopWorld('2026-11-23T06:00:00.000Z');
    const late = await w.h.req('POST', `${w.ws}/${w.pid}/shifts`, { labelDate: '2026-11-25' });
    expect(late.statusCode).toBe(400);
    expect(late.json().error.fields).toEqual({ labelDate: 'Не позже завтрашнего дня' });
    const ok = await w.h.req('POST', `${w.ws}/${w.pid}/shifts`, { labelDate: '2026-11-20' });
    expect(ok.json().shift).toMatchObject({ labelDate: '2026-11-20' });
    const url = `${w.ws}/${w.pid}/shifts/${ok.json().shift.id}`;
    expect((await w.h.req('PATCH', url, { version: 1, labelDate: '2026-11-25' })).statusCode).toBe(400);
    expect((await w.h.req('PATCH', url, { version: 1, labelDate: '2026-11-24' })).json().shift).toMatchObject({ labelDate: '2026-11-24' });
  });

  it('два параллельных открытия — одна смена', async () => {
    w = await workshopWorld();
    const all = await Promise.all([1, 2, 3].map(() => w.h.req('POST', `${w.ws}/${w.pid}/shifts`, {})));
    expect(all.map((r) => r.statusCode).sort()).toEqual([201, 422, 422]);
  });

  it('чужая компания, чужой цех, несуществующая смена — 404', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    const other = await w.h.company('Другая');
    expect((await w.h.req('GET', `/api/v1/companies/${other}/workshops/${w.pid}/shifts/${s.id}`)).statusCode).toBe(404);
    expect((await w.h.req('GET', `${w.ws}/${w.pid2}/shifts/${s.id}`)).statusCode).toBe(404);
    expect((await w.h.req('POST', `${w.ws}/${w.pid2}/shifts/${s.id}/batches`, { productId: w.bread, bases: Q })).statusCode).toBe(404);
    expect((await w.h.req('GET', `${w.ws}/${w.pid}/shifts/999`)).statusCode).toBe(404);
  });
});

describe('замес и выход', () => {
  it('замес списывает материалы по рецептуре × мешки; цены, норма — в строке смены', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    const res = await batch(s.url, w.bread, 3600);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().shortage).toEqual([]);
    expect(await left(w.flour)).toBe(820 * Q);
    expect(await left(w.yeast)).toBe(20 * Q - 1980);
    const b = (await w.shift(s.url)).batches;
    expect(b).toMatchObject([{ productId: w.bread, bases: 3600, materials: 46_512 * T, missingPrice: false, packs: null }]);
    expect(await w.shift(s.url)).toMatchObject({ wage: null, wageByRates: 7_200 * T });
    expect(await w.row(s.url, w.bread)).toMatchObject({ bases: 3600, norm: 118_800, output: null, deviationBp: null, left: 0 });
    // журнал замес не трогает
    expect((await w.h.t.q('SELECT COUNT(*) n FROM operations'))[0]!.n).toBe(0);
  });

  it('выход — поступление пачек на сумму материалов; отклонение и допуск', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    await batch(s.url, w.bread, 3600);
    await batch(s.url, w.bread, 3600);
    await batch(s.url, w.patyr, 2 * Q);
    const res = await outputs(s.url, [[w.bread, 236], [w.patyr, 90]]);
    expect(res.statusCode, res.body).toBe(201);
    expect(await left(w.bread)).toBe(236 * Q);
    expect(await productCost(w.bread)).toBe(93_024 * T);
    expect(await productCost(w.patyr)).toBe(27_900 * T);
    const r = await w.row(s.url, w.bread);
    expect(r).toMatchObject({ output: 236 * Q, norm: 237_600, deviationBp: -67, outOfTolerance: false, left: 236 * Q, opening: 0, other: 0 });
    expect(r.cost).toEqual({ materials: 93_024 * T, wage: 0, overhead: 7_080 * T, tax: 1_652 * T });
    expect((await w.shift(s.url)).totals).toMatchObject({ materials: 120_924 * T, wage: 0, overhead: 9_330 * T, tax: 2_192 * T });
    const entry = (await w.shift(s.url)).outputs.find((o: any) => o.productId === w.bread).id;
    expect((await w.h.req('PATCH', `${s.url}/outputs/${entry}`, { productId: w.bread, packs: 200 * Q })).statusCode).toBe(200);
    expect(await w.row(s.url, w.bread)).toMatchObject({ output: 200 * Q, outOfTolerance: true });
    expect(await left(w.bread)).toBe(200 * Q);
  });

  it('выход без замеса, дробные пачки, замес без рецептуры и из архивного изделия — отказ', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    expect((await outputs(s.url, [[w.bread, 10]])).json().error.message).toBe('Сначала запишите замес: Лепёшка тандырная');
    await batch(s.url, w.bread, Q);
    expect((await w.h.req('POST', `${s.url}/outputs`, { productId: w.bread, packs: 1500 })).statusCode).toBe(400);
    const empty = (await w.post(`${w.ws}/${w.pid}/products`, { name: 'Булка', normQty: Q })).product.itemId as number;
    expect((await batch(s.url, empty, Q)).json().error.message).toBe('У изделия «Булка» нет рецептуры — укажите материалы замеса');
    await w.h.req('POST', `${w.stock}/items/${w.patyr}/archive`, {});
    expect((await batch(s.url, w.patyr, Q)).json().error.message).toBe('Изделие «Патыр» в архиве');
  });

  it('материалов не хватило — замес записан, нехватка названа; закуп задним числом закрывает долг', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    const res = await batch(s.url, w.bread, 21 * Q);
    expect(res.statusCode).toBe(201);
    expect(res.json().shortage).toEqual([{ itemId: w.flour, name: 'Мука', unit: 'kg', qty: 50 * Q }]);
    await w.buy('2026-11-21T06:00:00.000Z', [[w.flour, 100 * Q, 30_000 * T]]);
    expect(Number((await w.h.t.q('SELECT COUNT(*) n FROM stock_allocations WHERE batch_id IS NULL'))[0]!.n)).toBe(0);
  });

  it('закуп задним числом и новая цена не меняют записанный замес', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    await batch(s.url, w.bread, 3600);
    await w.buy('2026-11-22T06:00:00.000Z', [[w.flour, 100 * Q, 90_000 * T]]);
    expect((await w.shift(s.url)).batches[0].materials).toBe(46_512 * T);
    await batch(s.url, w.bread, Q);
    expect((await w.shift(s.url)).batches[1].materials).toBe((12_920 + 50 * 680) * T);
  });

  it('материал без закупа: замес с пометкой «нет цены»', async () => {
    w = await workshopWorld();
    const sesame = (await w.post(`${w.ws}/materials`, { name: 'Кунжут', unit: 'kg' })).material.itemId as number;
    const body = breadBody(w);
    await w.h.req('PATCH', `${w.ws}/${w.pid}/products/${w.bread}`, { ...body, version: 1, recipe: [...body.recipe, { itemId: sesame, qty: 100 }] });
    const s = await w.openShift();
    const res = await batch(s.url, w.bread, Q);
    expect(res.json().shortage).toMatchObject([{ name: 'Кунжут', qty: 100 }]);
    expect((await w.shift(s.url)).batches[0]).toMatchObject({ missingPrice: true, materials: 12_920 * T });
  });

  it('правка и удаление замеса меняют склад и сумму выхода; выход без замеса снимается', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    const id = (await batch(s.url, w.bread, 3600)).json().shift.batches[0].id as number;
    await outputs(s.url, [[w.bread, 118]]);
    const edit = await w.h.req('PATCH', `${s.url}/batches/${id}`, { productId: w.bread, bases: 2 * Q });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(await left(w.flour)).toBe(900 * Q);
    expect(await productCost(w.bread)).toBe(25_840 * T);
    const del = await w.h.req('DELETE', `${s.url}/batches/${id}`);
    expect(del.statusCode, del.body).toBe(200);
    expect(await left(w.flour)).toBe(1000 * Q);
    expect(await left(w.bread)).toBe(0);
    expect((await w.row(s.url, w.bread)).output).toBeNull();
    // снова: новый документ выхода
    await batch(s.url, w.bread, Q);
    expect((await outputs(s.url, [[w.bread, 33]])).statusCode).toBe(201);
    expect(await left(w.bread)).toBe(33 * Q);
  });

  it('пачки уже отпущены — уменьшить выход, убрать замес нельзя, ничего не изменилось', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    const id = (await batch(s.url, w.bread, Q)).json().shift.batches[0].id as number;
    await outputs(s.url, [[w.bread, 33]]);
    await w.post(`${s.url}/moves`, { kind: 'release', payment: 'later', lines: [{ itemId: w.bread, qty: 30 * Q }] });
    const entry = (await w.shift(s.url)).outputs[0].id;
    for (const res of [await w.h.req('PATCH', `${s.url}/outputs/${entry}`, { productId: w.bread, packs: 20 * Q }), await w.h.req('DELETE', `${s.url}/outputs/${entry}`), await w.h.req('DELETE', `${s.url}/batches/${id}`)]) {
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.message).toBe('Эти пачки уже отпущены — сначала исправьте отпуск');
    }
    expect(await w.row(s.url, w.bread)).toMatchObject({ output: 33 * Q, left: 3 * Q });
    expect(await left(w.flour)).toBe(950 * Q);
  });

  it('остаток прошлой смены переходит в «было»; заявка на дату видна в строке', async () => {
    w = await workshopWorld('2026-11-23T16:00:00.000Z');
    const a = await w.openShift();
    await batch(a.url, w.bread, Q);
    await outputs(a.url, [[w.bread, 33]]);
    w.clock('2026-11-24T01:00:00.000Z');
    await w.post(`${a.url}/close`, { version: 1 });
    w.clock('2026-11-24T16:00:00.000Z');
    const b = await w.openShift();
    expect(await w.row(b.url, w.bread)).toMatchObject({ opening: 33 * Q, left: 33 * Q, output: null });
    await batch(b.url, w.bread, Q);
    await outputs(b.url, [[w.bread, 30]]);
    expect(await w.row(b.url, w.bread)).toMatchObject({ opening: 33 * Q, output: 30 * Q, left: 63 * Q, other: 0 });
    // закрытая смена показывает своё
    expect(await w.row(a.url, w.bread)).toMatchObject({ opening: 0, output: 33 * Q, left: 33 * Q });
  });

  it('в закрытой смене ничего не меняется', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    const id = (await batch(s.url, w.bread, Q)).json().shift.batches[0].id as number;
    await outputs(s.url, [[w.bread, 33]]);
    await w.post(`${s.url}/close`, { version: 1 });
    const tries = [
      await batch(s.url, w.bread, Q),
      await w.h.req('PATCH', `${s.url}/batches/${id}`, { productId: w.bread, bases: Q }),
      await w.h.req('DELETE', `${s.url}/batches/${id}`),
      await outputs(s.url, [[w.bread, 10]]),
      await w.h.req('PUT', `${s.url}/wage`, { wage: 1 }),
      await w.h.req('PATCH', s.url, { version: 2, labelDate: '2026-11-01' }),
      await w.h.req('POST', `${s.url}/moves`, { kind: 'internal', lines: [{ itemId: w.bread, qty: Q }] }),
    ];
    for (const r of tries) expect(r.json().error).toMatchObject({ code: 'SHIFT_CLOSED', message: 'Смена закрыта' });
  });

  it('замес с указанными материалами: сколько ушло, без мешков — нормы нет; изделие без рецептуры', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    const bun = (await w.post(`${w.ws}/${w.pid}/products`, { name: 'Булка', normQty: 10 * Q, price: 100 * T })).product.itemId as number;
    const add = (body: object) => w.h.req('POST', `${s.url}/batches`, body);
    const one = await add({ productId: bun, lines: [{ itemId: w.flour, qty: 47_350 }, { itemId: w.salt, qty: 700 }] });
    expect(one.statusCode, one.body).toBe(201);
    expect(await left(w.flour)).toBe(1000 * Q - 47_350);
    await add({ productId: bun, bases: 2 * Q, lines: [{ itemId: w.flour, qty: 12_000 }] });
    const shift = await w.shift(s.url);
    expect(shift.batches[0]).toMatchObject({ bases: 0, materials: 10_417 * T + 63 * T, lines: [{ name: 'Мука', qty: 47_350, cost: 10_417 * T }, { name: 'Соль', qty: 700, cost: 63 * T }] });
    // общий расход смены
    expect(shift.materials).toMatchObject([{ itemId: w.flour, qty: 59_350, cost: 13_057 * T }, { itemId: w.salt, qty: 700 }]);
    expect(await w.row(s.url, bun)).toMatchObject({ batches: 2, bases: 2 * Q, norm: 0 });
    // правка: материал убран, другой добавлен
    const edit = await w.h.req('PATCH', `${s.url}/batches/${shift.batches[0].id}`, { productId: bun, lines: [{ itemId: w.flour, qty: 40 * Q }, { itemId: w.oil, qty: 300 }] });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(await left(w.salt)).toBe(50 * Q);
    expect(await left(w.oil)).toBe(50 * Q - 300);
  });

  it('замес: пусто, повтор, чужой и архивный материал — отказ, склад не тронут', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    const add = (lines: object[]) => w.h.req('POST', `${s.url}/batches`, { productId: w.bread, lines });
    expect((await w.h.req('POST', `${s.url}/batches`, { productId: w.bread })).statusCode).toBe(400);
    expect((await add([])).statusCode).toBe(400);
    expect((await add([{ itemId: w.flour, qty: Q }, { itemId: w.flour, qty: Q }])).statusCode).toBe(400);
    expect((await add([{ itemId: w.bread, qty: Q }])).json().error.fields).toEqual({ 'lines.0.itemId': 'Материал не найден' });
    const eggs = (await w.post(`${w.ws}/materials`, { name: 'Яйца', unit: 'pcs' })).material.itemId as number;
    expect((await add([{ itemId: w.flour, qty: Q }, { itemId: eggs, qty: 1500 }])).json().error.fields).toEqual({ 'lines.1.qty': 'Только целое количество' });
    await w.h.req('POST', `${w.stock}/items/${eggs}/archive`, {});
    expect((await add([{ itemId: eggs, qty: Q }])).json().error.message).toBe('Материал «Яйца» в архиве — выберите другой');
    expect(await left(w.flour)).toBe(1000 * Q);
    expect((await w.shift(s.url)).batches).toEqual([]);
  });

  it('выход из выбранного замеса: записи складываются; удалили замес — его выход остаётся у изделия', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    const a = (await batch(s.url, w.bread, Q)).json().shift.batches[0].id as number;
    const b = (await batch(s.url, w.bread, 2 * Q)).json().shift.batches[1].id as number;
    const out = (batchId: number | null, n: number, productId = w.bread) => w.h.req('POST', `${s.url}/outputs`, { batchId, productId, packs: n * Q });
    expect((await out(a, 30)).statusCode).toBe(201);
    expect((await out(a, 3)).statusCode).toBe(201);
    expect((await out(b, 60)).statusCode).toBe(201);
    expect((await out(a, 1, w.patyr)).statusCode).toBe(400);
    expect((await out(999, 1)).statusCode).toBe(404);
    const shift = await w.shift(s.url);
    expect(shift.batches.map((x: any) => x.packs)).toEqual([33 * Q, 60 * Q]);
    expect(await w.row(s.url, w.bread)).toMatchObject({ output: 93 * Q, left: 93 * Q });
    expect((await w.h.req('DELETE', `${s.url}/outputs/${shift.outputs[1].id}`)).statusCode).toBe(200);
    expect((await w.h.req('DELETE', `${s.url}/batches/${a}`)).statusCode).toBe(200);
    expect(await w.row(s.url, w.bread)).toMatchObject({ output: 90 * Q });
    expect(await productCost(w.bread)).toBe(25_840 * T);
    expect((await w.shift(s.url)).outputs.map((o: any) => o.batchId)).toEqual([null, b]);
    // замес стал другим изделием — его выход тоже
    await w.h.req('PATCH', `${s.url}/batches/${b}`, { productId: w.patyr, bases: Q });
    expect((await w.row(s.url, w.patyr)).output).toBe(60 * Q);
    expect((await w.row(s.url, w.bread)).output).toBeNull();
  });

  it('зарплата смены — вручную: делится по выпуску, пусто — не указана', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    await batch(s.url, w.bread, Q);
    await batch(s.url, w.patyr, Q);
    await outputs(s.url, [[w.bread, 30], [w.patyr, 35]]);
    const set = await w.h.req('PUT', `${s.url}/wage`, { wage: 8_000 * T });
    expect(set.statusCode, set.body).toBe(200);
    expect((await w.row(s.url, w.bread)).cost.wage).toBe(4_000 * T);
    expect((await w.row(s.url, w.patyr)).cost.wage).toBe(4_000 * T);
    expect((await w.h.req('PUT', `${s.url}/wage`, { wage: -1 })).statusCode).toBe(400);
    await w.h.req('PUT', `${s.url}/wage`, { wage: null });
    expect((await w.shift(s.url)).totals.wage).toBe(0);
    expect((await w.h.t.q('SELECT COUNT(*) n FROM operations'))[0]!.n).toBe(0);
  });

  it('история смены: замес, выход', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    await batch(s.url, w.bread, Q);
    await outputs(s.url, [[w.bread, 33]]);
    expect(await w.h.auditCount('workshop_shift', 'create')).toBe(1);
    expect(await w.h.auditCount('workshop_shift', 'update')).toBe(2);
  });
});
