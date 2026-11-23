/**
 * Кому открыт маршрут API (спецификация 2026-11-23-company-access). Решает сопоставленный шаблон маршрута, а не сырой
 * адрес. Маршрута нет в перечне — null: он доступен только администратору, а тест access-policy требует внести его сюда.
 */
export type RouteAccess = 'public' | 'self' | 'company' | 'admin';

/** Без входа. Задания Vercel входят ключом CRON_SECRET — его проверяет сам маршрут. */
const PUBLIC = new Set([
  'GET /api/v1/health',
  'GET /api/v1/meta',
  'POST /api/v1/auth/login',
  'GET /api/v1/cron/daily',
  'GET /api/v1/cron/senet',
]);

/** Любому вошедшему: своё (сеанс, пароль, настройки), справочники без данных компаний, списки, отфильтрованные по доступу. */
const SELF = new Set([
  'POST /api/v1/auth/logout',
  'GET /api/v1/auth/me',
  'PATCH /api/v1/auth/me',
  'POST /api/v1/auth/password',
  'GET /api/v1/preferences',
  'PUT /api/v1/preferences/:key',
  'GET /api/v1/companies',
  'GET /api/v1/companies/summary',
  'GET /api/v1/templates',
  'GET /api/v1/currencies',
  'GET /api/v1/rates',
  'GET /api/v1/rates/manual',
  'GET /api/v1/imports/template.xlsx',
  'POST /api/v1/uploads/token',
]);

/** Только администратору: пользователи, бэкап, системная история, курсы на все компании, создание и архив компаний. */
const ADMIN = new Set([
  'GET /api/v1/users',
  'POST /api/v1/users',
  'PATCH /api/v1/users/:id',
  'GET /api/v1/backup/download',
  'GET /api/v1/backup/status',
  'GET /api/v1/audit/system',
  'POST /api/v1/rates/manual',
  'PATCH /api/v1/rates/manual/:id',
  'DELETE /api/v1/rates/manual/:id',
  'POST /api/v1/companies',
  'POST /api/v1/companies/:id/archive',
  'POST /api/v1/companies/:id/unarchive',
]);

const COMPANY = '/api/v1/companies/:';

export function routeAccess(method: string, url: string): RouteAccess | null {
  // HEAD Fastify заводит сам к каждому GET
  const key = `${method === 'HEAD' ? 'GET' : method} ${url}`;
  if (PUBLIC.has(key)) return 'public';
  if (SELF.has(key)) return 'self';
  if (ADMIN.has(key)) return 'admin';
  return url.startsWith(COMPANY) ? 'company' : null;
}

/** Маршруты «Аналитики» — в том числе склада и клуба: роли «Без аналитики» закрыты (спецификация 2026-11-24-workshop, §9). */
export function isAnalyticsRoute(url: string): boolean {
  return /^\/api\/v1\/companies\/:[a-z]+\/(analytics|analytics-settings|club-analytics|stock\/analytics)(\/|$)/.test(url);
}

/** Компания маршрута: первый параметр после /companies/ — `:cid` или `:id` (карточка компании). */
export function companyParam(url: string): string {
  return /^\/api\/v1\/companies\/:([a-z]+)/.exec(url)![1]!;
}
