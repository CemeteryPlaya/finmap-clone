import { z } from 'zod';
import { WORKSHOP_DASHBOARDS } from '../shared/analytics-catalog';
import type { BusinessTemplate, CategoryLeaf } from './types';

export const WORKSHOP_TEMPLATE = 'workshop';
/** Категория дохода смены: её подставляют настройки нового цеха. */
export const WORKSHOP_INCOME_REF = 'workshop:product-sales';

const r = (key: string, name: string): CategoryLeaf => ({ ref: `workshop:${key}`, name });

/** «Производственный цех» (спецификация 2026-11-24-workshop): склад создаётся вместе с проектом, вкладка «Производство». */
export const workshop: BusinessTemplate = {
  key: WORKSHOP_TEMPLATE,
  name: 'Производственный цех',
  params: z.object({}),
  paramsUi: [],
  categories: {
    income: [{ ref: WORKSHOP_INCOME_REF, name: 'Продажа продукции' }],
    expense: [
      r('materials', 'Материалы'),
      { underSystem: 'salary', children: [r('salary-baking', 'Выпечка')] },
      { ...r('premises', 'Помещение'), children: [r('rent', 'Аренда'), r('utilities', 'Коммунальные услуги')] },
    ],
  },
  defaultAccounts: [
    { name: 'Касса {project}', currency: 'KZT' },
    { name: 'Kaspi {project}', currency: 'KZT' },
  ],
  integrations: [],
  stock: 'workshop',
  analytics: { dashboards: WORKSHOP_DASHBOARDS, tiles: [] },
};
