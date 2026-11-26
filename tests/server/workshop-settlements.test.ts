import { afterEach, describe, expect, it } from 'vitest';
import { Q, T, workshopWorld, type WorkshopWorld } from '../helpers/workshop';

let w: WorkshopWorld;
afterEach(async () => w?.h.t.cleanup());

const url = () => `${w.ws}/${w.pid}`;
const report = (from = '2026-11-01', to = '2026-11-30') => w.get(`${url()}/settlements?from=${from}&to=${to}`);
const pay = (body: object) => w.h.req('POST', `${url()}/payments`, { kind: 'payment', date: '2026-11-24', method: 'kaspi', ...body });
const release = async (shiftUrl: string, n: number, who: string | null, payment = 'later') => {
  const list = (await w.post(`${shiftUrl}/moves`, { kind: 'release', payment, who, lines: [{ itemId: w.bread, qty: n * Q }] })).shift.moves;
  return list.at(-1).id as number;
};
const ops = () => w.h.t.q<{ amount: number; account: string; comment: string; at: string }>('SELECT o.amount, a.name account, o.comment, o.paid_at at FROM operations o JOIN accounts a ON a.id = o.account_id WHERE o.deleted_at IS NULL ORDER BY o.id');
/** Смена с выходом 300 лепёшек; `close` — закрыть. */
async function baked(now?: string) {
  w = await workshopWorld(now);
  return nextShift();
}
async function nextShift() {
  const s = await w.openShift();
  await w.post(`${s.url}/batches`, { productId: w.bread, bases: 9 * Q });
  await w.bake(s.url, [[w.bread, 300]]);
  return s;
}
/** Две смены: 23.11 — А 100, Б 50; 24.11 — А 80. Лепёшка — 700 ₸. */
async function twoShifts() {
  const a = await baked('2026-11-22T16:00:00.000Z');
  await release(a.url, 100, 'А');
  await release(a.url, 50, 'Б');
  await w.post(`${a.url}/close`, { version: 1 });
  w.clock('2026-11-23T16:00:00.000Z');
  const b = await nextShift();
  await release(b.url, 80, ' а');
  w.clock('2026-11-24T06:00:00.000Z');
  return { a, b };
}

