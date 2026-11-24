import type { FastifyInstance } from 'fastify';
import {
  workshopBatchSchema,
  workshopCloseSchema,
  workshopMaterialSchema,
  workshopMoveSchema,
  workshopOrderQuerySchema,
  workshopOrderSchema,
  workshopOutputSchema,
  workshopPaymentSchema,
  workshopProductCreateSchema,
  workshopProductUpdateSchema,
  workshopReportQuerySchema,
  workshopSalesQuerySchema,
  workshopSalesRowsQuerySchema,
  workshopSettingsSchema,
  workshopSettlementQuerySchema,
  workshopShiftCreateSchema,
  workshopShiftsQuerySchema,
  workshopShiftUpdateSchema,
  workshopVersionSchema,
  workshopWageSchema,
} from '../../../shared/schemas/workshop';
import type { Db } from '../../db/client';
import { inlineDownloads, sendFile, type Downloads } from '../../http/download';
import { parseId } from '../../http/params';
import type { WorkshopCloseService } from './close';
import type { WorkshopOrdersService } from './orders';
import type { WorkshopPaymentsService } from './payments';
import type { WorkshopProductsService } from './products';
import type { WorkshopReportsService } from './reports';
import type { WorkshopSalesService } from './sales';
import { listWorkshops } from './scope';
import type { WorkshopSettlementsService } from './settlements';
import type { WorkshopShiftsService } from './shifts';

type C = { Params: { cid: string } };
/** Цех — по id проекта. */
type W = { Params: { cid: string; wid: string } };
type P = { Params: { cid: string; wid: string; pid: string } };
type S = { Params: { cid: string; wid: string; sid: string } };
type B = { Params: { cid: string; wid: string; sid: string; bid: string } };
type E = { Params: { cid: string; wid: string; sid: string; eid: string } };
type Y = { Params: { cid: string; wid: string; yid: string } };
type O = { Params: { cid: string; wid: string; oid: string } };
type M = { Params: { cid: string; wid: string; sid: string; mid: string } };

const BASE = '/api/v1/companies/:cid/workshops';

