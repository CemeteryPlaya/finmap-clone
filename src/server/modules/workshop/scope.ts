import { and, asc, eq } from 'drizzle-orm';
import { WORKSHOP_TEMPLATE } from '../../../templates/workshop';
import type { Executor } from '../../db/client';
import { projects, stockItems, stockWarehouses, workshopMaterials, workshopProducts, workshopSettings } from '../../db/schema';
import { AppError } from '../../errors';
import { requireCompany } from '../companies/guard';

/** Цех — проект с шаблоном «Производственный цех» и своим складом (спецификация 2026-11-24-workshop, §4). */
export interface Workshop {
  projectId: number;
  name: string;
  archivedAt: string | null;
  warehouseId: number;
  settings: typeof workshopSettings.$inferSelect;
}

function select(ex: Executor, companyId: number) {
  return ex
    .select({ projectId: projects.id, name: projects.name, archivedAt: projects.archivedAt, warehouseId: stockWarehouses.id, settings: workshopSettings })
    .from(projects)
    .innerJoin(stockWarehouses, eq(stockWarehouses.projectId, projects.id))
    .innerJoin(workshopSettings, eq(workshopSettings.projectId, projects.id))
    .where(and(eq(projects.companyId, companyId), eq(projects.templateKey, WORKSHOP_TEMPLATE)))
    .orderBy(asc(projects.orderIndex), asc(projects.id));
}

/** Цеха компании по порядку проектов; архивные — тоже (история). */
export async function listWorkshops(ex: Executor, companyId: number): Promise<Workshop[]> {
  await requireCompany(ex, companyId);
  return select(ex, companyId);
}

/** Цех компании; чужой или не цех — 404; запись в архивный цех или компанию — 422. */
export async function requireWorkshop(ex: Executor, companyId: number, projectId: number, opts: { writable?: boolean } = {}): Promise<Workshop> {
  await requireCompany(ex, companyId, opts);
  const found = (await select(ex, companyId)).find((w) => w.projectId === projectId);
  if (!found) throw new AppError(404, 'NOT_FOUND', 'Цех не найден');
  if (opts.writable && found.archivedAt) throw new AppError(422, 'ARCHIVED_REFERENCE', `Цех «${found.name}» в архиве — изменения недоступны`);
  return found;
}

/** Товары «Производства» компании: материалы и изделия. Клубным складам и спискам они не нужны. */
export async function workshopItems(ex: Executor, companyId: number): Promise<Map<number, 'material' | 'product'>> {
  const out = new Map<number, 'material' | 'product'>();
  const own = eq(stockItems.companyId, companyId);
  for (const r of await ex.select({ id: stockItems.id }).from(workshopMaterials).innerJoin(stockItems, eq(stockItems.id, workshopMaterials.itemId)).where(own)) out.set(r.id, 'material');
  for (const r of await ex.select({ id: stockItems.id }).from(workshopProducts).innerJoin(stockItems, eq(stockItems.id, workshopProducts.itemId)).where(own)) out.set(r.id, 'product');
  return out;
}
