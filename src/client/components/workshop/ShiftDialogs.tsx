import { useState, type FormEvent, type ReactNode } from 'react';
import { formatMoney, MONEY_SCREEN } from '../../../shared/money';
import { formatQty, qtyInputText, QTY_SCALE, UNIT_LABELS } from '../../../shared/stock-qty';
import { WORKSHOP_PAYMENT_LABELS, WORKSHOP_RETURN_LABELS, type WorkshopMoveInput, type WorkshopPayment } from '../../../shared/schemas/workshop';
import { addDays, timeOfDay } from '../../../shared/dates';
import { deviationBp, normOf, outOfTolerance, replacementDefault } from '../../../shared/workshop/shift';
import type { BatchDto, MaterialDto, MoveDto, OutputEntryDto, ProductDto, ShiftDto, ShiftRowDto, ShortageDto } from '../../../shared/workshop/types';
import { ApiError } from '../../lib/api';
import type { Company } from '../../lib/queries';
import { batchLinesCost, buildBatchLines, buildRelease, deviationText, packsText, parseBases, parseMoney, parsePacks, parsePositiveMoney, parseUnitQty, releaseTotal, rescaleLines, templateLines, useSettlement, workshopRequest, type BatchLine, type ReleaseLine } from '../../lib/workshop';
import { DateField } from '../DateField';
import { Field } from '../Field';
import { Modal } from '../Modal';
import { NumberInput } from '../stock/NumberInput';
import { alertClass, btnDanger, btnPrimary, btnSecondary, inputClass, noticeClass, phoneFullScreenModal } from '../ui';

/** Крупное поле для ночной смены: число видно издалека, цель касания 56 px. */
const bigInput = `${inputClass} min-h-14 text-2xl font-bold tabular-nums`;
const modalClass = `max-w-lg ${phoneFullScreenModal}`;

export interface ShiftDialogProps {
  company: Company;
  workshopId: number;
  shift: ShiftDto;
  onClose: () => void;
  onDone: (message?: string | null) => void;
}

const url = (p: ShiftDialogProps) => `/${p.workshopId}/shifts/${p.shift.id}`;

/** Запрос окна: одна отправка за раз, ошибка — в окне, успех закрывает его. */
function useSubmit(p: Pick<ShiftDialogProps, 'onDone'>) {
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const run = async (fn: () => Promise<string | null | void>) => {
    if (pending) return;
    setPending(true);
    setError(null);
    setFields({});
    try {
      const message = await fn();
      p.onDone(message ?? null);
      setOpen(false);
    } catch (e) {
      const api = e instanceof ApiError ? e : null;
      setFields(api?.fields ?? {});
      setError(api?.message ?? 'Ошибка сервера');
    } finally {
      setPending(false);
    }
  };
  return { open, setOpen, pending, error, setError, fields, run };
}