describe('долг и оплаты', () => {
  it('отпуск в долг: долг, смены по порядку с нарастающим, точки без учёта регистра', async () => {
    const { a, b } = await twoShifts();
    const r = await report();
    expect(r.debt).toBe(161_000 * T);
    expect(r.unpaid).toMatchObject([
      { shiftId: a.id, date: '2026-11-23', closed: true, delivered: 105_000 * T, paid: 0, rest: 105_000 * T, running: 105_000 * T, points: [{ who: 'А', rest: 70_000 * T }, { who: 'Б', rest: 35_000 * T }] },
      { shiftId: b.id, date: '2026-11-24', closed: false, rest: 56_000 * T, running: 161_000 * T },
    ]);
    expect(r.points).toEqual([
      { who: 'а', delivered: 126_000 * T, paidSelf: 0, rest: 126_000 * T, restTotal: 126_000 * T },
      { who: 'Б', delivered: 35_000 * T, paidSelf: 0, rest: 35_000 * T, restTotal: 35_000 * T },
    ]);
    expect(r.days).toEqual([
      { date: '2026-11-23', delivered: 105_000 * T, paid: 0, adjusted: 0, balance: 105_000 * T },
      { date: '2026-11-24', delivered: 56_000 * T, paid: 0, adjusted: 0, balance: 161_000 * T },
    ]);
    expect(await ops()).toEqual([]);
  });

  it('общая оплата гасит старые смены первыми и сразу доход в журнале', async () => {
    const { a, b } = await twoShifts();
    const res = await pay({ amount: 120_000 * T });
    expect(res.statusCode, res.body).toBe(201);
    const r = await report();
    expect(r.debt).toBe(41_000 * T);
    expect(r.unpaid).toMatchObject([{ shiftId: b.id, paid: 15_000 * T, rest: 41_000 * T }]);
    expect(r.rows).toMatchObject([{ kind: 'payment', amount: 120_000 * T, who: null, covered: [{ shiftId: a.id, date: '2026-11-23', amount: 105_000 * T }, { shiftId: b.id, amount: 15_000 * T }] }]);
    expect(r.period).toMatchObject({ opening: 0, delivered: 161_000 * T, kaspi: 120_000 * T, cash: 0, adjusted: 0, closing: 41_000 * T });
    expect(await ops()).toMatchObject([{ amount: 120_000 * T, account: 'Kaspi Лепёшечный', comment: 'Оплата реализатора, Лепёшечный', at: '2026-11-24T06:00:00.000Z' }]);
    expect((await w.shift(a.url)).totals.unpaid).toBe(0);
    const line = (await w.h.t.q('SELECT l.project_id p, c.name c FROM operation_lines l JOIN categories c ON c.id = l.category_id'))[0]!;
    expect(line).toEqual({ p: w.pid, c: 'Продажа продукции' });
  });

  it('точка заплатила наличными за смену — закрыта эта смена, а не старая', async () => {
    const { a, b } = await twoShifts();
    expect((await pay({ amount: 56_000 * T, method: 'cash', who: 'А', shiftIds: [b.id, b.id], date: '2026-11-23' })).statusCode).toBe(201);
    const r = await report();
    expect(r.unpaid.map((u: any) => u.shiftId)).toEqual([a.id]);
    expect(r.points.find((p: any) => p.who === 'А' || p.who === 'а')).toMatchObject({ delivered: 126_000 * T, paidSelf: 56_000 * T, restTotal: 70_000 * T });
    expect(r.period.cash).toBe(56_000 * T);
    expect(await ops()).toMatchObject([{ account: 'Касса Лепёшечный', comment: 'Оплата: А, смена 24.11.2026, Лепёшечный', at: '2026-11-23T07:00:00.000Z' }]);
    // период до оплаты: долг на начало и конец
    expect((await report('2026-11-24', '2026-11-30')).period).toMatchObject({ opening: 49_000 * T, closing: 105_000 * T });
  });

  it('переплата — аванс: долг отрицательный, следующая смена гасится сразу', async () => {
    const { b } = await twoShifts();
    await pay({ amount: 200_000 * T });
    expect(await report()).toMatchObject({ debt: -39_000 * T, unpaid: [] });
    await release(b.url, 100, 'Б');
    expect(await report()).toMatchObject({ debt: 31_000 * T, unpaid: [{ shiftId: b.id, paid: 95_000 * T, rest: 31_000 * T }] });
  });

  it('долг на начало и списание — поправкой, без журнала', async () => {
    const { a } = await twoShifts();
    const adjust = (amount: number, date: string) => w.h.req('POST', `${url()}/payments`, { kind: 'adjust', amount, date, comment: 'Старый долг' });
    expect((await adjust(50_000 * T, '2026-11-01')).statusCode).toBe(201);
    expect((await adjust(-11_000 * T, '2026-11-24')).statusCode).toBe(201);
    expect((await adjust(0, '2026-11-24')).statusCode).toBe(400);
    const r = await report();
    expect(r.debt).toBe(200_000 * T);
    expect(r.unpaid).toMatchObject([{ shiftId: null, date: '2026-11-01', delivered: 50_000 * T, rest: 39_000 * T }, { shiftId: a.id }, {}]);
    expect(r.period.adjusted).toBe(39_000 * T);
    expect(await ops()).toEqual([]);
  });

  it('правка и удаление оплаты меняют журнал и долг; устаревшая версия — 409', async () => {
    const { a } = await twoShifts();
    await pay({ amount: 10_000 * T });
    const row = (await report()).rows[0];
    const patch = (body: object) => w.h.req('PATCH', `${url()}/payments/${row.id}`, { kind: 'payment', date: '2026-11-23', method: 'cash', amount: 30_000 * T, who: 'Б', shiftIds: [a.id], version: row.version, ...body });
    const ok = await patch({});
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await ops()).toMatchObject([{ amount: 30_000 * T, account: 'Касса Лепёшечный', at: '2026-11-23T07:00:00.000Z', comment: 'Оплата: Б, смена 23.11.2026, Лепёшечный' }]);
    expect((await report()).debt).toBe(131_000 * T);
    expect((await patch({})).statusCode).toBe(409);
    expect((await w.h.req('DELETE', `${url()}/payments/${row.id}`)).statusCode).toBe(200);
    expect((await report()).debt).toBe(161_000 * T);
    expect(await ops()).toEqual([]);
    // удалённую в «Расчётах» операцию вернуть нельзя: ни кнопкой, ни отменой в истории
    expect((await w.h.req('POST', `${w.base}/operations/${row.operationId}/restore`, {})).json().error.code).toBe('WORKSHOP_REPLACED');
    const entry = (await w.h.t.q("SELECT MAX(id) id FROM audit_log WHERE entity = 'operation' AND entity_id = ? AND action = 'delete'", row.operationId))[0]!.id;
    await w.h.req('POST', `${w.base}/audit/${entry}/undo`, {});
    expect(await ops()).toEqual([]);
    expect((await w.h.req('DELETE', `${url()}/payments/${row.id}`)).statusCode).toBe(404);
    expect(await w.h.auditCount('workshop_payment', 'create')).toBe(1);
    expect(await w.h.auditCount('workshop_payment', 'delete')).toBe(1);
  });

  it('сумма и дата — из журнала: поправили, удалили и вернули там — долг следует', async () => {
    await twoShifts();
    await pay({ amount: 10_000 * T });
    const { operationId } = (await report()).rows[0];
    const op = (await w.get(`${w.base}/operations/${operationId}`)).operation ?? (await w.get(`${w.base}/operations/${operationId}`));
    const edit = await w.h.req('PATCH', `${w.base}/operations/${operationId}`, { version: op.version, amount: 15_000 * T, lines: [{ categoryId: op.lines[0].categoryId, projectId: w.pid, amount: 15_000 * T }] });
    expect(edit.statusCode, edit.body).toBe(200);
    expect((await report()).debt).toBe(146_000 * T);
    await w.h.req('DELETE', `${w.base}/operations/${operationId}`);
    expect(await report()).toMatchObject({ debt: 161_000 * T, rows: [] });
    expect((await w.h.req('POST', `${w.base}/operations/${operationId}/restore`, {})).statusCode).toBe(200);
    expect((await report()).debt).toBe(146_000 * T);
  });

  it('дата в будущем, чужая смена, нет счёта или категории — отказ, ничего не записано', async () => {
    const { a } = await twoShifts();
    expect((await pay({ amount: 1, date: '2026-11-25' })).json().error.fields).toEqual({ date: 'Дата оплаты — не позже сегодня' });
    expect((await pay({ amount: 0 })).statusCode).toBe(400);
    expect((await pay({ amount: 1, shiftIds: [999] })).statusCode).toBe(404);
    const other = (await w.post(`${w.ws}/${w.pid2}/shifts`, {})).shift.id;
    expect((await pay({ amount: 1, shiftIds: [other] })).statusCode).toBe(404);
    const st = ((await w.get(w.ws)).workshops as any[]).find((x) => x.projectId === w.pid).settings;
    await w.h.t.q('UPDATE workshop_settings SET kaspi_account_id = NULL WHERE project_id = ?', w.pid);
    expect((await pay({ amount: 1, shiftIds: [a.id] })).json().error.message).toBe('Укажите счёт для Kaspi в настройках цеха «Лепёшечный»');
    await w.h.t.q('UPDATE workshop_settings SET kaspi_account_id = ?, income_category_id = 999 WHERE project_id = ?', st.kaspiAccountId, w.pid);
    expect((await pay({ amount: 1 })).json().error.message).toBe('Укажите категорию дохода в настройках цеха «Лепёшечный»');
    await w.h.t.q('UPDATE workshop_settings SET income_category_id = ? WHERE project_id = ?', st.incomeCategoryId, w.pid);
    await w.h.t.q("UPDATE accounts SET archived_at = 'x' WHERE id = ?", st.kaspiAccountId);
    expect((await pay({ amount: 1 })).json().error.message).toBe('Счёт «Kaspi Лепёшечный» в архиве — верните его или выберите другой в настройках цеха');
    expect(await ops()).toEqual([]);
    expect((await report()).rows).toEqual([]);
  });

  it('у каждого цеха свой долг; чужая компания — 404; длинный период — 400', async () => {
    await twoShifts();
    expect(await w.get(`${w.ws}/${w.pid2}/settlements?from=2026-11-01&to=2026-11-30`)).toMatchObject({ debt: 0, unpaid: [], points: [] });
    const other = await w.h.company('Другая');
    expect((await w.h.req('GET', `/api/v1/companies/${other}/workshops/${w.pid}/settlements?from=2026-11-01&to=2026-11-30`)).statusCode).toBe(404);
    expect((await w.h.req('GET', `${url()}/settlements?from=2025-01-01&to=2026-11-30`)).statusCode).toBe(400);
  });
});

