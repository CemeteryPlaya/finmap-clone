import { afterEach, describe, expect, it } from 'vitest';
import { listWorkshops, requireWorkshop } from '../../src/server/modules/workshop/scope';
import { createApi, type ApiHarness } from '../helpers/api';

let h: ApiHarness;
afterEach(async () => h?.t.cleanup());

const project = (cid: number, name: string, templateKey: string, templateParams: object = {}) =>
  h.req('POST', `/api/v1/companies/${cid}/projects`, { name, templateKey, templateParams });

describe('цех — проект с шаблоном «Производственный цех»', () => {
  it('склад, счета, категория и настройки создаются вместе с проектом', async () => {
    h = await createApi('2026-11-24T06:00:00.000Z');
    const cid = await h.company('Пекарня');
    expect((await project(cid, 'Лепёшечный', 'workshop')).statusCode).toBe(201);
    expect((await project(cid, 'Кондитерский', 'workshop')).statusCode).toBe(201);
    const list = await listWorkshops(h.t.db, cid);
    expect(list.map((w) => w.name)).toEqual(['Лепёшечный', 'Кондитерский']);
    const s = list[0]!.settings;
    expect(s).toMatchObject({ taxBp: 100, buyerId: null });
    const name = async (table: string, id: number | null) => (await h.t.q<{ name: string }>(`SELECT name FROM ${table} WHERE id = ?`, id))[0]?.name;
    expect(await name('accounts', s.kaspiAccountId)).toBe('Kaspi Лепёшечный');
    expect(await name('accounts', s.cashAccountId)).toBe('Касса Лепёшечный');
    expect(await name('categories', s.incomeCategoryId)).toBe('Продажа продукции');
    // категория шаблона одна на компанию
    expect(list[1]!.settings.incomeCategoryId).toBe(s.incomeCategoryId);
    expect(await h.auditCount('stock_warehouse', 'create')).toBe(2);
  });

  it('клуб и «Общий» склада и настроек не получают', async () => {
    h = await createApi();
    const cid = await h.company();
    await project(cid, 'Клуб', 'computer-club', { pcCount: 10 });
    await project(cid, 'Прочее', 'general');
    expect(await h.t.q('SELECT id FROM stock_warehouses')).toEqual([]);
    expect(await listWorkshops(h.t.db, cid)).toEqual([]);
  });

  it('сбой при создании склада откатывает проект, счета и категории', async () => {
    h = await createApi();
    const cid = await h.company();
    await h.t.failOn('no_wh', { table: 'stock_warehouses', event: 'INSERT', message: 'no warehouse' });
    expect((await project(cid, 'Лепёшечный', 'workshop')).statusCode).toBe(500);
    expect(await h.t.q('SELECT id FROM projects')).toEqual([]);
    expect(await h.t.q('SELECT id FROM accounts')).toEqual([]);
  });

  it('чужой цех и не цех — 404; архивный — только чтение', async () => {
    h = await createApi();
    const [a, b] = [await h.company('А'), await h.company('Б')];
    const pid = (await project(a, 'Лепёшечный', 'workshop')).json().project.id as number;
    const club = (await project(a, 'Прочее', 'general')).json().project.id as number;
    await expect(requireWorkshop(h.t.db, b, pid)).rejects.toMatchObject({ status: 404, message: 'Цех не найден' });
    await expect(requireWorkshop(h.t.db, a, club)).rejects.toMatchObject({ status: 404 });
    await h.t.q("UPDATE projects SET archived_at = 'x' WHERE id = ?", pid);
    expect((await requireWorkshop(h.t.db, a, pid)).name).toBe('Лепёшечный');
    await expect(requireWorkshop(h.t.db, a, pid, { writable: true })).rejects.toMatchObject({ code: 'ARCHIVED_REFERENCE' });
  });
});
