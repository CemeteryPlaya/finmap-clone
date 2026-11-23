import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from '../../config';
import { passwordChangeSchema, profileSchema } from '../../../shared/schemas/users';
import { AppError } from '../../errors';
import { resolveClientIp } from '../../security/client-ip';
import type { AuditService } from '../audit/service';
import { normalizeLogin, type AuthUser, type UsersService } from '../users/service';
import type { LoginLimiter } from './login-limiter';
import { readSessionToken } from './plugin';
import type { SessionsService } from './sessions';

const loginBody = z.object({
  login: z.string().min(1, 'Введите логин').max(64),
  password: z.string().min(1, 'Введите пароль').max(256),
  remember: z.boolean().optional().default(false),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { users: UsersService; sessions: SessionsService; limiter: LoginLimiter; audit: AuditService; config: Config },
): void {
  app.post('/api/v1/auth/login', async (req, reply) => {
    const body = loginBody.parse(req.body);
    const ip = resolveClientIp(req, deps.config.deployMode);
    const keys = [`login:${normalizeLogin(body.login)}`, `ip:${ip}`];
    // Резерв до проверки пароля: одновременные запросы не проскакивают лимит, пока идёт argon2.
    if (!deps.limiter.tryBegin(keys)) {
      throw new AppError(429, 'RATE_LIMITED', 'Слишком много попыток входа. Повторите через 15 минут');
    }
    let user: AuthUser | null | undefined;
    try {
      user = await deps.users.verifyCredentials(body.login, body.password);
    } finally {
      deps.limiter.end(keys, user === null);
    }
    if (!user) throw new AppError(401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль');
    deps.limiter.reset([keys[0]!]); // счётчик IP не сбрасываем: иначе его можно обнулять входом в любой учётной записи
    const s = await deps.sessions.create({
      userId: user.id,
      remember: body.remember,
      ip,
      userAgent: req.headers['user-agent'] ?? null,
    });
    reply.setCookie('sid', s.token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: req.protocol === 'https',
      signed: true,
      ...(body.remember ? { expires: s.expiresAt } : {}),
    });
    await deps.audit.record({ userId: user.id, entity: 'user', entityId: user.id, action: 'login', diff: { ip } });
    return { user };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const token = readSessionToken(req);
    if (token) await deps.sessions.revoke(token);
    reply.clearCookie('sid', { path: '/' });
    await deps.audit.record({ userId: req.user!.id, entity: 'user', entityId: req.user!.id, action: 'logout' });
    return reply.status(204).send();
  });

  app.get('/api/v1/auth/me', async (req) => ({ user: req.user }));

  app.patch('/api/v1/auth/me', async (req) => {
    const { name } = profileSchema.parse(req.body);
    const id = req.user!.id;
    await deps.users.update(id, { name }, id);
    return { user: await deps.users.getActive(id) };
  });

  app.post('/api/v1/auth/password', async (req, reply) => {
    const body = passwordChangeSchema.parse(req.body);
    const user = req.user!;
    // подбор текущего пароля из чужой (украденной) сессии: тот же лимит, что у входа
    const keys = [`password:${user.id}`];
    if (!deps.limiter.tryBegin(keys)) {
      throw new AppError(429, 'RATE_LIMITED', 'Слишком много попыток. Повторите через 15 минут');
    }
    let failed = false;
    try {
      await deps.users.changeOwnPassword(user.id, body.currentPassword, body.newPassword, req.sessionId);
    } catch (e) {
      failed = e instanceof AppError && e.fields?.currentPassword !== undefined;
      throw e;
    } finally {
      deps.limiter.end(keys, failed);
    }
    deps.limiter.reset(keys); // верный текущий пароль доказан — как при входе, счётчик промахов обнуляется
    return reply.status(204).send();
  });
}
