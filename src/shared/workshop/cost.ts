import { QTY_SCALE } from '../stock-qty';

/**
 * Себестоимость изделий цеха (спецификация 2026-11-24-workshop, §5): деньги — тиыны, количество, мешки и пачки — тысячные,
 * проценты — сотые доли. Арифметика целочисленная через bigint, округление до ближайшего, половина вверх.
 */
export const BP = 10_000;

/** Деление с округлением до ближайшего (половина — вверх); делитель больше нуля. */
export function roundDiv(a: bigint, b: bigint): number {
  const n = 2n * a + b;
  const d = 2n * b;
  const q = n / d;
  return Number(n % d < 0n ? q - 1n : q);
}

const mulDiv = (a: number, b: number, c: number) => roundDiv(BigInt(a) * BigInt(b), BigInt(c));

export interface PriceOf {
  amount: number;
  qty: number;
}

/** Стоимость количества материала по цене последнего закупа; закупа не было — 0. */
export function materialCost(qty: number, price: PriceOf | null): number {
  return price === null || price.qty <= 0 ? 0 : mulDiv(qty, price.amount, price.qty);
}

export interface RecipeLine {
  itemId: number;
  qty: number;
  /** Материал в штуках или упаковках: на замес берётся целое, вверх. */
  whole?: boolean;
}

/** Количество материала на замес: рецептура на мешок × мешки. */
export function recipeQty(line: RecipeLine, bases: number): number {
  return line.whole ? Math.ceil((line.qty * bases) / QTY_SCALE / QTY_SCALE) * QTY_SCALE : mulDiv(line.qty, bases, QTY_SCALE);
}

/** Стоимость материалов по строкам и какие из них без цены. */
export function materialsCost(lines: readonly { itemId: number; qty: number }[], prices: ReadonlyMap<number, PriceOf>): { costs: number[]; total: number; missing: number[] } {
  const costs = lines.map((l) => materialCost(l.qty, prices.get(l.itemId) ?? null));
  return { costs, total: costs.reduce((s, c) => s + c, 0), missing: lines.filter((l) => !prices.has(l.itemId)).map((l) => l.itemId) };
}

/** Материалы рецептуры на мешки и какие из них без цены. */
export function batchMaterials(recipe: readonly RecipeLine[], bases: number, prices: ReadonlyMap<number, PriceOf>): { total: number; missing: number[] } {
  const { total, missing } = materialsCost(recipe.map((l) => ({ itemId: l.itemId, qty: recipeQty(l, bases) })), prices);
  return { total, missing };
}

export const wageOf = (wagePerBase: number, bases: number) => mulDiv(wagePerBase, bases, QTY_SCALE);
export const saleOf = (price: number, packs: number) => mulDiv(price, packs, QTY_SCALE);

/**
 * Зарплата смены — по изделиям: пропорционально выпуску по цене продажи, без цен — по пачкам. Сумма частей — ровно вся
 * зарплата (остаток округления — последнему); выпуска нет — делить не на что.
 */
export function splitWage(wage: number, outputs: readonly { productId: number; packs: number; price: number }[]): Map<number, number> {
  const made = outputs.filter((o) => o.packs > 0);
  const priced = made.some((o) => o.price > 0);
  const weight = (o: (typeof made)[number]) => BigInt(o.packs) * (priced ? BigInt(o.price) : 1n);
  const out = new Map<number, number>();
  let [rest, left] = [wage, made.reduce((s, o) => s + weight(o), 0n)];
  for (const o of made) {
    const part = left > 0n ? roundDiv(BigInt(rest) * weight(o), left) : 0;
    out.set(o.productId, part);
    rest -= part;
    left -= weight(o);
  }
  return out;
}

export interface Overhead {
  kind: 'percent' | 'amount';
  /** Сотые доли процента от цены или тиыны на пачку. */
  value: number;
}

export function overheadOf(o: Overhead, price: number, packs: number): number {
  return o.kind === 'amount' ? saleOf(o.value, packs) : roundDiv(BigInt(price) * BigInt(packs) * BigInt(o.value), BigInt(QTY_SCALE * BP));
}

export const taxOf = (price: number, packs: number, taxBp: number) => roundDiv(BigInt(price) * BigInt(packs) * BigInt(taxBp), BigInt(QTY_SCALE * BP));

export interface CostTotals {
  materials: number;
  wage: number;
  overhead: number;
  tax: number;
}

export const totalCost = (t: CostTotals) => t.materials + t.wage + t.overhead + t.tax;

/** На пачку, тиыны. */
export interface PackCost extends CostTotals {
  margin: number;
  price: number;
}

/** Суммы выпуска — на одну пачку; выпуска нет — null. */
export function packCost(t: CostTotals, packs: number, price: number): PackCost | null {
  if (packs <= 0) return null;
  const per = (sum: number) => mulDiv(sum, QTY_SCALE, packs);
  const c = { materials: per(t.materials), wage: per(t.wage), overhead: per(t.overhead), tax: per(t.tax) };
  return { ...c, price, margin: price - totalCost(c) };
}

export const SHARE_KEYS = ['materials', 'wage', 'overhead', 'tax', 'margin'] as const;
export type ShareKey = (typeof SHARE_KEYS)[number];
export type Shares = Record<ShareKey, number>;
export const SHARE_LABELS: Record<ShareKey, string> = { materials: 'Материалы', wage: 'Зарплата', overhead: 'Накладные', tax: 'Налог', margin: 'Маржа' };

/** Доли цены в сотых долях процента; сумма ровно 10000 (маржа добирает остаток). Цены нет — null. */
export function shares(c: PackCost): Shares | null {
  if (c.price <= 0) return null;
  const s = { materials: mulDiv(c.materials, BP, c.price), wage: mulDiv(c.wage, BP, c.price), overhead: mulDiv(c.overhead, BP, c.price), tax: mulDiv(c.tax, BP, c.price) };
  return { ...s, margin: BP - s.materials - s.wage - s.overhead - s.tax };
}

/** Цена под маржу (§5): доли от цены — в знаменателе; недостижимая маржа — null. Округление вверх: маржа не ниже желаемой. */
export function priceForMargin(i: { materials: number; wage: number; overhead: Overhead; taxBp: number; marginBp: number }): number | null {
  const fixed = i.materials + i.wage + (i.overhead.kind === 'amount' ? i.overhead.value : 0);
  const rest = BP - i.taxBp - i.marginBp - (i.overhead.kind === 'percent' ? i.overhead.value : 0);
  if (rest <= 0) return null;
  return Math.ceil((fixed * BP) / rest);
}

/** Ошибка цели: пять неотрицательных долей, сумма ровно 100 %. */
export function targetError(t: Shares): string | null {
  if (SHARE_KEYS.some((k) => !Number.isInteger(t[k]) || t[k] < 0)) return 'Доли — не меньше нуля';
  return SHARE_KEYS.reduce((s, k) => s + t[k], 0) === BP ? null : 'Сумма долей должна быть 100 %';
}
