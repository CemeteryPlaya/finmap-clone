import { afterEach, describe, expect, it } from 'vitest';
import { routeAccess } from '../../src/server/modules/auth/policy';
import { loginAs, ORIGIN_HEADERS, seedUser } from '../helpers/test-app';
import { stockWorld, type StockWorld } from '../helpers/stock';

let w: StockWorld;
afterEach(async () => w?.h.t.cleanup());

/** Таблицы данных компании: снимок «чужой» компании до и после. */
const TABLES = ['projects', 'accounts', 'categories', 'counterparties', 'tags', 'split_presets', 'operations', 'operation_lines', 'saved_filters', 'stock_item_groups', 'stock_items', 'stock_item_prices', 'stock_warehouses', 'stock_docs', 'stock_doc_lines', 'stock_batches', 'stock_doc_payments', 'stock_doc_postings', 'fixed_rates'];

/** Чужая компания (все виды данных), своя пустая, пользователь только со своей. */
async function world() {
  w = await stockWorld();
  const A = `/api/v1/companies/${w.cid}`;
  const operation = (await w.post(w.ops, { type: 'expense', paidAt: '2026-10-03T10:00:00Z', accountId: w.kzt, amount: 500, categoryId: w.expense, tagIds: [w.tag] })).operation as { id: number };
  const preset = (await w.post(`${A}/split-presets`, { name: 'Поровну', lines: [{ projectId: w.project, bp: 5000 }, { projectId: w.project2, bp: 5000 }] })).splitPreset as { id: number };
  const receipt = (await w.receipt('2026-10-02T10:00:00.000Z', [[w.cola, 4000, 40_000]])) as { id: number };
  const sale = (await w.sale('2026-10-03T10:00:00.000Z', [[w.cola, 1000, 50_000]])) as { id: number };
  const mine = await w.h.company('Своя');
  await seedUser(w.h.t, 'kassir', 'kassir-pass-1', [mine]);
  const cookie = await loginAs(w.h.t, 'kassir', 'kassir-pass-1');
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    w.h.t.app.inject({ method, url, headers: { ...ORIGIN_HEADERS, cookie }, ...(payload ? { payload } : {}) });
  const snapshot = async () => {
    const out: Record<string, unknown[]> = {};
    for (const t of TABLES) out[t] = (await w.h.t.q(`SELECT * FROM ${t}`)).map((r) => JSON.stringify(r)).sort();
    return out;
  };
  const account = (await call('POST', `/api/v1/companies/${mine}/accounts`, { name: 'Моя касса', currency: 'KZT', openedAt: '2026-10-01', startingBalance: 0 })).json().account.id as number;
  return { mine, B: `/api/v1/companies/${mine}`, call, snapshot, operation, preset, receipt, sale, account };
}

