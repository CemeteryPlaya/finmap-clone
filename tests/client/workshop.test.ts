import { describe, expect, it } from 'vitest';
import { itemsForWarehouse } from '../../src/client/lib/stock-view';
import { activeRows, batchLinesCost, buildBatchLines, buildProduct, buildRelease, deviationText, effectiveWorkshop, packsText, parseBases, parsePacks, parsePercent, priceChange, releaseSummary, releaseTotal, rescaleLines, shareText, showStockTab, templateLines, workshopHref, type ProductDraft } from '../../src/client/lib/workshop';
import type { PriceRow, Workshop } from '../../src/shared/workshop/types';

const shop = (projectId: number, archived = false): Workshop => ({
  projectId,
  name: `Цех ${projectId}`,
  archivedAt: archived ? 'x' : null,
  warehouseId: projectId * 10,
  settings: { projectId, kaspiAccountId: null, cashAccountId: null, incomeCategoryId: null, buyerId: null, taxBp: 100 },
});

describe('вкладки «Производства»', () => {
  it('«Склад» скрыт, только когда все склады — цехов', () => {
    expect(showStockTab([{ projectId: 1 }], [shop(1)])).toBe(false);
    expect(showStockTab([{ projectId: 1 }, { projectId: 2 }], [shop(1)])).toBe(true);
    expect(showStockTab([{ projectId: 2 }], [])).toBe(true);
    expect(showStockTab([], [shop(1)])).toBe(true);
    expect(showStockTab(undefined, undefined)).toBe(true);
  });

  it('цех из адреса; неизвестный и пустой — первый неархивный', () => {
    const list = [shop(1, true), shop(2), shop(3)];
    const pick = (q: string) => effectiveWorkshop(new URLSearchParams(q), list)?.projectId;
    expect([pick('workshop=3'), pick('workshop=1'), pick('workshop=99'), pick('workshop=x'), pick('')]).toEqual([3, 1, 2, 2, 2]);
    expect(effectiveWorkshop(new URLSearchParams(), [])).toBeNull();
    expect(effectiveWorkshop(new URLSearchParams(), [shop(1, true)])?.projectId).toBe(1);
    expect(workshopHref(1, 'shift', 3)).toBe('/c/1/workshop/shift?workshop=3');
  });

  it('клубному складу материалы и изделия цехов не предлагаются, уже выбранные остаются; складу цеха — только его', () => {
    const items = [{ id: 1 }, { id: 2, workshop: 'material' as const }, { id: 3, workshop: 'product' as const }];
    expect(itemsForWarehouse(items, false).map((i) => i.id)).toEqual([1]);
    expect(itemsForWarehouse(items, false, new Set([3])).map((i) => i.id)).toEqual([1, 3]);
    expect(itemsForWarehouse(items, true).map((i) => i.id)).toEqual([2, 3]);
    expect(itemsForWarehouse(items, true, new Set(), 'material').map((i) => i.id)).toEqual([2]);
  });
});