function Frame(props: { title: string; s: ReturnType<typeof useSubmit>; onClose: () => void; onSubmit: () => void; submit: string; danger?: ReactNode; children: ReactNode }) {
  const { s } = props;
  return (
    <Modal open={s.open} title={props.title} onClose={props.onClose} className={modalClass} phoneFullScreen>
      <form
        noValidate
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          props.onSubmit();
        }}
        className="grid grid-cols-[minmax(0,1fr)] gap-4 p-1"
      >
        {props.children}
        {s.error && (
          <p role="alert" className={`${alertClass} mb-0`}>
            {s.error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={s.pending} className={`${btnPrimary} min-h-12 flex-1`}>
            {props.submit}
          </button>
          {props.danger}
          <button type="button" onClick={() => s.setOpen(false)} className={`${btnSecondary} min-h-12`}>
            Отмена
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function shortageText(list: readonly ShortageDto[]): string | null {
  return list.length === 0 ? null : `Не хватает: ${list.map((s) => `${s.name} ${formatQty(s.qty)} ${UNIT_LABELS[s.unit]}`).join(', ')}. Замес записан — оформите закуп.`;
}

const rowRemove = 'mt-6 grid h-14 w-11 shrink-0 place-items-center self-start rounded-xl bg-field text-xl text-muted hover:text-ink';

/** «+ Замес» и правка замеса: изделие и сколько каких материалов ушло; рецептура — шаблон, который можно менять. */
export function BatchDialog(p: ShiftDialogProps & { products: ProductDto[]; materials: MaterialDto[]; batch: BatchDto | null }) {
  const s = useSubmit(p);
  const usable = p.products.filter((x) => !x.archivedAt || x.itemId === p.batch?.productId);
  const only = usable.length === 1 ? usable[0]! : null;
  const [productId, setProductId] = useState<number | null>(p.batch?.productId ?? only?.itemId ?? null);
  const [bases, setBases] = useState(p.batch && p.batch.bases > 0 ? qtyInputText(p.batch.bases) : '');
  const [lines, setLines] = useState<BatchLine[]>(() =>
    p.batch ? p.batch.lines.map((l, key) => ({ key, itemId: l.itemId, qty: qtyInputText(l.qty), touched: true })) : only && only.recipe.length > 0 ? templateLines(only.recipe, null) : [{ key: 0, itemId: null, qty: '', touched: false }],
  );
  const [local, setLocal] = useState<Record<string, string>>({});
  const product = p.products.find((x) => x.itemId === productId);
  const recipe = product?.recipe ?? [];
  const parsed = bases.trim() === '' ? null : parseBases(bases);
  const basesValue = parsed?.ok ? parsed.value : null;
  const label = product?.baseLabel ?? 'мешок';
  const nextKey = Math.max(-1, ...lines.map((l) => l.key)) + 1;
  const unitOf = (id: number) => p.materials.find((m) => m.itemId === id)?.unit ?? p.batch?.lines.find((l) => l.itemId === id)?.unit ?? 'kg';
  const patch = (key: number, v: Partial<BatchLine>) => setLines((list) => list.map((l) => (l.key === key ? { ...l, ...v } : l)));
  const pick = (id: number | null) => {
    setProductId(id);
    // шаблон встаёт сам, пока руками ничего не введено
    const own = p.products.find((x) => x.itemId === id)?.recipe ?? [];
    if (!lines.some((l) => l.touched)) setLines(own.length > 0 ? templateLines(own, basesValue, nextKey) : [{ key: nextKey, itemId: null, qty: '', touched: false }]);
  };
  const options = (current: number | null) => p.materials.filter((m) => m.itemId === current || (!m.archivedAt && !lines.some((l) => l.itemId === m.itemId)));
  const cost = batchLinesCost(lines, p.materials);
  const submit = () => {
    const built = buildBatchLines(lines, unitOf);
    const errors: Record<string, string> = { ...built.errors };
    if (productId === null) errors.productId = 'Выберите изделие';
    if (parsed && !parsed.ok) errors.bases = parsed.error;
    setLocal(errors);
    if (Object.keys(errors).length > 0) return;
    if (built.lines.length === 0) return s.setError('Укажите, сколько материалов ушло');
    const body = { productId, bases: basesValue ?? 0, lines: built.lines };
    void s.run(async () => {
      const out = await workshopRequest<{ shortage: ShortageDto[] }>(p.company.id, `${url(p)}/batches${p.batch ? `/${p.batch.id}` : ''}`, p.batch ? 'PATCH' : 'POST', body);
      return shortageText(out.shortage);
    });
  };
  const remove = () => void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/batches/${p.batch!.id}`, 'DELETE')));
  const packs = product && basesValue !== null ? Math.round(normOf(product.normQty, basesValue) / QTY_SCALE) * QTY_SCALE : null;
  return (
    <Frame
      title={p.batch ? 'Замес' : 'Новый замес'}
      s={s}
      onClose={p.onClose}
      onSubmit={submit}
      submit={p.batch ? 'Сохранить' : 'Записать замес'}
      danger={
        p.batch && (
          <button type="button" disabled={s.pending} onClick={remove} className={`${btnDanger} min-h-12`}>
            Удалить
          </button>
        )
      }
    >
      {usable.length === 0 && <p className={`${noticeClass} mb-0`}>Изделий пока нет — добавьте их во вкладке «Изделия и материалы».</p>}
      <Field label="Изделие" error={local.productId}>
        {(c) => (
          <select {...c} value={productId ?? ''} onChange={(e) => pick(e.target.value === '' ? null : Number(e.target.value))} className={`${inputClass} min-h-14`}>
            <option value="">Выберите</option>
            {usable.map((x) => (
              <option key={x.itemId} value={x.itemId}>
                {x.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field
        label={`Сколько: ${label} (необязательно)`}
        error={local.bases ?? s.fields.bases}
        hint={packs === null ? 'Если указать — количества подставятся по рецептуре' : `Выйдет около ${formatQty(packs)} ${packsText(packs)}`}
      >
        {(c) => (
          <NumberInput
            {...c}
            value={bases}
            onChange={(v) => {
              setBases(v);
              const n = v.trim() === '' ? null : parseBases(v);
              if (n === null || n.ok) setLines((list) => rescaleLines(list, recipe, n?.ok ? n.value : null));
            }}
            className={`${inputClass} min-h-12 tabular-nums`}
          />
        )}
      </Field>
      <fieldset className="grid gap-3">
        <legend className="mb-2 font-semibold">Ушло материалов</legend>
        {lines.map((l, i) => {
          const m = p.materials.find((x) => x.itemId === l.itemId);
          const unit = l.itemId === null ? null : UNIT_LABELS[unitOf(l.itemId)];
          return (
            <div key={l.key} className="grid grid-cols-[minmax(0,1fr)_6.5rem_2.75rem] gap-2">
              <Field label={`Материал ${i + 1}`} error={local[`${l.key}.item`] ?? s.fields[`lines.${i}.itemId`]} hint={m && m.last === null ? 'нет цены закупа' : undefined}>
                {(c) => (
                  <select {...c} value={l.itemId ?? ''} onChange={(e) => patch(l.key, { itemId: e.target.value === '' ? null : Number(e.target.value), touched: true })} className={`${inputClass} min-h-14`}>
                    <option value="">Выберите</option>
                    {options(l.itemId).map((x) => (
                      <option key={x.itemId} value={x.itemId}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label={unit ? `Сколько, ${unit}` : 'Сколько'} error={local[`${l.key}.qty`] ?? s.fields[`lines.${i}.qty`]}>
                {(c) => <NumberInput {...c} value={l.qty} onChange={(qty) => patch(l.key, { qty, touched: true })} className={`${inputClass} min-h-14 text-lg font-bold tabular-nums`} />}
              </Field>
              <button type="button" aria-label={`Убрать материал ${i + 1}`} onClick={() => setLines((list) => list.filter((x) => x.key !== l.key))} className={rowRemove}>
                ×
              </button>
            </div>
          );
        })}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setLines((list) => [...list, { key: nextKey, itemId: null, qty: '', touched: false }])} className={`${btnSecondary} min-h-11`}>
            + Материал
          </button>
          {recipe.length > 0 && (
            <button type="button" onClick={() => setLines(templateLines(recipe, basesValue, nextKey))} className={`${btnSecondary} min-h-11`}>
              Заполнить по шаблону
            </button>
          )}
        </div>
      </fieldset>
      <p className="flex justify-between rounded-xl bg-field px-4 py-3">
        <span>Материалов на</span>
        <strong className="tabular-nums">{formatMoney(cost, p.company.baseCurrency, MONEY_SCREEN)}</strong>
      </p>
    </Frame>
  );
}

/** Состав замеса коротко: «Мука 180 кг, Соль 2,9 кг и ещё 2». */
export function batchText(b: BatchDto, max = 2): string {
  const shown = b.lines.slice(0, max).map((l) => `${l.name} ${formatQty(l.qty)} ${UNIT_LABELS[l.unit]}`);
  return b.lines.length > max ? `${shown.join(', ')} и ещё ${b.lines.length - max}` : shown.join(', ');
}

/** «+ Выход» и правка записи: выбирают замес — расход материалов из него — и пишут пачки. */
export function OutputDialog(p: ShiftDialogProps & { entry: OutputEntryDto | null; timeZone: string }) {
  const s = useSubmit(p);
  const name = (id: number) => p.shift.rows.find((r) => r.productId === id)?.name ?? '';
  const many = p.shift.rows.filter((r) => r.batches > 1);
  const firstFree = p.shift.batches.find((b) => b.packs === null) ?? (p.shift.batches.length === 1 ? p.shift.batches[0] : undefined);
  const [source, setSource] = useState(p.entry ? (p.entry.batchId === null ? `p${p.entry.productId}` : `b${p.entry.batchId}`) : firstFree ? `b${firstFree.id}` : '');
  const [packs, setPacks] = useState(p.entry ? String(p.entry.packs / QTY_SCALE) : '');
  const [local, setLocal] = useState<Record<string, string>>({});
  const batch = source.startsWith('b') ? p.shift.batches.find((b) => `b${b.id}` === source) : undefined;
  const productId = batch?.productId ?? (source.startsWith('p') ? Number(source.slice(1)) : null);
  const row = p.shift.rows.find((r) => r.productId === productId);
  const n = parsePacks(packs, { zero: true });
  // норма — выбранного замеса; у «всех замесов» — смены
  const bases = batch ? batch.bases : (row?.bases ?? 0);
  const norm = !row || row.norm <= 0 || row.bases <= 0 ? (batch && batch.bases > 0 && row && row.norm > 0 ? row.norm : 0) : Math.round((row.norm * bases) / row.bases);
  const already = p.shift.outputs.reduce((t, e) => t + (e.id !== p.entry?.id && (batch ? e.batchId === batch.id : e.productId === productId) ? e.packs : 0), 0);
  const dev = n.ok && norm > 0 ? deviationBp(n.value + already, norm) : null;
  const bad = row ? outOfTolerance(dev, row.toleranceBp) : false;
  const materials = batch ? batch.materials : p.shift.batches.reduce((t, b) => t + (b.productId === productId ? b.materials : 0), 0);
  const money = (v: number) => formatMoney(v, p.company.baseCurrency, MONEY_SCREEN);
  const perPack = n.ok && n.value + already > 0 ? Math.round((materials * QTY_SCALE) / (n.value + already)) : null;
  const submit = () => {
    const errors: Record<string, string> = {};
    if (productId === null) errors.source = 'Выберите замес';
    if (!n.ok) errors.packs = n.error;
    setLocal(errors);
    if (productId === null || !n.ok) return;
    const body = { batchId: batch?.id ?? null, productId, packs: n.value };
    void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/outputs${p.entry ? `/${p.entry.id}` : ''}`, p.entry ? 'PATCH' : 'POST', body)));
  };
  return (
    <Frame
      title="Выход"
      s={s}
      onClose={p.onClose}
      onSubmit={submit}
      submit={p.entry ? 'Сохранить' : 'Записать выход'}
      danger={
        p.entry && (
          <button type="button" disabled={s.pending} onClick={() => void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/outputs/${p.entry!.id}`, 'DELETE')))} className={`${btnDanger} min-h-12`}>
            Удалить
          </button>
        )
      }
    >
      {p.shift.batches.length === 0 && <p className={`${noticeClass} mb-0`}>Сначала запишите замес.</p>}
      <Field label="Замес" error={local.source}>
        {(c) => (
          <select {...c} value={source} onChange={(e) => setSource(e.target.value)} className={`${inputClass} min-h-14`}>
            <option value="">Выберите</option>
            {p.shift.batches.map((b) => (
              <option key={b.id} value={`b${b.id}`}>
                {name(b.productId)}, {timeOfDay(b.at, p.timeZone)}: {batchText(b, 1)}
                {b.packs !== null ? `, уже вышло ${formatQty(b.packs)}` : ''}
              </option>
            ))}
            {[...many, ...p.shift.rows.filter((r) => r.batches === 1 && p.entry?.batchId === null && p.entry.productId === r.productId)].map((r) => (
              <option key={`p${r.productId}`} value={`p${r.productId}`}>
                {r.name}: все замесы ({r.batches})
              </option>
            ))}
          </select>
        )}
      </Field>
      {batch && (
        <div className="rounded-xl bg-field px-4 py-3 text-sm">
          <p className="mb-1 font-semibold">Расход этого замеса</p>
          <ul className="grid gap-0.5">
            {batch.lines.map((l) => (
              <li key={l.itemId} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">{l.name}</span>
                <span className="shrink-0 tabular-nums">
                  {formatQty(l.qty)} {UNIT_LABELS[l.unit]}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Field
        label={`Вышло пачек${row?.packNote ? `, пачка ${row.packNote}` : ''}`}
        error={local.packs ?? s.fields.packs}
        hint={norm > 0 && row ? `${formatQty(bases)} × ${row.baseLabel}, норма ${formatQty(Math.round(norm / QTY_SCALE) * QTY_SCALE)}${dev === null ? '' : `. Расхождение ${deviationText(dev)}${bad ? ' — больше допуска' : ''}`}` : undefined}
      >
        {(c) => <NumberInput {...c} value={packs} onChange={setPacks} className={`${bigInput} ${bad ? 'ring-2 ring-expense' : ''}`} />}
      </Field>
      {productId !== null && (
        <p className="flex justify-between gap-4 rounded-xl bg-field px-4 py-3">
          <span>
            Материалов на {money(materials)}
            {already > 0 && <span className="block text-sm text-muted">уже записано {formatQty(already)}</span>}
          </span>
          {perPack !== null && (
            <span className="text-right">
              <strong className="tabular-nums">{money(perPack)}</strong> на пачку
            </span>
          )}
        </p>
      )}
    </Frame>
  );
}

/** Дата смены: выбирают при открытии (простой, ночная смена) и правят, пока смена открыта. */
export function ShiftDateDialog(p: { company: Company; workshopId: number; shift: ShiftDto | null; initial: string; today: string; onClose: () => void; onDone: (message?: string | null) => void }) {
  const s = useSubmit(p);
  const [date, setDate] = useState(p.initial);
  const submit = () =>
    void s.run(async () => {
      if (p.shift) await workshopRequest(p.company.id, `/${p.workshopId}/shifts/${p.shift.id}`, 'PATCH', { version: p.shift.version, labelDate: date });
      else await workshopRequest(p.company.id, `/${p.workshopId}/shifts`, 'POST', { labelDate: date });
    });
  return (
    <Frame title={p.shift ? 'Дата смены' : 'Открыть смену'} s={s} onClose={p.onClose} onSubmit={submit} submit={p.shift ? 'Сохранить' : 'Открыть смену'}>
      <DateField label="Дата смены" value={date} today={p.today} max={addDays(p.today, 1)} onChange={setDate} error={s.fields.labelDate} />
      <p className="text-sm text-muted">Ночная смена после полудня идёт завтрашней датой. Был простой или дата не та — выберите нужную. Поменять можно, пока смена открыта.</p>
    </Frame>
  );
}

/** Зарплата за смену — одной суммой, вручную. */
export function WageDialog(p: ShiftDialogProps) {
  const s = useSubmit(p);
  const [text, setText] = useState(p.shift.wage === null ? '' : (p.shift.wage / 100).toString().replace('.', ','));
  const [error, setError] = useState<string | undefined>();
  const money = (v: number) => formatMoney(v, p.company.baseCurrency, MONEY_SCREEN);
  const submit = () => {
    const n = text.trim() === '' ? null : text.trim() === '0' ? { ok: true as const, value: 0 } : parsePositiveMoney(text);
    if (n && !n.ok) return setError(n.error);
    setError(undefined);
    void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/wage`, 'PUT', { wage: n?.value ?? null })));
  };
  return (
    <Frame title="Зарплата за смену" s={s} onClose={p.onClose} onSubmit={submit} submit="Сохранить">
      <Field label="Сумма, ₸" error={error ?? s.fields.wage} hint={p.shift.wageByRates > 0 ? `По ставкам карточек вышло бы ${money(p.shift.wageByRates)}` : undefined}>
        {(c) => <NumberInput {...c} value={text} onChange={setText} className={bigInput} />}
      </Field>
      <p className="text-sm text-muted">Делится между изделиями по выпуску в ценах продажи и входит в себестоимость. В журнал не попадает: выплату внесите расходом.</p>
    </Frame>
  );
}

