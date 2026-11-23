import { afterEach, describe, expect, it } from 'vitest';
import { breadBody, Q, T, workshopWorld, type WorkshopWorld } from '../helpers/workshop';

let w: WorkshopWorld;
afterEach(async () => w?.h.t.cleanup());

const move = (url: string, body: object) => w.h.req('POST', `${url}/moves`, body);
const release = (url: string, lines: [number, number][], payment = 'kaspi', who: string | null = null) =>
  move(url, { kind: 'release', payment, who, lines: lines.map(([itemId, n]) => ({ itemId, qty: n * Q })) });
const close = (url: string, version = 1, counted: [number, number][] = []) =>
  w.h.req('POST', `${url}/close`, { version, counted: counted.map(([productId, n]) => ({ productId, packs: n * Q })) });
const ops = () => w.h.t.q<{ type: string; amount: number; comment: string; account: string }>(
  'SELECT o.type, o.amount, o.comment, a.name account FROM operations o JOIN accounts a ON a.id = o.account_id WHERE o.deleted_at IS NULL ORDER BY o.id',
);
const left = async (item: number) => Number((await w.h.t.q('SELECT COALESCE(SUM(qty_left), 0) n FROM stock_batches WHERE item_id = ?', item))[0]!.n);

/** Смена из макета: 7,2 мешка лепёшки → 236, 2 мешка патыра → 90. */
async function baked() {
  w = await workshopWorld();
  const s = await w.openShift();
  for (const [productId, bases] of [[w.bread, 3600], [w.bread, 3600], [w.patyr, 2 * Q]]) await w.post(`${s.url}/batches`, { productId, bases });
  const res = await w.h.req('PUT', `${s.url}/outputs`, { outputs: [{ productId: w.bread, packs: 236 * Q }, { productId: w.patyr, packs: 90 * Q }] });
  if (res.statusCode !== 200) throw new Error(res.body);
  return s;
}

describe('отпуск, возврат, внутренний расход', () => {
  it('отпуск — продажа по цене изделия; больше остатка нельзя; реализатор из настроек', async () => {
    const s = await baked();
    const buyer = (await w.post(`${w.base}/counterparties`, { type: 'client', name: 'Реализатор' })).counterparty.id as number;
    const st = ((await w.get(w.ws)).workshops as any[]).find((x) => x.projectId === w.pid).settings;
    const { projectId: _p, ...settings } = st;
    await w.h.req('PUT', `${w.ws}/${w.pid}/settings`, { ...settings, buyerId: buyer });
    const ok = await release(s.url, [[w.bread, 120], [w.patyr, 40]], 'kaspi', 'Машина 1');
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().shift.moves[0]).toMatchObject({ kind: 'release', who: 'Машина 1', payment: 'kaspi', total: 108_000 * T });
    expect((await w.h.t.q("SELECT counterparty_id c FROM stock_docs WHERE type = 'sale'"))[0]!.c).toBe(buyer);
    const more = await release(s.url, [[w.bread, 117]]);
    expect(more.statusCode).toBe(422);
    expect(more.json().error).toMatchObject({ code: 'OUT_OF_STOCK', message: 'Остаток 116, отпускаете 117' });
    expect(await w.row(s.url, w.bread)).toMatchObject({ released: 120 * Q, revenue: 84_000 * T, left: 116 * Q });
    // материал и чужое изделие отпустить нельзя
    expect((await release(s.url, [[w.flour, 1]])).statusCode).toBe(404);
  });

  it('правка отпуска считается от остатка без него; удаление возвращает пачки', async () => {
    const s = await baked();
    const id = (await release(s.url, [[w.bread, 200]])).json().shift.moves[0].id as number;
    const edit = await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'cash', lines: [{ itemId: w.bread, qty: 236 * Q }] });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(edit.json().shift.moves[0]).toMatchObject({ payment: 'cash', total: 165_200 * T });
    const over = await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'cash', lines: [{ itemId: w.bread, qty: 237 * Q }] });
    expect(over.statusCode).toBe(422);
    expect(await left(w.bread)).toBe(0);
    expect((await w.h.req('DELETE', `${s.url}/moves/${id}`)).statusCode).toBe(200);
    expect(await left(w.bread)).toBe(236 * Q);
    expect((await w.h.req('DELETE', `${s.url}/moves/${id}`)).statusCode).toBe(404);
  });

  it('цена сменилась после отпуска — правка отпуска идёт по цене его дня', async () => {
    const s = await baked();
    const id = (await release(s.url, [[w.bread, 10]])).json().shift.moves[0].id as number;
    w.clock('2026-11-24T20:00:00.000Z');
    await w.h.req('PATCH', `${w.ws}/${w.pid}/products/${w.bread}`, { ...breadBody(w), version: 1, price: 900 * T });
    const edit = await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'kaspi', lines: [{ itemId: w.bread, qty: 20 * Q }] });
    expect(edit.json().shift.moves[0].total).toBe(14_000 * T);
    expect((await release(s.url, [[w.bread, 1]])).json().shift.moves[1].total).toBe(900 * T);
  });

  it('возврат: вернули 10 — выдали 5 бесплатно; возвращённое на склад не приходит, выручка не меняется', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 100]]);
    const res = await move(s.url, { kind: 'return', productId: w.bread, returnedQty: 10 * Q, replacedQty: 5 * Q, reason: 'unsold' });
    expect(res.statusCode, res.body).toBe(201);
    expect(await w.row(s.url, w.bread)).toMatchObject({ returned: 10 * Q, replaced: 5 * Q, released: 100 * Q, left: 131 * Q, revenue: 70_000 * T, other: 0 });
    // без замены — без документа склада
    const none = await move(s.url, { kind: 'return', productId: w.bread, returnedQty: 3 * Q, replacedQty: 0, reason: 'defect' });
    expect(none.statusCode).toBe(201);
    expect(await left(w.bread)).toBe(131 * Q);
    expect((await move(s.url, { kind: 'return', productId: w.bread, returnedQty: 300 * Q, replacedQty: 150 * Q, reason: 'unsold' })).json().error.message).toBe('Остаток 131, отпускаете 150');
  });

  it('внутренний расход изделия и материала', async () => {
    const s = await baked();
    const res = await move(s.url, { kind: 'internal', who: 'Обед', lines: [{ itemId: w.bread, qty: 2 * Q }, { itemId: w.flour, qty: 1500 }] });
    expect(res.statusCode, res.body).toBe(201);
    expect(await w.row(s.url, w.bread)).toMatchObject({ internal: 2 * Q, left: 234 * Q });
    expect(await left(w.flour)).toBe(1000 * Q - 360 * Q - 120 * Q - 1500);
  });
});

