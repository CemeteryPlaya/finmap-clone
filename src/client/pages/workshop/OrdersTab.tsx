import { Fragment, useState, type FormEvent } from 'react';
import { useOutletContext } from 'react-router';
import { addDays, formatDateRu, todayInTimezone } from '../../../shared/dates';
import { formatQty, QTY_SCALE, UNIT_LABELS } from '../../../shared/stock-qty';
import type { OrderDto } from '../../../shared/workshop/types';
import { DateField } from '../../components/DateField';
import { Field } from '../../components/Field';
import { Modal } from '../../components/Modal';
import { Pending, StaleNotice } from '../../components/QueryState';
import { NumberInput } from '../../components/stock/NumberInput';
import { alertClass, btnDanger, btnPrimary, btnSecondary, inputClass, noticeClass } from '../../components/ui';
import { ItemLink } from '../../components/workshop/ItemLink';
import { ApiError } from '../../lib/api';
import { useMeta } from '../../lib/query';
import { parsePacks, useOrders, useProducts, workshopRequest } from '../../lib/workshop';
import type { WorkshopOutletContext } from './WorkshopPage';

/** «Заявки» (§8): на дату смены (по умолчанию завтра) — кто сколько заказал, сколько мешков печь, чего не хватит. */
export function OrdersTab() {
  const meta = useMeta();
  if (!meta.data) return <Pending queries={[meta]} />;
  return <Orders today={todayInTimezone(meta.data.timezone, new Date())} />;
}

