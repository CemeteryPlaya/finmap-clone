import type { FastifyInstance } from 'fastify';
import { workshopMaterialSchema, workshopProductCreateSchema, workshopProductUpdateSchema, workshopSettingsSchema } from '../../../shared/schemas/workshop';
import type { Db } from '../../db/client';
import { parseId } from '../../http/params';
import type { WorkshopProductsService } from './products';
import { listWorkshops } from './scope';

type C = { Params: { cid: string } };
/** Цех — по id проекта. */
type W = { Params: { cid: string; wid: string } };
type P = { Params: { cid: string; wid: string; pid: string } };

const BASE = '/api/v1/companies/:cid/workshops';

/** «Производство» (спецификация 2026-11-24-workshop). Доступ к компании решает политика маршрутов. */
export function registerWorkshopRoutes(app: FastifyInstance, deps: { db: Db; products: WorkshopProductsService }): void {
  const { db, products } = deps;

  app.get<C>(BASE, async (req) => ({ workshops: await listWorkshops(db, parseId(req.params.cid)) }));
  app.put<W>(`${BASE}/:wid/settings`, async (req) => ({
    settings: await products.saveSettings(parseId(req.params.cid), parseId(req.params.wid), workshopSettingsSchema.parse(req.body), req.user!.id),
  }));

  // ---- материалы: общие для цехов компании
  app.get<C>(`${BASE}/materials`, async (req) => ({ materials: await products.materials(parseId(req.params.cid)) }));
  app.post<C>(`${BASE}/materials`, async (req, reply) =>
    reply.status(201).send({ material: await products.addMaterial(parseId(req.params.cid), workshopMaterialSchema.parse(req.body), req.user!.id) }),
  );
  app.get<{ Params: { cid: string; mid: string } }>(`${BASE}/materials/:mid/prices`, async (req) => ({
    prices: await products.materialPrices(parseId(req.params.cid), parseId(req.params.mid)),
  }));

  // ---- изделия
  app.get<W>(`${BASE}/:wid/products`, async (req) => ({ products: await products.list(parseId(req.params.cid), parseId(req.params.wid)) }));
  app.post<W>(`${BASE}/:wid/products`, async (req, reply) =>
    reply.status(201).send({ product: await products.create(parseId(req.params.cid), parseId(req.params.wid), workshopProductCreateSchema.parse(req.body), req.user!.id) }),
  );
  app.patch<P>(`${BASE}/:wid/products/:pid`, async (req) => ({
    product: await products.update(parseId(req.params.cid), parseId(req.params.wid), parseId(req.params.pid), workshopProductUpdateSchema.parse(req.body), req.user!.id),
  }));
}
