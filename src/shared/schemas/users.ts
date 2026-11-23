import { z } from 'zod';
import { nameField } from '../text';

export const MIN_PASSWORD = 10;

const password = z.string().min(MIN_PASSWORD, `Пароль должен быть не короче ${MIN_PASSWORD} символов`).max(256, 'Не длиннее 256 символов');

const access = {
  /** Администратор: все компании, пользователи, бэкап (спецификация 2026-11-23-company-access). */
  isAdmin: z.boolean().optional(),
  /** Компании, открытые пользователю; у администратора открыты все. */
  companyIds: z.array(z.number().int().positive()).max(1000, 'Слишком много компаний').optional(),
  /** Из открытых — где «Без аналитики». */
  noAnalyticsIds: z.array(z.number().int().positive()).max(1000, 'Слишком много компаний').optional(),
};

export const userCreateSchema = z.object({
  login: z.string().trim().min(1, 'Введите логин').max(64, 'Не длиннее 64 символов'),
  name: nameField(100, 'Введите имя'),
  password,
  ...access,
});

export const userUpdateSchema = z.object({
  name: nameField(100, 'Введите имя').optional(),
  /** Сброс пароля другому пользователю. */
  password: password.optional(),
  disabled: z.boolean().optional(),
  ...access,
  /** Что было открыто, когда администратор начал правку: доступ изменили за это время — 409. */
  companyIdsWas: access.companyIds,
  noAnalyticsIdsWas: access.noAnalyticsIds,
});

/** Своё имя в «Профиле»: остальное о пользователе меняет администратор. */
export const profileSchema = z.object({ name: nameField(100, 'Введите имя') });

export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1, 'Введите текущий пароль').max(256),
  newPassword: password,
});