/** Тиыны → текст поля: «14000», «20000,5». */
const moneyText = (v: number) => (v / 100).toString().replace('.', ',');

/** Остаток, доступный движению: при правке — вместе с тем, что оно уже забрало. */
function available(rows: readonly ShiftRowDto[], move: MoveDto | null): ShiftRowDto[] {
  return rows
    .map((r) => ({ ...r, left: r.left + (move?.lines.find((l) => l.itemId === r.productId)?.qty ?? 0) }))
    .filter((r) => r.left > 0);
}

/** «+ Отпуск»: кто забрал, строки «изделие и пачки», в долг или оплачено сразу — полностью или сколько дали. */
export function ReleaseDialog(p: ShiftDialogProps & { move: MoveDto | null; today: string }) {
  const s = useSubmit(p);
  const rows = available(p.shift.rows, p.move);
  const names = useSettlement(p.company.id, p.workshopId, `from=${p.today}&to=${p.today}`).data?.names ?? [];
  const [who, setWho] = useState(p.move?.who ?? '');
  const [payment, setPayment] = useState<WorkshopPayment>(p.move?.payment ?? 'later');
  const atOnce = p.move && p.move.payment !== 'later' ? p.move.paidAtOnce : null;
  const [full, setFull] = useState(atOnce === null || atOnce === p.move!.total);
  const [paidText, setPaidText] = useState(atOnce === null ? '' : moneyText(atOnce));
  const [lines, setLines] = useState<ReleaseLine[]>(() =>
    p.move ? p.move.lines.map((l, key) => ({ key, productId: l.itemId, text: String(l.qty / QTY_SCALE) })) : [{ key: 0, productId: rows.length === 1 ? rows[0]!.productId : null, text: '' }],
  );
  const [local, setLocal] = useState<Record<string, string>>({});
  const nextKey = Math.max(-1, ...lines.map((l) => l.key)) + 1;
  const patch = (key: number, v: Partial<ReleaseLine>) => setLines((list) => list.map((l) => (l.key === key ? { ...l, ...v } : l)));
  const free = rows.filter((r) => !lines.some((l) => l.productId === r.productId));
  const total = Math.round(releaseTotal(lines, rows));
  const money = (v: number) => formatMoney(v, p.company.baseCurrency, MONEY_SCREEN);
  const got = parseMoney(paidText);
  const diff = got.ok && paidText.trim() !== '' ? got.value - total : 0;
  const submit = () => {
    const built = buildRelease(lines, rows, payment, who, { full, text: paidText, total });
    setLocal(built.errors);
    if (!built.ok) return s.setError(built.error);
    void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/moves${p.move ? `/${p.move.id}` : ''}`, p.move ? 'PATCH' : 'POST', built.value, { money: true })));
  };
  return (
    <Frame title={p.move ? 'Отпуск' : 'Новый отпуск'} s={s} onClose={p.onClose} onSubmit={submit} submit={p.move ? 'Сохранить' : 'Отпустить'} danger={<RemoveMove p={p} s={s} move={p.move} />}>
      <Field label="Кто забрал" error={s.fields.who}>
        {(c) => <input {...c} value={who} onChange={(e) => setWho(e.target.value)} maxLength={100} list="workshop-names" placeholder="Точка, машина или имя" className={`${inputClass} min-h-12`} />}
      </Field>
      <datalist id="workshop-names">
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      {rows.length === 0 && <p className={`${noticeClass} mb-0`}>На складе нет пачек — сначала запишите выход.</p>}
      {lines.map((l, i) => {
        const r = rows.find((x) => x.productId === l.productId);
        const from = r ? p.shift.rows.find((x) => x.productId === r.productId) : undefined;
        return (
          <div key={l.key} className="grid grid-cols-[minmax(0,1fr)_6.5rem_2.75rem] gap-2">
            <Field label={`Изделие ${i + 1}`} error={local[`${l.key}.item`]} hint={r && from ? `Остаток ${formatQty(r.left)}: было ${formatQty(from.opening)}, вышло ${formatQty(from.output ?? 0)}` : undefined}>
              {(c) => (
                <select {...c} value={l.productId ?? ''} onChange={(e) => patch(l.key, { productId: e.target.value === '' ? null : Number(e.target.value) })} className={`${inputClass} min-h-14`}>
                  <option value="">Выберите</option>
                  {rows
                    .filter((x) => x.productId === l.productId || free.includes(x))
                    .map((x) => (
                      <option key={x.productId} value={x.productId}>
                        {x.name}, остаток {formatQty(x.left)}
                      </option>
                    ))}
                </select>
              )}
            </Field>
            <Field label="Пачек" error={local[`${l.key}.qty`] ?? s.fields[`lines.${i}.qty`]}>
              {(c) => <NumberInput {...c} value={l.text} onChange={(text) => patch(l.key, { text })} className={`${bigInput} px-3!`} />}
            </Field>
            <button type="button" aria-label={`Убрать изделие ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((list) => list.filter((x) => x.key !== l.key))} className={`${rowRemove} disabled:opacity-30`}>
              ×
            </button>
          </div>
        );
      })}
      {free.length > 0 && (
        <button type="button" onClick={() => setLines((list) => [...list, { key: nextKey, productId: null, text: '' }])} className={`${btnSecondary} min-h-11 justify-self-start`}>
          + Изделие
        </button>
      )}
      <PaymentChoice value={payment} onChange={setPayment} options={['later', 'cash', 'kaspi']} legend="Оплата" />
      <p className="flex justify-between rounded-xl bg-field px-4 py-3 text-lg">
        <span>{payment === 'later' ? WORKSHOP_PAYMENT_LABELS.later : 'К оплате'}</span>
        <strong className="tabular-nums">{money(total)}</strong>
      </p>
      {payment !== 'later' && (
        <>
          <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl bg-field px-4 font-medium">
            <input
              type="checkbox"
              checked={full}
              onChange={(e) => {
                setFull(e.target.checked);
                // снятие флажка — сумма к оплате уже в поле, остаётся поправить
                if (!e.target.checked) setPaidText(moneyText(total));
              }}
              className="size-5 shrink-0"
            />
            Оплачено полностью
          </label>
          {!full && (
            <Field label={`Получено ${payment === 'kaspi' ? 'по Kaspi' : 'наличными'}, ₸`} error={local.paid ?? s.fields.paid}>
              {(c) => <NumberInput {...c} value={paidText} onChange={setPaidText} className={bigInput} />}
            </Field>
          )}
          {!full && diff < 0 && <p className="text-sm text-muted">Остаток {money(-diff)} — {WORKSHOP_PAYMENT_LABELS.later.toLocaleLowerCase('ru')}.</p>}
          {!full && diff > 0 && <p className="text-sm text-muted">Сверх отпуска {money(diff)} — в счёт долга реализатора.</p>}
        </>
      )}
    </Frame>
  );
}

