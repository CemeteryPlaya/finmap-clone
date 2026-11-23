import { describe, expect, it } from 'vitest';
import { itemsForWarehouse } from '../../src/client/lib/stock-view';
import { buildProduct, buildRelease, deviationText, effectiveWorkshop, packsText, parseBases, parsePacks, parsePercent, priceChange, releaseTotal, shareText, showStockTab, workshopHref, type ProductDraft } from '../../src/client/lib/workshop';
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
    const lines = [
      { productId: 1, text: '100' },
      { productId: 2, text: '' },
    ];
    expect(buildRelease(lines, rows, 'kaspi', ' Машина 1 ')).toEqual({ ok: true, value: { kind: 'release', who: 'Машина 1', payment: 'kaspi', lines: [{ itemId: 1, qty: 100_000 }] }, errors: {} });
    expect(releaseTotal([...lines, { productId: 2, text: '40' }], rows)).toBe(9_400_000);
    expect(buildRelease([{ productId: 1, text: '117' }], rows, 'kaspi', '')).toMatchObject({ ok: false, errors: { 1: 'Остаток 116' } });
    expect(buildRelease([{ productId: 1, text: '1,5' }], rows, 'kaspi', '')).toMatchObject({ ok: false, errors: { 1: 'Пачки — целым числом' } });
    expect(buildRelease([], rows, 'kaspi', '')).toMatchObject({ ok: false, error: 'Укажите, сколько пачек забрали' });
  });

  it('тексты: пачки, отклонение, доли', () => {
    expect([1, 2, 5, 11, 21, 104].map((n) => packsText(n * 1000))).toEqual(['пачка', 'пачки', 'пачек', 'пачек', 'пачка', 'пачки']);
    expect([deviationText(-67), deviationText(300), deviationText(2), deviationText(null)]).toEqual(['−0,7 %', '+3 %', '0 %', '']);
    expect([shareText(5593), shareText(-120), shareText(null)]).toEqual(['55,9 %', '−1,2 %', '—']);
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
