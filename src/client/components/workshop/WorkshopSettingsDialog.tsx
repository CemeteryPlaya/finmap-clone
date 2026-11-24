import { useState, type FormEvent } from 'react';
import type { Workshop, WorkshopSettings } from '../../../shared/workshop/types';
import { ApiError } from '../../lib/api';
import { formatBp } from '../../../shared/percent';
import { useAccounts, useCategories, useCounterparties, type Company } from '../../lib/queries';
import { parsePercent, workshopRequest } from '../../lib/workshop';
import { Field } from '../Field';
import { Modal } from '../Modal';
import { Pending } from '../QueryState';
import { NumberInput } from '../stock/NumberInput';
import { alertClass, btnPrimary, btnSecondary, inputClass } from '../ui';

type Draft = Omit<WorkshopSettings, 'projectId' | 'taxBp'>;

/** «Настройки цеха» (спецификация 2026-11-24-workshop, §8): куда идёт доход смены, реализатор, ставка налога. */
export function WorkshopSettingsDialog(props: { company: Company; workshop: Workshop; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <Modal open={open} title={`Настройки цеха «${props.workshop.name}»`} onClose={props.onClose} className="max-w-lg">
      <Form {...props} close={() => setOpen(false)} />
    </Modal>
  );
}

function Form({ company, workshop, close }: { company: Company; workshop: Workshop; close: () => void }) {
  const accounts = useAccounts(company.id);
  const categories = useCategories(company.id);
  const counterparties = useCounterparties(company.id);
  const { projectId: _id, taxBp, ...initial } = workshop.settings;
  const [draft, setDraft] = useState<Draft>(initial);
  const [tax, setTax] = useState(formatBp(taxBp));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  if (!accounts.data || !categories.data || !counterparties.data) return <Pending queries={[accounts, categories, counterparties]} />;

  const set = (key: keyof Draft) => (text: string) => setDraft((d) => ({ ...d, [key]: text === '' ? null : Number(text) }));
  const select = (key: keyof Draft, label: string, options: { id: number; name: string }[], empty: string, hint?: string) => (
    <Field label={label} error={errors[key]} hint={hint}>
      {(c) => (
        <select {...c} value={draft[key] ?? ''} onChange={(e) => set(key)(e.target.value)} className={inputClass}>
          <option value="">{empty}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
  const usable = accounts.data.filter((a) => (!a.archivedAt && a.currency === company.baseCurrency) || a.id === draft.kaspiAccountId || a.id === draft.cashAccountId);
  const income = categories.data.income.filter((c) => !c.archivedAt || c.id === draft.incomeCategoryId);
  const buyers = counterparties.data.filter((c) => !c.archivedAt || c.id === draft.buyerId);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    const bp = parsePercent(tax);
    if (!bp.ok) return setErrors({ taxBp: bp.error });
    setErrors({});
    setMessage(null);
    setPending(true);
    try {
      await workshopRequest(company.id, `/${workshop.projectId}/settings`, 'PUT', { ...draft, taxBp: bp.value });
      close();
    } catch (err) {
      const api = err instanceof ApiError ? err : null;
      setErrors(api?.fields ?? {});
      if (!api?.fields) setMessage(api?.message ?? 'Ошибка сервера');
      setPending(false);
    }
  };

  return (
    <form noValidate onSubmit={(e) => void onSubmit(e)} className="grid gap-4">
      {select('kaspiAccountId', 'Счёт Kaspi', usable, 'Не выбран', 'Сюда придут оплаты Kaspi из «Расчётов»')}
      {select('cashAccountId', 'Счёт наличных', usable, 'Не выбран')}
      {select('incomeCategoryId', 'Категория дохода', income, 'Не выбрана')}
      {select('buyerId', 'Реализатор', buyers, 'Не указан', 'Главный: платит за всех. Его долг — во вкладке «Расчёты»')}
      <Field label="Налог с оборота Kaspi, %" error={errors.taxBp} hint="Управленческая оценка: наличные не входят">
        {(c) => <NumberInput {...c} value={tax} onChange={setTax} className={inputClass} />}
      </Field>
      {message && (
        <p role="alert" className={`${alertClass} mb-0`}>
          {message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending} className={btnPrimary}>
          Сохранить
        </button>
        <button type="button" onClick={close} className={btnSecondary}>
          Отмена
        </button>
      </div>
    </form>
  );
}
