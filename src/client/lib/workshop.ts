import { useQuery } from '@tanstack/react-query';
import { parseAmount } from '../../shared/money';
import type { WorkshopMoveInput, WorkshopPayment } from '../../shared/schemas/workshop';
import { formatQty, parseQty, QTY_SCALE, qtyInputText, isWholeUnit, type StockUnit } from '../../shared/stock-qty';
import { parsePercentToBp } from '../../shared/percent';
import { materialCost, recipeQty, SHARE_KEYS, targetError, type Overhead, type Shares, type ShareKey } from '../../shared/workshop/cost';
import type { MaterialDto, OrderDto, OrderPlan, PriceRow, ProductDto, ShiftDto, ShiftListItem, ShiftRowDto, Workshop, WorkshopBalance, WorkshopReport, WorkshopSettlement } from '../../shared/workshop/types';
import { api, type ApiError } from './api';
import { queryClient } from './query';
import { invalidateStock } from './stock';

/** Подвкладки «Производства» (спецификация 2026-11-24-workshop, §8). */
export const WORKSHOP_TABS = [
  { path: 'shift', label: 'Смена' },
  { path: 'settlements', label: 'Расчёты' },
  { path: 'orders', label: 'Заявки' },
  { path: 'balance', label: 'Остатки' },
  { path: 'purchases', label: 'Закуп' },
  { path: 'products', label: 'Изделия и материалы' },
  { path: 'reports', label: 'Отчёты' },
] as const;
export const DEFAULT_WORKSHOP_TAB = 'shift';
/** `?settings=1` на странице цеха — открыть «Настройки цеха» (пункт меню ⚙). */
export const WORKSHOP_SETTINGS_PARAM = 'settings';

/** Адрес подвкладки с выбранным цехом: `/c/1/workshop/shift?workshop=3`. */
export function workshopHref(companyId: number, tab: string, workshop: number | null): string {
  return `/c/${companyId}/workshop/${tab}${workshop === null ? '' : `?workshop=${workshop}`}`;
}

export type ItemKind = 'product' | 'material';

/** Адрес позиции: изделие — карточка во вкладке «Изделия и материалы», материал — история закупа во вкладке «Закуп». */
export const itemHref = (companyId: number, workshop: number, kind: ItemKind, itemId: number) => `${workshopHref(companyId, kind === 'product' ? 'products' : 'purchases', workshop)}&item=${itemId}`;

/** Цех из `?workshop=`: существующий; иначе первый неархивный, иначе первый; цехов нет — null. */
export function effectiveWorkshop(search: URLSearchParams, list: readonly Workshop[]): Workshop | null {
  const raw = search.get('workshop');
  const fromUrl = raw !== null && /^\d+$/.test(raw) ? list.find((w) => w.projectId === Number(raw)) : undefined;
  return fromUrl ?? list.find((w) => !w.archivedAt) ?? list[0] ?? null;
}

/** «Склад» остаётся, пока есть склад не цеха или складов нет вовсе; у пекарни его заменяет «Производство» (§8). */
export function showStockTab(warehouses: readonly { projectId: number }[] | undefined, workshops: readonly Pick<Workshop, 'projectId'>[] | undefined): boolean {
  if (!warehouses || !workshops || workshops.length === 0 || warehouses.length === 0) return true;
  const own = new Set(workshops.map((w) => w.projectId));
  return warehouses.some((w) => !own.has(w.projectId));
}

const base = (companyId: number) => `/companies/${companyId}/workshops`;
const root = (companyId: number) => ['workshop', companyId] as const;

export function useWorkshops(companyId: number, enabled = true) {
  return useQuery<Workshop[], ApiError>({
    queryKey: [...root(companyId), 'list'],
    queryFn: async () => (await api<{ workshops: Workshop[] }>(base(companyId))).workshops,
    enabled,
  });
}

export function useMaterials(companyId: number) {
  return useQuery<MaterialDto[], ApiError>({
    queryKey: [...root(companyId), 'materials'],
    queryFn: async () => (await api<{ materials: MaterialDto[] }>(`${base(companyId)}/materials`)).materials,
  });
}

export function useMaterialPrices(companyId: number, itemId: number | null) {
  return useQuery<PriceRow[], ApiError>({
    queryKey: [...root(companyId), 'prices', itemId],
    queryFn: async () => (await api<{ prices: PriceRow[] }>(`${base(companyId)}/materials/${itemId}/prices`)).prices,
    enabled: itemId !== null,
  });
}

