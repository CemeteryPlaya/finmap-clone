import { useState, type FormEvent, type ReactNode } from 'react';
import { formatMoney, MONEY_SCREEN } from '../../../shared/money';
import { formatQty, qtyInputText, QTY_SCALE, UNIT_LABELS } from '../../../shared/stock-qty';
import { WORKSHOP_PAYMENT_LABELS, WORKSHOP_PAYMENTS, WORKSHOP_RETURN_LABELS, type WorkshopMoveInput, type WorkshopPayment } from '../../../shared/schemas/workshop';
import { deviationBp, normOf, outOfTolerance, replacementDefault } from '../../../shared/workshop/shift';
import type { BatchDto, MaterialDto, MoveDto, ProductDto, ShiftDto, ShiftRowDto, ShortageDto } from '../../../shared/workshop/types';
import { ApiError } from '../../lib/api';
import type { Company } from '../../lib/queries';
import { buildRelease, deviationText, packsText, parseBases, parsePacks, parseUnitQty, releaseTotal, workshopRequest } from '../../lib/workshop';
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
function useSubmit(p: ShiftDialogProps) {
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

/** «+ Замес» и правка замеса: изделие и мешки; материалы по рецептуре видны до записи. */
export function BatchDialog(p: ShiftDialogProps & { products: ProductDto[]; materials: MaterialDto[]; batch: BatchDto | null }) {
  const s = useSubmit(p);
  const usable = p.products.filter((x) => !x.archivedAt || x.itemId === p.batch?.productId);
  const [productId, setProductId] = useState<number | null>(p.batch?.productId ?? (usable.length === 1 ? usable[0]!.itemId : null));
  const [bases, setBases] = useState(p.batch ? qtyInputText(p.batch.bases) : '');
  const [local, setLocal] = useState<Record<string, string>>({});
  const product = p.products.find((x) => x.itemId === productId);
  const parsed = parseBases(bases);
  const label = product?.baseLabel ?? 'мешок';
  const submit = () => {
    const errors: Record<string, string> = {};
    if (productId === null) errors.productId = 'Выберите изделие';
    if (!parsed.ok) errors.bases = parsed.error;
    setLocal(errors);
    if (Object.keys(errors).length > 0 || !parsed.ok) return;
    const body = { productId, bases: parsed.value };
    void s.run(async () => {
      const out = await workshopRequest<{ shortage: ShortageDto[] }>(p.company.id, `${url(p)}/batches${p.batch ? `/${p.batch.id}` : ''}`, p.batch ? 'PATCH' : 'POST', body);
      return shortageText(out.shortage);
    });
  };
  const remove = () => void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/batches/${p.batch!.id}`, 'DELETE')));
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
          <select {...c} value={productId ?? ''} onChange={(e) => setProductId(e.target.value === '' ? null : Number(e.target.value))} className={`${inputClass} min-h-14`}>
            <option value="">Выберите</option>
            {usable.map((x) => (
              <option key={x.itemId} value={x.itemId}>
                {x.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={`Сколько: ${label}`} error={local.bases ?? s.fields.bases} hint="Можно дробно: 3,6">
        {(c) => <NumberInput {...c} value={bases} onChange={setBases} className={bigInput} />}
      </Field>
      {product && product.recipe.length === 0 && <p className={`${noticeClass} mb-0`}>У изделия нет рецептуры — добавьте состав в карточке.</p>}
      {product && product.recipe.length > 0 && parsed.ok && (
        <div className="rounded-xl bg-field px-4 py-3 text-sm">
          <p className="mb-1 font-semibold">
            Спишется со склада, выйдет около {formatQty(Math.round(normOf(product.normQty, parsed.value) / QTY_SCALE) * QTY_SCALE)} {packsText(Math.round(normOf(product.normQty, parsed.value) / QTY_SCALE) * QTY_SCALE)}
          </p>
          <ul className="grid gap-0.5">
            {product.recipe.map((l) => (
              <li key={l.itemId} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">
                  {l.name}
                  {l.last === null && <span className="ml-1 text-expense-strong">нет цены</span>}
                </span>
                <span className="shrink-0 tabular-nums">
                  {formatQty(Math.round((l.qty * parsed.value) / QTY_SCALE))} {UNIT_LABELS[l.unit]}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Frame>
  );
}

/** «+ Выход»: пачки по изделиям, у которых в смене есть замесы. */
export function OutputDialog(p: ShiftDialogProps) {
  const s = useSubmit(p);
  const rows = p.shift.rows.filter((r) => r.bases > 0);
  const [values, setValues] = useState<Record<number, string>>(() => Object.fromEntries(rows.map((r) => [r.productId, r.output === null ? '' : String(r.output / QTY_SCALE)])));
  const [local, setLocal] = useState<Record<number, string>>({});
  const submit = () => {
    const errors: Record<number, string> = {};
    const outputs: { productId: number; packs: number }[] = [];
    for (const r of rows) {
      const text = values[r.productId] ?? '';
      if (text.trim() === '') continue;
      const n = parsePacks(text, { zero: true });
      if (n.ok) outputs.push({ productId: r.productId, packs: n.value });
      else errors[r.productId] = n.error;
    }
    setLocal(errors);
    if (Object.keys(errors).length > 0) return;
    if (outputs.length === 0) return s.setError('Укажите выход');
    void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/outputs`, 'PUT', { outputs })));
  };
  const money = (v: number) => formatMoney(v, p.company.baseCurrency, MONEY_SCREEN);
  return (
    <Frame title="Выход" s={s} onClose={p.onClose} onSubmit={submit} submit="Записать выход">
      {rows.length === 0 && <p className={`${noticeClass} mb-0`}>Сначала запишите замес.</p>}
      {rows.map((r) => {
        const n = parsePacks(values[r.productId] ?? '', { zero: true });
        const dev = n.ok ? deviationBp(n.value, r.norm) : null;
        const bad = outOfTolerance(dev, r.toleranceBp);
        return (
          <Field
            key={r.productId}
            label={`${r.name}${r.packNote ? `, пачка ${r.packNote}` : ''}`}
            error={local[r.productId]}
            hint={`${formatQty(r.bases)} × ${r.baseLabel}, норма ${formatQty(Math.round(r.norm / QTY_SCALE) * QTY_SCALE)}${dev === null ? '' : `. Расхождение ${deviationText(dev)}${bad ? ' — больше допуска' : ''}`}`}
          >
            {(c) => <NumberInput {...c} value={values[r.productId] ?? ''} onChange={(v) => setValues((x) => ({ ...x, [r.productId]: v }))} className={`${bigInput} ${bad ? 'ring-2 ring-expense' : ''}`} />}
          </Field>
        );
      })}
      {rows.length > 0 && (
        <p className="flex justify-between rounded-xl bg-field px-4 py-3">
          <span>Зарплата за смену</span>
          <strong className="tabular-nums">{money(p.shift.totals.wage)}</strong>
        </p>
      )}
    </Frame>
  );
}

