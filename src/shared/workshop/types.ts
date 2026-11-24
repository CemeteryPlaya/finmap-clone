import type { WorkshopPayment } from '../schemas/workshop';
import type { StockUnit } from '../stock-qty';
import type { CostTotals, Overhead, PackCost, RecipeLine, Shares } from './cost';

/** Ответы «Производства» (спецификация 2026-11-24-workshop): общие для сервера и экранов. Деньги — тиыны, количество — тысячные. */

export interface WorkshopSettings {
  projectId: number;
  kaspiAccountId: number | null;
  cashAccountId: number | null;
  incomeCategoryId: number | null;
  buyerId: number | null;
  taxBp: number;
}

/** Цех — проект с шаблоном «Производственный цех» и своим складом (§4). */
export interface Workshop {
  projectId: number;
  name: string;
  archivedAt: string | null;
  warehouseId: number;
  settings: WorkshopSettings;
}

/** Последний закуп материала: строка «Поступления» — сумма за количество. */
export interface LastPrice {
  amount: number;
  qty: number;
  at: string;
  docId: number;
}

/** Строка истории закупа материала — новые сверху. */
export interface PriceRow extends LastPrice {
  number: string;
  supplier: string | null;
}

export interface MaterialDto {
  itemId: number;
  name: string;
  unit: StockUnit;
  archivedAt: string | null;
  /** Последний закуп; не было — null. */
  last: LastPrice | null;
}

export interface RecipeLineDto extends RecipeLine {
  name: string;
  unit: StockUnit;
  archivedAt: string | null;
  last: LastPrice | null;
  /** На мешок по последней цене. */
  cost: number;
}

export interface ProductDto {
  itemId: number;
  name: string;
  archivedAt: string | null;
  packNote: string | null;
  baseLabel: string;
  normQty: number;
  toleranceBp: number;
  wage: number;
  overhead: Overhead;
  /** Цена продажи сегодня. */
  price: number;
  target: Shares | null;
  version: number;
  recipe: RecipeLineDto[];
  /** Материалы на мешок по последним ценам. */
  materials: number;
  /** Материалы рецептуры без единого закупа. */
  missing: number[];
  /** Плановая пачка: мешок по рецептуре и норме выхода. */
  plan: PackCost | null;
  shares: Shares | null;
}

export interface ShortageDto {
  itemId: number;
  name: string;
  unit: StockUnit;
  qty: number;
}

export interface BatchDto {
  id: number;
  productId: number;
  bases: number;
  at: string;
  materials: number;
  wage: number;
  missingPrice: boolean;
}

export interface MoveDto {
  id: number;
  kind: 'release' | 'return' | 'internal';
  at: string;
  who: string | null;
  payment: WorkshopPayment | null;
  /** «Оплатит позже» оплачен: доход проведён и не удалён. */
  paid: boolean;
  productId: number | null;
  returnedQty: number | null;
  reason: string | null;
  lines: { itemId: number; name: string; unit: StockUnit; qty: number; amount: number | null }[];
  total: number;
}

/** Строка изделия в смене. Суммы — живые у открытой смены, зафиксированные у закрытой. */
export interface ShiftRowDto {
  productId: number;
  name: string;
  packNote: string | null;
  baseLabel: string;
  price: number;
  ordered: number;
  opening: number;
  bases: number;
  norm: number;
  toleranceBp: number;
  /** null — выход не записан. */
  output: number | null;
  deviationBp: number | null;
  outOfTolerance: boolean;
  released: number;
  revenue: number;
  internal: number;
  returned: number;
  replaced: number;
  /** Остаток на конец смены (у открытой — сейчас). */
  left: number;
  /** Движения не из смены: перемещения, инвентаризации, ручные документы. */
  other: number;
  cost: CostTotals;
}

export interface PostingDto {
  operationId: number;
  moveId: number | null;
  payment: 'kaspi' | 'cash';
  amount: number;
  /** Операция удалена в журнале. */
  deleted: boolean;
}

export interface ShiftListItem {
  id: number;
  labelDate: string;
  openedAt: string;
  closedAt: string | null;
}

