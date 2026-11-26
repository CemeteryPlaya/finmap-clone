import { z } from 'zod';
import { addDays, isValidDate } from '../dates';
import { QTY_MAX, STOCK_UNITS } from '../stock-qty';
import { nameField } from '../text';
import { targetError } from '../workshop/cost';
import { checkRange, reportDate } from './analytics';
import { paidAt } from './operations';
import { STOCK_ITEM_NAME_MAX, STOCK_LINE_AMOUNT_MAX } from './stock';

/** Тела запросов «Производства» (спецификация 2026-11-24-workshop): деньги — тиыны, количество и мешки — тысячные. */
const id = z.number().int().positive();
const positiveMoney = z.number().int('Сумма — целое число').min(1, 'Больше нуля').max(STOCK_LINE_AMOUNT_MAX, 'Слишком большая сумма');
const money = z.number().int('Сумма — целое число').min(0, 'Не меньше нуля').max(STOCK_LINE_AMOUNT_MAX, 'Слишком большая сумма');
const positiveQty = z.number().int('Неверное количество').min(1, 'Больше нуля').max(QTY_MAX, 'Слишком большое количество');
const qty = z.number().int('Неверное количество').min(0, 'Не меньше нуля').max(QTY_MAX, 'Слишком большое количество');
const bp = z.number().int('Неверный процент').min(0, 'Не меньше нуля').max(10_000, 'Не больше 100 %');
const note = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Не длиннее ${max} символов`)
    .nullable()
    .transform((v) => v || null);
const date = z.string().refine(isValidDate, 'Неверная дата');
const version = z.number().int().min(1);

export const WORKSHOP_RECIPE_MAX = 50;

export const workshopSettingsSchema = z.object({
  kaspiAccountId: id.nullable(),
  cashAccountId: id.nullable(),
  incomeCategoryId: id.nullable(),
  buyerId: id.nullable(),
  taxBp: bp,
});
export type WorkshopSettingsInput = z.infer<typeof workshopSettingsSchema>;

export const workshopMaterialSchema = z.object({
  name: nameField(STOCK_ITEM_NAME_MAX),
  unit: z.enum(STOCK_UNITS, { message: 'Выберите единицу' }),
});

const target = z
  .object({ materials: z.number().int(), wage: z.number().int(), overhead: z.number().int(), tax: z.number().int(), margin: z.number().int() })
  .superRefine((t, ctx) => {
    const error = targetError(t);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  });

const product = z.object({
  name: nameField(STOCK_ITEM_NAME_MAX),
  packNote: note(60).default(null),
  baseLabel: nameField(20).default('мешок'),
  /** Пачек с мешка. */
  normQty: positiveQty,
  toleranceBp: bp.default(0),
  /** Ставка за мешок. */
  wage: money.default(0),
  overhead: z
    .object({ kind: z.enum(['percent', 'amount']), value: z.number().int().min(0, 'Не меньше нуля').max(STOCK_LINE_AMOUNT_MAX) })
    .refine((o) => o.kind === 'amount' || o.value <= 10_000, 'Не больше 100 %')
    .default({ kind: 'amount', value: 0 }),
  /** Цена продажи пачки — с сегодняшней даты. */
  price: money.default(0),
  recipe: z
    .array(z.object({ itemId: id, qty: positiveQty }))
    .max(WORKSHOP_RECIPE_MAX, `Не больше ${WORKSHOP_RECIPE_MAX} материалов`)
    .refine((lines) => new Set(lines.map((l) => l.itemId)).size === lines.length, 'Материал повторяется')
    .default([]),
  target: target.nullable().default(null),
});
export const workshopProductCreateSchema = product;
export type WorkshopProductInput = z.infer<typeof workshopProductCreateSchema>;
export const workshopProductUpdateSchema = product.extend({ version });

export const workshopShiftCreateSchema = z.object({ labelDate: date.optional() });
export const workshopShiftUpdateSchema = z.object({ version, labelDate: date });

/** Материалы замеса — сколько ушло; без строк — шаблон изделия на указанные мешки. */
export const workshopBatchSchema = z
  .object({
    productId: id,
    /** 0 — мешки не считали; в одном замесе не больше 1000. */
    bases: z.number().int('Неверное количество').min(0, 'Не меньше нуля').max(1_000_000, 'Слишком много').default(0),
    at: paidAt.optional(),
    lines: z
      .array(z.object({ itemId: id, qty: positiveQty }))
      .min(1, 'Добавьте хотя бы один материал')
      .max(WORKSHOP_RECIPE_MAX, `Не больше ${WORKSHOP_RECIPE_MAX} материалов`)
      .refine((lines) => new Set(lines.map((l) => l.itemId)).size === lines.length, 'Материал повторяется')
      .optional(),
  })
  .refine((b) => b.lines !== undefined || b.bases > 0, { path: ['bases'], message: 'Больше нуля' });
export type WorkshopBatchInput = z.infer<typeof workshopBatchSchema>;

/** Запись выхода: из замеса или (`batchId: null`) из всех замесов изделия. */
export const workshopOutputSchema = z.object({ batchId: id.nullable().default(null), productId: id, packs: qty });
export type WorkshopOutputInput = z.infer<typeof workshopOutputSchema>;
export const workshopWageSchema = z.object({ wage: money.nullable() });

const moveLines = z
  .array(z.object({ itemId: id, qty: positiveQty }))
  .min(1, 'Добавьте хотя бы одну строку')
  .max(100)
  .refine((lines) => new Set(lines.map((l) => l.itemId)).size === lines.length, 'Изделие повторяется');

export const WORKSHOP_PAYMENTS = ['kaspi', 'cash', 'later'] as const;
export type WorkshopPayment = (typeof WORKSHOP_PAYMENTS)[number];
export const WORKSHOP_PAYMENT_LABELS: Record<WorkshopPayment, string> = { kaspi: 'Kaspi', cash: 'Наличные', later: 'В долг (реализатор)' };
export const WORKSHOP_RETURN_LABELS = { unsold: 'Не продано', defect: 'Брак' } as const;

export const workshopMoveSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('release'),
    who: note(100).default(null),
    payment: z.enum(WORKSHOP_PAYMENTS, { message: 'Выберите оплату' }),
    /** Оплачено сразу: сколько дали; null — ровно сумма отпуска. При «в долг» не учитывается. */
    paid: positiveMoney.nullable().default(null),
    lines: moveLines,
  }),
  z.object({ kind: z.literal('return'), productId: id, returnedQty: positiveQty, replacedQty: qty, reason: z.enum(['unsold', 'defect']), who: note(100).default(null) }),
  z.object({ kind: z.literal('internal'), who: note(100).default(null), lines: moveLines }),
]);
export type WorkshopMoveInput = z.infer<typeof workshopMoveSchema>;

export const workshopCloseSchema = z.object({
  version,
  counted: z.array(z.object({ productId: id, packs: qty })).max(200).default([]),
});
export const workshopVersionSchema = z.object({ version });

// ---- расчёты с реализатором (спецификация 2026-11-24-workshop-settlements)
export const WORKSHOP_METHODS = ['kaspi', 'cash'] as const;
export type WorkshopMethod = (typeof WORKSHOP_METHODS)[number];
export const WORKSHOP_PAYMENT_SHIFTS_MAX = 100;

export const workshopPaymentSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('payment'),
    date,
    amount: positiveMoney,
    method: z.enum(WORKSHOP_METHODS, { message: 'Выберите оплату' }),
    /** Точка; пусто — общая оплата. */
    who: note(100).default(null),
    shiftIds: z
      .array(id)
      .max(WORKSHOP_PAYMENT_SHIFTS_MAX, `Не больше ${WORKSHOP_PAYMENT_SHIFTS_MAX} смен`)
      .default([])
      .transform((list) => [...new Set(list)]),
    /** Оплата одного отпуска. */
    moveId: id.nullable().default(null),
    comment: note(200).default(null),
  }),
  z.object({
    kind: z.literal('adjust'),
    date,
    /** Плюс — долг больше, минус — меньше. */
    amount: z.number().int('Сумма — целое число').min(-STOCK_LINE_AMOUNT_MAX, 'Слишком большая сумма').max(STOCK_LINE_AMOUNT_MAX, 'Слишком большая сумма').refine((v) => v !== 0, 'Введите сумму'),
    comment: note(200).default(null),
  }),
]);
export type WorkshopPaymentInput = z.infer<typeof workshopPaymentSchema>;

/** Наибольший период «Расчётов». */
export const WORKSHOP_SETTLEMENT_DAYS = 400;
export const workshopSettlementQuerySchema = z
  .object({ from: date, to: date })
  .refine((q) => q.from <= q.to, 'Начало периода позже конца')
  .refine((q) => addDays(q.from, WORKSHOP_SETTLEMENT_DAYS) >= q.to, `Период — не длиннее ${WORKSHOP_SETTLEMENT_DAYS} дней`);
export type WorkshopSettlementQuery = z.infer<typeof workshopSettlementQuerySchema>;

export const workshopOrderSchema = z.object({ date, productId: id, packs: positiveQty, who: note(100).default(null) });
export const workshopOrderQuerySchema = z.object({ date });

/** Наибольший период отчёта: каждая смена считается отдельно. */
export const WORKSHOP_REPORT_DAYS = 92;
export const workshopReportQuerySchema = z
  .object({ shift: z.coerce.number().int().positive().optional(), from: date.optional(), to: date.optional() })
  .refine((q) => q.shift !== undefined || (q.from !== undefined && q.to !== undefined), 'Укажите смену или период')
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, 'Начало периода позже конца')
  .refine((q) => q.from === undefined || q.to === undefined || addDays(q.from, WORKSHOP_REPORT_DAYS) >= q.to, `Период — не длиннее ${WORKSHOP_REPORT_DAYS} дней`);
export type WorkshopReportQuery = z.infer<typeof workshopReportQuerySchema>;

/** «Продажи изделий» («Аналитика»): период по дате смены, цех — один или все. */
const salesShape = { from: reportDate, to: reportDate, workshop: z.coerce.number().int().positive().optional() };
const salesRange = (v: { from: string; to: string }, ctx: z.RefinementCtx) => void checkRange(v, ctx);
export const workshopSalesQuerySchema = z.object(salesShape).superRefine(salesRange);
export type WorkshopSalesQuery = z.output<typeof workshopSalesQuerySchema>;
export const workshopSalesRowsQuerySchema = z.object({ ...salesShape, product: z.coerce.number().int().positive(), cursor: z.coerce.number().int().min(0).default(0) }).superRefine(salesRange);
export type WorkshopSalesRowsQuery = z.output<typeof workshopSalesRowsQuerySchema>;

export const workshopShiftsQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(200).default(30) });
