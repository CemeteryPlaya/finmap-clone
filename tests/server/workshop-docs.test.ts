import { afterEach, describe, expect, it } from 'vitest';
import { createAuditService } from '../../src/server/modules/audit/service';
import { createStockDocsService } from '../../src/server/modules/stock/docs';
import { withTx } from '../../src/server/db/tx';
import { lastPrices } from '../../src/server/modules/workshop/prices';
import { stockWorld, type StockWorld } from '../helpers/stock';

let w: StockWorld;
afterEach(async () => w?.h.t.cleanup());

const NOW = '2026-10-06T12:00:00.000Z';
async function world() {
  w = await stockWorld(NOW);
  const docs = createStockDocsService({ db: w.h.t.db, audit: createAuditService(w.h.t.db), timezone: 'Asia/Almaty', now: () => new Date(NOW) });
  const user = Number((await w.h.t.q('SELECT MIN(id) id FROM users'))[0]!.id);
  const make = (input: object, ref = 'batch:1') =>
    docs.createFor(
      w.cid,
      { type: 'writeoff', at: '2026-10-03T10:00:00.000Z', warehouseId: w.wh, toWarehouseId: null, counterpartyId: null, reason: 'production', lines: [{ itemId: w.cola, qty: 1000, amount: null }], ...input } as never,
      user,
      { source: 'workshop', sourceRef: ref },
    );
  return { docs, user, make };
}

describe('документы «Производства» на складе', () => {
  it('видны в списке, но правятся и удаляются только из смены; ручная форма системных причин не принимает', async () => {
    const x = await world();
    await w.receipt('2026-10-02T10:00:00.000Z', [[w.cola, 4000, 40_000]]);
    const d = await x.make({});
    expect(d).toMatchObject({ source: 'workshop', sourceRef: 'batch:1', reason: 'production' });
    const list = (await w.h.req('GET', `${w.stock}/docs`)).json().docs as { id: number; source: string }[];
    expect(list.find((r) => r.id === d.id)?.source).toBe('workshop');
    for (const res of [await w.h.req('PATCH', `${w.stock}/docs/${d.id}`, { version: d.version, comment: 'x' }), await w.h.req('DELETE', `${w.stock}/docs/${d.id}`)]) {
      expect(res.statusCode).toBe(422);
      expect(res.json().error.message).toBe('Документ создан производством — измените его в смене');
    }
    const manual = await w.h.req('POST', `${w.stock}/docs`, { type: 'writeoff', at: '2026-10-03T10:00:00.000Z', warehouseId: w.wh, reason: 'production', lines: [{ itemId: w.cola, qty: 1000 }] });
    expect(manual.statusCode).toBe(400);

    const upd = await x.docs.updateFor(w.cid, d.id, { lines: [{ itemId: w.cola, qty: 3000, amount: null }] }, x.user);
    expect(upd.lines[0]).toMatchObject({ qty: 3000, cost: 30_000 });
    await x.docs.removeFor(w.cid, d.id, x.user);
    expect((await w.h.t.q('SELECT SUM(qty_left) n FROM stock_batches'))[0]!.n).toBe(4000);
  });

  it('замес без материала разрешён; обычное списание — по-прежнему нет', async () => {
    const x = await world();
    const d = await x.make({});
    expect(d.lines[0]).toMatchObject({ uncovered: 1000, cost: null });
    await expect(x.make({ reason: 'own_use', lines: [{ itemId: w.chips, qty: 1000, amount: null }] }, 'move:1')).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    const manual = await w.h.req('POST', `${w.stock}/docs`, { type: 'writeoff', at: '2026-10-03T10:00:00.000Z', warehouseId: w.wh, reason: 'defect', lines: [{ itemId: w.chips, qty: 1000 }] });
    expect(manual.json().error.code).toBe('INSUFFICIENT_STOCK');
    // поступление задним числом закрывает долг
    await w.receipt('2026-10-02T10:00:00.000Z', [[w.cola, 4000, 40_000]]);
    expect((await x.docs.get(w.cid, d.id)).lines[0]).toMatchObject({ uncovered: 0, cost: 10_000 });
  });

  it('сбой после createFor откатывает документ, партии и списания', async () => {
    const x = await world();
    await w.receipt('2026-10-02T10:00:00.000Z', [[w.cola, 4000, 40_000]]);
    await expect(
      withTx(w.h.t.db, async () => {
        await x.make({});
        throw new Error('сбой');
      }),
    ).rejects.toThrow('сбой');
    expect((await w.h.t.q("SELECT COUNT(*) n FROM stock_docs WHERE source = 'workshop'"))[0]!.n).toBe(0);
    expect((await w.h.t.q('SELECT SUM(qty_left) n FROM stock_batches'))[0]!.n).toBe(4000);
  });

  it('инвентаризация цеха: недостача; удаляется только из смены', async () => {
    const x = await world();
    await w.receipt('2026-10-02T10:00:00.000Z', [[w.cola, 4000, 40_000]]);
    const d = await x.docs.countFor(w.cid, { at: '2026-10-04T10:00:00.000Z', warehouseId: w.wh, comment: 'Смена', lines: [{ itemId: w.cola, countedQty: 3000 }] }, x.user, { source: 'workshop', sourceRef: 'shift:1' });
    expect(d).toMatchObject({ status: 'posted', source: 'workshop' });
    expect((await w.h.req('DELETE', `${w.stock}/docs/${d.id}`)).statusCode).toBe(422);
    await x.docs.removeFor(w.cid, d.id, x.user);
    expect((await w.h.t.q('SELECT SUM(qty_left) n FROM stock_batches'))[0]!.n).toBe(4000);
  });
});

describe('цена последнего закупа', () => {
  it('последняя по дате, затем по документу; не позже момента; без документов цеха, удалённых и других компаний', async () => {
    const x = await world();
    await w.receipt('2026-10-02T10:00:00.000Z', [[w.cola, 1000, 10_000]]);
    await w.receipt('2026-10-04T10:00:00.000Z', [[w.cola, 2000, 30_000]]);
    const last = await w.receipt('2026-10-04T10:00:00.000Z', [[w.cola, 1000, 16_000]]);
    const gone = await w.receipt('2026-10-05T10:00:00.000Z', [[w.cola, 1000, 99_000]]);
    await w.h.req('DELETE', `${w.stock}/docs/${gone.id}`);
    await x.make({ type: 'receipt', reason: null, at: '2026-10-05T11:00:00.000Z', lines: [{ itemId: w.cola, qty: 1000, amount: 77_000 }] }, 'shift:1');
    const at = async (t: string) => (await lastPrices(w.h.t.db, w.cid, [w.cola, w.chips], t)).get(w.cola);
    expect(await at('2026-10-06T00:00:00.000Z')).toMatchObject({ amount: 16_000, qty: 1000, docId: last.id });
    expect(await at('2026-10-03T00:00:00.000Z')).toMatchObject({ amount: 10_000 });
    expect(await at('2026-10-01T00:00:00.000Z')).toBeUndefined();
    const other = await w.h.company('Другая');
    expect((await lastPrices(w.h.t.db, other, [w.cola], '2026-10-06T00:00:00.000Z')).size).toBe(0);
  });
});
