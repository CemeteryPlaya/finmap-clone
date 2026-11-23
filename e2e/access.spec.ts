import { expect, test, type Page } from '@playwright/test';

const PASS = 'access-pass-1';

async function login(page: Page, user = 'admin', password = 'e2e-password-1') {
  await page.goto('/login');
  await page.getByPlaceholder('Логин').fill(user);
  await page.getByPlaceholder('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByRole('button', { name: 'Настройки', exact: true })).toBeVisible();
}

async function createCompany(page: Page, name: string): Promise<number> {
  await page.goto('/companies/new');
  await page.getByLabel('Название компании').fill(name);
  await page.getByRole('button', { name: 'Создать компанию' }).click();
  await expect(page).toHaveURL(/\/c\/\d+\/log$/);
  return Number(page.url().match(/\/c\/(\d+)\//)![1]);
}

test('доступ к компаниям: выдача, только свои, разделов администратора нет, снятие — сразу', async ({ page, browser }) => {
  const stamp = Date.now();
  const user = `pekar${stamp % 1_000_000}`;
  await login(page);
  const foreign = await createCompany(page, `ТОО Чужая ${stamp}`);
  const bakery = await createCompany(page, `ТОО Пекарня ${stamp}`);

  // новый пользователь: не открыто ничего
  await page.goto(`/c/${bakery}/settings/users`);
  await page.getByRole('button', { name: 'Добавить пользователя' }).click();
  const create = page.getByRole('dialog', { name: 'Новый пользователь' });
  await create.getByLabel('Логин', { exact: true }).fill(user);
  await create.getByLabel('Имя', { exact: true }).fill('Пекарь');
  await create.getByLabel('Пароль', { exact: true }).fill(PASS);
  await create.getByRole('button', { name: 'Создать пользователя' }).click();
  await expect(create).toBeHidden();
  const row = page.getByRole('list', { name: 'Пользователи' }).getByRole('listitem').filter({ hasText: user });
  await expect(row).toContainText('нет компаний');

  const ctx = await browser.newContext();
  const other = await ctx.newPage();
  await login(other, user, PASS);
  await expect(other.getByRole('heading', { name: 'Вам пока не открыта ни одна компания' })).toBeVisible();
  await expect(other.getByRole('button', { name: 'Создать компанию' })).toHaveCount(0);

  // администратор открывает одну компанию
  await row.getByRole('button', { name: /^Изменить/ }).click();
  const edit = page.getByRole('dialog', { name: 'Пользователь', exact: true });
  await expect(edit.getByRole('button', { name: 'Сохранить' })).toBeDisabled();
  await edit.getByRole('checkbox', { name: `ТОО Пекарня ${stamp}` }).check();
  await edit.getByRole('button', { name: 'Сохранить' }).click();
  await expect(edit).toBeHidden();
  await expect(row).toContainText('1 компания');

  await other.goto('/');
  await expect(other).toHaveURL(new RegExp(`/c/${bakery}/log$`));
  await other.getByRole('button', { name: /^Сменить компанию/ }).click();
  const drawer = other.getByRole('dialog', { name: 'Компании' });
  await expect(drawer.getByRole('button', { name: new RegExp(`ТОО Пекарня ${stamp}`) }).first()).toBeVisible();
  await expect(drawer).not.toContainText('Чужая');
  await expect(drawer.getByRole('link', { name: 'Добавить компанию' })).toHaveCount(0);
  await other.keyboard.press('Escape');

  // чужая компания и разделы администратора по прямому адресу
  await other.goto(`/c/${foreign}/log`);
  await expect(other).toHaveURL(new RegExp(`/c/${bakery}/log$`));
  for (const section of ['users', 'backup']) {
    await other.goto(`/c/${bakery}/settings/${section}`);
    await expect(other).toHaveURL(new RegExp(`/c/${bakery}/settings/counterparties$`));
  }
  const nav = other.getByRole('navigation', { name: 'Разделы настроек' });
  await expect(nav.getByRole('link', { name: 'Счета' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Пользователи' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Резервное копирование' })).toHaveCount(0);
  await other.goto('/companies/new');
  await expect(other).toHaveURL(new RegExp(`/c/${bakery}/log$`));

  // в истории — только своя лента
  await other.goto(`/c/${bakery}/settings/audit`);
  await expect(other.getByRole('heading', { name: 'История действий' })).toBeVisible();
  await expect(other.getByRole('button', { name: 'Система' })).toHaveCount(0);

  // доступ снят при открытой странице: следующий запрос уводит с компании
  await row.getByRole('button', { name: /^Изменить/ }).click();
  await edit.getByRole('checkbox', { name: `ТОО Пекарня ${stamp}` }).uncheck();
  await edit.getByRole('button', { name: 'Сохранить' }).click();
  await expect(edit).toBeHidden();
  await other.getByRole('link', { name: 'Назад к журналу' }).click();
  await expect(other.getByRole('heading', { name: 'Вам пока не открыта ни одна компания' })).toBeVisible();

  // имя себе меняет сам
  await row.getByRole('button', { name: /^Изменить/ }).click();
  await edit.getByRole('checkbox', { name: `ТОО Пекарня ${stamp}` }).check();
  await edit.getByRole('button', { name: 'Сохранить' }).click();
  await expect(edit).toBeHidden();
  await other.goto(`/c/${bakery}/settings/profile`);
  await other.getByLabel('Имя', { exact: true }).fill('Главный пекарь');
  await other.getByRole('button', { name: 'Сохранить' }).click();
  await expect(other.getByRole('status').filter({ hasText: /\S/ }).first()).toBeVisible();
  await page.reload();
  await expect(row).toContainText('Главный пекарь');

  // «Без аналитики»: вкладок нет, прямой адрес уводит в журнал
  await row.getByRole('button', { name: /^Изменить/ }).click();
  await edit.getByRole('combobox', { name: `Доступ к «ТОО Пекарня ${stamp}»` }).selectOption('Без аналитики');
  await edit.getByRole('button', { name: 'Сохранить' }).click();
  await expect(edit).toBeHidden();
  await other.goto(`/c/${bakery}/analytics/pnl`);
  await expect(other).toHaveURL(new RegExp(`/c/${bakery}/log$`));
  await expect(other.getByRole('link', { name: 'Склад', exact: true })).toBeVisible();
  await expect(other.getByRole('link', { name: 'Аналитика', exact: true })).toHaveCount(0);
  await other.goto(`/c/${bakery}/stock/analytics`);
  await expect(other).toHaveURL(new RegExp(`/c/${bakery}/stock/balance`));
  await other.goto(`/c/${bakery}/settings/analytics`);
  await expect(other).toHaveURL(new RegExp(`/c/${bakery}/settings/counterparties$`));

  // вход администратором в той же вкладке: данные прежнего пользователя не остаются
  await other.getByRole('button', { name: 'Настройки', exact: true }).click();
  await other.getByRole('button', { name: 'Выйти' }).click();
  await expect(other).toHaveURL(/\/login$/);
  await login(other);
  await other.goto(`/c/${foreign}/log`);
  await expect(other).toHaveURL(new RegExp(`/c/${foreign}/log$`));
  await ctx.close();
});