describe('оплата отпуска', () => {
  it('«оплачено сразу»: доход сразу; правка и удаление отпуска меняют оплату, прежний доход не вернуть', async () => {
    const s = await baked();
    const id = await release(s.url, 20, 'Машина 1', 'kaspi');
    expect(await ops()).toMatchObject([{ amount: 14_000 * T, account: 'Kaspi Лепёшечный', comment: 'Оплата: Машина 1, смена 24.11.2026, Лепёшечный' }]);
    expect((await w.shift(s.url)).moves[0]).toMatchObject({ payment: 'kaspi', rest: 0 });
    const old = (await report()).rows[0].operationId;
    const edit = await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'cash', who: 'Машина 1', lines: [{ itemId: w.bread, qty: 30 * Q }] });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(await ops()).toMatchObject([{ amount: 21_000 * T, account: 'Касса Лепёшечный' }]);
    expect((await w.h.req('POST', `${w.base}/operations/${old}/restore`, {})).statusCode).toBe(409);
    expect((await report()).debt).toBe(0);
    expect((await w.h.req('DELETE', `${s.url}/moves/${id}`)).statusCode).toBe(200);
    expect(await ops()).toEqual([]);
    expect(await report()).toMatchObject({ debt: 0, rows: [], unpaid: [] });
  });

  it('«оплачено сразу» не всю сумму: доход — сколько дали, остаток отпуска — в долг; правка суммы меняет доход', async () => {
    const s = await baked();
    const sell = (body: object) => w.h.req('POST', `${s.url}/moves`, { kind: 'release', who: 'Машина 1', lines: [{ itemId: w.bread, qty: 20 * Q }], ...body });
    expect((await sell({ payment: 'cash', paid: 0 })).statusCode).toBe(400);
    const ok = await sell({ payment: 'cash', paid: 10_000 * T });
    expect(ok.statusCode, ok.body).toBe(201);
    const id = ok.json().shift.moves[0].id;
    expect(await ops()).toMatchObject([{ amount: 10_000 * T, account: 'Касса Лепёшечный' }]);
    expect((await w.shift(s.url)).moves[0]).toMatchObject({ payment: 'cash', paidAtOnce: 10_000 * T, rest: 4_000 * T, total: 14_000 * T });
    expect((await report()).debt).toBe(4_000 * T);
    // ровно сумма отпуска — без поля
    await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'kaspi', who: 'Машина 1', lines: [{ itemId: w.bread, qty: 20 * Q }] });
    expect(await ops()).toMatchObject([{ amount: 14_000 * T, account: 'Kaspi Лепёшечный' }]);
    expect((await w.shift(s.url)).moves[0]).toMatchObject({ paidAtOnce: 14_000 * T, rest: 0 });
    // «в долг» — сумма оплаты не нужна
    await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'later', paid: 5_000 * T, who: 'Машина 1', lines: [{ itemId: w.bread, qty: 20 * Q }] });
    expect(await ops()).toEqual([]);
    expect((await w.shift(s.url)).moves[0]).toMatchObject({ payment: 'later', paidAtOnce: 0, rest: 14_000 * T });
  });

  it('«оплачено сразу» больше суммы: отпуск оплачен, лишнее гасит долг — сначала этой точки, потом старые смены', async () => {
    const { a, b } = await twoShifts();
    // 23.11: А 70 000, Б 35 000; 24.11: А 56 000. Б платит за новый отпуск 14 000 и сверху 40 000
    const id = await release(b.url, 20, 'Б', 'cash');
    await w.h.req('PATCH', `${b.url}/moves/${id}`, { kind: 'release', payment: 'cash', paid: 54_000 * T, who: 'Б', lines: [{ itemId: w.bread, qty: 20 * Q }] });
    expect(await ops()).toMatchObject([{ amount: 54_000 * T }]);
    expect((await w.shift(b.url)).moves.map((m: any) => m.rest)).toEqual([56_000 * T, 0]);
    expect((await w.shift(a.url)).moves.map((m: any) => m.rest)).toEqual([65_000 * T, 0]);
    expect((await report()).debt).toBe((70_000 + 35_000 + 56_000 + 14_000 - 54_000) * T);
  });

  it('оплату «сразу» удалили в «Расчётах» — отпуск в долг', async () => {
    const s = await baked();
    await release(s.url, 20, 'А', 'kaspi');
    await w.h.req('DELETE', `${url()}/payments/${(await report()).rows[0].id}`);
    expect((await w.shift(s.url)).moves[0]).toMatchObject({ payment: 'later', rest: 14_000 * T });
  });

  it('отметить оплату отпуска: не больше остатка и один раз; правка отпуска её не трогает, удаление оставляет смене', async () => {
    const s = await baked();
    await release(s.url, 10, 'Б');
    const id = await release(s.url, 20, 'А');
    const mark = (amount: number) => pay({ amount: amount * T, moveId: id, who: 'А' });
    expect((await mark(15_000)).json().error.message).toBe('Больше, чем осталось оплатить за этот отпуск');
    const both = await Promise.all([mark(14_000), mark(14_000)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 422]);
    expect((await w.shift(s.url)).moves.map((m: any) => m.rest)).toEqual([7_000 * T, 0]);
    await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'later', who: 'А', lines: [{ itemId: w.bread, qty: 25 * Q }] });
    expect((await w.shift(s.url)).moves[1].rest).toBe(3_500 * T);
    // теперь «оплачено сразу» — доплата на остаток
    await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'cash', who: 'А', lines: [{ itemId: w.bread, qty: 25 * Q }] });
    expect((await ops()).map((o) => o.amount)).toEqual([14_000 * T, 3_500 * T]);
    await w.h.req('PATCH', `${s.url}/moves/${id}`, { kind: 'release', payment: 'later', who: 'А', lines: [{ itemId: w.bread, qty: 25 * Q }] });
    expect((await w.h.req('DELETE', `${s.url}/moves/${id}`)).statusCode).toBe(200);
    expect((await report()).period.kaspi + (await report()).period.cash).toBe((await ops()).reduce((t, o) => t + Number(o.amount), 0));
    expect((await pay({ amount: 1, moveId: 999 })).statusCode).toBe(404);
  });

  it('параллельные оплаты и отпуски не теряются', async () => {
    const s = await baked();
    await Promise.all([pay({ amount: 1_000 * T }), pay({ amount: 2_000 * T }), release(s.url, 10, 'А'), release(s.url, 10, 'Б')]);
    expect((await report()).debt).toBe(11_000 * T);
    expect(await ops()).toHaveLength(2);
  });
});

describe('отчёт смены и Excel', () => {
  it('продано: чем закрыто, не оплачено, налог с закрытого Kaspi', async () => {
    const { a } = await twoShifts();
    await pay({ amount: 35_000 * T, method: 'cash', who: 'Б', shiftIds: [a.id] });
    await pay({ amount: 30_000 * T });
    const r = await w.get(`${url()}/report?shift=${a.id}`);
    expect(r.sold).toMatchObject({ revenue: 105_000 * T, kaspi: 30_000 * T, cash: 35_000 * T, later: 40_000 * T, tax: 300 * T });
  });

  it('Excel открывается; «Без аналитики» видит расчёты', async () => {
    await twoShifts();
    await pay({ amount: 35_000 * T });
    const res = await w.h.req('GET', `${url()}/settlements.xlsx?from=2026-11-01&to=2026-11-30`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.rawPayload.subarray(0, 2).toString()).toBe('PK');
    const q = 'UPDATE company_access SET role = ?';
    await w.h.t.q(q, 'no_analytics');
    expect((await w.h.req('GET', `${url()}/settlements?from=2026-11-01&to=2026-11-30`)).statusCode).toBe(200);
  });
});
