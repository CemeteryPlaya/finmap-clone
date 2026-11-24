import { useRef, useState, type FormEvent } from 'react';
import { Link, useOutletContext } from 'react-router';
import { formatMoney, MONEY_SCREEN } from '../../../shared/money';
import { formatBp } from '../../../shared/percent';
import { qtyInputText, QTY_SCALE, STOCK_UNITS, UNIT_LABELS, type StockUnit } from '../../../shared/stock-qty';
import { batchMaterials, materialCost, overheadOf, packCost, priceForMargin, SHARE_KEYS, SHARE_LABELS, shares, taxOf, wageOf, type PriceOf, type ShareKey } from '../../../shared/workshop/cost';
import type { MaterialDto, ProductDto } from '../../../shared/workshop/types';
import { Field } from '../../components/Field';
import { Modal } from '../../components/Modal';
import { Pending, StaleNotice } from '../../components/QueryState';
import { NumberInput } from '../../components/stock/NumberInput';
import { alertClass, btnIcon, btnPrimary, btnSecondary, btnSmall, inputClass, noticeClass, phoneFullScreenModal } from '../../components/ui';
import { linkClass, useLinkedItem } from '../../components/workshop/ItemLink';
import { api, ApiError } from '../../lib/api';
import { amountInputText } from '../../lib/journal-format';
import { buildProduct, invalidateWorkshop, parseMoney, parsePacks, parsePercent, shareText, unitOf, useMaterials, useProducts, workshopRequest, type ProductDraft } from '../../lib/workshop';
import type { WorkshopOutletContext } from './WorkshopPage';

const SHARE_COLORS: Record<ShareKey, string> = { materials: 'bg-chart-1', wage: 'bg-chart-7', overhead: 'bg-chart-other', tax: 'bg-chart-4', margin: 'bg-income' };

