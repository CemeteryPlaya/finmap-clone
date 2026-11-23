import { and, asc, eq } from 'drizzle-orm';
import { recipeQty } from '../../../shared/workshop/cost';
import { basesFor } from '../../../shared/workshop/shift';
import type { StockUnit } from '../../../shared/stock-qty';
import { isWholeUnit } from '../../../shared/stock-qty';
import type { Db, Executor } from '../../db/client';
import { first } from '../../db/raw';
import { stockItems, workshopOrders } from '../../db/schema';
import { AppError } from '../../errors';
import { mutate } from '../audit/mutate';
import type { AuditService } from '../audit/service';
import { balanceNow } from './core';
import { requireProduct, type WorkshopProductsService } from './products';
import { requireWorkshop } from './scope';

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

type Input = { date: string; productId: number; packs: number; who: string | null };

export interface WorkshopOrdersService {
  list(companyId: number, projectId: number, date: string): Promise<OrderDto[]>;
  plan(companyId: number, projectId: number, date: string): Promise<OrderPlan>;
  create(companyId: number, projectId: number, input: Input, userId: number): Promise<OrderDto[]>;
  update(companyId: number, projectId: number, id: number, input: Input, userId: number): Promise<OrderDto[]>;
  remove(companyId: number, projectId: number, id: number, userId: number): Promise<OrderDto[]>;
}

/** «Заявки» (спецификация 2026-11-24-workshop, §8): вносит сотрудник; будущая форма заказчика пишет в ту же таблицу. */
export function createWorkshopOrders(d: { db: Db; audit: AuditService; products: WorkshopProductsService; now?: () => Date }): WorkshopOrdersService {
  const { db, audit, products } = d;
  const now = d.now ?? (() => new Date());

  async function load(ex: Executor, projectId: number, date: string): Promise<OrderDto[]> {
    return ex
      .select({ id: workshopOrders.id, date: workshopOrders.date, productId: workshopOrders.productId, name: stockItems.name, packs: workshopOrders.packs, who: workshopOrders.who })
      .from(workshopOrders)
      .innerJoin(stockItems, eq(stockItems.id, workshopOrders.productId))
      .where(and(eq(workshopOrders.projectId, projectId), eq(workshopOrders.date, date)))
      .orderBy(asc(workshopOrders.id));
  }

  async function requireOrder(ex: Executor, projectId: number, id: number) {
    const row = await first(ex.select().from(workshopOrders).where(and(eq(workshopOrders.id, id), eq(workshopOrders.projectId, projectId))));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Строка заявки не найдена');
    return row;
  }

  async function assertProduct(ex: Executor, projectId: number, input: Input, prev: number | null): Promise<string> {
    const p = await requireProduct(ex, projectId, input.productId);
    if (p.archivedAt && input.productId !== prev) throw new AppError(422, 'ARCHIVED_REFERENCE', `Изделие «${p.name}» в архиве — выберите другое`);
    if (input.packs % 1000 !== 0) throw new AppError(400, 'VALIDATION', 'Проверьте заполнение полей', { packs: 'Пачки — целым числом' });
    return p.name;
  }

  return {
    async list(companyId, projectId, date) {
      await requireWorkshop(db, companyId, projectId);
      return load(db, projectId, date);
    },

    async plan(companyId, projectId, date) {
      const workshop = await requireWorkshop(db, companyId, projectId);
      const ordered = new Map<number, number>();
      for (const o of await load(db, projectId, date)) ordered.set(o.productId, (ordered.get(o.productId) ?? 0) + o.packs);
      const have = await balanceNow(db, workshop.warehouseId);
      const all = await products.list(companyId, projectId);
      const need = new Map<number, number>();
      const rows = all
        .filter((p) => ordered.has(p.itemId))
        .map((p) => {
          const left = Math.max(have.get(p.itemId) ?? 0, 0);
          const bases = basesFor(Math.max(ordered.get(p.itemId)! - left, 0), p.normQty);
          for (const l of p.recipe) need.set(l.itemId, (need.get(l.itemId) ?? 0) + recipeQty({ ...l, whole: isWholeUnit(l.unit) }, bases ?? 0));
          return { productId: p.itemId, name: p.name, baseLabel: p.baseLabel, ordered: ordered.get(p.itemId)!, left, bases };
        });
      const shortage = (await products.materials(companyId))
        .filter((m) => (need.get(m.itemId) ?? 0) > Math.max(have.get(m.itemId) ?? 0, 0))
        .map((m) => ({ itemId: m.itemId, name: m.name, unit: m.unit, need: need.get(m.itemId)!, have: Math.max(have.get(m.itemId) ?? 0, 0) }));
      return { products: rows, shortage };
    },

    async create(companyId, projectId, input, userId) {
      await requireWorkshop(db, companyId, projectId, { writable: true });
      return mutate(db, audit, async (tx, record) => {
        const name = await assertProduct(tx, projectId, input, null);
        const [row] = await tx.insert(workshopOrders).values({ projectId, ...input, createdBy: userId, createdAt: now().toISOString() }).returning({ id: workshopOrders.id });
        await record({ companyId, userId, entity: 'workshop_order', entityId: row!.id, action: 'create', diff: { date: input.date, product: name, packs: input.packs, who: input.who } });
        return load(tx, projectId, input.date);
      });
    },

    async update(companyId, projectId, id, input, userId) {
      await requireWorkshop(db, companyId, projectId, { writable: true });
      return mutate(db, audit, async (tx, record) => {
        const before = await requireOrder(tx, projectId, id);
        const name = await assertProduct(tx, projectId, input, before.productId);
        await tx.update(workshopOrders).set(input).where(eq(workshopOrders.id, id));
        await record({
          companyId,
          userId,
          entity: 'workshop_order',
          entityId: id,
          action: 'update',
          diff: { before: { date: before.date, productId: before.productId, packs: before.packs, who: before.who }, after: { ...input, product: name } },
        });
        return load(tx, projectId, input.date);
      });
    },

    async remove(companyId, projectId, id, userId) {
      await requireWorkshop(db, companyId, projectId, { writable: true });
      return mutate(db, audit, async (tx, record) => {
        const before = await requireOrder(tx, projectId, id);
        await tx.delete(workshopOrders).where(eq(workshopOrders.id, id));
        await record({ companyId, userId, entity: 'workshop_order', entityId: id, action: 'delete', diff: { date: before.date, productId: before.productId, packs: before.packs } });
        return load(tx, projectId, before.date);
      });
    },
  };
}