describe('закрытие смены', () => {
  it('доход по способам оплаты, счёт и категория из настроек, проект — цех; себестоимость зафиксирована', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 120], [w.patyr, 40]], 'kaspi', 'Машина 1');
    await release(s.url, [[w.bread, 100], [w.patyr, 48]], 'kaspi', 'Машина 2');
    await release(s.url, [[w.bread, 10]], 'cash');
    const res = await close(s.url);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().shift).toMatchObject({ closedByName: 'Тест', version: 2, totals: { materials: 120_924 * T, wage: 20_400 * T, overhead: 9_330 * T, tax: 2_192 * T, revenue: 213_800 * T, unpaid: 0 } });
    expect(await ops()).toEqual([
      { type: 'income', amount: 206_800 * T, comment: 'Смена 24.11.2026, Лепёшечный', account: 'Kaspi Лепёшечный' },
      { type: 'income', amount: 7_000 * T, comment: 'Смена 24.11.2026, Лепёшечный', account: 'Касса Лепёшечный' },
    ]);
    const line = (await w.h.t.q('SELECT l.project_id p, c.name c FROM operation_lines l JOIN categories c ON c.id = l.category_id LIMIT 1'))[0]!;
    expect(line).toEqual({ p: w.pid, c: 'Продажа продукции' });

    // карточка и цены меняются — закрытая смена нет
    await w.h.req('PATCH', `${w.ws}/${w.pid}/products/${w.bread}`, { ...breadBody(w), version: 1, price: 900 * T, wage: 1, overhead: { kind: 'percent', value: 1000 } });
    await w.buy('2026-11-21T06:00:00.000Z', [[w.flour, 10 * Q, 90_000 * T]]);
    expect((await w.row(s.url, w.bread)).cost).toEqual({ materials: 93_024 * T, wage: 14_400 * T, overhead: 7_080 * T, tax: 1_652 * T });
    expect((await w.row(s.url, w.bread)).price).toBe(700 * T);
  });

  it('двойное и параллельное закрытие — доход один раз', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 10]]);
    const all = await Promise.all([close(s.url), close(s.url), close(s.url)]);
    expect(all.map((r) => r.statusCode).sort()).toEqual([200, 422, 422]);
    expect(await ops()).toHaveLength(1);
    expect((await close(s.url, 2)).json().error.code).toBe('SHIFT_CLOSED');
  });

  it('изделие без выхода — отказ с названием; выход 0 допустим; устаревшая версия — 409', async () => {
    w = await workshopWorld();
    const s = await w.openShift();
    await w.post(`${s.url}/batches`, { productId: w.patyr, bases: Q });
    expect((await close(s.url)).json().error.message).toBe('Запишите выход: Патыр');
    await w.h.req('PUT', `${s.url}/outputs`, { outputs: [{ productId: w.patyr, packs: 0 }] });
    expect((await close(s.url, 7)).statusCode).toBe(409);
    expect((await close(s.url)).statusCode).toBe(200);
    expect(await ops()).toEqual([]);
  });

  it('пересчёт полки: 16 по учёту, насчитали 15 — инвентаризация на разницу; совпавшие — без документа', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 220], [w.patyr, 83]]);
    const res = await close(s.url, 1, [[w.bread, 15], [w.patyr, 7]]);
    expect(res.statusCode, res.body).toBe(200);
    expect(await left(w.bread)).toBe(15 * Q);
    const counted = await w.h.t.q("SELECT l.item_id i, l.expected_qty e, l.counted_qty c FROM stock_doc_lines l JOIN stock_docs d ON d.id = l.doc_id WHERE d.type = 'count'");
    expect(counted).toEqual([{ i: w.bread, e: 16 * Q, c: 15 * Q }]);
    expect(await w.row(s.url, w.bread)).toMatchObject({ left: 15 * Q, other: -1 * Q });
  });

  it('«Оплатит позже»: в доход закрытия не входит, «Отметить оплату» проводит один раз', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 10]], 'kaspi');
    const id = (await release(s.url, [[w.bread, 20]], 'later', 'Машина 3')).json().shift.moves[1].id as number;
    expect((await close(s.url)).json().shift.totals).toMatchObject({ revenue: 21_000 * T, unpaid: 14_000 * T });
    expect((await ops()).map((o) => o.amount)).toEqual([7_000 * T]);
    const paid = () => w.h.req('POST', `${s.url}/moves/${id}/paid`, { payment: 'kaspi' });
    const both = await Promise.all([paid(), paid()]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 422]);
    expect((await w.shift(s.url)).moves[1]).toMatchObject({ paid: true });
    expect((await ops())[1]).toMatchObject({ amount: 14_000 * T, comment: 'Смена 24.11.2026, Лепёшечный, Машина 3' });
    // доход удалили в журнале — оплату можно отметить снова
    const op = (await w.shift(s.url)).postings.find((p: any) => p.moveId === id).operationId;
    await w.h.req('DELETE', `${w.base}/operations/${op}`);
    expect((await w.shift(s.url)).moves[1].paid).toBe(false);
    expect((await paid()).statusCode).toBe(200);
    expect(await ops()).toHaveLength(2);
    // отпуск «Kaspi» отдельно не отмечается
    const other = (await w.shift(s.url)).moves[0].id;
    expect((await w.h.req('POST', `${s.url}/moves/${other}/paid`, { payment: 'kaspi' })).statusCode).toBe(422);
  });

  it('счёт не задан или в архиве — закрытие отклонено, ничего не записано', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 10]]);
    const st = ((await w.get(w.ws)).workshops as any[]).find((x) => x.projectId === w.pid).settings;
    await w.h.t.q('UPDATE workshop_settings SET kaspi_account_id = NULL WHERE project_id = ?', w.pid);
    expect((await close(s.url, 1, [[w.bread, 100]])).json().error.message).toBe('Укажите счёт для Kaspi в настройках цеха «Лепёшечный»');
    await w.h.t.q('UPDATE workshop_settings SET kaspi_account_id = ?, income_category_id = 999 WHERE project_id = ?', st.kaspiAccountId, w.pid);
    expect((await close(s.url)).json().error.message).toBe('Укажите категорию дохода в настройках цеха «Лепёшечный»');
    await w.h.t.q('UPDATE workshop_settings SET income_category_id = ? WHERE project_id = ?', st.incomeCategoryId, w.pid);
    await w.h.t.q("UPDATE accounts SET archived_at = 'x' WHERE id = ?", st.kaspiAccountId);
    expect((await close(s.url)).json().error.message).toBe('Счёт «Kaspi Лепёшечный» в архиве — верните его или выберите другой в настройках цеха');
    expect(await ops()).toEqual([]);
    expect(await left(w.bread)).toBe(226 * Q);
    expect((await w.shift(s.url)).closedAt).toBeNull();
  });
});

