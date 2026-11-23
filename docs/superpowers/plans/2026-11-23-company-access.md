# Доступ к компаниям — план

> **For agentic workers:** выполняется в этой сессии (superpowers:executing-plans), без субагентов (решение владельца 2026-10-18).

**Goal:** администратор видит все компании и выдаёт доступ; пользователь видит только свои.

**Architecture:** `users.is_admin` + `company_access`; политика маршрутов — один файл `src/server/modules/auth/policy.ts`, проверка в preHandler `modules/auth/plugin.ts`. Маршрут вне политики — только администратору.

**Tech Stack:** Fastify, Drizzle (SQLite + Postgres), React Query, vitest, Playwright.

**Spec:** docs/superpowers/specs/2026-11-23-company-access-design.md

## Global Constraints

- Тексты: 404 «Компания не найдена», 403 «Доступно только администратору», «Вам пока не открыта ни одна компания».
- Оба диалекта: `npm run db:generate`, тесты `server-sqlite` и `server-pg`.
- Без push (владелец скажет отдельно). Коммиты локально.
- Рабочий экземпляр 3457 и папку `data/` не трогать.

## Review Focus

1. HEAD вместо GET и `%61pi`-варианты пути чужой компании — тот же отказ (задача 2).
2. Снятие доступа при открытой сессии — следующий запрос 404 (задача 2).
3. `:id` чужой компании под своим `:cid` — отказ, данные не меняются (задача 3).
4. Старая выгрузка без `is_admin` — после загрузки есть администратор (задача 1).
5. Вход другим пользователем в той же вкладке — кэш прежнего очищен (задача 4).

### Task 1: данные и сервис пользователей
**Files:** `src/server/db/schema-sqlite.ts`, `schema-pg.ts`, `schema.ts`, миграции 0020 / pg 0010 (с заполнением), `modules/users/access.ts`, `modules/users/service.ts`, `shared/schemas/users.ts`, `modules/backup/dump.ts`, `scripts/user-admin.ts`; тесты `schema-0020.test.ts`, `user-access.test.ts`, `dump.test.ts`.
**Produces:** `AuthUser.isAdmin: boolean`; `UserRow.companyIds: number[]`; `backfillAccess(ex)`; `CompanyAccess { allowed(userId, companyId): Promise<boolean>; companyIds(userId): Promise<Set<number>> }`; `create/update` принимают `isAdmin?`, `companyIds?`.
- [ ] Тесты: первый пользователь — администратор, второй нет; смена доступа пишет историю один раз с названиями; несуществующая компания — 400; последний администратор — 422 `USER_LOCKOUT`; с себя — 422; миграция и старая выгрузка дают администратора и прежние доступы.
- [ ] Реализация, `npm test`, коммит.

### Task 2: политика маршрутов
**Files:** `modules/auth/policy.ts`, `plugin.ts`, `app.ts`, `companies/routes.ts`, `balances/routes.ts`, `audit/routes.ts`; тест `access-policy.test.ts`.
**Produces:** `routeAccess(method, url): 'public' | 'self' | 'company' | 'admin' | null`; `GET /api/v1/companies/:cid/audit/users`.
- [ ] Тесты: каждый маршрут приложения в политике; пользователь без доступа получает 404 на каждом маршруте компании и 403 на каждом маршруте администратора; список и сводка отфильтрованы; снятие действует сразу; HEAD.
- [ ] Реализация, коммит.

### Task 3: границы внутри компаний
**Files:** тест `access-isolation.test.ts`; правки сервисов, где найдётся дыра.
- [ ] Две компании с данными; каждый маршрут с `:id` и ссылки в теле — 4xx, строки чужой компании не изменились.

### Task 4: интерфейс
**Files:** `UsersSettings.tsx`, `settings-sections.ts`, `SettingsNav.tsx`, `SettingsMenuDrawer.tsx`, `SettingsLayout.tsx`/`router.tsx` (`AdminOnly`), `CompaniesDrawer.tsx`, `CompaniesSettings.tsx`, `CompanyEditDialog.tsx`, `CompanyGate.tsx`, `NewCompanyPage.tsx`, `RatesSettings.tsx`, `RateFix.tsx`, `AuditSettings.tsx`, `LoginPage.tsx`, `lib/query.ts`, `lib/queries.ts`; тесты `settings-sections.test.ts`, e2e `access.spec.ts`.
- [ ] e2e: администратор создаёт пользователя с одной компанией → тот видит одну, адрес чужой уводит на свою, разделов администратора нет; снятие → экран без компаний. README. Полный прогон, коммит.
