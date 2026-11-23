import { describe, expect, it } from 'vitest';
import { batchMaterials, materialCost, recipeQty, overheadOf, packCost, priceForMargin, roundDiv, saleOf, shares, SHARE_KEYS, targetError, taxOf, totalCost, wageOf } from '../../src/shared/workshop/cost';

const T = 100; // тиынов в тенге
const Q = 1000;

describe('себестоимость цеха (спецификация 2026-11-24-workshop, §5)', () => {
  it('округление: половина вверх, отрицательные — к ближайшему', () => {
    expect([roundDiv(5n, 2n), roundDiv(4n, 3n), roundDiv(5n, 3n), roundDiv(-5n, 2n), roundDiv(-4n, 3n), roundDiv(0n, 7n)]).toEqual([3, 1, 2, -2, -1, 0]);
  });

  it('2 мешка по 20 000 ₸ — 40 000 ₸ зарплаты', () => {
    expect(wageOf(20_000 * T, 2 * Q)).toBe(40_000 * T);
    expect(wageOf(2_000 * T, 7.2 * Q)).toBe(14_400 * T);
  });

  it('мука 50 кг по 220 ₸; закуп фурой пересчитывается; без закупа — 0', () => {
    expect(materialCost(50 * Q, { amount: 220 * T, qty: Q })).toBe(11_000 * T);
    expect(materialCost(50 * Q, { amount: 1_100_000 * T, qty: 5_000 * Q })).toBe(11_000 * T);
    expect(materialCost(50 * Q, null)).toBe(0);
  });

  it('состав 12 920 ₸ на мешок × 3,6 = 46 512 ₸; материал без цены назван', () => {
    const recipe = [
      { itemId: 1, qty: 50 * Q },
      { itemId: 2, qty: 550 },
      { itemId: 3, qty: 1100 },
      { itemId: 4, qty: 800 },
    ];
    const prices = new Map([
      [1, { amount: 220 * T, qty: Q }],
      [2, { amount: 1800 * T, qty: Q }],
      [3, { amount: 780 * T, qty: Q }],
      [4, { amount: 90 * T, qty: Q }],
    ]);
    expect(batchMaterials(recipe, Q, prices)).toEqual({ total: 12_920 * T, missing: [] });
    expect(batchMaterials(recipe, 3600, prices)).toEqual({ total: 46_512 * T, missing: [] });
    prices.delete(4);
    expect(batchMaterials(recipe, Q, prices)).toEqual({ total: (12_920 - 72) * T, missing: [4] });
  });

  it('материал в штуках — целыми, вверх: 30 яиц на мешок × 3,55 = 107', () => {
    expect(recipeQty({ itemId: 1, qty: 30 * Q, whole: true }, 3550)).toBe(107 * Q);
    expect(recipeQty({ itemId: 1, qty: 30 * Q, whole: true }, 3000)).toBe(90 * Q);
    expect(recipeQty({ itemId: 1, qty: 550 }, 3550)).toBe(1953);
  });

  it('накладные суммой и процентом от цены; налог 1 %', () => {
    expect(overheadOf({ kind: 'amount', value: 30 * T }, 700 * T, 236 * Q)).toBe(7_080 * T);
    expect(overheadOf({ kind: 'percent', value: 400 }, 700 * T, 236 * Q)).toBe(6_608 * T);
    expect(taxOf(700 * T, Q, 100)).toBe(7 * T);
    expect(saleOf(700 * T, 230 * Q)).toBe(161_000 * T);
  });

  it('на пачку, маржа и доли: сумма долей ровно 100 % и при убытке', () => {
    const t = { materials: 93_024 * T, wage: 14_400 * T, overhead: 7_080 * T, tax: 1_652 * T };
    const c = packCost(t, 236 * Q, 700 * T)!;
    expect(c).toEqual({ materials: 39_417, wage: 6_102, overhead: 3_000, tax: 700, price: 70_000, margin: 70_000 - 49_219 });
    const s = shares(c)!;
    expect(s.margin).toBe(2968);
    expect(SHARE_KEYS.reduce((x, k) => x + s[k], 0)).toBe(10_000);
    const loss = packCost({ ...t, materials: 300_000 * T }, 236 * Q, 700 * T)!;
    expect(loss.margin).toBeLessThan(0);
    const ls = shares(loss)!;
    expect(SHARE_KEYS.reduce((x, k) => x + ls[k], 0)).toBe(10_000);
    expect(packCost(t, 0, 700 * T)).toBeNull();
    expect(shares({ ...c, price: 0 })).toBeNull();
    expect(totalCost(t)).toBe(116_156 * T);
  });

  it('цена под маржу 32 % — 719,56 ₸; недостижимая — null; накладные процентом — в знаменателе', () => {
    const base = { materials: 39_150, wage: 6_060, taxBp: 100 };
    expect(priceForMargin({ ...base, overhead: { kind: 'amount', value: 3_000 }, marginBp: 3200 })).toBe(71_956);
    expect(priceForMargin({ ...base, overhead: { kind: 'amount', value: 3_000 }, marginBp: 9900 })).toBeNull();
    expect(priceForMargin({ ...base, overhead: { kind: 'percent', value: 400 }, marginBp: 3200 })).toBe(71_762);
  });

  it('цель: пять долей, ровно 100 %', () => {
    const t = { materials: 5500, wage: 900, overhead: 400, tax: 100, margin: 3100 };
    expect(targetError(t)).toBeNull();
    expect(targetError({ ...t, margin: 3000 })).toBe('Сумма долей должна быть 100 %');
    expect(targetError({ ...t, margin: 3200, wage: -100, overhead: 1300 })).toBe('Доли — не меньше нуля');
  });
});