/** «Изделия и материалы» (макет 4, §8): карточки изделий цеха и общий список материалов. */
export function ProductsTab() {
  const { company, workshop, readOnly } = useOutletContext<WorkshopOutletContext>();
  const products = useProducts(company.id, workshop.projectId);
  const materials = useMaterials(company.id);
  const [editing, setEditing] = useState<{ id: number | null; key: number } | null>(null);
  const [adding, setAdding] = useState<{ material: MaterialDto | null; key: number } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const link = useLinkedItem();
  if (!products.data || !materials.data) return <Pending queries={[products, materials]} />;
  const money = (v: number) => formatMoney(v, company.baseCurrency, MONEY_SCREEN);
  const list = products.data.filter((p) => showArchived || !p.archivedAt);
  const mats = materials.data.filter((m) => showArchived || !m.archivedAt);
  const linked = products.data.find((p) => p.itemId === link.itemId) ?? null;
  const archived = [...products.data, ...materials.data].some((x) => x.archivedAt);
  const edit = (id: number | null) => setEditing({ id, key: (editing?.key ?? 0) + 1 });
  const editMaterial = (material: MaterialDto | null) => setAdding({ material, key: (adding?.key ?? 0) + 1 });
  const row = 'flex min-h-14 w-full flex-wrap items-center gap-x-4 gap-y-1 border-b border-field px-2 py-2 text-left hover:bg-field/60 focus-visible:outline-2 focus-visible:outline-focus';

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <StaleNotice queries={[products, materials]} />
      <section aria-labelledby="products-title">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 id="products-title" className="text-lg font-semibold">
            Изделия
          </h2>
          {!readOnly && (
            <button type="button" aria-haspopup="dialog" onClick={() => edit(null)} className={`${btnPrimary} min-h-11`}>
              + Изделие
            </button>
          )}
          {archived && (
            <label className="ml-auto flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="size-[18px] accent-income" />
              Показывать архив
            </label>
          )}
        </div>
        {list.length === 0 ? (
          <p className={noticeClass}>Изделий пока нет. Сначала добавьте материалы, затем изделие с составом.</p>
        ) : (
          <ul aria-label="Изделия">
            {list.map((p) => (
              <li key={p.itemId}>
                <button type="button" aria-haspopup="dialog" onClick={() => edit(p.itemId)} className={row}>
                  <span className="min-w-0 flex-1 basis-40">
                    <strong>{p.name}</strong>
                    <span className="block text-sm text-muted">
                      {[p.packNote && `пачка ${p.packNote}`, p.archivedAt && 'в архиве', p.recipe.length === 0 && 'нет рецептуры', p.missing.length > 0 && 'не у всех материалов есть цена'].filter(Boolean).join(', ')}
                    </span>
                  </span>
                  <span className="text-right tabular-nums">
                    {money(p.price)}
                    {p.plan && (
                      <span className="block text-sm text-muted">
                        себестоимость {money(p.price - p.plan.margin)}, маржа {shareText(p.shares?.margin)}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="materials-title">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 id="materials-title" className="text-lg font-semibold">
            Материалы
          </h2>
          {!readOnly && (
            <button type="button" aria-haspopup="dialog" onClick={() => editMaterial(null)} className={`${btnSecondary} min-h-11`}>
              + Материал
            </button>
          )}
          <span className="text-sm text-muted">Общие для всех цехов компании</span>
        </div>
        {mats.length === 0 ? (
          <p className="text-muted">Материалов пока нет.</p>
        ) : (
          <ul aria-label="Материалы">
            {mats.map((m) => (
              <li key={m.itemId}>
                <button type="button" aria-haspopup="dialog" disabled={readOnly} onClick={() => editMaterial(m)} className={row}>
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {m.name}
                    {m.archivedAt && <span className="ml-2 text-sm text-muted">в архиве</span>}
                  </span>
                  <span className="text-muted tabular-nums">{m.last ? `${money(unitOf(m.last))} / ${UNIT_LABELS[m.unit]}` : 'нет цены'}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {editing && (
        <ProductEditor
          key={editing.key}
          product={editing.id === null ? null : (products.data.find((p) => p.itemId === editing.id) ?? null)}
          materials={materials.data}
          onClose={() => setEditing(null)}
        />
      )}
      {/* карточка по ссылке `?item=`; закрытие возвращает туда, откуда пришли */}
      {linked && !editing && <ProductEditor key={`link-${linked.itemId}`} product={linked} materials={materials.data} onClose={link.close} />}
      {adding && <MaterialDialog key={adding.key} material={adding.material} onClose={() => setAdding(null)} />}
    </div>
  );
}

/** Архив товара — готовым маршрутом склада. */
async function toggleArchive(companyId: number, itemId: number, archived: boolean): Promise<void> {
  await api(`/companies/${companyId}/stock/items/${itemId}/${archived ? 'unarchive' : 'archive'}`, { method: 'POST' });
  await invalidateWorkshop(companyId);
}

function MaterialDialog(props: { material: MaterialDto | null; onClose: () => void }) {
  const { company } = useOutletContext<WorkshopOutletContext>();
  const [open, setOpen] = useState(true);
  const [name, setName] = useState(props.material?.name ?? '');
  const [unit, setUnit] = useState<StockUnit>(props.material?.unit ?? 'kg');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await fn();
      setOpen(false);
    } catch (e) {
      setError(e instanceof ApiError ? (Object.values(e.fields ?? {})[0] ?? e.message) : 'Ошибка сервера');
    } finally {
      setPending(false);
    }
  };
  const m = props.material;
  const save = async () => {
    if (!m) return void (await workshopRequest(company.id, '/materials', 'POST', { name, unit }));
    await api(`/companies/${company.id}/stock/items/${m.itemId}`, { method: 'PATCH', body: { name, unit } });
    await invalidateWorkshop(company.id);
  };
  return (
    <Modal open={open} title={m ? 'Материал' : 'Новый материал'} onClose={props.onClose} className="max-w-md">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() === '') return setError('Введите название');
          void run(save);
        }}
        className="grid gap-4"
      >
        <Field label="Название">{(c) => <input {...c} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} className={inputClass} />}</Field>
        <Field label="Единица" hint="В штуках и упаковках списывается целыми">
          {(c) => (
            <select {...c} value={unit} onChange={(e) => setUnit(e.target.value as StockUnit)} className={inputClass}>
              {STOCK_UNITS.map((u) => (
                <option key={u} value={u}>
                  {UNIT_LABELS[u]}
                </option>
              ))}
            </select>
          )}
        </Field>
        {error && (
          <p role="alert" className={`${alertClass} mb-0`}>
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} className={btnPrimary}>
            Сохранить
          </button>
          {m && (
            <button type="button" disabled={pending} onClick={() => void run(() => toggleArchive(company.id, m.itemId, m.archivedAt !== null))} className={btnSecondary}>
              {m.archivedAt ? 'Вернуть из архива' : 'В архив'}
            </button>
          )}
          <button type="button" onClick={() => setOpen(false)} className={btnSecondary}>
            Отмена
          </button>
        </div>
      </form>
    </Modal>
  );
}

const moneyText = (v: number) => (v === 0 ? '' : amountInputText(v, 2));

function draftOf(p: ProductDto | null): ProductDraft {
  return {
    name: p?.name ?? '',
    packNote: p?.packNote ?? '',
    baseLabel: p?.baseLabel ?? 'мешок',
    norm: p ? String(p.normQty / QTY_SCALE) : '',
    tolerance: p && p.toleranceBp > 0 ? formatBp(p.toleranceBp) : '',
    wage: p ? moneyText(p.wage) : '',
    overheadKind: p?.overhead.kind ?? 'amount',
    overhead: !p || p.overhead.value === 0 ? '' : p.overhead.kind === 'percent' ? formatBp(p.overhead.value) : moneyText(p.overhead.value),
    price: p ? moneyText(p.price) : '',
    recipe: p && p.recipe.length > 0 ? p.recipe.map((l, key) => ({ key, itemId: l.itemId, qty: qtyInputText(l.qty) })) : [{ key: 0, itemId: null, qty: '' }],
    target: Object.fromEntries(SHARE_KEYS.map((k) => [k, p?.target ? formatBp(p.target[k]) : ''])) as Record<ShareKey, string>,
  };
}

/** Карточка изделия: состав на мешок, норма, ставка, накладные, цена; доли цены — факт и цель; подбор цены под маржу. */
function ProductEditor(props: { product: ProductDto | null; materials: MaterialDto[]; onClose: () => void }) {
  const { company, workshop, readOnly } = useOutletContext<WorkshopOutletContext>();
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState(() => draftOf(props.product));
  const [margin, setMargin] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const nextKey = useRef(draft.recipe.length);
  const p = props.product;
  const set = (patch: Partial<ProductDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const setLine = (key: number, patch: Partial<ProductDraft['recipe'][number]>) => set({ recipe: draft.recipe.map((l) => (l.key === key ? { ...l, ...patch } : l)) });
  const byId = new Map(props.materials.map((m) => [m.itemId, m]));
  const money = (v: number) => formatMoney(v, company.baseCurrency, MONEY_SCREEN);

  // живой расчёт: то же, что сервер посчитает по этой карточке
  const built = buildProduct(draft, (id) => byId.get(id)?.unit ?? 'kg');
  const live = (() => {
    const norm = parsePacks(draft.norm);
    const wage = parseMoney(draft.wage);
    const price = parseMoney(draft.price);
    const over = draft.overheadKind === 'percent' ? parsePercent(draft.overhead) : parseMoney(draft.overhead);
    if (!norm.ok || !wage.ok || !price.ok || !over.ok) return null;
    const recipe = built.body?.recipe ?? (p?.recipe ?? []).map((l) => ({ itemId: l.itemId, qty: l.qty }));
    const prices = new Map<number, PriceOf>(recipe.flatMap((l) => (byId.get(l.itemId)?.last ? [[l.itemId, byId.get(l.itemId)!.last!] as const] : [])));
    const { total } = batchMaterials(recipe, QTY_SCALE, prices);
    const overhead = { kind: draft.overheadKind, value: over.value };
    const pack = packCost({ materials: total, wage: wageOf(wage.value, QTY_SCALE), overhead: overheadOf(overhead, price.value, norm.value), tax: taxOf(price.value, norm.value, workshop.settings.taxBp) }, norm.value, price.value);
    return { total, pack, overhead, recipe };
  })();
  const pack = live?.pack ?? null;
  const part = pack ? shares(pack) : null;
  const wanted = parsePercent(margin);
  const suggested = pack && live && margin.trim() !== '' && wanted.ok ? priceForMargin({ materials: pack.materials, wage: pack.wage, overhead: live.overhead, taxBp: workshop.settings.taxBp, marginBp: wanted.value }) : undefined;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || readOnly) return;
    setErrors(built.errors);
    setMessage(null);
    if (!built.body) return;
    setPending(true);
    try {
      await workshopRequest(company.id, `/${workshop.projectId}/products${p ? `/${p.itemId}` : ''}`, p ? 'PATCH' : 'POST', { ...built.body, ...(p ? { version: p.version } : {}) });
      setOpen(false);
    } catch (err) {
      const apiError = err instanceof ApiError ? err : null;
      setErrors(apiError?.fields ?? {});
      setMessage(apiError?.message ?? 'Ошибка сервера');
    } finally {
      setPending(false);
    }
  };
  const archive = async () => {
    if (!p || pending) return;
    setPending(true);
    try {
      await toggleArchive(company.id, p.itemId, p.archivedAt !== null);
      setOpen(false);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Ошибка сервера');
    } finally {
      setPending(false);
    }
  };
  const base = draft.baseLabel.trim() || 'мешок';
  const text = (key: 'name' | 'packNote' | 'baseLabel', label: string, hint?: string, max = 100) => (
    <Field label={label} error={errors[key]} hint={hint}>
      {(c) => <input {...c} value={draft[key]} maxLength={max} onChange={(e) => set({ [key]: e.target.value })} className={inputClass} />}
    </Field>
  );
  const number = (key: 'norm' | 'tolerance' | 'wage' | 'price', label: string, hint?: string, serverKey?: string) => (
    <Field label={label} error={errors[key] ?? (serverKey ? errors[serverKey] : undefined)} hint={hint}>
      {(c) => <NumberInput {...c} value={draft[key]} onChange={(v) => set({ [key]: v })} className={inputClass} />}
    </Field>
  );

  return (
    <Modal open={open} title={p ? p.name : 'Новое изделие'} onClose={props.onClose} className={`max-w-5xl ${phoneFullScreenModal}`} phoneFullScreen>
      <form noValidate onSubmit={(e) => void onSubmit(e)} className="p-1">
        <fieldset disabled={pending || readOnly} className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-5 lg:grid-cols-2">
          <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-4">
            {text('name', 'Название')}
            <div className="grid gap-4 sm:grid-cols-2">
              {text('packNote', 'В пачке', 'Например: 10 шт, 500 г', 60)}
              {text('baseLabel', 'Считаем замесы', 'мешок, замес, противень', 20)}
            </div>
            <div>
              <h3 className="mb-2 font-semibold">Состав на 1 {base}</h3>
              <div className="grid gap-2">
                {draft.recipe.map((l, i) => {
                  const m = l.itemId === null ? null : (byId.get(l.itemId) ?? null);
                  const line = live?.recipe.find((r) => r.itemId === l.itemId);
                  return (
                    <div key={l.key} className="grid grid-cols-[minmax(0,1fr)_6rem_auto] items-start gap-2">
                      <Field label={`Материал ${i + 1}`} error={errors[`recipe.${i}.itemId`]}>
                        {(c) => (
                          <select {...c} value={l.itemId ?? ''} onChange={(e) => setLine(l.key, { itemId: e.target.value === '' ? null : Number(e.target.value) })} className={inputClass}>
                            <option value="">Выберите</option>
                            {props.materials
                              .filter((x) => !x.archivedAt || x.itemId === l.itemId)
                              .map((x) => (
                                <option key={x.itemId} value={x.itemId}>
                                  {x.name}
                                </option>
                              ))}
                          </select>
                        )}
                      </Field>
                      <Field
                        label={m ? `Кол-во, ${UNIT_LABELS[m.unit]}` : 'Кол-во'}
                        error={errors[`recipe.${i}.qty`]}
                        hint={m && line ? (m.last ? money(materialCost(line.qty, m.last)) : 'нет цены') : undefined}
                      >
                        {(c) => <NumberInput {...c} value={l.qty} onChange={(qty) => setLine(l.key, { qty })} className={inputClass} />}
                      </Field>
                      <button type="button" aria-label={`Убрать материал ${i + 1}`} disabled={draft.recipe.length === 1} onClick={() => set({ recipe: draft.recipe.filter((x) => x.key !== l.key) })} className={`${btnIcon} mt-6 min-h-11 min-w-11`}>
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
              {errors.recipe && <p className="mt-1 text-sm text-expense-strong">{errors.recipe}</p>}
              <div className="mt-2 flex items-center justify-between gap-3">
                <button type="button" onClick={() => set({ recipe: [...draft.recipe, { key: nextKey.current++, itemId: null, qty: '' }] })} className={`${btnSmall} min-h-11`}>
                  + Материал
                </button>
                {live && <span className="font-semibold tabular-nums">Итого {money(live.total)}</span>}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {number('norm', `Норма пачек на 1 ${base}`, undefined, 'normQty')}
              {number('tolerance', 'Допуск, %', 'Расхождение больше — красным', 'toleranceBp')}
              {number('wage', `Зарплата за 1 ${base}, ₸`)}
              {number('price', 'Цена продажи пачки, ₸', 'Действует с сегодняшнего дня')}
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-4">
              <Field label="Накладные">
                {(c) => (
                  <select {...c} value={draft.overheadKind} onChange={(e) => set({ overheadKind: e.target.value as 'percent' | 'amount', overhead: '' })} className={inputClass}>
                    <option value="amount">₸ на пачку</option>
                    <option value="percent">% от цены</option>
                  </select>
                )}
              </Field>
              <Field label={draft.overheadKind === 'percent' ? 'Процент' : 'Сумма на пачку'} error={errors.overhead}>
                {(c) => <NumberInput {...c} value={draft.overhead} onChange={(v) => set({ overhead: v })} className={inputClass} />}
              </Field>
            </div>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-4">
            <h3 className="font-semibold">Из чего складывается цена {pack ? money(pack.price) : ''}</h3>
            {part && SHARE_KEYS.every((k) => part[k] >= 0) && (
              <div aria-hidden="true" className="flex h-8 gap-0.5 overflow-hidden rounded-lg">
                {SHARE_KEYS.map((k) => (
                  <div key={k} className={SHARE_COLORS[k]} style={{ flexGrow: part[k], flexBasis: 0 }} />
                ))}
              </div>
            )}
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-field text-xs text-muted">
                  <th scope="col" className="py-2 text-left font-semibold">
                    На пачку
                  </th>
                  <th scope="col" className="py-2 text-right font-semibold">
                    Сумма
                  </th>
                  <th scope="col" className="py-2 text-right font-semibold">
                    План
                  </th>
                  <th scope="col" className="w-24 py-2 pl-3 text-right font-semibold">
                    Цель, %
                  </th>
                </tr>
              </thead>
              <tbody>
                {SHARE_KEYS.map((k) => (
                  <tr key={k} className={`border-b border-field ${k === 'margin' ? 'font-bold' : ''}`}>
                    <th scope="row" className="py-2 text-left font-[inherit]">
                      <span aria-hidden="true" className={`mr-2 inline-block size-2.5 rounded-sm ${SHARE_COLORS[k]}`} />
                      {SHARE_LABELS[k]}
                    </th>
                    <td className="py-2 text-right tabular-nums">{pack ? money(pack[k]) : '—'}</td>
                    <td className="py-2 text-right tabular-nums">{shareText(part?.[k])}</td>
                    <td className="py-2 pl-3">
                      <NumberInput aria-label={`Цель: ${SHARE_LABELS[k]}, %`} value={draft.target[k]} onChange={(v) => set({ target: { ...draft.target, [k]: v } })} className="w-full rounded-lg bg-field px-2 py-2 text-right outline-none focus:ring-2 focus:ring-focus" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {errors.target && (
              <p role="alert" className="text-sm text-expense-strong">
                {errors.target}
              </p>
            )}
            <div className="rounded-2xl bg-income-soft p-4">
              <p className="mb-2 font-semibold">Подобрать цену</p>
              <div className="flex flex-wrap items-end gap-4">
                <Field label="Хочу маржу, %" className="w-32">
                  {(c) => <NumberInput {...c} value={margin} onChange={setMargin} className={`${inputClass} bg-card!`} />}
                </Field>
                <p role="status" className="pb-2">
                  {suggested === undefined ? (
                    <span className="text-muted">Введите процент</span>
                  ) : suggested === null ? (
                    'Такая маржа недостижима'
                  ) : (
                    <>
                      Нужна цена <strong className="text-xl tabular-nums">{money(suggested)}</strong>
                    </>
                  )}
                </p>
                {typeof suggested === 'number' && (
                  <button type="button" onClick={() => set({ price: amountInputText(Math.ceil(suggested / 100) * 100, 2) })} className={`${btnSmall} mb-1 min-h-11 bg-card!`}>
                    Подставить
                  </button>
                )}
              </div>
            </div>
            {p && (
              <p className="text-sm text-muted">
                План — по рецептуре и последним ценам. Факт по сменам — во вкладке «Отчёты».
              </p>
            )}
          </div>
        </fieldset>
        {p && (
          <p className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {company.role !== 'no_analytics' && (
              <Link to={`/c/${company.id}/analytics/workshop-sales?workshop=${workshop.projectId}&product=${p.itemId}`} className={linkClass}>
                Продажи изделия
              </Link>
            )}
          </p>
        )}
        {message && (
          <p role="alert" className={`${alertClass} mt-4 mb-0`}>
            {message}
          </p>
        )}
        <div className="mt-5 flex flex-wrap gap-2">
          {!readOnly && (
            <button type="submit" disabled={pending} className={`${btnPrimary} min-h-12`}>
              Сохранить
            </button>
          )}
          {p && !readOnly && (
            <button type="button" disabled={pending} onClick={() => void archive()} className={`${btnSecondary} min-h-12`}>
              {p.archivedAt ? 'Вернуть из архива' : 'В архив'}
            </button>
          )}
          <button type="button" onClick={() => setOpen(false)} className={`${btnSecondary} min-h-12`}>
            {readOnly ? 'Закрыть' : 'Отмена'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