export function useProducts(companyId: number, workshopId: number) {
  return useQuery<ProductDto[], ApiError>({
    queryKey: [...root(companyId), workshopId, 'products'],
    queryFn: async () => (await api<{ products: ProductDto[] }>(`${base(companyId)}/${workshopId}/products`)).products,
  });
}

export function useShifts(companyId: number, workshopId: number) {
  return useQuery<ShiftListItem[], ApiError>({
    queryKey: [...root(companyId), workshopId, 'shifts'],
    queryFn: async () => (await api<{ shifts: ShiftListItem[] }>(`${base(companyId)}/${workshopId}/shifts`)).shifts,
  });
}

export function useShift(companyId: number, workshopId: number, shiftId: number | null) {
  return useQuery<ShiftDto, ApiError>({
    queryKey: [...root(companyId), workshopId, 'shift', shiftId],
    queryFn: async () => (await api<{ shift: ShiftDto }>(`${base(companyId)}/${workshopId}/shifts/${shiftId}`)).shift,
    enabled: shiftId !== null,
  });
}

export function useWorkshopBalance(companyId: number, workshopId: number) {
  return useQuery<WorkshopBalance, ApiError>({
    queryKey: [...root(companyId), workshopId, 'balance'],
    queryFn: () => api<WorkshopBalance>(`${base(companyId)}/${workshopId}/balance`),
  });
}

export function useOrders(companyId: number, workshopId: number, date: string) {
  return useQuery<{ orders: OrderDto[]; plan: OrderPlan }, ApiError>({
    queryKey: [...root(companyId), workshopId, 'orders', date],
    queryFn: () => api<{ orders: OrderDto[]; plan: OrderPlan }>(`${base(companyId)}/${workshopId}/orders?date=${date}`),
  });
}

/** Отчёт за смену или период: `query` — `shift=5` или `from=…&to=…`; null — ещё не выбрано. */
export function useWorkshopReport(companyId: number, workshopId: number, query: string | null) {
  return useQuery<WorkshopReport, ApiError>({
    queryKey: [...root(companyId), workshopId, 'report', query],
    queryFn: () => api<WorkshopReport>(`${base(companyId)}/${workshopId}/report?${query}`),
    enabled: query !== null,
  });
}

export const reportExcelHref = (companyId: number, workshopId: number, query: string) => `/api/v1${base(companyId)}/${workshopId}/report.xlsx?${query}`;

/** «Расчёты» за период; `query` — `from=…&to=…`. */
export function useSettlement(companyId: number, workshopId: number, query: string | null) {
  return useQuery<WorkshopSettlement, ApiError>({
    queryKey: [...root(companyId), workshopId, 'settlements', query],
    queryFn: () => api<WorkshopSettlement>(`${base(companyId)}/${workshopId}/settlements?${query}`),
    enabled: query !== null,
    placeholderData: (prev) => prev,
  });
}

export const settlementExcelHref = (companyId: number, workshopId: number, query: string) => `/api/v1${base(companyId)}/${workshopId}/settlements.xlsx?${query}`;

/** Любое изменение цеха меняет склад, остатки, отчёты; `money` — ещё журнал и счета (закрытие смены, оплата). */
export async function invalidateWorkshop(companyId: number, opts: { money?: boolean } = {}): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: root(companyId) }),
    invalidateStock(companyId),
    ...(opts.money ? ['journal', 'accounts', 'audit'].map((key) => queryClient.invalidateQueries({ queryKey: [key, companyId] })) : []),
    ...(opts.money ? [queryClient.invalidateQueries({ queryKey: ['companies'] })] : []),
  ]);
}

/** Запрос «Производства» с обновлением экранов. */
export async function workshopRequest<T>(companyId: number, path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: unknown, opts: { money?: boolean } = {}): Promise<T> {
  const out = await api<T>(`${base(companyId)}${path}`, { method, ...(body === undefined ? {} : { body }) });
  await invalidateWorkshop(companyId, opts);
  return out;
}