describe('удалённый доход нельзя вернуть дважды', () => {
  const restore = (id: number) => w.h.req('POST', `${w.base}/operations/${id}/restore`, {});

  it('смену открыли заново и закрыли — прежний доход не восстановить ни кнопкой, ни «Отменой» в истории', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 10]]);
    const old = (await close(s.url)).json().shift.postings[0].operationId as number;
    await w.post(`${s.url}/reopen`, { version: 2 });
    expect((await restore(old)).json().error.code).toBe('WORKSHOP_REPLACED');
    await close(s.url, 3);
    expect((await restore(old)).statusCode).toBe(409);
    const entry = (await w.h.t.q("SELECT MAX(id) id FROM audit_log WHERE entity = 'operation' AND entity_id = ? AND action = 'delete'", old))[0]!.id;
    await w.h.req('POST', `${w.base}/audit/${entry}/undo`, {});
    expect(await ops()).toHaveLength(1);
  });

  it('оплату «позже» отметили снова, отпуск изменили или удалили — прежняя операция не восстанавливается', async () => {
    const s = await baked();
    const id = (await release(s.url, [[w.bread, 20]], 'later')).json().shift.moves[0].id as number;
    const pay = async () => ((await w.post(`${s.url}/moves/${id}/paid`, { payment: 'kaspi' })).shift.postings.at(-1).operationId as number);
    const drop = (op: number) => w.h.req('DELETE', `${w.base}/operations/${op}`);
    const first = await pay();
    await drop(first);
    const second = await pay();
    expect((await restore(first)).statusCode).toBe(409);
    expect(await ops()).toHaveLength(1);
    await drop(second);
    await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'kaspi', lines: [{ itemId: w.bread, qty: 5 * Q }] });
    expect((await restore(second)).statusCode).toBe(409);
    await w.h.req('DELETE', `${s.url}/moves/${id}`);
    expect((await restore(second)).statusCode).toBe(409);
    expect(await ops()).toEqual([]);
  });

  it('удалили по ошибке — вернуть можно, смена снова видит доход', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 10]]);
    const p = (await close(s.url)).json().shift.postings[0];
    await w.h.req('DELETE', `${w.base}/operations/${p.operationId}`);
    expect((await restore(p.operationId)).statusCode).toBe(200);
    expect((await w.shift(s.url)).postings[0]).toMatchObject({ deleted: false });
    expect(await ops()).toHaveLength(1);
  });
});

