import type { FastifyInstance } from 'fastify';
import { AppError } from '../../errors';
import { parseId } from '../../http/params';
import type { CompanyAccess } from '../users/access';
import type { AuthUser } from '../users/service';
import { companyParam, isAnalyticsRoute, routeAccess } from './policy';
import type { SessionsService } from './sessions';

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
    sessionId: number | null;
  }
  interface FastifyInstance {
    /** Маршруты API приложения — тест access-policy проверяет, что доступ решён у каждого. */
    apiRoutes: { method: string; url: string }[];
  }
}

export function readSessionToken(req: import('fastify').FastifyRequest): string | null {
  const raw = req.cookies.sid;
  if (!raw) return null;
  const un = req.unsignCookie(raw);
  return un.valid && un.value ? un.value : null;
}

export function registerAuth(app: FastifyInstance, deps: { sessions: SessionsService; access: CompanyAccess }): void {
  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', null);

  const apiRoutes: { method: string; url: string }[] = [];
  app.decorate('apiRoutes', apiRoutes);
  app.addHook('onRoute', (r) => {
    if (!r.url.startsWith('/api/')) return;
    for (const method of [r.method].flat()) apiRoutes.push({ method, url: r.url });
  });

  app.addHook('preHandler', async (req, reply) => {
    // решаем по сопоставленному маршруту, а не по сырому req.url (иначе /%61pi/... обходит проверку)
    const route = req.routeOptions.url;
    if (!route || !route.startsWith('/api/')) return; // неизвестный путь — отдаст 404 обработчик not-found
    const token = readSessionToken(req);
    if (token) {
      const s = await deps.sessions.touch(token);
      if (s) {
        req.user = s.user;
        req.sessionId = s.id;
        if (s.renewed?.remember) {
          reply.setCookie('sid', token, {
            path: '/',
            httpOnly: true,
            sameSite: 'lax',
            secure: req.protocol === 'https',
            signed: true,
            expires: s.renewed.expiresAt,
          });
        }
      }
    }
    const access = routeAccess(req.method, route);
    if (access === 'public') return;
    // тестовые маршруты из createTestApp(…, extraRoutes); VITEST выставляет сам Vitest, в рабочем процессе её нет
    if (process.env.VITEST && route.startsWith('/api/v1/__test/')) return;
    if (!req.user) throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход');
    if (access === 'self' || req.user.isAdmin) return;
    if (access !== 'company') throw new AppError(403, 'FORBIDDEN', 'Доступно только администратору');
    // чужая компания неотличима от несуществующей
    const companyId = parseId((req.params as Record<string, unknown>)[companyParam(route)]);
    const role = await deps.access.role(req.user.id, companyId);
    if (!role) throw new AppError(404, 'NOT_FOUND', 'Компания не найдена');
    if (role === 'no_analytics' && isAnalyticsRoute(route)) throw new AppError(403, 'NO_ANALYTICS', 'Аналитика вам недоступна');
  });
}