// ——— разбор полей

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Пачки — целое число: «236». Пусто — ошибка; ноль — только где разрешён. */
export function parsePacks(text: string, opts: { zero?: boolean } = {}): Parsed<number> {
  const s = text.replace(/[\s  ]/g, '');
  if (s === '') return { ok: false, error: 'Введите число пачек' };
  if (!/^\d{1,6}$/.test(s)) return { ok: false, error: 'Пачки — целым числом' };
  const n = Number(s);
  if (n === 0 && !opts.zero) return { ok: false, error: 'Больше нуля' };
  return { ok: true, value: n * QTY_SCALE };
}

/** Мешки: «3,6», до трёх знаков. */
export function parseBases(text: string): Parsed<number> {
  const r = parseQty(text, 'kg');
  if (!r.ok) return { ok: false, error: text.trim() === '' ? 'Введите число' : 'Введите число, например 3,6' };
  return { ok: true, value: r.qty };
}

export function parseUnitQty(text: string, unit: StockUnit): Parsed<number> {
  const r = parseQty(text, unit);
  return r.ok ? { ok: true, value: r.qty } : { ok: false, error: r.error };
}

/** Сумма; пусто — ноль. */
export function parseMoney(text: string): Parsed<number> {
  if (text.trim() === '') return { ok: true, value: 0 };
  const minor = parseAmount(text, 2);
  return minor === null || minor < 0 ? { ok: false, error: 'Введите сумму, например 1 500' } : { ok: true, value: minor };
}

/** Процент; пусто — ноль. */
export function parsePercent(text: string): Parsed<number> {
  if (text.trim() === '') return { ok: true, value: 0 };
  const bp = parsePercentToBp(text);
  return bp === null || bp > 10_000 ? { ok: false, error: 'Введите процент от 0 до 100' } : { ok: true, value: bp };
}

// ——— смена

/** «3 пачки», «5 пачек». */
export function packsText(n: number): string {
  const k = Math.abs(Math.trunc(n / QTY_SCALE));
  const d = k % 10;
  const teen = k % 100 > 10 && k % 100 < 15;
  return !teen && d === 1 ? 'пачка' : !teen && d > 1 && d < 5 ? 'пачки' : 'пачек';
}

type RowMotion = Pick<ShiftRowDto, 'ordered' | 'opening' | 'batches' | 'output' | 'released' | 'internal' | 'returned' | 'replaced' | 'left' | 'other'>;
/** Изделия смены, которые есть смысл показывать: с заявкой, остатком, замесом, выходом или движением. */
export function activeRows<T extends RowMotion>(rows: T[]): T[] {
  return rows.filter((r) => r.ordered !== 0 || r.opening !== 0 || r.batches > 0 || r.output !== null || r.released !== 0 || r.internal !== 0 || r.returned !== 0 || r.replaced !== 0 || r.left !== 0 || r.other !== 0);
}

/** Отпуск одной строкой: «6 изделий, 539 пачек». */
export function releaseSummary(lines: { qty: number }[]): string {
  const n = lines.length;
  const d = n % 10;
  const teen = n % 100 > 10 && n % 100 < 15;
  const packs = lines.reduce((s, l) => s + l.qty, 0);
  return `${n} ${!teen && d === 1 ? 'изделие' : !teen && d > 1 && d < 5 ? 'изделия' : 'изделий'}, ${formatQty(packs)} ${packsText(packs)}`;
}

export interface ReleaseLine {
  key: number;
  productId: number | null;
  text: string;
}

/** Тело отпуска из строк «изделие и пачки»: пустые строки не входят; ошибки — `{key}.item` и `{key}.qty`. */
/** Оплачено сразу: полностью или сколько дали (поле суммы), `total` — сумма отпуска. */
export interface ReleasePaid {
  full: boolean;
  text: string;
  total: number;
}

