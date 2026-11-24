import { useState, type FormEvent } from 'react';
import { formatDateRu } from '../../../shared/dates';
import { formatMoney, MONEY_SCREEN } from '../../../shared/money';
import { WORKSHOP_METHODS, type WorkshopMethod } from '../../../shared/schemas/workshop';
import type { SettlementRow, WorkshopSettlement } from '../../../shared/workshop/types';
import { ApiError } from '../../lib/api';
import type { Company } from '../../lib/queries';
import { parsePositiveMoney, workshopRequest } from '../../lib/workshop';
import { DateField } from '../DateField';
import { Field } from '../Field';
import { Modal } from '../Modal';
import { NumberInput } from '../stock/NumberInput';
import { alertClass, btnDanger, btnPrimary, btnSecondary, inputClass, phoneFullScreenModal } from '../ui';
import { PaymentChoice } from './ShiftDialogs';

/** С чего начать новую оплату: смена и сколько по ней осталось, точка. */
export interface PaymentPreset {
  shiftIds: number[];
  who: string;
  amount: number;
}

interface Props {
  company: Company;
  workshopId: number;
  today: string;
  data: WorkshopSettlement;
  row: SettlementRow | null;
  kind: 'payment' | 'adjust';
  preset?: PaymentPreset;
  onClose: () => void;
}

const amountText = (v: number) => (Math.abs(v) / 100).toString().replace('.', ',');