describe('поля смены', () => {
  it('пачки — целые, мешки — дробные', () => {
    expect(parsePacks('236')).toEqual({ ok: true, value: 236_000 });
    expect(parsePacks('1 236')).toEqual({ ok: true, value: 1_236_000 });
    expect([parsePacks('').ok, parsePacks('1,5').ok, parsePacks('0').ok, parsePacks('0', { zero: true }).ok, parsePacks('12345678').ok]).toEqual([false, false, false, true, false]);
    expect(parseBases('3,6')).toEqual({ ok: true, value: 3600 });
    expect(parseBases('3.6')).toEqual({ ok: true, value: 3600 });
    expect([parseBases('').ok, parseBases('абв').ok, parseBases('0').ok]).toEqual([false, false, false]);
    expect([parsePercent(''), parsePercent('1'), parsePercent('101').ok]).toEqual([{ ok: true, value: 0 }, { ok: true, value: 100 }, false]);
  });

  it('отпуск: пустые строки не входят, больше остатка — ошибка у изделия, сумма по ценам', () => {
    const rows = [
      { productId: 1, left: 116_000, price: 70_000 },
      { productId: 2, left: 50_000, price: 60_000 },
    ];
    const line = (key: number, productId: number | null, text: string) => ({ key, productId, text });
    const lines = [line(0, 1, '100'), line(1, null, '')];
    expect(buildRelease(lines, rows, 'later', ' Машина 1 ')).toEqual({ ok: true, value: { kind: 'release', who: 'Машина 1', payment: 'later', paid: null, lines: [{ itemId: 1, qty: 100_000 }] }, errors: {} });
    expect(releaseTotal([...lines, line(2, 2, '40')], rows)).toBe(9_400_000);
    expect(buildRelease([line(5, 1, '117')], rows, 'kaspi', '')).toMatchObject({ ok: false, errors: { '5.qty': 'Остаток 116' } });
    expect(buildRelease([line(5, 1, '1,5')], rows, 'kaspi', '')).toMatchObject({ ok: false, errors: { '5.qty': 'Пачки — целым числом' } });
    expect(buildRelease([line(5, null, '3'), line(6, 1, '')], rows, 'kaspi', '')).toMatchObject({ ok: false, errors: { '5.item': 'Выберите изделие', '6.qty': 'Введите число пачек' } });
    expect(buildRelease([line(5, 1, '1'), line(6, 1, '2')], rows, 'kaspi', '')).toMatchObject({ ok: false, errors: { '6.item': 'Изделие уже выбрано' } });
    expect(buildRelease([], rows, 'kaspi', '')).toMatchObject({ ok: false, error: 'Укажите, сколько пачек забрали' });
  });

  it('отпуск «оплачено сразу»: полностью — без суммы; сколько дали — меньше или больше; ровно сумма — как полностью', () => {
    const rows = [{ productId: 1, left: 116_000 }];
    const lines = [{ key: 0, productId: 1, text: '20' }];
    const paid = (text: string, full = false) => buildRelease(lines, rows, 'cash', '', { full, text, total: 1_400_000 });
    expect(paid('', true)).toMatchObject({ ok: true, value: { payment: 'cash', paid: null } });
    expect(paid('10 000')).toMatchObject({ ok: true, value: { paid: 1_000_000 } });
    expect(paid('20000,50')).toMatchObject({ ok: true, value: { paid: 2_000_050 } });
    expect(paid('14 000')).toMatchObject({ ok: true, value: { paid: null } });
    expect(paid('0')).toMatchObject({ ok: false, errors: { paid: 'Ничего не дали — выберите «В долг (реализатор)»' } });
    expect(paid('')).toMatchObject({ ok: false, errors: { paid: 'Введите сумму' } });
    expect(buildRelease(lines, rows, 'later', '', { full: false, text: '5', total: 1_400_000 })).toMatchObject({ ok: true, value: { payment: 'later', paid: null } });
  });

  it('замес: шаблон строками; мешки меняют только нетронутые; пустые не входят; стоимость по закупу', () => {
    const recipe = [
      { itemId: 1, qty: 50_000, name: 'Мука', unit: 'kg' as const, archivedAt: null, last: null, cost: 0 },
      { itemId: 2, qty: 1_500, name: 'Яйца', unit: 'pcs' as const, archivedAt: null, last: null, cost: 0 },
    ];
    const unit = (id: number) => (id === 2 ? ('pcs' as const) : ('kg' as const));
    const empty = templateLines(recipe, null);
    expect(empty.map((l) => [l.itemId, l.qty])).toEqual([[1, ''], [2, '']]);
    expect(buildBatchLines(empty, unit)).toEqual({ lines: [], errors: {} });
    const typed = empty.map((l) => (l.itemId === 1 ? { ...l, qty: '47,35', touched: true } : l));
    // штучный материал — целым вверх, введённое руками не меняется
    expect(rescaleLines(typed, recipe, 3_000).map((l) => l.qty)).toEqual(['47,35', '5']);
    expect(buildBatchLines(rescaleLines(typed, recipe, 3_000), unit).lines).toEqual([{ itemId: 1, qty: 47_350 }, { itemId: 2, qty: 5_000 }]);
    const bad = [
      { key: 0, itemId: null, qty: '5', touched: true },
      { key: 1, itemId: 2, qty: '1,5', touched: true },
      { key: 2, itemId: 1, qty: '2', touched: true },
      { key: 3, itemId: 1, qty: '3', touched: true },
    ];
    expect(Object.keys(buildBatchLines(bad, unit).errors)).toEqual(['0.item', '1.qty', '3.item']);
    expect(batchLinesCost(typed, [{ itemId: 1, unit: 'kg', last: { amount: 22_000, qty: 1_000, at: '', docId: 1 } }])).toBe(1_041_700);
  });

  it('тексты: пачки, отклонение, доли', () => {
    expect([1, 2, 5, 11, 21, 104].map((n) => packsText(n * 1000))).toEqual(['пачка', 'пачки', 'пачек', 'пачек', 'пачка', 'пачки']);
    expect([deviationText(-67), deviationText(300), deviationText(2), deviationText(null)]).toEqual(['−0,7 %', '+3 %', '0 %', '']);
    expect([shareText(5593), shareText(-120), shareText(null)]).toEqual(['55,9 %', '−1,2 %', '—']);
  });

  it('изделия смены: без заявки и движения не показываются; заявка, остаток, замес, выход, отпуск — показываются', () => {
    const base = { ordered: 0, opening: 0, batches: 0, output: null, released: 0, internal: 0, returned: 0, replaced: 0, left: 0, other: 0 };
    const rows = [
      { ...base, productId: 1 },
      { ...base, productId: 2, ordered: 5_000 },
      { ...base, productId: 3, opening: 2_000, left: 2_000 },
      { ...base, productId: 4, batches: 1 },
      { ...base, productId: 5, output: 0 },
      { ...base, productId: 6, released: 1_000, left: -1_000 },
      { ...base, productId: 7, other: 3_000, left: 3_000 },
    ];
    expect(activeRows(rows).map((r) => r.productId)).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it('состав отпуска одной строкой: изделий и пачек', () => {
    const line = (qty: number) => ({ qty, unit: 'pack' as const });
    expect(releaseSummary([line(6_000), line(26_000), line(117_000), line(211_000), line(91_000), line(88_000)])).toBe('6 изделий, 539 пачек');
    expect(releaseSummary([line(1_000)])).toBe('1 изделие, 1 пачка');
    expect(releaseSummary([line(10_000), line(12_000)])).toBe('2 изделия, 22 пачки');
  });

  it('изменение цены закупа — к прошлому закупу', () => {
    const row = (qty: number, amount: number): PriceRow => ({ qty, amount, at: '', docId: 1, number: '', supplier: null });
    const rows = [row(1000, 22_000), row(2000, 42_000), row(1000, 21_000)];
    expect([priceChange(rows, 0), priceChange(rows, 1), priceChange(rows, 2)]).toEqual([1_000, null, null]);
  });
});

describe('карточка изделия', () => {
  const draft: ProductDraft = {
    name: ' Лепёшка ',
    packNote: '10 шт',
    baseLabel: '',
    norm: '33',
    tolerance: '5',
    wage: '2 000',
    overheadKind: 'amount',
    overhead: '30',
    price: '700',
    recipe: [
      { key: 1, itemId: 7, qty: '50' },
      { key: 2, itemId: null, qty: '' },
    ],
    target: { materials: '', wage: '', overhead: '', tax: '', margin: '' },
  };
  const build = (patch: Partial<ProductDraft>) => buildProduct({ ...draft, ...patch }, () => 'kg');

  it('тело запроса: пустые строки состава не входят, пустая цель — нет цели', () => {
    expect(build({})).toEqual({
      errors: {},
      body: {
        name: 'Лепёшка',
        packNote: '10 шт',
        baseLabel: 'мешок',
        normQty: 33_000,
        toleranceBp: 500,
        wage: 200_000,
        overhead: { kind: 'amount', value: 3_000 },
        price: 70_000,
        recipe: [{ itemId: 7, qty: 50_000 }],
        target: null,
      },
    });
    expect(build({ overheadKind: 'percent', overhead: '4,5' }).body!.overhead).toEqual({ kind: 'percent', value: 450 });
  });

  it('ошибки у полей: норма, состав, цель не 100 %', () => {
    const target = { materials: '55', wage: '9', overhead: '4', tax: '1', margin: '30' };
    const r = build({ name: '', norm: '0', recipe: [{ key: 1, itemId: 7, qty: '' }, { key: 2, itemId: 7, qty: '1' }, { key: 3, itemId: null, qty: '2' }], target });
    expect(r.body).toBeNull();
    expect(r.errors).toMatchObject({ name: 'Введите название', norm: 'Больше нуля', 'recipe.0.qty': 'Введите количество', 'recipe.1.itemId': 'Материал уже есть в составе', 'recipe.2.itemId': 'Выберите материал', target: 'Сумма долей должна быть 100 %' });
    expect(build({ target: { ...target, margin: '31' } }).body!.target).toEqual({ materials: 5500, wage: 900, overhead: 400, tax: 100, margin: 3100 });
  });
});
