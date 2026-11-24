import { expect, test, type Page } from '@playwright/test';

async function login(page: Page) {
  await page.goto('/login');
  await page.getByPlaceholder('Логин').fill('admin');
  await page.getByPlaceholder('Пароль').fill('e2e-password-1');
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

const csrf = (page: Page) => ({ origin: new URL(page.url()).origin, 'x-requested-with': 'fetch' });
async function post(page: Page, url: string, data: unknown) {
  const res = await page.request.post(`/api/v1${url}`, { data, headers: csrf(page) });
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
}

/** Материал и закуп вчерашним днём — через API; остальное — руками. */
async function buy(page: Page, cid: number, warehouseId: number, materials: [string, string, number, number][]) {
  const lines = [];
  for (const [name, unit, qty, amount] of materials) {
    const { material } = await post(page, `/companies/${cid}/workshops/materials`, { name, unit });
    lines.push({ itemId: material.itemId, qty, amount });
  }
  await post(page, `/companies/${cid}/stock/docs`, { type: 'receipt', at: new Date(Date.now() - 86_400_000).toISOString(), warehouseId, lines });
}

test('производство: цех → закуп → изделие → заявка → смена → отпуск → закрытие → журнал → отчёт', async ({ page }) => {
  test.setTimeout(90_000);
  await login(page);
  const cid = await createCompany(page, `Пекарня ${Date.now()}`);
  const tabs = page.getByRole('main').getByRole('navigation').first();
  await expect(tabs.getByRole('link', { name: 'Склад' })).toBeVisible();
  await expect(tabs.getByRole('link', { name: 'Производство' })).toHaveCount(0);

  // цех — проект с шаблоном
  await page.goto(`/c/${cid}/settings/projects`);
  await page.getByRole('button', { name: 'Добавить проект' }).click();
  const project = page.getByRole('dialog');
  await project.getByLabel('Тип бизнеса').selectOption({ label: 'Производственный цех' });
  await project.getByLabel('Название проекта').fill('Лепёшечный');
  await project.getByRole('button', { name: /Создать|Добавить|Сохранить/ }).click();
  await expect(project).toBeHidden();

  // «Склад» заменён «Производством»
  await page.goto(`/c/${cid}/log`);
  await expect(tabs.getByRole('link', { name: 'Склад' })).toHaveCount(0);
  await tabs.getByRole('link', { name: 'Производство' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Производство' })).toBeVisible();
  await expect(page.getByText('Смен пока не было')).toBeVisible();

  const { workshops } = await (await page.request.get(`/api/v1/companies/${cid}/workshops`)).json();
  await buy(page, cid, workshops[0].warehouseId, [['Мука', 'kg', 1_000_000, 22_000_000]]);

  // материал руками, закуп виден с ценой
  const nav = page.getByRole('navigation', { name: 'Разделы производства' });
  await nav.getByRole('link', { name: 'Изделия и материалы' }).click();
  await page.getByRole('button', { name: '+ Материал', exact: true }).click();
  const material = page.getByRole('dialog', { name: 'Новый материал' });
  await material.getByLabel('Название').fill('Соль');
  await material.getByRole('button', { name: 'Сохранить' }).click();
  await expect(material).toBeHidden();
  await expect(page.getByRole('list', { name: 'Материалы' })).toContainText('Соль');

  // изделие: состав на мешок, норма, ставка, накладные, цена, подбор цены
  await page.getByRole('button', { name: '+ Изделие' }).click();
  const product = page.getByRole('dialog', { name: 'Новое изделие' });
  await product.getByLabel('Название').fill('Лепёшка');
  await product.getByLabel('В пачке').fill('10 шт');
  await product.getByLabel('Материал 1', { exact: true }).selectOption({ label: 'Мука' });
  await product.getByLabel('Кол-во, кг').fill('50');
  await product.getByLabel('Норма пачек на 1 мешок').fill('33');
  await product.getByLabel('Допуск, %').fill('5');
  await product.getByLabel('Зарплата за 1 мешок, ₸').fill('2000');
  await product.getByLabel('Цена продажи пачки, ₸').fill('700');
  await product.getByLabel('Сумма на пачку').fill('30');
  await expect(product.getByText('Итого')).toContainText('11 000');
  await product.getByLabel('Хочу маржу, %').fill('99');
  await expect(product.getByRole('status')).toHaveText('Такая маржа недостижима');
  await product.getByLabel('Хочу маржу, %').fill('40');
  await expect(product.getByRole('status')).toContainText('Нужна цена');
  await product.getByLabel('Цель: Материалы, %').fill('50');
  await product.getByRole('button', { name: 'Сохранить' }).click();
  await expect(product.getByText('Сумма долей должна быть 100 %')).toBeVisible();
  await product.getByLabel('Цель: Маржа, %').fill('50');
  await product.getByRole('button', { name: 'Сохранить' }).click();
  await expect(product).toBeHidden();
  await expect(page.getByRole('list', { name: 'Изделия' })).toContainText('Лепёшка');

  // смена: замес 3,6 мешка → выход → отпуск → возврат
  await nav.getByRole('link', { name: 'Смена' }).click();
  await page.getByRole('button', { name: 'Открыть смену' }).click();
  await page.getByRole('button', { name: '+ Замес' }).click();
  const batch = page.getByRole('dialog', { name: 'Новый замес' });
  await batch.getByLabel('Сколько: мешок').fill('3,6');
  await expect(batch).toContainText('180 кг');
  await batch.getByRole('button', { name: 'Записать замес' }).click();
  await expect(batch).toBeHidden();
  const batches = page.getByRole('region', { name: 'Замесы' });
  await expect(batches).toContainText('3,6 × мешок');
  await expect(batches).toContainText('39 600');

  await page.getByRole('button', { name: '+ Выход' }).click();
  const output = page.getByRole('dialog', { name: 'Выход' });
  await output.getByLabel('Лепёшка, пачка 10 шт').fill('100');
  await expect(output).toContainText('больше допуска');
  await output.getByLabel('Лепёшка, пачка 10 шт').fill('118');
  await expect(output).toContainText('−0,7 %');
  await output.getByRole('button', { name: 'Записать выход' }).click();
  await expect(output).toBeHidden();

  await page.getByRole('button', { name: '+ Отпуск' }).click();
  const release = page.getByRole('dialog', { name: 'Новый отпуск' });
  await release.getByLabel('Кто забрал').fill('Машина 1');
  await release.getByLabel('Лепёшка, остаток 118').fill('119');
  await release.getByRole('button', { name: 'Отпустить' }).click();
  await expect(release.getByText('Остаток 118', { exact: true })).toBeVisible();
  await release.getByLabel('Лепёшка, остаток 118').fill('100');
  await expect(release).toContainText('70 000');
  await release.getByRole('button', { name: 'Отпустить' }).click();
  await expect(release).toBeHidden();

  await page.getByRole('button', { name: 'Возврат', exact: true }).click();
  const back = page.getByRole('dialog', { name: 'Возврат' });
  await back.getByLabel('Изделие').selectOption({ label: 'Лепёшка' });
  await back.getByLabel('Вернули').fill('7');
  await expect(back.getByLabel('Выдать свежих')).toHaveValue('3');
  await back.getByRole('button', { name: 'Записать возврат' }).click();
  await expect(back).toBeHidden();

  const table = page.getByRole('table', { name: 'Изделия смены' });
  const row = table.getByRole('row').filter({ hasText: 'Лепёшка' });
  await expect(row).toContainText('3 из 7');
  await expect(row).toContainText('15');

  // закрытие: пересчёт полки, доход в журнал
  await page.getByRole('button', { name: 'Закрыть смену' }).click();
  const close = page.getByRole('dialog', { name: 'Закрыть смену?' });
  await expect(close).toContainText('70 000');
  await close.getByLabel('Лепёшка, по учёту 15').fill('14');
  await close.getByRole('button', { name: 'Закрыть смену' }).click();
  await expect(close).toBeHidden();
  await expect(page.getByRole('button', { name: 'Открыть заново' })).toBeVisible();
  await expect(page.getByRole('button', { name: '+ Замес' })).toHaveCount(0);
  await expect(row).toContainText('14');

  await page.goto(`/c/${cid}/log`);
  await expect(page.getByRole('main')).toContainText(/Смена \d\d\.\d\d\.\d{4}, Лепёшечный/);
  await expect(page.getByRole('main')).toContainText('70 000');

  // отчёт: три цифры
  await page.goto(`/c/${cid}/workshop/reports`);
  await expect(page.getByRole('region', { name: 'Продано на' })).toContainText('70 000');
  await expect(page.getByRole('region', { name: 'Испечено на' })).toContainText('39 600');
  await expect(page.getByRole('table', { name: 'Себестоимость пачки' })).toContainText('ниже цели');

  // название изделия — ссылка на карточку; закрытие возвращает в тот же отчёт
  await page.getByLabel('Показать').selectOption({ label: 'За период' });
  await page.getByRole('table', { name: 'Себестоимость пачки' }).getByRole('link', { name: 'Лепёшка' }).click();
  const linked = page.getByRole('dialog', { name: 'Лепёшка' });
  await expect(linked.getByLabel('Норма пачек на 1 мешок')).toHaveValue('33');
  await linked.getByRole('button', { name: 'Отмена' }).click();
  await expect(linked).toBeHidden();
  await expect(page).toHaveURL(/workshop\/reports\?.*from=/);
  await expect(page.getByLabel('Показать')).toHaveValue('period');

  // «Аналитика» → «Продажи изделий»: сколько продано, за раз, кому; отпуски изделия
  await tabs.getByRole('link', { name: 'Аналитика' }).click();
  await page.getByRole('list', { name: 'Производственный цех' }).getByRole('link', { name: 'Продажи изделий' }).click();
  const sold = page.getByRole('table', { name: 'Продажи по изделиям' }).getByRole('row').filter({ hasText: 'Лепёшка' });
  await expect(sold).toContainText('100');
  await expect(sold).toContainText('70 000');
  await expect(page.getByRole('table', { name: 'Кому отпускали' })).toContainText('Машина 1');
  await sold.getByRole('button', { name: 'Отпуски: Лепёшка, 1' }).click();
  await expect(page.getByRole('table', { name: 'Отпуски: Лепёшка' })).toContainText('Машина 1');
  await page.getByRole('button', { name: 'За раз в среднем' }).click();
  await expect(page).toHaveURL(/sort=avg/);
  await sold.getByRole('link', { name: 'Лепёшка' }).click();
  await expect(linked).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/analytics\/workshop-sales/);
  await expect(page.getByRole('table', { name: 'Отпуски: Лепёшка' })).toBeVisible();
  await page.goto(`/c/${cid}/workshop/reports`);

  // остатки и левая панель
  await nav.getByRole('link', { name: 'Остатки' }).click();
  await expect(page.getByRole('table', { name: 'Остатки материалов' })).toContainText('820 кг');
  await expect(page.getByRole('table', { name: 'Остатки продукции' })).toContainText('14');
  await expect(page.getByRole('group', { name: 'Склад' }).first()).toContainText('Лепёшечный: материалы');

  // название материала — ссылка на историю закупа
  await page.getByRole('table', { name: 'Остатки материалов' }).getByRole('link', { name: 'Мука' }).click();
  const prices = page.getByRole('dialog', { name: 'Мука: история закупа' });
  await expect(prices).toContainText('220');
  await prices.getByRole('button', { name: 'Закрыть', exact: true }).last().click();
  await expect(page).toHaveURL(/workshop\/balance/);

  // закуп: новая цена видна в истории
  await nav.getByRole('link', { name: 'Закуп' }).click();
  await page.getByRole('button', { name: /Мука/ }).click();
  await expect(page.getByRole('dialog', { name: 'Мука: история закупа' })).toContainText('220');
  await page.keyboard.press('Escape');

  // заявка на завтра
  await nav.getByRole('link', { name: 'Заявки' }).click();
  await page.getByRole('button', { name: '+ Строка заявки' }).click();
  const order = page.getByRole('dialog', { name: 'Новая строка заявки' });
  await order.getByLabel('Изделие').selectOption({ label: 'Лепёшка' });
  await order.getByLabel('Пачек').fill('1000');
  await order.getByRole('button', { name: 'Сохранить' }).click();
  await expect(order).toBeHidden();
  await expect(page.getByRole('region', { name: 'Сколько печь' })).toContainText('29,9 × мешок');
  await expect(page.getByRole('region', { name: 'Сколько печь' })).toContainText('Не хватит материалов: Мука');
});

test('производство на телефоне: вкладка внизу, замес, выход и отпуск — крупные поля; «Оплатит позже» → оплата', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await login(page);
  const cid = await createCompany(page, `Пекарня тел ${Date.now()}`);
  const { project } = await post(page, `/companies/${cid}/projects`, { name: 'Кондитерский', templateKey: 'workshop', templateParams: {} });
  const { workshops } = await (await page.request.get(`/api/v1/companies/${cid}/workshops`)).json();
  await buy(page, cid, workshops[0].warehouseId, [['Мука', 'kg', 100_000, 2_200_000]]);
  const { materials } = await (await page.request.get(`/api/v1/companies/${cid}/workshops/materials`)).json();
  await post(page, `/companies/${cid}/workshops/${project.id}/products`, { name: 'Эклер', packNote: '6 шт', normQty: 20_000, price: 150_000, recipe: [{ itemId: materials[0].itemId, qty: 10_000 }] });

  await page.reload();
  await page.getByRole('navigation', { name: 'Разделы', exact: true }).getByRole('link', { name: 'Производство' }).click();
  await page.getByRole('button', { name: 'Открыть смену' }).click();
  await page.getByRole('button', { name: '+ Замес' }).click();
  const batch = page.getByRole('dialog', { name: 'Новый замес' });
  // 12 мешков — муки не хватит: замес записан, предупреждение на экране
  await batch.getByLabel('Сколько: мешок').fill('12');
  await batch.getByRole('button', { name: 'Записать замес' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Не хватает: Мука 20 кг' })).toBeVisible();
  await page.getByRole('button', { name: '+ Выход' }).click();
  const output = page.getByRole('dialog', { name: 'Выход' });
  const field = output.getByLabel('Эклер, пачка 6 шт');
  expect((await field.boundingBox())!.height).toBeGreaterThanOrEqual(56);
  await field.fill('240');
  await output.getByRole('button', { name: 'Записать выход' }).click();
  await expect(output).toBeHidden();
  await page.getByRole('button', { name: '+ Отпуск' }).click();
  const release = page.getByRole('dialog', { name: 'Новый отпуск' });
  await release.getByLabel('Эклер, остаток 240').fill('10');
  await release.getByText('Оплатит позже').click();
  await release.getByRole('button', { name: 'Отпустить' }).click();
  await expect(release).toBeHidden();
  const moves = page.getByRole('region', { name: 'Отпуск и возврат' });
  await expect(moves).toContainText('Не оплачено');
  await moves.getByRole('button', { name: 'Оплачено: Kaspi' }).click();
  await expect(moves).not.toContainText('Не оплачено');
  // страница не шире экрана
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await ctx.close();
});

test('клуб рядом с цехом: «Склад» на месте, материалов и изделий цеха в его формах нет', async ({ page }) => {
  await login(page);
  const cid = await createCompany(page, `Смешанная ${Date.now()}`);
  const club = (await post(page, `/companies/${cid}/projects`, { name: 'Клуб', templateKey: 'computer-club', templateParams: { pcCount: 10 } })).project.id;
  await post(page, `/companies/${cid}/stock/warehouses`, { projectId: club, name: 'Бар Клуб' });
  await post(page, `/companies/${cid}/stock/items`, { name: 'Кола', unit: 'pcs', salePrice: 50_000 });
  await post(page, `/companies/${cid}/projects`, { name: 'Цех', templateKey: 'workshop', templateParams: {} });
  await post(page, `/companies/${cid}/workshops/materials`, { name: 'Мука', unit: 'kg' });
  await page.goto(`/c/${cid}/log`);
  const tabs = page.getByRole('main').getByRole('navigation').first();
  await expect(tabs.getByRole('link', { name: 'Производство' })).toBeVisible();
  await tabs.getByRole('link', { name: 'Склад' }).click();
  await page.getByRole('navigation', { name: 'Разделы склада' }).getByRole('link', { name: 'Товары' }).click();
  await expect(page.getByRole('main')).toContainText('Кола');
  await expect(page.getByRole('main')).not.toContainText('Мука');
  await page.goto(`/c/${cid}/stock/docs`);
  await page.getByRole('button', { name: '+ Поступление' }).click();
  const doc = page.getByRole('dialog');
  await doc.getByRole('combobox', { name: 'Товар' }).click();
  await expect(page.getByRole('option', { name: /Кола/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /Мука/ })).toHaveCount(0);
});