/** Остаток, доступный движению: при правке — вместе с тем, что оно уже забрало. */
function available(rows: readonly ShiftRowDto[], move: MoveDto | null): ShiftRowDto[] {
  return rows
    .map((r) => ({ ...r, left: r.left + (move?.lines.find((l) => l.itemId === r.productId)?.qty ?? 0) }))
    .filter((r) => r.left > 0);
}

/** «+ Отпуск»: кто забрал, сколько пачек каждого изделия, как оплачено. */
export function ReleaseDialog(p: ShiftDialogProps & { move: MoveDto | null }) {
  const s = useSubmit(p);
  const rows = available(p.shift.rows, p.move);
  const [who, setWho] = useState(p.move?.who ?? '');
  const [payment, setPayment] = useState<WorkshopPayment>(p.move?.payment ?? 'kaspi');
  const [values, setValues] = useState<Record<number, string>>(() => Object.fromEntries((p.move?.lines ?? []).map((l) => [l.itemId, String(l.qty / QTY_SCALE)])));
  const [local, setLocal] = useState<Record<number, string>>({});
  const lines = rows.map((r) => ({ productId: r.productId, text: values[r.productId] ?? '' }));
  const submit = () => {
    const built = buildRelease(lines, rows, payment, who);
    setLocal(built.errors);
    if (!built.ok) return s.setError(built.error);
    void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/moves${p.move ? `/${p.move.id}` : ''}`, p.move ? 'PATCH' : 'POST', built.value)));
  };
  return (
    <Frame title={p.move ? 'Отпуск' : 'Новый отпуск'} s={s} onClose={p.onClose} onSubmit={submit} submit={p.move ? 'Сохранить' : 'Отпустить'} danger={<RemoveMove p={p} s={s} move={p.move} />}>
      <Field label="Кто забрал" error={s.fields.who}>
        {(c) => <input {...c} value={who} onChange={(e) => setWho(e.target.value)} maxLength={100} placeholder="Машина или имя" className={`${inputClass} min-h-12`} />}
      </Field>
      {rows.length === 0 && <p className={`${noticeClass} mb-0`}>На полке нет пачек — сначала запишите выход.</p>}
      {rows.map((r) => (
        <Field key={r.productId} label={`${r.name}, остаток ${formatQty(r.left)}`} error={local[r.productId]}>
          {(c) => <NumberInput {...c} value={values[r.productId] ?? ''} onChange={(v) => setValues((x) => ({ ...x, [r.productId]: v }))} className={bigInput} />}
        </Field>
      ))}
      <fieldset>
        <legend className="mb-1 text-sm text-muted">Оплата</legend>
        <div className="grid grid-cols-3 gap-2">
          {WORKSHOP_PAYMENTS.map((k) => (
            <label key={k} className="grid min-h-12 cursor-pointer place-items-center rounded-xl bg-field px-2 text-center text-sm font-medium has-checked:bg-ink has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-focus">
              <input type="radio" name="payment" value={k} checked={payment === k} onChange={() => setPayment(k)} className="sr-only" />
              {WORKSHOP_PAYMENT_LABELS[k]}
            </label>
          ))}
        </div>
      </fieldset>
      <p className="flex justify-between rounded-xl bg-field px-4 py-3 text-lg">
        <span>К оплате</span>
        <strong className="tabular-nums">{formatMoney(releaseTotal(lines, rows), p.company.baseCurrency, MONEY_SCREEN)}</strong>
      </p>
    </Frame>
  );
}

function RemoveMove({ p, s, move }: { p: ShiftDialogProps; s: ReturnType<typeof useSubmit>; move: MoveDto | null }) {
  if (!move) return null;
  return (
    <button type="button" disabled={s.pending} onClick={() => void s.run(async () => void (await workshopRequest(p.company.id, `${url(p)}/moves/${move.id}`, 'DELETE')))} className={`${btnDanger} min-h-12`}>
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

/** «Закрыть смену» (§7): пересчёт полки и что уйдёт в журнал. */
export function CloseDialog(p: ShiftDialogProps) {
  const s = useSubmit(p);
  const rows = p.shift.rows.filter((r) => r.left !== 0 || r.output !== null);
  const [values, setValues] = useState<Record<number, string>>(() => Object.fromEntries(rows.map((r) => [r.productId, String(Math.max(r.left, 0) / QTY_SCALE)])));
  const [local, setLocal] = useState<Record<number, string>>({});
  const missing = p.shift.rows.filter((r) => r.bases > 0 && r.output === null);
  const money = (v: number) => formatMoney(v, p.company.baseCurrency, MONEY_SCREEN);
  const income = (k: WorkshopPayment) => p.shift.moves.reduce((sum, m) => sum + (m.kind === 'release' && m.payment === k ? m.total : 0), 0);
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
        <p className="font-semibold">В журнал</p>
        {line('Доход, Kaspi', money(income('kaspi')))}
        {income('cash') > 0 && line('Доход, наличные', money(income('cash')))}
        {income('later') > 0 && line('Оплатят позже', money(income('later')), 'Уйдёт в журнал, когда отметите оплату')}
        <p className="text-sm text-muted">Расхода нет: материалы оплачены при закупе.</p>
      </div>
      <div className="grid gap-2 rounded-xl bg-field p-4 text-sm">
        <p className="font-semibold">Только на складе и в отчёте</p>
        {line('Материалы', money(p.shift.totals.materials))}
        {line('Зарплата за смену', money(p.shift.totals.wage))}
        {line('Накладные', money(p.shift.totals.overhead))}
        {line('Налог (оценка)', money(p.shift.totals.tax))}
      </div>
    </Frame>
  );
}