/** Переключатель оплаты крупными кнопками. */
export function PaymentChoice<K extends WorkshopPayment>(props: { value: K; onChange: (v: K) => void; options: readonly K[]; legend: string }) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm text-muted">{props.legend}</legend>
      <div className={`grid gap-2 ${props.options.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {props.options.map((k) => (
          <label key={k} className="grid min-h-12 cursor-pointer place-items-center rounded-xl bg-field px-2 text-center text-sm font-medium has-checked:bg-ink has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-focus">
            <input type="radio" name="payment" value={k} checked={props.value === k} onChange={() => props.onChange(k)} className="sr-only" />
            {WORKSHOP_PAYMENT_LABELS[k]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function RemoveMove({ p, s, move }: { p: ShiftDialogProps; s: ReturnType<typeof useSubmit>; move: MoveDto | null }) {
  if (!move) return null;
  return (
    <button type="button" disabled={s.pending} onClick={() => void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/moves/${move.id}`, 'DELETE', undefined, { money: true })))} className={`${btnDanger} min-h-12`}>
      Удалить
    </button>
  );
}

/** «Возврат»: вернули, выдано свежих (половина подставляется), причина. */
export function ReturnDialog(p: ShiftDialogProps & { move: MoveDto | null }) {
  const s = useSubmit(p);
  const rows = p.shift.rows;
  const [productId, setProductId] = useState<number | null>(p.move?.productId ?? null);
  const [returned, setReturned] = useState(p.move?.returnedQty ? String(p.move.returnedQty / QTY_SCALE) : '');
  const [replaced, setReplaced] = useState(p.move ? String((p.move.lines[0]?.qty ?? 0) / QTY_SCALE) : '');
  const [touched, setTouched] = useState(p.move !== null);
  const [reason, setReason] = useState<'unsold' | 'defect'>(p.move?.reason === 'defect' ? 'defect' : 'unsold');
  const [local, setLocal] = useState<Record<string, string>>({});
  const changeReturned = (text: string) => {
    setReturned(text);
    const n = parsePacks(text);
    if (!touched) setReplaced(n.ok ? String(replacementDefault(n.value) / QTY_SCALE) : '');
  };
  const submit = () => {
    const errors: Record<string, string> = {};
    const a = parsePacks(returned);
    const b = parsePacks(replaced, { zero: true });
    if (productId === null) errors.productId = 'Выберите изделие';
    if (!a.ok) errors.returned = a.error;
    if (!b.ok) errors.replaced = b.error;
    setLocal(errors);
    if (productId === null || !a.ok || !b.ok) return;
    const body: WorkshopMoveInput = { kind: 'return', productId, returnedQty: a.value, replacedQty: b.value, reason, who: null };
    void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/moves${p.move ? `/${p.move.id}` : ''}`, p.move ? 'PATCH' : 'POST', body)));
  };
  return (
    <Frame title="Возврат" s={s} onClose={p.onClose} onSubmit={submit} submit="Записать возврат" danger={<RemoveMove p={p} s={s} move={p.move} />}>
      <Field label="Изделие" error={local.productId}>
        {(c) => (
          <select {...c} value={productId ?? ''} onChange={(e) => setProductId(e.target.value === '' ? null : Number(e.target.value))} className={`${inputClass} min-h-14`}>
            <option value="">Выберите</option>
            {rows.map((r) => (
              <option key={r.productId} value={r.productId}>
                {r.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Вернули" error={local.returned}>
          {(c) => <NumberInput {...c} value={returned} onChange={changeReturned} className={bigInput} />}
        </Field>
        <Field label="Выдать свежих" error={local.replaced ?? s.fields['lines.0.qty']}>
          {(c) => (
            <NumberInput
              {...c}
              value={replaced}
              onChange={(v) => {
                setTouched(true);
                setReplaced(v);
              }}
              className={bigInput}
            />
          )}
        </Field>
      </div>
      <p className="text-sm text-muted">Замена 50 % подставляется сама, её можно поправить. Возвращённое на склад не приходит, выручка не меняется.</p>
      <Field label="Причина">
        {(c) => (
          <select {...c} value={reason} onChange={(e) => setReason(e.target.value as 'unsold' | 'defect')} className={`${inputClass} min-h-12`}>
            {Object.entries(WORKSHOP_RETURN_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        )}
      </Field>
    </Frame>
  );
}

/** «Внутренний расход»: изделия и материалы для своих. */
export function InternalDialog(p: ShiftDialogProps & { move: MoveDto | null; materials: MaterialDto[] }) {
  const s = useSubmit(p);
  const products = available(p.shift.rows, p.move);
  const options = [
    ...products.map((r) => ({ id: r.productId, label: `${r.name}, остаток ${formatQty(r.left)}`, unit: 'pack' as const })),
    ...p.materials.filter((m) => !m.archivedAt || p.move?.lines.some((l) => l.itemId === m.itemId)).map((m) => ({ id: m.itemId, label: `${m.name}, ${UNIT_LABELS[m.unit]}`, unit: m.unit })),
  ];
  const [who, setWho] = useState(p.move?.who ?? '');
  const [lines, setLines] = useState<{ key: number; itemId: number | null; qty: string }[]>(() =>
    p.move ? p.move.lines.map((l, key) => ({ key, itemId: l.itemId, qty: qtyInputText(l.qty) })) : [{ key: 0, itemId: null, qty: '' }],
  );
  const [local, setLocal] = useState<Record<string, string>>({});
  const patch = (key: number, v: Partial<{ itemId: number | null; qty: string }>) => setLines((list) => list.map((l) => (l.key === key ? { ...l, ...v } : l)));
  const submit = () => {
    const errors: Record<string, string> = {};
    const out: { itemId: number; qty: number }[] = [];
    for (const l of lines) {
      const option = options.find((o) => o.id === l.itemId);
      if (!option) {
        errors[`${l.key}.item`] = 'Выберите, что списать';
        continue;
      }
      const qty = parseUnitQty(l.qty, option.unit);
      if (!qty.ok) errors[`${l.key}.qty`] = qty.error;
      else out.push({ itemId: option.id, qty: qty.value });
    }
    setLocal(errors);
    if (Object.keys(errors).length > 0) return;
    const body: WorkshopMoveInput = { kind: 'internal', who: who.trim() || null, lines: out };
    void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/moves${p.move ? `/${p.move.id}` : ''}`, p.move ? 'PATCH' : 'POST', body)));
  };
  return (
    <Frame title="Внутренний расход" s={s} onClose={p.onClose} onSubmit={submit} submit="Списать" danger={<RemoveMove p={p} s={s} move={p.move} />}>
      {lines.map((l, i) => (
        <div key={l.key} className="grid grid-cols-[minmax(0,1fr)_7rem] gap-2">
          <Field label={`Что списать${lines.length > 1 ? ` (${i + 1})` : ''}`} error={local[`${l.key}.item`]}>
            {(c) => (
              <select {...c} value={l.itemId ?? ''} onChange={(e) => patch(l.key, { itemId: e.target.value === '' ? null : Number(e.target.value) })} className={`${inputClass} min-h-12`}>
                <option value="">Выберите</option>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Сколько" error={local[`${l.key}.qty`] ?? s.fields[`lines.${i}.qty`]}>
            {(c) => <NumberInput {...c} value={l.qty} onChange={(qty) => patch(l.key, { qty })} className={`${inputClass} min-h-12`} />}
          </Field>
        </div>
      ))}
      <button type="button" onClick={() => setLines((list) => [...list, { key: Math.max(...list.map((x) => x.key)) + 1, itemId: null, qty: '' }])} className={`${btnSecondary} justify-self-start`}>
        + Строка
      </button>
      <Field label="Для чего">
        {(c) => <input {...c} value={who} onChange={(e) => setWho(e.target.value)} maxLength={100} placeholder="Обед, проба" className={inputClass} />}
      </Field>
    </Frame>
  );
}

/** «Закрыть смену»: пересчёт полки; деньги — в «Расчётах», журнал закрытие не трогает. */
export function CloseDialog(p: ShiftDialogProps) {
  const released = p.shift.totals.revenue;
  const s = useSubmit(p);
  const rows = p.shift.rows.filter((r) => r.left !== 0 || r.output !== null);
  const [values, setValues] = useState<Record<number, string>>(() => Object.fromEntries(rows.map((r) => [r.productId, String(Math.max(r.left, 0) / QTY_SCALE)])));
  const [local, setLocal] = useState<Record<number, string>>({});
  const missing = p.shift.rows.filter((r) => r.batches > 0 && r.output === null);
  const money = (v: number) => formatMoney(v, p.company.baseCurrency, MONEY_SCREEN);
  const submit = () => {
    const errors: Record<number, string> = {};
    const counted: { productId: number; packs: number }[] = [];
    for (const r of rows) {
      const n = parsePacks(values[r.productId] ?? '', { zero: true });
      if (n.ok) counted.push({ productId: r.productId, packs: n.value });
      else errors[r.productId] = n.error;
    }
    setLocal(errors);
    if (Object.keys(errors).length > 0) return;
    void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/close`, 'POST', { version: p.shift.version, counted }, { money: true })));
  };
  const line = (label: string, value: string, note?: string) => (
    <div className="flex justify-between gap-4">
      <span>
        {label}
        {note && <span className="block text-sm text-muted">{note}</span>}
      </span>
      <strong className="shrink-0 tabular-nums">{value}</strong>
    </div>
  );
  return (
    <Frame title="Закрыть смену?" s={s} onClose={p.onClose} onSubmit={submit} submit="Закрыть смену">
      {missing.length > 0 && (
        <p role="alert" className={`${alertClass} mb-0`}>
          Запишите выход: {missing.map((r) => r.name).join(', ')}
        </p>
      )}
      {rows.length > 0 && (
        <fieldset className="grid gap-3 rounded-xl bg-field p-4">
          <legend className="sr-only">Остаток на полке</legend>
          <p aria-hidden="true" className="font-semibold">
            Остаток на полке, пачек
          </p>
          {rows.map((r) => (
            <div key={r.productId} className="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-3">
              <label htmlFor={`count-${r.productId}`}>
                {r.name}, по учёту {formatQty(r.left)}
              </label>
              <NumberInput id={`count-${r.productId}`} aria-invalid={local[r.productId] ? true : undefined} value={values[r.productId] ?? ''} onChange={(v) => setValues((x) => ({ ...x, [r.productId]: v }))} className={`${inputClass} bg-card! text-right font-bold`} />
              {local[r.productId] && <span className="col-span-2 text-sm text-expense-strong">{local[r.productId]}</span>}
            </div>
          ))}
        </fieldset>
      )}
      <div className="grid gap-2">
        {line('Продано на', money(released))}
        {line('Оплачено', money(released - p.shift.totals.unpaid))}
        {line(WORKSHOP_PAYMENT_LABELS.later, money(p.shift.totals.unpaid), 'Долг и оплаты — во вкладке «Расчёты»')}
      </div>
      <div className="grid gap-2 rounded-xl bg-field p-4 text-sm">
        <p className="font-semibold">Только на складе и в отчёте</p>
        {line('Материалы', money(p.shift.totals.materials))}
        {line('Зарплата за смену', p.shift.wage === null ? 'не указана' : money(p.shift.wage))}
        {line('Накладные', money(p.shift.totals.overhead))}
        {line('Налог (оценка)', money(p.shift.totals.tax))}
      </div>
    </Frame>
  );
}