function Orders({ today }: { today: string }) {
  const { company, workshop, readOnly } = useOutletContext<WorkshopOutletContext>();
  const [date, setDate] = useState(() => addDays(today, 1));
  const orders = useOrders(company.id, workshop.projectId, date);
  const [editing, setEditing] = useState<{ order: OrderDto | null; key: number } | null>(null);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <DateField label="На смену" value={date} today={today} onChange={setDate} className="w-52" />
        {!readOnly && (
          <button type="button" aria-haspopup="dialog" onClick={() => setEditing({ order: null, key: (editing?.key ?? 0) + 1 })} className={`${btnPrimary} min-h-11`}>
            + Строка заявки
          </button>
        )}
      </div>
      <StaleNotice queries={[orders]} />
      {!orders.data ? (
        <Pending queries={[orders]} />
      ) : (
        <>
          {orders.data.orders.length === 0 ? (
            <p className={noticeClass}>На {formatDateRu(date)} заявок нет.</p>
          ) : (
            <ul aria-label="Заявки" className="grid">
              {orders.data.orders.map((o) => {
                const body = (
                  <>
                    <span className="min-w-0 flex-1 truncate font-medium">{o.name}</span>
                    <span className="min-w-0 truncate text-muted">{o.who ?? ''}</span>
                    <strong className="tabular-nums">{formatQty(o.packs)}</strong>
                  </>
                );
                const row = 'flex min-h-12 w-full items-center gap-4 border-b border-field px-2 py-2 text-left';
                return (
                  <li key={o.id}>
                    {readOnly ? (
                      <div className={row}>{body}</div>
                    ) : (
                      <button type="button" aria-haspopup="dialog" onClick={() => setEditing({ order: o, key: (editing?.key ?? 0) + 1 })} className={`${row} hover:bg-field/60 focus-visible:outline-2 focus-visible:outline-focus`}>
                        {body}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {orders.data.plan.products.length > 0 && (
            <section aria-labelledby="plan-title" className="rounded-2xl bg-field p-4">
              <h2 id="plan-title" className="mb-2 font-semibold">
                Сколько печь
              </h2>
              <ul className="grid gap-1">
                {orders.data.plan.products.map((p) => (
                  <li key={p.productId} className="flex flex-wrap justify-between gap-x-4">
                    <span>
                      <ItemLink companyId={company.id} workshopId={workshop.projectId} kind="product" itemId={p.productId}>
                        {p.name}
                      </ItemLink>
                      : заявка {formatQty(p.ordered)}
                      {p.left > 0 && `, на полке ${formatQty(p.left)}`}
                    </span>
                    <strong className="tabular-nums">{p.bases === null ? '—' : p.bases === 0 ? 'хватает' : `${formatQty(p.bases)} × ${p.baseLabel}`}</strong>
                  </li>
                ))}
              </ul>
              {orders.data.plan.shortage.length > 0 && (
                <p className={`${alertClass} mt-3 mb-0`}>
                  Не хватит материалов:{' '}
                  {orders.data.plan.shortage.map((s, i) => (
                    <Fragment key={s.itemId}>
                      {i > 0 && '; '}
                      <ItemLink companyId={company.id} workshopId={workshop.projectId} kind="material" itemId={s.itemId}>
                        {s.name}
                      </ItemLink>
                      {` — нужно ${formatQty(s.need)}, есть ${formatQty(s.have)} ${UNIT_LABELS[s.unit]}`}
                    </Fragment>
                  ))}
                </p>
              )}
            </section>
          )}
        </>
      )}
      {editing && <OrderDialog key={editing.key} order={editing.order} date={date} today={today} onClose={() => setEditing(null)} />}
    </div>
  );
}

function OrderDialog(props: { order: OrderDto | null; date: string; today: string; onClose: () => void }) {
  const { company, workshop } = useOutletContext<WorkshopOutletContext>();
  const products = useProducts(company.id, workshop.projectId);
  const [open, setOpen] = useState(true);
  const [date, setDate] = useState(props.order?.date ?? props.date);
  const [productId, setProductId] = useState<number | null>(props.order?.productId ?? null);
  const [packs, setPacks] = useState(props.order ? String(props.order.packs / QTY_SCALE) : '');
  const [who, setWho] = useState(props.order?.who ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const path = `/${workshop.projectId}/orders${props.order ? `/${props.order.id}` : ''}`;

  const send = async (method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) => {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      await workshopRequest(company.id, path, method, body);
      setOpen(false);
    } catch (e) {
      setErrors(e instanceof ApiError ? (e.fields ?? {}) : {});
      setMessage(e instanceof ApiError ? e.message : 'Ошибка сервера');
    } finally {
      setPending(false);
    }
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const n = parsePacks(packs);
    const next: Record<string, string> = { ...(productId === null ? { productId: 'Выберите изделие' } : {}), ...(n.ok ? {} : { packs: n.error }) };
    setErrors(next);
    if (!n.ok || productId === null) return;
    void send(props.order ? 'PATCH' : 'POST', { date, productId, packs: n.value, who: who.trim() || null });
  };

  return (
    <Modal open={open} title={props.order ? 'Строка заявки' : 'Новая строка заявки'} onClose={props.onClose} className="max-w-md">
      {!products.data ? (
        <Pending queries={[products]} />
      ) : (
        <form noValidate onSubmit={onSubmit} className="grid gap-4">
          <DateField label="На смену" value={date} today={props.today} onChange={setDate} />
          <Field label="Изделие" error={errors.productId}>
            {(c) => (
              <select {...c} value={productId ?? ''} onChange={(e) => setProductId(e.target.value === '' ? null : Number(e.target.value))} className={inputClass}>
                <option value="">Выберите</option>
                {products.data
                  .filter((p) => !p.archivedAt || p.itemId === productId)
                  .map((p) => (
                    <option key={p.itemId} value={p.itemId}>
                      {p.name}
                    </option>
                  ))}
              </select>
            )}
          </Field>
          <Field label="Пачек" error={errors.packs}>
            {(c) => <NumberInput {...c} value={packs} onChange={setPacks} className={`${inputClass} text-xl font-bold`} />}
          </Field>
          <Field label="От кого" error={errors.who}>
            {(c) => <input {...c} value={who} maxLength={100} onChange={(e) => setWho(e.target.value)} className={inputClass} />}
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
            {props.order && (
              <button type="button" disabled={pending} onClick={() => void send('DELETE')} className={btnDanger}>
                Удалить
              </button>
            )}
            <button type="button" onClick={() => setOpen(false)} className={btnSecondary}>
              Отмена
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
