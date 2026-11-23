import type { FastifyInstance } from 'fastify';
import { companyCreateSchema, companyUpdateSchema } from '../../../shared/schemas/companies';
import { parseId } from '../../http/params';
import type { CompanyAccess } from '../users/access';
import type { CompaniesService } from './service';

export function registerCompaniesRoutes(app: FastifyInstance, deps: { companies: CompaniesService; access: CompanyAccess }): void {
  const { companies } = deps;

  app.get('/api/v1/companies', async (req) => {
    const open = req.user!.isAdmin ? null : await deps.access.roles(req.user!.id);
    const rows = [];
    for (const c of await companies.list()) {
      if (!open || open.has(c.id)) rows.push({ ...c, currencyLocked: await companies.currencyLocked(c.id), role: open?.get(c.id) ?? 'full' });
    }
    return { companies: rows };
  });

  app.post('/api/v1/companies', async (req, reply) => {
    const body = companyCreateSchema.parse(req.body);
    return reply.status(201).send({ company: await companies.create(body, req.user!.id) });
  });

  app.patch<{ Params: { id: string } }>('/api/v1/companies/:id', async (req) => {
    const id = parseId(req.params.id);
    await companies.require(id);
    const body = companyUpdateSchema.parse(req.body);
    return { company: await companies.update(id, body, req.user!.id) };
  });

  app.post<{ Params: { id: string } }>('/api/v1/companies/:id/archive', async (req) => ({
    company: await companies.archive(parseId(req.params.id), req.user!.id),
  }));

  app.post<{ Params: { id: string } }>('/api/v1/companies/:id/unarchive', async (req) => ({
    company: await companies.unarchive(parseId(req.params.id), req.user!.id),
  }));
}