export function buildRelease(
  lines: readonly ReleaseLine[],
  rows: readonly Pick<ShiftRowDto, 'productId' | 'left'>[],
  payment: WorkshopPayment,
  who: string,
  paidAtOnce: ReleasePaid = { full: true, text: '', total: 0 },
): Parsed<WorkshopMoveInput> & { errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  let paid: number | null = null;
  if (payment !== 'later' && !paidAtOnce.full) {
    const p = parseMoney(paidAtOnce.text);
    if (!p.ok) errors.paid = p.error;
    else if (paidAtOnce.text.trim() === '') errors.paid = 'Введите сумму';
    else if (p.value === 0) errors.paid = 'Ничего не дали — выберите «В долг (реализатор)»';
    else if (p.value !== Math.round(paidAtOnce.total)) paid = p.value;
  }
  const out: { itemId: number; qty: number }[] = [];
  for (const l of lines) {
    if (l.productId === null && l.text.trim() === '') continue;
    if (l.productId === null) errors[`${l.key}.item`] = 'Выберите изделие';
    else if (out.some((x) => x.itemId === l.productId)) errors[`${l.key}.item`] = 'Изделие уже выбрано';
    const p = parsePacks(l.text);
    if (!p.ok) errors[`${l.key}.qty`] = p.error;
    else if (l.productId !== null) {
      const left = rows.find((r) => r.productId === l.productId)?.left ?? 0;
      if (p.value > left) errors[`${l.key}.qty`] = `Остаток ${left / QTY_SCALE}`;
      out.push({ itemId: l.productId, qty: p.value });
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, error: 'Проверьте строки', errors };
  if (out.length === 0) return { ok: false, error: 'Укажите, сколько пачек забрали', errors };
  return { ok: true, value: { kind: 'release', who: who.trim() || null, payment, paid, lines: out }, errors };
}

/** Сумма отпуска по ценам строк: неверные поля не считаются. */
export function releaseTotal(lines: readonly ReleaseLine[], rows: readonly Pick<ShiftRowDto, 'productId' | 'price'>[]): number {
  return lines.reduce((s, l) => {
    const p = parsePacks(l.text);
    const price = rows.find((r) => r.productId === l.productId)?.price ?? 0;
    return s + (p.ok ? (p.value / QTY_SCALE) * price : 0);
  }, 0);
}

// ——— замес

export interface BatchLine {
  key: number;
  itemId: number | null;
  qty: string;
  /** Количество введено руками — шаблон его не меняет. */
  touched: boolean;
}

/** Шаблон изделия строками: мешки указаны — количества по рецептуре, нет — пустые. */
export function templateLines(recipe: ProductDto['recipe'], bases: number | null, from = 0): BatchLine[] {
  return recipe.map((l, i) => ({ key: from + i, itemId: l.itemId, qty: templateQty(l, bases), touched: false }));
}

const templateQty = (l: ProductDto['recipe'][number], bases: number | null) => (bases === null ? '' : qtyInputText(recipeQty({ ...l, whole: isWholeUnit(l.unit) }, bases)));

/** Мешки изменились: нетронутые строки шаблона — заново по рецептуре. */
export function rescaleLines(lines: readonly BatchLine[], recipe: ProductDto['recipe'], bases: number | null): BatchLine[] {
  return lines.map((l) => {
    const own = recipe.find((r) => r.itemId === l.itemId);
    return l.touched || !own ? l : { ...l, qty: templateQty(own, bases) };
  });
}

/** Строки замеса → тело; полностью пустые и шаблонные без количества не входят. */
export function buildBatchLines(lines: readonly BatchLine[], unitOfMaterial: (id: number) => StockUnit): { lines: { itemId: number; qty: number }[]; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const out: { itemId: number; qty: number }[] = [];
  for (const l of lines) {
    if (l.qty.trim() === '' && (l.itemId === null || !l.touched)) continue;
    if (l.itemId === null) {
      errors[`${l.key}.item`] = 'Выберите материал';
      continue;
    }
    if (out.some((x) => x.itemId === l.itemId)) errors[`${l.key}.item`] = 'Материал уже есть';
    const qty = parseUnitQty(l.qty, unitOfMaterial(l.itemId));
    if (!qty.ok) errors[`${l.key}.qty`] = qty.error;
    else out.push({ itemId: l.itemId, qty: qty.value });
  }
  return { lines: out, errors };
}

/** Стоимость строк по последнему закупу: неверные поля и материалы без закупа не считаются. */
export function batchLinesCost(lines: readonly BatchLine[], materials: readonly Pick<MaterialDto, 'itemId' | 'unit' | 'last'>[]): number {
  return lines.reduce((s, l) => {
    const m = materials.find((x) => x.itemId === l.itemId);
    const qty = m ? parseUnitQty(l.qty, m.unit) : null;
    return s + (m && qty?.ok ? materialCost(qty.value, m.last) : 0);
  }, 0);
}

// ——— расчёты

/** Сумма больше нуля. */
export function parsePositiveMoney(text: string): Parsed<number> {
  const p = parseMoney(text);
  return p.ok && p.value === 0 ? { ok: false, error: 'Введите сумму' } : p;
}

/** Отклонение выхода: «−0,7 %», «+3 %», «0 %»; нет — пусто. */
export function deviationText(bp: number | null): string {
  if (bp === null) return '';
  if (Math.abs(bp) < 5) return '0 %';
  return `${bp > 0 ? '+' : '−'}${(Math.round(Math.abs(bp) / 10) / 10).toString().replace('.', ',')} %`;
}

/** Доля: «55,9 %»; нет — «—». */
export function shareText(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return '—';
  return `${bp < 0 ? '−' : ''}${(Math.round(Math.abs(bp) / 10) / 10).toString().replace('.', ',')} %`;
}

// ——— закуп

/** Цена за единицу, тиыны: сумма / количество. */
export const unitOf = (p: { amount: number; qty: number }) => Math.round((p.amount * QTY_SCALE) / p.qty);

/** Изменение цены закупа к прошлому: «+10», «−5», null — прошлого нет или цена та же. */
export function priceChange(rows: readonly PriceRow[], index: number): number | null {
  const now = rows[index];
  const prev = rows[index + 1];
  if (!now || !prev) return null;
  const diff = unitOf(now) - unitOf(prev);
  return diff === 0 ? null : diff;
}

// ——— карточка изделия

export interface RecipeDraft {
  key: number;
  itemId: number | null;
  qty: string;
}

export interface ProductDraft {
  name: string;
  packNote: string;
  baseLabel: string;
  norm: string;
  tolerance: string;
  wage: string;
  overheadKind: Overhead['kind'];
  overhead: string;
  price: string;
  recipe: RecipeDraft[];
  /** Пусто во всех полях — цели нет. */
  target: Record<ShareKey, string>;
}

export interface ProductBody {
  name: string;
  packNote: string | null;
  baseLabel: string;
  normQty: number;
  toleranceBp: number;
  wage: number;
  overhead: Overhead;
  price: number;
  recipe: { itemId: number; qty: number }[];
  target: Shares | null;
}

/** Карточка → тело запроса; ошибки — по полям формы (`norm`, `recipe.N.qty`, `target`). */
export function buildProduct(draft: ProductDraft, unitOfMaterial: (id: number) => StockUnit): { body: ProductBody | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const take = (field: string, p: Parsed<number>): number => {
    if (p.ok) return p.value;
    errors[field] = p.error;
    return 0;
  };
  if (draft.name.trim() === '') errors.name = 'Введите название';
  const normQty = take('norm', parsePacks(draft.norm));
  const toleranceBp = take('tolerance', parsePercent(draft.tolerance));
  const wage = take('wage', parseMoney(draft.wage));
  const overhead = take('overhead', draft.overheadKind === 'percent' ? parsePercent(draft.overhead) : parseMoney(draft.overhead));
  const price = take('price', parseMoney(draft.price));
  const recipe: { itemId: number; qty: number }[] = [];
  draft.recipe.forEach((l, i) => {
    if (l.itemId === null && l.qty.trim() === '') return;
    if (l.itemId === null) errors[`recipe.${i}.itemId`] = 'Выберите материал';
    else {
      const qty = take(`recipe.${i}.qty`, parseUnitQty(l.qty, unitOfMaterial(l.itemId)));
      if (recipe.some((r) => r.itemId === l.itemId)) errors[`recipe.${i}.itemId`] = 'Материал уже есть в составе';
      recipe.push({ itemId: l.itemId, qty });
    }
  });
  let target: Shares | null = null;
  if (SHARE_KEYS.some((k) => draft.target[k].trim() !== '')) {
    const parsed = Object.fromEntries(SHARE_KEYS.map((k) => [k, parsePercent(draft.target[k])])) as Record<ShareKey, Parsed<number>>;
    if (SHARE_KEYS.some((k) => !parsed[k].ok)) errors.target = 'Введите проценты от 0 до 100';
    else {
      target = Object.fromEntries(SHARE_KEYS.map((k) => [k, (parsed[k] as { value: number }).value])) as Shares;
      const error = targetError(target);
      if (error) errors.target = error;
    }
  }
  if (Object.keys(errors).length > 0) return { body: null, errors };
  return {
    errors,
    body: { name: draft.name.trim(), packNote: draft.packNote.trim() || null, baseLabel: draft.baseLabel.trim() || 'мешок', normQty, toleranceBp, wage, overhead: { kind: draft.overheadKind, value: overhead }, price, recipe, target },
  };
}
