import { describe, expect, it } from 'vitest';
import { analyticsGroups } from '../../src/client/lib/analytics';
import type { AnalyticsSettingsView } from '../../src/client/lib/analytics-settings';
import { itemHref } from '../../src/client/lib/workshop';
import { parseSalesSearch, qtyRounded, salesApiParams, salesChange, salesSearch, sortSales } from '../../src/client/lib/workshop-sales';
import { resolveDashboards, WORKSHOP_DASHBOARDS } from '../../src/shared/analytics-catalog';
import type { SalesRow } from '../../src/shared/workshop/types';

const parse = (q: string) => parseSalesSearch(new URLSearchParams(q));
const row = (o: Partial<SalesRow>): SalesRow => ({ productId: 1, projectId: 1, name: 'А', packNote: null, archived: false, packs: 0, prevPacks: 0, revenue: 0, shareBp: null, sales: 0, avg: null, min: null, max: null, perShift: null, returned: 0, defect: 0, ...o });

describe('«Продажи изделий»: адрес', () => {
  it('по умолчанию — текущий месяц, все цеха, по пачкам; неверное — по умолчанию', () => {
    expect(parse('')).toEqual({ period: 'month', from: undefined, to: undefined, workshop: null, product: null, sort: 'packs' });
    expect(parse('period=xxx&workshop=0&product=a&sort=zzz')).toEqual(parse(''));
    expect(parse('from=2026-13-01').period).toBe('month');
  });

  it('туда и обратно', () => {
    for (const q of ['', 'period=lastMonth', 'period=year', 'from=2026-11-01&to=2026-11-10', 'workshop=3&product=7&sort=avg']) expect(salesSearch(parse(q)).toString()).toBe(q);
  });

  it('запрос: даты периода и цех', () => {
    expect(salesApiParams(parse('workshop=3&product=7'), '2026-11-24').toString()).toBe('from=2026-11-01&to=2026-11-30&workshop=3');
  });
});

describe('«Продажи изделий»: таблица', () => {
  it('порядок: больше — выше, «не продавалось» — в конце; по названию — по алфавиту', () => {
    const list = [row({ productId: 1, name: 'Б', packs: 5, avg: 1 }), row({ productId: 2, name: 'А', packs: 9 }), row({ productId: 3, name: 'В', packs: 7, avg: 4 })];
    const ids = (s: Parameters<typeof sortSales>[1]) => sortSales(list, s).map((r) => r.productId);
    expect([ids('packs'), ids('avg'), ids('name')]).toEqual([[2, 3, 1], [3, 1, 2], [2, 1, 3]]);
  });

  it('изменение к прошлому: проценты, «новое», «нет продаж»; среднее — до десятых', () => {
    expect([salesChange(120, 100), salesChange(80, 100), salesChange(100, 100)].map((d) => [d?.text, d?.tone])).toEqual([['+20 %', 'up'], ['−20 %', 'down'], ['0 %', 'flat']]);
    expect(salesChange(5, 0)).toEqual({ text: 'не продавалось раньше', tone: 'up' });
    expect(salesChange(0, 0)).toBeNull();
    expect([qtyRounded(73_333), qtyRounded(60_000), qtyRounded(null)]).toEqual(['73,3', '60', '—']);
  });
});

describe('ссылки и карточки', () => {
  it('изделие — карточка, материал — история закупа', () => {
    expect(itemHref(1, 3, 'product', 7)).toBe('/c/1/workshop/products?workshop=3&item=7');
    expect(itemHref(1, 3, 'material', 8)).toBe('/c/1/workshop/purchases?workshop=3&item=8');
  });

  it('карточка цеха в «Аналитике» активна и без Senet', () => {
    const settings: AnalyticsSettingsView = {
      dashboards: resolveDashboards(null, [{ key: 'finance', cards: [] }, { key: 'workshop', cards: ['sales'] }]),
      groups: [{ key: 'finance', title: 'Финансы' }, { key: 'workshop', title: 'Производственный цех' }],
      tiles: {},
      catalog: { workshop: { dashboards: [...WORKSHOP_DASHBOARDS], tiles: [] } },
    };
    const group = analyticsGroups(settings, null)[1]!;
    expect(group.title).toBe('Производственный цех');
    expect(group.cards[0]!.href!(7)).toBe('/c/7/analytics/workshop-sales');
  });
});
