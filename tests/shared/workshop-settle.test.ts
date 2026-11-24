import { describe, expect, it } from 'vitest';
import { splitWage } from '../../src/shared/workshop/cost';
import { allocate, groupDebt, type Credit, type Delivery } from '../../src/shared/workshop/settle';

let n = 0;
const give = (shiftId: number, amount: number, who: string | null = null): Delivery => ({ key: `m${++n}`, shiftId, moveId: n, who, date: `2026-11-${String(shiftId).padStart(2, '0')}`, amount });
const pay = (id: number, amount: number, o: Partial<Credit> = {}): Credit => ({ id, method: 'kaspi', who: null, moveId: null, shiftIds: [], date: '2026-11-30', amount, ...o });
const rests = (list: Delivery[], credits: Credit[]) => {
  const a = allocate(list, credits);
  return list.map((d) => a.byDelivery.get(d.key)!.rest);
};

describe('распределение оплат', () => {
  it('общая оплата гасит старые смены первыми, частично — следующую', () => {
    const list = [give(3, 300), give(1, 100), give(2, 200)];
    expect(rests(list, [pay(1, 250)])).toEqual([300, 0, 50]);
    expect(allocate(list, [pay(1, 250)]).byCredit.get(1)).toEqual([{ shiftId: 1, amount: 100 }, { shiftId: 2, amount: 150 }]);
  });

  it('оплата за смену идёт в неё, даже если общая пришла раньше', () => {
    const list = [give(1, 100), give(2, 200)];
    expect(rests(list, [pay(1, 100, { date: '2026-11-05' }), pay(2, 150, { shiftIds: [2], method: 'cash' })])).toEqual([0, 50]);
    expect(allocate(list, [pay(2, 150, { shiftIds: [2], method: 'cash' })]).byDelivery.get(list[1]!.key)).toEqual({ kaspi: 0, cash: 150, adjust: 0, rest: 50 });
  });

  it('точка платит за смену: сначала её отпуск, затем остальные этой смены, затем старые', () => {
    const list = [give(1, 100, 'А'), give(2, 100, 'Б'), give(2, 100, 'а '), give(3, 100, 'А')];
    expect(rests(list, [pay(1, 120, { who: ' А', shiftIds: [2] })])).toEqual([100, 80, 0, 100]);
    expect(rests(list, [pay(1, 250, { who: 'А', shiftIds: [2] })])).toEqual([50, 0, 0, 100]);
  });

  it('точка без смен — свои отпуски старые первыми; лишнее гасит общий долг', () => {
    const list = [give(1, 100, 'Б'), give(1, 100, 'А'), give(2, 100, 'А')];
    expect(rests(list, [pay(1, 150, { who: 'А' })])).toEqual([100, 0, 50]);
    expect(rests(list, [pay(1, 250, { who: 'А' })])).toEqual([50, 0, 0]);
  });

  it('оплата отпуска — в него; переплата — дальше, остаток — аванс', () => {
    const list = [give(1, 100), give(2, 200)];
    expect(rests(list, [pay(1, 200, { moveId: list[1]!.moveId })])).toEqual([100, 0]);
    const a = allocate(list, [pay(1, 350)]);
    expect(a.advance).toBe(50);
    expect(a.byDelivery.get(list[1]!.key)!.rest).toBe(0);
  });

  it('поправка «долг на начало» гасится раньше смен того же дня; списание — как оплата', () => {
    const start: Delivery = { key: 'a1', shiftId: null, moveId: null, who: null, date: '2026-11-01', amount: 500 };
    const list = [give(1, 100), start];
    expect(rests(list, [pay(1, 450), pay(2, 70, { method: 'adjust' })])).toEqual([80, 0]);
  });

  it('сумма сходится: поставки = оплачено + остаток; оплаты = распределено + аванс', () => {
    const list = Array.from({ length: 30 }, (_, i) => give((i % 10) + 1, 137 * (i + 1), ['А', 'Б', null][i % 3]!));
    const credits = Array.from({ length: 12 }, (_, i) => pay(i + 1, 900 * (i + 1), { who: i % 2 ? 'А' : null, shiftIds: i % 3 ? [] : [(i % 10) + 1] }));
    const a = allocate(list, credits);
    const all = [...a.byDelivery.values()];
    const sum = (f: (c: (typeof all)[number]) => number) => all.reduce((s, c) => s + f(c), 0);
    const given = list.reduce((s, d) => s + d.amount, 0);
    const paid = credits.reduce((s, c) => s + c.amount, 0);
    expect(sum((c) => c.kaspi + c.cash + c.adjust + c.rest)).toBe(given);
    expect(sum((c) => c.kaspi) + a.advance).toBe(paid);
    expect(sum((c) => c.rest) - a.advance).toBe(given - paid);
  });
});

describe('долг по времени', () => {
  it('дни складываются в недели и месяцы, долг — на конец', () => {
    const d = (date: string, delivered: number, paid: number, balance: number) => ({ date, delivered, paid, adjusted: 0, balance });
    const days = [d('2026-11-29', 10, 0, 10), d('2026-11-30', 5, 3, 12), d('2026-12-01', 1, 0, 13)];
    expect(groupDebt(days, 'week')).toEqual([d('2026-11-23', 10, 0, 10), d('2026-11-30', 6, 3, 13)]);
    expect(groupDebt(days, 'month')).toEqual([d('2026-11-01', 15, 3, 12), d('2026-12-01', 1, 0, 13)]);
    expect(groupDebt(days, 'day')).toEqual(days);
  });
});

describe('зарплата смены по изделиям', () => {
  const o = (productId: number, packs: number, price: number) => ({ productId, packs, price });
  it('по выпуску в ценах, копейки не теряются; без цен — по пачкам; без выпуска — пусто', () => {
    expect([...splitWage(1000, [o(1, 2000, 100), o(2, 1000, 200), o(3, 0, 900)])]).toEqual([[1, 500], [2, 500]]);
    const thirds = splitWage(1000, [o(1, 1000, 1), o(2, 1000, 1), o(3, 1000, 1)]);
    expect([...thirds.values()].reduce((s, v) => s + v, 0)).toBe(1000);
    expect([...splitWage(900, [o(1, 2000, 0), o(2, 1000, 0)])]).toEqual([[1, 600], [2, 300]]);
    expect(splitWage(900, [o(1, 0, 5)]).size).toBe(0);
  });
});