/** Оплата реализатора и поправка долга: новая и правка. */
export function PaymentDialog(p: Props) {
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [date, setDate] = useState(p.row?.date ?? p.today);
  const [amount, setAmount] = useState(p.row ? amountText(p.row.amount) : p.preset ? amountText(p.preset.amount) : '');
  const [method, setMethod] = useState<WorkshopMethod>(p.row?.method ?? (p.preset ? 'cash' : 'kaspi'));
  const [who, setWho] = useState(p.row?.who ?? p.preset?.who ?? '');
  const [shiftIds, setShiftIds] = useState<number[]>(p.row?.shiftIds ?? p.preset?.shiftIds ?? []);
  const [comment, setComment] = useState(p.row?.comment ?? '');
  const [more, setMore] = useState(p.row === null || p.row.amount > 0);
  const money = (v: number) => formatMoney(v, p.company.baseCurrency, MONEY_SCREEN);
  const parsed = parsePositiveMoney(amount);

  const send = async (fn: () => Promise<unknown>) => {
    if (pending) return;
    setPending(true);
    setError(null);
    setFields({});
    try {
      await fn();
      setOpen(false);
    } catch (e) {
      const api = e instanceof ApiError ? e : null;
      setFields(api?.fields ?? {});
      if (!api?.fields) setError(api?.message ?? 'Ошибка сервера');
    } finally {
      setPending(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!parsed.ok) return setFields({ amount: parsed.error });
    const common = { date, comment: comment.trim() || null, ...(p.row ? { version: p.row.version } : {}) };
    const body =
      p.kind === 'adjust' ? { kind: 'adjust', ...common, amount: more ? parsed.value : -parsed.value } : { kind: 'payment', ...common, amount: parsed.value, method, who: who.trim() || null, shiftIds };
    void send(() => workshopRequest(p.company.id, `/${p.workshopId}/payments${p.row ? `/${p.row.id}` : ''}`, p.row ? 'PATCH' : 'POST', body, { money: true }));
  };
  // смены с долгом и уже выбранные
  const shifts = p.data.shifts.filter((s) => s.rest > 0 || shiftIds.includes(s.id));
  const picked = shifts.filter((s) => shiftIds.includes(s.id)).reduce((t, s) => t + s.rest, 0);
  const title = p.kind === 'adjust' ? 'Поправка долга' : p.row ? 'Оплата' : 'Новая оплата';
  return (
    <Modal open={open} title={title} onClose={p.onClose} className={`max-w-lg ${phoneFullScreenModal}`} phoneFullScreen>
      <form noValidate onSubmit={submit} className="grid grid-cols-[minmax(0,1fr)] gap-4 p-1">
        {p.kind === 'adjust' && (
          <fieldset>
            <legend className="mb-1 text-sm text-muted">Что изменить</legend>
            <div className="grid grid-cols-2 gap-2">
              {([true, false] as const).map((v) => (
                <label key={String(v)} className="grid min-h-12 cursor-pointer place-items-center rounded-xl bg-field px-2 text-center text-sm font-medium has-checked:bg-ink has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-focus">
                  <input type="radio" name="sign" checked={more === v} onChange={() => setMore(v)} className="sr-only" />
                  {v ? 'Добавить долг' : 'Списать долг'}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <Field label="Сумма, ₸" error={fields.amount}>
          {(c) => <NumberInput {...c} value={amount} onChange={setAmount} className={`${inputClass} min-h-14 text-2xl font-bold tabular-nums`} />}
        </Field>
        <DateField label="Дата" value={date} today={p.today} max={p.kind === 'payment' ? p.today : undefined} onChange={setDate} error={fields.date} />
        {p.kind === 'payment' && (
          <>
            <PaymentChoice value={method} onChange={setMethod} options={WORKSHOP_METHODS} legend="Чем заплатили" />
            <Field label="Кто заплатил" error={fields.who} hint="Пусто — общая оплата за всех">
              {(c) => <input {...c} value={who} onChange={(e) => setWho(e.target.value)} maxLength={100} list="payment-names" placeholder={p.data.payer ?? 'Общая оплата'} className={`${inputClass} min-h-12`} />}
            </Field>
            <datalist id="payment-names">
              {p.data.names.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            {shifts.length > 0 && (
              <fieldset>
                <legend className="mb-1 text-sm text-muted">За какие смены</legend>
                <ul className="grid max-h-56 gap-1 overflow-y-auto rounded-xl bg-field p-2">
                  {shifts.map((s) => (
                    <li key={s.id}>
                      <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-card">
                        <input type="checkbox" checked={shiftIds.includes(s.id)} onChange={(e) => setShiftIds((list) => (e.target.checked ? [...list, s.id] : list.filter((x) => x !== s.id)))} className="size-5 shrink-0" />
                        <span className="flex-1">Смена {formatDateRu(s.labelDate)}</span>
                        <span className="text-muted tabular-nums">{money(s.rest)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-sm text-muted">{shiftIds.length === 0 ? 'Не выбраны — закроются старые смены первыми.' : `Осталось по выбранным: ${money(picked)}`}</p>
              </fieldset>
            )}
          </>
        )}
        <Field label="Комментарий" error={fields.comment}>
          {(c) => <input {...c} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={200} placeholder={p.kind === 'adjust' ? 'Долг на начало' : ''} className={inputClass} />}
        </Field>
        {p.kind === 'payment' && !p.row && parsed.ok && parsed.value > Math.max(p.data.debt, 0) && <p className="text-sm text-muted">Больше долга: {money(parsed.value - Math.max(p.data.debt, 0))} останется авансом.</p>}
        <p className="text-sm text-muted">{p.kind === 'payment' ? 'Запишется доходом в журнал этой датой.' : 'В журнал не попадает.'}</p>
        {error && (
          <p role="alert" className={`${alertClass} mb-0`}>
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} className={`${btnPrimary} min-h-12 flex-1`}>
            {p.row ? 'Сохранить' : 'Записать'}
          </button>
          {p.row && (
            <button type="button" disabled={pending} onClick={() => void send(() => workshopRequest(p.company.id, `/${p.workshopId}/payments/${p.row!.id}`, 'DELETE', undefined, { money: true }))} className={`${btnDanger} min-h-12`}>
              Удалить
            </button>
          )}
          <button type="button" onClick={() => setOpen(false)} className={`${btnSecondary} min-h-12`}>
            Отмена
          </button>
        </div>
      </form>
    </Modal>
  );
}