describe('открыть заново', () => {
  it('доход удалён, пересчёт отменён, смену можно поправить и закрыть снова с теми же суммами', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 10]]);
    await close(s.url, 1, [[w.bread, 225]]);
    const res = await w.h.req('POST', `${s.url}/reopen`, { version: 2 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().shift).toMatchObject({ closedAt: null, version: 3, postings: [] });
    expect(await ops()).toEqual([]);
    expect(await left(w.bread)).toBe(226 * Q);
    expect((await w.row(s.url, w.bread)).cost.materials).toBe(93_024 * T);
    expect((await close(s.url, 3)).statusCode).toBe(200);
    expect((await ops()).map((o) => o.amount)).toEqual([7_000 * T]);
  });

  it('доход удалён вручную — видно в смене; открыть и закрыть снова не удваивает', async () => {
    const s = await baked();
    await release(s.url, [[w.bread, 10]]);
    const p = (await close(s.url)).json().shift.postings[0];
    await w.h.req('DELETE', `${w.base}/operations/${p.operationId}`);
    expect((await w.shift(s.url)).postings[0]).toMatchObject({ deleted: true, amount: 7_000 * T });
    expect((await w.h.req('POST', `${s.url}/reopen`, { version: 2 })).statusCode).toBe(200);
    expect((await close(s.url, 3)).statusCode).toBe(200);
    expect(await ops()).toHaveLength(1);
  });

  it('только последняя смена; открытую — нельзя; устаревшая версия — 409', async () => {
    const s = await baked();
    expect((await w.h.req('POST', `${s.url}/reopen`, { version: 1 })).statusCode).toBe(422);
    await close(s.url);
    expect((await w.h.req('POST', `${s.url}/reopen`, { version: 1 })).statusCode).toBe(409);
    w.clock('2026-11-24T16:00:00.000Z');
    await w.openShift();
    expect((await w.h.req('POST', `${s.url}/reopen`, { version: 2 })).json().error.message).toBe('Открыть заново можно только последнюю смену цеха');
  });

  it('оплаченный «позже» отпуск в открытой заново смене не правится, пока доход не удалён', async () => {
    const s = await baked();
    const id = (await release(s.url, [[w.bread, 20]], 'later')).json().shift.moves[0].id as number;
    await w.post(`${s.url}/moves/${id}/paid`, { payment: 'cash' });
    const del = await w.h.req('DELETE', `${s.url}/moves/${id}`);
    expect(del.json().error.message).toBe('Оплата уже проведена в журнал — сначала удалите её там');
    const op = (await w.shift(s.url)).postings[0].operationId;
    await w.h.req('DELETE', `${w.base}/operations/${op}`);
    expect((await w.h.req('DELETE', `${s.url}/moves/${id}`)).statusCode).toBe(200);
  });
});