describe('под своей компанией нельзя дотянуться до чужой', () => {
  it('каждый маршрут с :id — чужой id не читается и не меняется', async () => {
    const x = await world();
    const before = await x.snapshot();
    const bodies: object[] = [{}, { name: 'Взлом', version: 1 }, { version: 1, comment: 'взлом' }, { price: 1, validFrom: '2026-10-06' }, { accountId: x.account, categoryId: null }, { rate: '1' }];
    // id всех видов данных чужой компании; своя — лишь системные категории и счёт, их id заведомо другие
    const ids: Record<string, number[]> = {
      accounts: [w.kzt, w.usd], categories: [w.income, w.expense], projects: [w.project, w.project2], counterparties: [w.counterparty, w.supplier],
      tags: [w.tag], 'split-presets': [x.preset.id], operations: [x.operation.id], items: [w.cola], warehouses: [w.wh], docs: [x.receipt.id, x.sale.id], suppliers: [w.supplier], prices: [w.cola],
    };
    let checked = 0;
    for (const r of w.h.t.app.apiRoutes) {
      if (r.method === 'HEAD' || routeAccess(r.method, r.url) !== 'company' || !r.url.includes(':cid') || !/:(id|key|part|guest)/.test(r.url)) continue;
      const kind = /\/([a-z-]+)\/:id/.exec(r.url)?.[1] ?? '';
      for (const id of ids[kind] ?? [1, 2]) {
        const url = r.url.replace(':cid', String(x.mine)).replace(/:(id|guest)/g, String(id));
        if (url.includes(':')) continue; // ключи настроек и видов файлов — не id чужих данных
        for (const body of r.method === 'GET' || r.method === 'DELETE' ? [undefined] : bodies) {
          const res = await x.call(r.method as 'GET', url, body);
          // у поставщика без документов в своей компании неоплаченного нет; список поставщика чужой — пустой
          if (res.statusCode < 300 && r.method === 'GET') expect(Object.values(res.json()).flat(), `${r.method} ${url}: ${res.body}`).toEqual([]);
          else expect(res.statusCode, `${r.method} ${url}: ${res.body}`).toBeGreaterThanOrEqual(400);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(150);
    expect(await x.snapshot()).toEqual(before);
  }, 120_000);

  it('ссылки в теле запроса на чужие данные — отказ, ничего не создано', async () => {
    const x = await world();
    const before = await x.snapshot();
    const at = '2026-10-03T10:00:00Z';
    const own = { type: 'expense', paidAt: at, accountId: x.account, amount: 100 };
    const tries: [string, 'POST' | 'PATCH' | 'PUT', string, object][] = [
      ['операция с чужого счёта', 'POST', '/operations', { ...own, accountId: w.kzt }],
      ['перевод на чужой счёт', 'POST', '/operations', { ...own, type: 'transfer', toAccountId: w.kzt }],
      ['чужая категория', 'POST', '/operations', { ...own, lines: [{ categoryId: w.expense, projectId: null, amount: 100 }] }],
      ['чужой проект', 'POST', '/operations', { ...own, lines: [{ categoryId: null, projectId: w.project, amount: 100 }] }],
      ['чужой контрагент', 'POST', '/operations', { ...own, counterpartyId: w.counterparty }],
      ['чужой тег', 'POST', '/operations', { ...own, tagIds: [w.tag] }],
      ['чужой проект у счёта', 'POST', '/accounts', { name: 'Х', currency: 'KZT', openedAt: '2026-10-01', startingBalance: 0, projectId: w.project }],
      ['чужая родительская категория', 'POST', '/categories', { kind: 'expense', name: 'Х', parentId: w.expense }],
      ['порядок чужих счетов', 'POST', '/accounts/reorder', { ids: [w.kzt, w.usd] }],
      ['порядок чужих тегов', 'POST', '/tags/reorder', { ids: [w.tag] }],
      ['чужие проекты в шаблоне разделения', 'POST', '/split-presets', { name: 'Х', lines: [{ projectId: w.project, bp: 5000 }, { projectId: w.project2, bp: 5000 }] }],
      ['склад чужого проекта', 'POST', '/stock/warehouses', { projectId: w.project, name: 'Х' }],
      ['документ чужого склада', 'POST', '/stock/docs', { type: 'writeoff', at: '2026-10-03T10:00:00.000Z', warehouseId: w.wh, reason: 'defect', lines: [{ itemId: w.cola, qty: 1000 }] }],
      ['комплект из чужих товаров', 'POST', '/stock/items', { name: 'Х', unit: 'pcs', salePrice: 1, isCombo: true, parts: [{ itemId: w.cola, qty: 1000 }, { itemId: w.chips, qty: 1000 }] }],
      ['клуб Senet на чужие счета', 'POST', '/senet/connections/1/offices', { senetOfficeId: 1, projectId: w.project, cashAccountId: w.kzt }],
    ];
    for (const [name, method, path, body] of tries) {
      const res = await x.call(method, x.B + path, body);
      expect(res.statusCode, `${name}: ${res.body}`).toBeGreaterThanOrEqual(400);
      expect(res.statusCode, `${name}: ${res.body}`).toBeLessThan(500);
    }
    // массовые действия отвечают пропуском по каждой операции
    const bulk = await x.call('POST', `${x.B}/operations/bulk`, { action: 'delete', ids: [x.operation.id] });
    expect(bulk.json().changed).toEqual([]);
    expect(await x.snapshot()).toEqual(before);
  });

  it('отборы отчётов и журнала по чужим id ничего не показывают', async () => {
    const x = await world();
    for (const path of [`/operations?accounts=${w.kzt}`, `/analytics/statement?accounts=${w.kzt}&from=2026-10-01&to=2026-10-31`, `/analytics/cashflow?from=2026-10-01&to=2026-10-31&projects=${w.project}`, `/stock/balance?warehouse=${w.wh}`, `/stock/docs?warehouse=${w.wh}`]) {
      const res = await x.call('GET', x.B + path);
      expect(res.statusCode, path).toBeLessThan(500);
      for (const secret of ['Касса"', 'Кола', 'Бар Клуб', 'ИП Клиент', 'Поставщик А']) expect(res.body, `${path}: ${secret}`).not.toContain(secret);
    }
  });
});
