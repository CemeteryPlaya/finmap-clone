import fs from 'node:fs';
import { loadConfig } from '../src/server/config';
import { createAuditService } from '../src/server/modules/audit/service';
import { createUsersService } from '../src/server/modules/users/service';
import { createPrompt } from './lib/prompt';
import { openScriptDb } from './lib/script-db';

// Права администратора из консоли, когда администратор не тот или вход потерян: npm run user:admin [-- <логин>]
if (fs.existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig();
// SQLite в DATA_DIR или Postgres из DATABASE_URL (Neon на Vercel: DATABASE_URL=… npm run …)
const { db, close } = await openScriptDb(config);
const users = createUsersService(db, createAuditService(db));
const prompt = createPrompt();

try {
  const u = await users.makeAdminByLogin(process.argv[2] ?? (await prompt.ask('Логин')));
  console.log(`Пользователь «${u.login}» — администратор: ему открыты все компании.`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  prompt.close();
  await close();
}
