import { createApi, type ApiHarness } from './api';

export const T = 100;
export const Q = 1000;

/** «Сейчас» теста по умолчанию — 24.11.2026 06:00 по Алматы. */
export const NOW = '2026-11-24T01:00:00.000Z';

export interface WorkshopWorld {
  h: ApiHarness;
  cid: number;
  /** Лепёшечный цех. */
  pid: number;
  /** Кондитерский цех. */
  pid2: number;
  wh: number;
  wh2: number;
  base: string;
  ws: string;
  stock: string;
  flour: number;
  yeast: number;
  oil: number;
  salt: number;
  /** Лепёшка (33 пачки с мешка, 700 ₸, 2 000 ₸ за мешок, накладные 30 ₸) и Патыр (45, 600 ₸, 3 000 ₸, 25 ₸). */
  bread: number;
  patyr: number;
  post(url: string, body: unknown): Promise<any>;
  get(url: string): Promise<any>;
  /** Закуп: строки [материал, количество (тысячные), сумма (тиыны)]. */
  buy(at: string, lines: [number, number, number][], warehouse?: number): Promise<any>;
  /** Перевести часы. */
  clock(at: string): void;
  /** Смена лепёшечного цеха: открыть и вернуть её адрес. */
  openShift(): Promise<{ id: number; url: string }>;
  shift(url: string): Promise<any>;
  row(url: string, productId: number): Promise<any>;
  /** Выход: строки [изделие, пачек] — по записи на строку, из всех замесов изделия. */
  bake(url: string, list: [number, number][]): Promise<void>;
}

export const breadBody = (w: Pick<WorkshopWorld, 'flour' | 'yeast' | 'oil' | 'salt'>) => ({
  name: 'Лепёшка тандырная',
  packNote: '10 шт',
  normQty: 33 * Q,
  toleranceBp: 500,
  wage: 2_000 * T,
  overhead: { kind: 'amount', value: 30 * T },
  price: 700 * T,
  recipe: [
    { itemId: w.flour, qty: 50 * Q },
    { itemId: w.yeast, qty: 550 },
    { itemId: w.oil, qty: 1100 },
    { itemId: w.salt, qty: 800 },
  ],
});

/** Пекарня: два цеха, материалы с закупом 20.11, два изделия лепёшечного цеха (числа — как в макете). */
export async function workshopWorld(now = NOW): Promise<WorkshopWorld> {
  let t = now;
  const h = await createApi(() => new Date(t));
  await h.t.q("UPDATE sessions SET remember = true, expires_at = '2099-01-01T00:00:00.000Z'"); // часы переводятся на сутки вперёд
  const cid = await h.company('Пекарня');
  const base = `/api/v1/companies/${cid}`;
  const post = async (url: string, body: unknown) => {
    const res = await h.req('POST', url, body);
    if (res.statusCode >= 300) throw new Error(`POST ${url}: ${res.statusCode} ${res.body}`);
    return res.json();
  };
  const get = async (url: string) => {
    const res = await h.req('GET', url);
    if (res.statusCode >= 300) throw new Error(`GET ${url}: ${res.statusCode} ${res.body}`);
    return res.json();
  };
  const project = async (name: string) => (await post(`${base}/projects`, { name, templateKey: 'workshop', templateParams: {} })).project.id as number;
  const pid = await project('Лепёшечный');
  const pid2 = await project('Кондитерский');
  const ws = `${base}/workshops`;
  const list = (await get(ws)).workshops as { projectId: number; warehouseId: number }[];
  const wh = list.find((x) => x.projectId === pid)!.warehouseId;
  const wh2 = list.find((x) => x.projectId === pid2)!.warehouseId;
  const material = async (name: string, unit: string) => (await post(`${ws}/materials`, { name, unit })).material.itemId as number;
  const m = { flour: await material('Мука', 'kg'), yeast: await material('Дрожжи', 'kg'), oil: await material('Масло', 'l'), salt: await material('Соль', 'kg') };
  const stock = `${base}/stock`;
  const buy = async (at: string, lines: [number, number, number][], warehouse = wh) =>
    (await post(`${stock}/docs`, { type: 'receipt', at, warehouseId: warehouse, lines: lines.map(([itemId, qty, amount]) => ({ itemId, qty, amount })) })).doc;
  await buy('2026-11-20T06:00:00.000Z', [
    [m.flour, 1000 * Q, 220_000 * T],
    [m.yeast, 20 * Q, 36_000 * T],
    [m.oil, 50 * Q, 39_000 * T],
    [m.salt, 50 * Q, 4_500 * T],
  ]);
  const bread = (await post(`${ws}/${pid}/products`, breadBody(m))).product.itemId as number;
  const patyr = (
    await post(`${ws}/${pid}/products`, {
      name: 'Патыр',
      packNote: '5 шт',
      normQty: 45 * Q,
      wage: 3_000 * T,
      overhead: { kind: 'amount', value: 25 * T },
      price: 600 * T,
      recipe: [
        { itemId: m.flour, qty: 60 * Q },
        { itemId: m.oil, qty: 500 },
        { itemId: m.yeast, qty: 200 },
      ],
    })
  ).product.itemId as number;
  const openShift = async () => {
    const id = (await post(`${ws}/${pid}/shifts`, {})).shift.id as number;
    return { id, url: `${ws}/${pid}/shifts/${id}` };
  };
  const shift = async (url: string) => (await get(url)).shift;
  const row = async (url: string, productId: number) => (await shift(url)).rows.find((r: any) => r.productId === productId);
  const bake = async (url: string, list: [number, number][]) => {
    for (const [productId, n] of list) await post(`${url}/outputs`, { productId, packs: n * Q });
  };
  const clock = (at: string) => {
    t = at;
  };
  return { clock, openShift, shift, row, bake, h, cid, pid, pid2, wh, wh2, base, ws, stock, ...m, bread, patyr, post, get, buy };
}
