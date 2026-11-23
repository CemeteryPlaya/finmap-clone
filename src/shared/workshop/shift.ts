import { addDays, timeOfDay, todayInTimezone } from '../dates';
import { QTY_SCALE } from '../stock-qty';
import { BP, roundDiv } from './cost';

/** Дата смены (§8): открыта с 12:00 — завтрашняя ночь, раньше — сегодняшняя. */
export function labelDate(at: Date, timeZone: string): string {
  const today = todayInTimezone(timeZone, at);
  return timeOfDay(at.toISOString(), timeZone) >= '12:00' ? addDays(today, 1) : today;
}

/** Норма выхода: пачек с мешка × мешки. */
export const normOf = (normQty: number, bases: number) => roundDiv(BigInt(normQty) * BigInt(bases), BigInt(QTY_SCALE));

/** Отклонение выхода от нормы в сотых долях процента; нормы нет — null. */
export function deviationBp(output: number, norm: number): number | null {
  return norm <= 0 ? null : roundDiv(BigInt(output - norm) * BigInt(BP), BigInt(norm));
}

export const outOfTolerance = (bp: number | null, toleranceBp: number) => bp !== null && Math.abs(bp) > toleranceBp;

/** Замена по умолчанию — половина возвращённого целыми пачками, вниз (§8). */
export const replacementDefault = (returned: number) => Math.floor(returned / QTY_SCALE / 2) * QTY_SCALE;

/** Мешков под заявку: по норме, вверх до десятой. */
export function basesFor(packs: number, normQty: number): number | null {
  if (normQty <= 0) return null;
  const step = QTY_SCALE / 10;
  return Math.ceil((packs * QTY_SCALE) / normQty / step) * step;
}
