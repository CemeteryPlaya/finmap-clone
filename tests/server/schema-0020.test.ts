import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../../src/server/db/client';
import { MIGRATIONS_DIR } from '../../src/server/db/migrate';

let dir = '';
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = '';
});

/** Миграция 0020 (план 2026-11-23-company-access): администратор и прежние доступы. */
describe('миграция 0020 (доступ к компаниям)', () => {
  it.each([
    ['первый активный', [null, null, 'x'], [1, 0, 0], [2, 2, 3, 3]],
    ['первый отключён — следующий активный', ['x', null, null], [0, 1, 0], [1, 1, 3, 3]],
    ['все отключены — первый', ['x', 'x', 'x'], [1, 0, 0], [2, 2, 3, 3]],
  ])('%s', (_name, disabled, admins, access) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-mig20-'));
    const before = path.join(dir, 'migrations-0019');
    fs.cpSync(MIGRATIONS_DIR, before, { recursive: true });
    const journalPath = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
    expect(journal.entries[20]!.tag).toBe('0020_company_access');
    journal.entries = journal.entries.slice(0, 20);
    fs.writeFileSync(journalPath, JSON.stringify(journal));

    const { db, sqlite } = openDb(path.join(dir, 'app.db'));
    migrate(db, { migrationsFolder: before });
    sqlite.prepare("INSERT INTO currencies (code,name,symbol,minor_units) VALUES ('KZT','Тенге','₸',2)").run();
    disabled.forEach((d, i) => sqlite.prepare('INSERT INTO users (login, name, password_hash, created_at, disabled_at) VALUES (?, ?, ?, ?, ?)').run(`u${i}`, 'U', 'h', 'x', d));
    for (const n of ['А', 'Б']) sqlite.prepare("INSERT INTO companies (name, base_currency, created_at) VALUES (?, 'KZT', 'x')").run(n);

    migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    expect(sqlite.prepare('SELECT is_admin FROM users ORDER BY id').pluck().all()).toEqual(admins);
    expect(sqlite.prepare('SELECT user_id FROM company_access ORDER BY user_id, company_id').pluck().all()).toEqual(access);
    sqlite.close();
  });
});
