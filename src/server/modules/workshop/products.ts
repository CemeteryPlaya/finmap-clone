import { and, asc, eq, inArray } from 'drizzle-orm';
import { todayInTimezone } from '../../../shared/dates';
import type { WorkshopProductInput, WorkshopSettingsInput } from '../../../shared/schemas/workshop';
import { isWholeUnit, type StockUnit } from '../../../shared/stock-qty';
import { priceAt } from '../../../shared/stock-price';
import { batchMaterials, materialCost, overheadOf, packCost, shares, taxOf, wageOf, type Overhead, type PackCost, type RecipeLine, type Shares } from '../../../shared/workshop/cost';
import { QTY_SCALE } from '../../../shared/stock-qty';
import type { Db, Executor } from '../../db/client';
import { first } from '../../db/raw';
import { accounts, categories, companies, counterparties, stockItemPrices, stockItems, workshopMaterials, workshopProducts, workshopRecipeLines, workshopSettings } from '../../db/schema';
import { AppError } from '../../errors';
import { changedFields, mutate } from '../audit/mutate';
import type { AuditService } from '../audit/service';
import { requireCompany } from '../companies/guard';
import type { StockCatalogService } from '../stock/catalog';
import { lastPrices, priceHistory, type LastPrice, type PriceRow } from './prices';
import { requireWorkshop } from './scope';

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

type ProductRow = typeof workshopProducts.$inferSelect;

/** Изделие с рецептурой для замеса. */
export interface ProductWithRecipe {
  row: ProductRow;
  name: string;
  archivedAt: string | null;
  recipe: (RecipeLine & { unit: StockUnit; name: string; whole: boolean })[];
}

export const overheadOfRow = (r: Pick<ProductRow, 'overheadKind' | 'overheadValue'>): Overhead => ({ kind: r.overheadKind, value: r.overheadValue });

/** Изделие цеха с рецептурой; чужое — 404. */
export async function requireProduct(ex: Executor, projectId: number, productId: number): Promise<ProductWithRecipe> {
  const row = await first(
    ex
      .select({ row: workshopProducts, name: stockItems.name, archivedAt: stockItems.archivedAt })
      .from(workshopProducts)
      .innerJoin(stockItems, eq(stockItems.id, workshopProducts.itemId))
      .where(and(eq(workshopProducts.itemId, productId), eq(workshopProducts.projectId, projectId))),
  );
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Изделие не найдено');
  const lines = await ex
    .select({ itemId: workshopRecipeLines.itemId, qty: workshopRecipeLines.qty, unit: stockItems.unit, name: stockItems.name })
    .from(workshopRecipeLines)
    .innerJoin(stockItems, eq(stockItems.id, workshopRecipeLines.itemId))
    .where(eq(workshopRecipeLines.productId, productId))
    .orderBy(asc(workshopRecipeLines.position));
  return { ...row, recipe: lines.map((l) => ({ ...l, whole: isWholeUnit(l.unit) })) };
}

/** Цены продажи изделий на дату. */
export async function salePrices(ex: Executor, itemIds: readonly number[], date: string): Promise<Map<number, number>> {
  if (itemIds.length === 0) return new Map();
  const rows = await ex.select().from(stockItemPrices).where(inArray(stockItemPrices.itemId, [...itemIds]));
  return new Map(itemIds.map((id) => [id, priceAt(rows.filter((r) => r.itemId === id), date)]));
}

export interface WorkshopProductsService {
  saveSettings(companyId: number, projectId: number, input: WorkshopSettingsInput, userId: number): Promise<typeof workshopSettings.$inferSelect>;
  materials(companyId: number): Promise<MaterialDto[]>;
  addMaterial(companyId: number, input: { name: string; unit: StockUnit }, userId: number): Promise<MaterialDto>;
  materialPrices(companyId: number, itemId: number): Promise<PriceRow[]>;
  list(companyId: number, projectId: number): Promise<ProductDto[]>;
  create(companyId: number, projectId: number, input: WorkshopProductInput, userId: number): Promise<ProductDto>;
  update(companyId: number, projectId: number, productId: number, input: WorkshopProductInput & { version: number }, userId: number): Promise<ProductDto>;
}