export interface ShiftDto extends ShiftListItem {
  projectId: number;
  openedByName: string;
  closedByName: string | null;
  version: number;
  rows: ShiftRowDto[];
  batches: BatchDto[];
  moves: MoveDto[];
  postings: PostingDto[];
  totals: CostTotals & { revenue: number; unpaid: number };
  /** Последняя смена цеха: её можно открыть заново. */
  last: boolean;
}

export interface ReportProduct {
  productId: number;
  name: string;
  packNote: string | null;
  baseLabel: string;
  bases: number;
  packs: number;
  norm: number;
  deviationBp: number | null;
  outOfTolerance: boolean;
  cost: CostTotals;
  /** Факт на пачку; выпуска не было — null. */
  pack: PackCost | null;
  shares: Shares | null;
  /** План на пачку по рецептуре сейчас. */
  plan: PackCost | null;
  target: Shares | null;
  released: number;
  revenue: number;
  replaced: number;
  internal: number;
}

export interface WorkshopReport {
  shifts: { id: number; labelDate: string; closedAt: string | null }[];
  baked: CostTotals & { total: number; packs: number };
  sold: { revenue: number; packs: number; kaspi: number; cash: number; later: number; /** Налог с продаж Kaspi (§5). */ tax: number };
  returns: { returned: number; replaced: number; cost: number };
  internal: { packs: number; cost: number };
  products: ReportProduct[];
  stock: BalanceTotals;
}

/** Изделие в «Продажах изделий»; «за раз» — один отпуск. */
export interface SalesRow {
  productId: number;
  projectId: number;
  name: string;
  packNote: string | null;
  archived: boolean;
  packs: number;
  /** Пачек за прошлый период. */
  prevPacks: number;
  revenue: number;
  /** Доля в сумме продаж. */
  shareBp: number | null;
  sales: number;
  /** Пачек за раз: в среднем, меньше и больше всего; не продавалось — null. */
  avg: number | null;
  min: number | null;
  max: number | null;
  /** В среднем за закрытую смену цеха изделия. */
  perShift: number | null;
  returned: number;
  /** Из возвращённого — брак. */
  defect: number;
}

export interface SalesBuyer {
  /** Кому отпустили; имени нет — null. */
  who: string | null;
  sales: number;
  packs: number;
  revenue: number;
}

export interface WorkshopSales {
  rows: SalesRow[];
  buyers: SalesBuyer[];
  totals: { packs: number; revenue: number; sales: number; shifts: number; avgPacks: number | null; avgRevenue: number | null };
  prev: { from: string; to: string; packs: number; revenue: number; sales: number };
  /** Незакрытые смены периода: их продажи войдут после закрытия. */
  openShifts: { id: number; projectId: number; labelDate: string }[];
}

/** Строка отпуска изделия. */
export interface SalesLine {
  moveId: number;
  shiftId: number;
  projectId: number;
  labelDate: string;
  at: string;
  who: string | null;
  productId: number;
  qty: number;
  amount: number;
}

export interface BalanceTotals {
  /** Материалы по закупу (партии). */
  materials: number;
  packs: number;
  /** Продукция по полной себестоимости без налога. */
  products: number;
  /** Продукция по цене продажи. */
  productsSale: number;
}

export interface WorkshopBalance {
  materials: { itemId: number; name: string; unit: StockUnit; qty: number; last: LastPrice | null; /** Сколько заплачено за остаток. */ value: number; /** Остаток по последней цене. */ lastValue: number }[];
  products: { itemId: number; name: string; packNote: string | null; packs: number; price: number; /** Полная себестоимость без налога. */ full: number; sale: number }[];
  totals: BalanceTotals;
}

export interface OrderDto {
  id: number;
  date: string;
  productId: number;
  name: string;
  packs: number;
  who: string | null;
}

export interface OrderPlan {
  products: { productId: number; name: string; baseLabel: string; ordered: number; /** Остаток на полке сейчас. */ left: number; /** Мешков по норме на недостающее; нормы нет — null. */ bases: number | null }[];
  /** Чего не хватит на эти мешки. */
  shortage: { itemId: number; name: string; unit: StockUnit; need: number; have: number }[];
}
