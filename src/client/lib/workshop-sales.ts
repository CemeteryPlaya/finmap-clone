import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { delta, type Delta } from '../../shared/club-analytics/delta';
import { formatQty } from '../../shared/stock-qty';
import type { SalesLine, SalesRow, WorkshopSales } from '../../shared/workshop/types';
import { api, type ApiError } from './api';
import { parseReportSearch, REPORT_PERIODS, reportRange, type ReportPeriod } from './report-url';

/** Колонки, по которым сортируется таблица «Продаж изделий». */
export const SALES_SORTS = ['packs', 'revenue', 'avg', 'perShift', 'returned', 'name'] as const;
export type SalesSort = (typeof SALES_SORTS)[number];

/** Настройки отчёта в адресе: период (по умолчанию — текущий месяц), цех, раскрытое изделие, порядок. */
export interface SalesState {
  period: ReportPeriod;
  from?: string;
  to?: string;
  workshop: number | null;
  product: number | null;
  sort: SalesSort;
}

const DEFAULT_PERIOD: ReportPeriod = 'month';
const idOf = (v: string | null) => (v !== null && /^[1-9]\d{0,14}$/.test(v) ? Number(v) : null);

export function parseSalesSearch(params: URLSearchParams): SalesState {
  const r = parseReportSearch(params);
  // parseReportSearch без верного периода даёт год — здесь это месяц
  const known = r.period === 'custom' || REPORT_PERIODS.includes(params.get('period') as ReportPeriod);
  const sort = params.get('sort') as SalesSort;
  return {
    period: known ? r.period : DEFAULT_PERIOD,
    from: r.from,
    to: r.to,
    workshop: idOf(params.get('workshop')),
    product: idOf(params.get('product')),
    sort: SALES_SORTS.includes(sort) ? sort : 'packs',
  };
}

export function salesSearch(s: SalesState): URLSearchParams {
  const p = new URLSearchParams();
  if (s.period === 'custom' && s.from && s.to) {
    p.set('from', s.from);
    p.set('to', s.to);
  } else if (s.period !== 'custom' && s.period !== DEFAULT_PERIOD) p.set('period', s.period);
  if (s.workshop !== null) p.set('workshop', String(s.workshop));
  if (s.product !== null) p.set('product', String(s.product));
  if (s.sort !== 'packs') p.set('sort', s.sort);
  return p;
}

/** Параметры запроса отчёта — от них зависят и строки отпусков, и Excel. */
export function salesApiParams(s: SalesState, today: string): URLSearchParams {
  const range = reportRange(s, today);
  const p = new URLSearchParams({ from: range.from, to: range.to });
  if (s.workshop !== null) p.set('workshop', String(s.workshop));
  return p;
}

export const salesExcelHref = (companyId: number, params: string) => `/api/v1/companies/${companyId}/analytics/workshop-sales.xlsx?${params}`;

/** Больше — выше; без числа — в конце; «Изделие» — по алфавиту. */
export function sortSales(rows: readonly SalesRow[], sort: SalesSort): SalesRow[] {
  if (sort === 'name') return [...rows].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  return [...rows].sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1) || b.packs - a.packs);
}

/** Изменение к прошлому периоду; не продавалось ни тогда, ни сейчас — null. */
export function salesChange(cur: number, prev: number): Delta | null {
  if (prev === 0) return cur === 0 ? null : { text: 'не продавалось раньше', tone: 'up' };
  return delta(cur, prev, 'sum', false);
}

/** Среднее количество — до десятых: «73,3»; нет — «—». */
export const qtyRounded = (v: number | null) => (v === null ? '—' : formatQty(Math.round(v / 100) * 100));

/** Ключ ['analytics', компания, …]: изменения цеха сбрасывают его вместе с остальными отчётами. */
export function useWorkshopSales(companyId: number, params: string | null) {
  return useQuery<WorkshopSales, ApiError>({
    queryKey: ['analytics', companyId, 'workshop-sales', params],
    enabled: params !== null,
    queryFn: () => api<WorkshopSales>(`/companies/${companyId}/analytics/workshop-sales?${params}`),
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === companyId ? prev : undefined),
  });
}

interface SalesPage {
  items: SalesLine[];
  nextCursor: number | null;
}

export function useSalesLines(companyId: number, params: string) {
  return useInfiniteQuery<SalesPage, ApiError, InfiniteData<SalesPage, number>, readonly unknown[], number>({
    queryKey: ['analytics', companyId, 'workshop-sales-rows', params],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<SalesPage>(`/companies/${companyId}/analytics/workshop-sales/rows?${params}&cursor=${pageParam}`),
    getNextPageParam: (last) => last.nextCursor,
  });
}