export function createWorkshopProducts(d: { db: Db; audit: AuditService; catalog: StockCatalogService; timezone: string; now?: () => Date }): WorkshopProductsService {
  const { db, audit, catalog } = d;
  const now = d.now ?? (() => new Date());

  /** Рецептура: материалы этой компании, не в архиве (кроме уже бывших в составе). */
  async function assertRecipe(ex: Executor, companyId: number, recipe: readonly RecipeLine[], prev: ReadonlySet<number>): Promise<void> {
    if (recipe.length === 0) return;
    const known = await ex
      .select({ id: stockItems.id, name: stockItems.name, archivedAt: stockItems.archivedAt })
      .from(workshopMaterials)
      .innerJoin(stockItems, eq(stockItems.id, workshopMaterials.itemId))
      .where(and(eq(stockItems.companyId, companyId), inArray(stockItems.id, recipe.map((l) => l.itemId))));
    const byId = new Map(known.map((k) => [k.id, k]));
    recipe.forEach((l, i) => {
      const m = byId.get(l.itemId);
      if (!m) throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { [`recipe.${i}.itemId`]: 'Материал не найден' });
      if (m.archivedAt && !prev.has(l.itemId)) throw new AppError(422, 'ARCHIVED_REFERENCE', `Материал «${m.name}» в архиве — выберите другой`);
    });
  }

  async function writeRecipe(tx: Executor, productId: number, recipe: readonly RecipeLine[]): Promise<void> {
    await tx.delete(workshopRecipeLines).where(eq(workshopRecipeLines.productId, productId));
    if (recipe.length > 0) await tx.insert(workshopRecipeLines).values(recipe.map((l, position) => ({ productId, itemId: l.itemId, qty: l.qty, position })));
  }

  const values = (input: WorkshopProductInput) => ({
    packNote: input.packNote,
    baseLabel: input.baseLabel,
    normQty: input.normQty,
    toleranceBp: input.toleranceBp,
    wage: input.wage,
    overheadKind: input.overhead.kind,
    overheadValue: input.overhead.value,
    target: input.target ? JSON.stringify(input.target) : null,
  });

  /** Состав строкой истории: «Мука 50; Соль 0.8». */
  async function recipeText(ex: Executor, recipe: readonly RecipeLine[]): Promise<string> {
    if (recipe.length === 0) return 'нет';
    const names = new Map((await ex.select({ id: stockItems.id, name: stockItems.name }).from(stockItems).where(inArray(stockItems.id, recipe.map((l) => l.itemId)))).map((r) => [r.id, r.name]));
    return recipe.map((l) => `${names.get(l.itemId)} ${l.qty / QTY_SCALE}`).join('; ');
  }

  async function dtos(companyId: number, projectId: number, only?: number): Promise<ProductDto[]> {
    const workshop = await requireWorkshop(db, companyId, projectId);
    const rows = await db
      .select({ row: workshopProducts, name: stockItems.name, archivedAt: stockItems.archivedAt })
      .from(workshopProducts)
      .innerJoin(stockItems, eq(stockItems.id, workshopProducts.itemId))
      .where(and(eq(workshopProducts.projectId, projectId), ...(only === undefined ? [] : [eq(workshopProducts.itemId, only)])))
      .orderBy(asc(stockItems.nameKey), asc(stockItems.id));
    const ids = rows.map((r) => r.row.itemId);
    const lines = ids.length
      ? await db
          .select({ productId: workshopRecipeLines.productId, itemId: workshopRecipeLines.itemId, qty: workshopRecipeLines.qty, name: stockItems.name, unit: stockItems.unit, archivedAt: stockItems.archivedAt })
          .from(workshopRecipeLines)
          .innerJoin(stockItems, eq(stockItems.id, workshopRecipeLines.itemId))
          .where(inArray(workshopRecipeLines.productId, ids))
          .orderBy(asc(workshopRecipeLines.position))
      : [];
    const t = now();
    const last = await lastPrices(db, companyId, [...new Set(lines.map((l) => l.itemId))], t.toISOString());
    const prices = await salePrices(db, ids, todayInTimezone(d.timezone, t));
    return rows.map(({ row, name, archivedAt }) => {
      const own = lines.filter((l) => l.productId === row.itemId);
      const price = prices.get(row.itemId) ?? 0;
      const overhead = overheadOfRow(row);
      const { total, missing } = batchMaterials(own.map((l) => ({ ...l, whole: false })), QTY_SCALE, last);
      const plan = packCost({ materials: total, wage: wageOf(row.wage, QTY_SCALE), overhead: overheadOf(overhead, price, row.normQty), tax: taxOf(price, row.normQty, workshop.settings.taxBp) }, row.normQty, price);
      return {
        itemId: row.itemId,
        name,
        archivedAt,
        packNote: row.packNote,
        baseLabel: row.baseLabel,
        normQty: row.normQty,
        toleranceBp: row.toleranceBp,
        wage: row.wage,
        overhead,
        price,
        target: row.target ? (JSON.parse(row.target) as Shares) : null,
        version: row.version,
        recipe: own.map(({ productId: _p, ...l }) => ({ ...l, last: last.get(l.itemId) ?? null, cost: materialCost(l.qty, last.get(l.itemId) ?? null) })),
        materials: total,
        missing,
        plan,
        shares: plan ? shares(plan) : null,
      };
    });
  }

  async function materialDtos(companyId: number, only?: number): Promise<MaterialDto[]> {
    await requireCompany(db, companyId);
    const rows = await db
      .select({ itemId: stockItems.id, name: stockItems.name, unit: stockItems.unit, archivedAt: stockItems.archivedAt })
      .from(workshopMaterials)
      .innerJoin(stockItems, eq(stockItems.id, workshopMaterials.itemId))
      .where(and(eq(stockItems.companyId, companyId), ...(only === undefined ? [] : [eq(stockItems.id, only)])))
      .orderBy(asc(stockItems.nameKey), asc(stockItems.id));
    const last = await lastPrices(db, companyId, rows.map((r) => r.itemId), now().toISOString());
    return rows.map((r) => ({ ...r, last: last.get(r.itemId) ?? null }));
  }

  return {
    async saveSettings(companyId, projectId, input, userId) {
      const workshop = await requireWorkshop(db, companyId, projectId, { writable: true });
      const company = (await first(db.select().from(companies).where(eq(companies.id, companyId))))!;
      const fields: Record<string, string> = {};
      for (const key of ['kaspiAccountId', 'cashAccountId'] as const) {
        const id = input[key];
        if (id === null) continue;
        const acc = await first(db.select().from(accounts).where(and(eq(accounts.id, id), eq(accounts.companyId, companyId))));
        if (!acc) fields[key] = 'Счёт не найден в этой компании';
        else if (acc.currency !== company.baseCurrency) fields[key] = `Счёт — в валюте компании (${company.baseCurrency})`;
      }
      if (input.incomeCategoryId !== null) {
        const c = await first(db.select().from(categories).where(and(eq(categories.id, input.incomeCategoryId), eq(categories.companyId, companyId), eq(categories.kind, 'income'))));
        if (!c) fields.incomeCategoryId = 'Категория дохода не найдена';
      }
      if (input.buyerId !== null) {
        const b = await first(db.select().from(counterparties).where(and(eq(counterparties.id, input.buyerId), eq(counterparties.companyId, companyId))));
        if (!b) fields.buyerId = 'Контрагент не найден в этой компании';
      }
      if (Object.keys(fields).length > 0) throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', fields);
      const { projectId: _id, ...before } = workshop.settings;
      const changes = changedFields(before, input);
      if (!changes) return workshop.settings;
      return mutate(db, audit, async (tx, record) => {
        const [row] = await tx.update(workshopSettings).set(changes.after).where(eq(workshopSettings.projectId, projectId)).returning();
        await record({ companyId, userId, entity: 'workshop_settings', entityId: projectId, action: 'update', diff: changes });
        return row!;
      });
    },

    materials: (companyId) => materialDtos(companyId),

    async addMaterial(companyId, input, userId) {
      const id = await mutate(
        db,
        audit,
        async (tx) => {
          const item = await catalog.addItem(companyId, { name: input.name, unit: input.unit, groupId: null, barcode: null, salePrice: 0, minQty: null, isCombo: false, parts: [] }, userId);
          await tx.insert(workshopMaterials).values({ itemId: item.id });
          return item.id;
        },
        { behavior: 'immediate' },
      );
      return (await materialDtos(companyId, id))[0]!;
    },

    async materialPrices(companyId, itemId) {
      if ((await materialDtos(companyId, itemId)).length === 0) throw new AppError(404, 'NOT_FOUND', 'Материал не найден');
      return priceHistory(db, companyId, itemId);
    },

    list: (companyId, projectId) => dtos(companyId, projectId),

    async create(companyId, projectId, input, userId) {
      await requireWorkshop(db, companyId, projectId, { writable: true });
      const id = await mutate(
        db,
        audit,
        async (tx, record) => {
          await assertRecipe(tx, companyId, input.recipe, new Set());
          const item = await catalog.addItem(companyId, { name: input.name, unit: 'pack', groupId: null, barcode: null, salePrice: input.price, minQty: null, isCombo: false, parts: [] }, userId);
          await tx.insert(workshopProducts).values({ itemId: item.id, projectId, ...values(input) });
          await writeRecipe(tx, item.id, input.recipe);
          await record({ companyId, userId, entity: 'workshop_product', entityId: item.id, action: 'create', diff: { name: item.name, ...values(input), recipe: await recipeText(tx, input.recipe) } });
          return item.id;
        },
        { behavior: 'immediate' },
      );
      return (await dtos(companyId, projectId, id))[0]!;
    },

    async update(companyId, projectId, productId, input, userId) {
      await requireWorkshop(db, companyId, projectId, { writable: true });
      await mutate(
        db,
        audit,
        async (tx, record) => {
          const p = await requireProduct(tx, projectId, productId);
          if (p.row.version !== input.version) throw new AppError(409, 'VERSION_CONFLICT', 'Изделие изменено другим пользователем');
          const prevRecipe = p.recipe.map((l) => ({ itemId: l.itemId, qty: l.qty }));
          await assertRecipe(tx, companyId, input.recipe, new Set(prevRecipe.map((l) => l.itemId)));
          await catalog.updateItem(companyId, productId, { name: input.name }, userId);
          const date = todayInTimezone(d.timezone, now());
          if ((await salePrices(tx, [productId], date)).get(productId) !== input.price) await catalog.setPrice(companyId, productId, { price: input.price, validFrom: date }, userId);
          const { itemId: _i, projectId: _p, version: _v, ...before } = p.row;
          const changes = changedFields({ ...before, recipe: await recipeText(tx, prevRecipe) }, { ...values(input), recipe: await recipeText(tx, input.recipe) });
          if (!changes) return;
          const { recipe: _r, ...columns } = changes.after;
          await tx.update(workshopProducts).set({ ...columns, version: p.row.version + 1 }).where(eq(workshopProducts.itemId, productId));
          if (changes.after.recipe !== undefined) await writeRecipe(tx, productId, input.recipe);
          await record({ companyId, userId, entity: 'workshop_product', entityId: productId, action: 'update', diff: changes });
        },
        { behavior: 'immediate' },
      );
      return (await dtos(companyId, projectId, productId))[0]!;
    },
  };
}