/** «Производство» (спецификация 2026-11-24-workshop). Доступ к компании решает политика маршрутов. */
export function registerWorkshopRoutes(app: FastifyInstance, deps: { db: Db; products: WorkshopProductsService; shifts: WorkshopShiftsService; closing: WorkshopCloseService; payments: WorkshopPaymentsService; settlements: WorkshopSettlementsService; reports: WorkshopReportsService; sales: WorkshopSalesService; orders: WorkshopOrdersService; downloads?: Downloads }): void {
  const { db, products, shifts, closing, payments, settlements, reports, sales, orders } = deps;
  const at = (p: { cid: string; wid: string; sid: string }) => [parseId(p.cid), parseId(p.wid), parseId(p.sid)] as const;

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

  // ---- смены
  app.get<W>(`${BASE}/:wid/shifts`, async (req) => ({
    shifts: await shifts.list(parseId(req.params.cid), parseId(req.params.wid), workshopShiftsQuerySchema.parse(req.query).limit),
  }));
  app.post<W>(`${BASE}/:wid/shifts`, async (req, reply) =>
    reply.status(201).send({ shift: await shifts.open(parseId(req.params.cid), parseId(req.params.wid), workshopShiftCreateSchema.parse(req.body ?? {}), req.user!.id) }),
  );
  app.get<S>(`${BASE}/:wid/shifts/:sid`, async (req) => ({ shift: await shifts.get(...at(req.params)) }));
  app.patch<S>(`${BASE}/:wid/shifts/:sid`, async (req) => ({ shift: await shifts.setDate(...at(req.params), workshopShiftUpdateSchema.parse(req.body), req.user!.id) }));

  app.post<S>(`${BASE}/:wid/shifts/:sid/batches`, async (req, reply) =>
    reply.status(201).send(await shifts.addBatch(...at(req.params), workshopBatchSchema.parse(req.body), req.user!.id)),
  );
  app.patch<B>(`${BASE}/:wid/shifts/:sid/batches/:bid`, async (req) =>
    shifts.editBatch(...at(req.params), parseId(req.params.bid), workshopBatchSchema.parse(req.body), req.user!.id),
  );
  app.delete<B>(`${BASE}/:wid/shifts/:sid/batches/:bid`, async (req) => ({ shift: await shifts.removeBatch(...at(req.params), parseId(req.params.bid), req.user!.id) }));
  app.post<S>(`${BASE}/:wid/shifts/:sid/outputs`, async (req, reply) =>
    reply.status(201).send({ shift: await shifts.addOutput(...at(req.params), workshopOutputSchema.parse(req.body), req.user!.id) }),
  );
  app.patch<E>(`${BASE}/:wid/shifts/:sid/outputs/:eid`, async (req) => ({
    shift: await shifts.editOutput(...at(req.params), parseId(req.params.eid), workshopOutputSchema.parse(req.body), req.user!.id),
  }));
  app.delete<E>(`${BASE}/:wid/shifts/:sid/outputs/:eid`, async (req) => ({ shift: await shifts.removeOutput(...at(req.params), parseId(req.params.eid), req.user!.id) }));
  app.put<S>(`${BASE}/:wid/shifts/:sid/wage`, async (req) => ({ shift: await shifts.setWage(...at(req.params), workshopWageSchema.parse(req.body).wage, req.user!.id) }));

  // ---- отпуск, возврат, внутренний расход
  app.post<S>(`${BASE}/:wid/shifts/:sid/moves`, async (req, reply) =>
    reply.status(201).send({ shift: await closing.addMove(...at(req.params), workshopMoveSchema.parse(req.body), req.user!.id) }),
  );
  app.patch<M>(`${BASE}/:wid/shifts/:sid/moves/:mid`, async (req) => ({
    shift: await closing.editMove(...at(req.params), parseId(req.params.mid), workshopMoveSchema.parse(req.body), req.user!.id),
  }));
  app.delete<M>(`${BASE}/:wid/shifts/:sid/moves/:mid`, async (req) => ({ shift: await closing.removeMove(...at(req.params), parseId(req.params.mid), req.user!.id) }));
  app.post<S>(`${BASE}/:wid/shifts/:sid/close`, async (req) => ({ shift: await closing.close(...at(req.params), workshopCloseSchema.parse(req.body), req.user!.id) }));
  app.post<S>(`${BASE}/:wid/shifts/:sid/reopen`, async (req) => ({ shift: await closing.reopen(...at(req.params), workshopVersionSchema.parse(req.body), req.user!.id) }));

  // ---- отчёты и остатки: видны и без «Аналитики» (§9)
  app.get<W>(`${BASE}/:wid/report`, async (req) => reports.report(parseId(req.params.cid), parseId(req.params.wid), workshopReportQuerySchema.parse(req.query)));
  app.get<W>(`${BASE}/:wid/report.xlsx`, async (req, reply) =>
    sendFile(reply, await reports.exportXlsx(parseId(req.params.cid), parseId(req.params.wid), workshopReportQuerySchema.parse(req.query)), deps.downloads ?? inlineDownloads),
  );
  app.get<W>(`${BASE}/:wid/balance`, async (req) => reports.balance(parseId(req.params.cid), parseId(req.params.wid)));

  // ---- «Продажи изделий»: раздел «Аналитика» — адрес под /analytics, роли «Без аналитики» закрыт
  const salesUrl = '/api/v1/companies/:cid/analytics/workshop-sales';
  app.get<C>(salesUrl, async (req) => sales.report(parseId(req.params.cid), workshopSalesQuerySchema.parse(req.query)));
  app.get<C>(`${salesUrl}/rows`, async (req) => sales.rows(parseId(req.params.cid), workshopSalesRowsQuerySchema.parse(req.query)));
  app.get<C>(`${salesUrl}.xlsx`, async (req, reply) =>
    sendFile(reply, await sales.exportXlsx(parseId(req.params.cid), workshopSalesQuerySchema.parse(req.query)), deps.downloads ?? inlineDownloads),
  );

  // ---- расчёты с реализатором (спецификация 2026-11-24-workshop-settlements)
  app.get<W>(`${BASE}/:wid/settlements`, async (req) => settlements.report(parseId(req.params.cid), parseId(req.params.wid), workshopSettlementQuerySchema.parse(req.query)));
  app.get<W>(`${BASE}/:wid/settlements.xlsx`, async (req, reply) =>
    sendFile(reply, await settlements.exportXlsx(parseId(req.params.cid), parseId(req.params.wid), workshopSettlementQuerySchema.parse(req.query)), deps.downloads ?? inlineDownloads),
  );
  app.post<W>(`${BASE}/:wid/payments`, async (req, reply) => {
    await payments.add(parseId(req.params.cid), parseId(req.params.wid), workshopPaymentSchema.parse(req.body), req.user!.id);
    return reply.status(201).send({ ok: true });
  });
  app.patch<Y>(`${BASE}/:wid/payments/:yid`, async (req) => {
    const { version } = workshopVersionSchema.parse(req.body);
    await payments.edit(parseId(req.params.cid), parseId(req.params.wid), parseId(req.params.yid), workshopPaymentSchema.parse(req.body), version, req.user!.id);
    return { ok: true };
  });
  app.delete<Y>(`${BASE}/:wid/payments/:yid`, async (req) => {
    await payments.remove(parseId(req.params.cid), parseId(req.params.wid), parseId(req.params.yid), req.user!.id);
    return { ok: true };
  });

  // ---- заявки
  app.get<W>(`${BASE}/:wid/orders`, async (req) => {
    const { date } = workshopOrderQuerySchema.parse(req.query);
    const ids = [parseId(req.params.cid), parseId(req.params.wid)] as const;
    return { orders: await orders.list(...ids, date), plan: await orders.plan(...ids, date) };
  });
  app.post<W>(`${BASE}/:wid/orders`, async (req, reply) =>
    reply.status(201).send({ orders: await orders.create(parseId(req.params.cid), parseId(req.params.wid), workshopOrderSchema.parse(req.body), req.user!.id) }),
  );
  app.patch<O>(`${BASE}/:wid/orders/:oid`, async (req) => ({
    orders: await orders.update(parseId(req.params.cid), parseId(req.params.wid), parseId(req.params.oid), workshopOrderSchema.parse(req.body), req.user!.id),
  }));
  app.delete<O>(`${BASE}/:wid/orders/:oid`, async (req) => ({
    orders: await orders.remove(parseId(req.params.cid), parseId(req.params.wid), parseId(req.params.oid), req.user!.id),
  }));
}
