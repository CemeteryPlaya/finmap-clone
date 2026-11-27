import { useState, type ReactNode } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router';
import { addDays, formatDateRu, isValidDate, todayInTimezone } from '../../../shared/dates';
import { formatMoney, MONEY_SCREEN, MONEY_SCREEN_BEFORE } from '../../../shared/money';
import { WORKSHOP_PAYMENT_LABELS, WORKSHOP_SETTLEMENT_DAYS } from '../../../shared/schemas/workshop';
import { DEBT_STEPS, groupDebt, type DebtStep } from '../../../shared/workshop/settle';
import type { SettlementRow, UnpaidShift, WorkshopSettlement } from '../../../shared/workshop/types';
import { ExcelLink } from '../../components/analytics/ReportParts';
import { DateField } from '../../components/DateField';
import { HelpButton } from '../../components/HelpButton';
import { Pending, StaleNotice } from '../../components/QueryState';
import { btnPrimary, btnSecondary, btnSmall, noticeClass } from '../../components/ui';
import { linkClass } from '../../components/workshop/ItemLink';
import { PaymentDialog, type PaymentPreset } from '../../components/workshop/PaymentDialog';
import { useMeta } from '../../lib/query';
import { settlementExcelHref, useSettlement, useShifts, workshopHref } from '../../lib/workshop';
import type { WorkshopOutletContext } from './WorkshopPage';

const th = 'px-2 py-2 text-right text-xs font-semibold text-muted whitespace-nowrap';
const td = 'px-2 py-3 text-right whitespace-nowrap tabular-nums';
const STEP_LABELS: Record<DebtStep, string> = { day: 'По дням', week: 'По неделям', month: 'По месяцам' };
const NO_NAME = 'Без имени';

type Editing = { kind: 'payment' | 'adjust'; row: SettlementRow | null; preset?: PaymentPreset };

/** «Расчёты» (спецификация 2026-11-24-workshop-settlements): долг реализатора, смены без оплаты, точки, оплаты. */
export function SettlementsTab() {
  const { company, workshop } = useOutletContext<WorkshopOutletContext>();
  const meta = useMeta();
  const shifts = useShifts(company.id, workshop.projectId);
  if (!meta.data || !shifts.data) return <Pending queries={[meta, shifts]} />;
  const today = todayInTimezone(meta.data.timezone, new Date());
  // вечерняя смена датирована завтра — период по умолчанию её включает
  const last = shifts.data.reduce((max, s) => (s.labelDate > max ? s.labelDate : max), today);
  return <Settlements today={today} last={last} />;
}

function Settlements({ today, last }: { today: string; last: string }) {
  const { company, workshop, readOnly } = useOutletContext<WorkshopOutletContext>();
  const [search, setSearch] = useSearchParams();
  const dateOf = (key: string) => {
    const v = search.get(key);
    return v !== null && isValidDate(v) ? v : null;
  };
  const to = dateOf('to') ?? last;
  const from = dateOf('from') ?? `${today.slice(0, 7)}-01`;
  const problem = from > to ? 'Раньше начала' : addDays(from, WORKSHOP_SETTLEMENT_DAYS) < to ? `Не длиннее ${WORKSHOP_SETTLEMENT_DAYS} дней` : undefined;
  const query = problem ? null : `from=${from}&to=${to}`;
  const data = useSettlement(company.id, workshop.projectId, query);
  const [editing, setEditing] = useState<(Editing & { key: number }) | null>(null);
  const show = (next: Editing) => setEditing({ ...next, key: (editing?.key ?? 0) + 1 });
  const setRange = (patch: { from?: string; to?: string }) => {
    const next = new URLSearchParams(search);
    for (const [k, v] of Object.entries({ from, to, ...patch })) next.set(k, v);
    setSearch(next, { replace: true });
  };
  const money = (v: number) => formatMoney(v, company.baseCurrency, MONEY_SCREEN);
  const d = data.data;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <StaleNotice queries={[data]} />
      {!d ? (
        <Pending queries={[data]} />
      ) : (
        <>
          <section aria-label="Долг сейчас" className={`rounded-2xl p-5 ${d.debt > 0 ? 'bg-expense-soft' : 'bg-income-soft'}`}>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="text-sm text-label">
                  {d.debt < 0 ? 'Аванс' : 'Долг'} реализатора сейчас{d.payer ? `: ${d.payer}` : ''}
                </h2>
                <p className="text-3xl font-bold tabular-nums">{formatMoney(Math.abs(d.debt), company.baseCurrency, MONEY_SCREEN_BEFORE)}</p>
                <p className="text-sm text-label">{d.unpaid.length === 0 ? 'Все смены оплачены' : `Не закрыто смен: ${d.unpaid.filter((u) => u.shiftId !== null).length}`}</p>
                {!d.payer && <p className="text-sm text-label">Главного реализатора укажите в «Настройках цеха» — его имя появится в доходах журнала.</p>}
              </div>
              {!readOnly && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" aria-haspopup="dialog" onClick={() => show({ kind: 'payment', row: null })} className={`${btnPrimary} min-h-12 px-6`}>
                    + Оплата
                  </button>
                  <button type="button" aria-haspopup="dialog" onClick={() => show({ kind: 'adjust', row: null })} className={`${btnSecondary} min-h-12 bg-card!`}>
                    Поправка долга
                  </button>
                </div>
              )}
            </div>
          </section>

          <Unpaid list={d.unpaid} money={money} onPay={readOnly ? null : (preset) => show({ kind: 'payment', row: null, preset })} />

          <div className="flex flex-wrap items-end gap-3 border-t border-field pt-5">
            <DateField label="С" value={from} today={today} onChange={(v) => setRange({ from: v })} className="w-44" />
            <DateField label="По" value={to} today={today} onChange={(v) => setRange({ to: v })} className="w-44" error={problem} />
            {query && <ExcelLink size="size-11" href={settlementExcelHref(company.id, workshop.projectId, query)} />}
          </div>
          <div aria-busy={data.isPlaceholderData} className={`grid grid-cols-[minmax(0,1fr)] gap-6 ${data.isPlaceholderData || problem ? 'opacity-60' : ''}`}>
            <Period data={d} money={money} />
            <Points data={d} money={money} onPay={readOnly ? null : (who, amount) => show({ kind: 'payment', row: null, preset: { who, amount, shiftIds: [] } })} />
            <Timeline data={d} money={money} />
            <Payments data={d} money={money} onEdit={readOnly ? null : (row) => show({ kind: row.kind, row })} />
          </div>
          {editing && <PaymentDialog key={editing.key} company={company} workshopId={workshop.projectId} today={today} data={d} kind={editing.kind} row={editing.row} preset={editing.preset} onClose={() => setEditing(null)} />}
        </>
      )}
      {problem && !d && <p className={noticeClass}>Проверьте период.</p>}
    </div>
  );
}

type Money = (v: number) => string;

function Title({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="mb-2 text-lg font-semibold">
      {children}
    </h2>
  );
}

/** Смены без полной оплаты, старые сверху: их и закроет следующая общая оплата. */
function Unpaid({ list, money, onPay }: { list: UnpaidShift[]; money: Money; onPay: ((preset: PaymentPreset) => void) | null }) {
  const { company, workshop } = useOutletContext<WorkshopOutletContext>();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  return (
    <section aria-labelledby="unpaid-title">
      <Title id="unpaid-title">Не закрыты по оплате</Title>
      {list.length === 0 ? (
        <p className="text-muted">Неоплаченных смен нет.</p>
      ) : (
        <ul aria-label="Смены без оплаты" className="grid gap-2">
          {list.map((u) => {
            const key = `${u.shiftId ?? 'a'}-${u.date}`;
            const isOpen = opened.has(key);
            return (
              <li key={key} className="rounded-2xl bg-field p-4">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  <div className="min-w-40 flex-1">
                    {u.shiftId === null ? (
                      <strong>Долг на начало, {formatDateRu(u.date)}</strong>
                    ) : (
                      <Link to={`${workshopHref(company.id, 'shift', workshop.projectId)}&shift=${u.shiftId}`} className={`${linkClass} font-semibold`}>
                        Смена {formatDateRu(u.date)}
                      </Link>
                    )}
                    <span className="block text-sm text-muted">
                      {u.paid > 0 ? `Поставлено ${money(u.delivered)}, оплачено ${money(u.paid)}` : `Поставлено ${money(u.delivered)}`}
                      {!u.closed && ', смена открыта'}
                    </span>
                  </div>
                  <dl className="flex gap-6 text-right">
                    <div>
                      <dt className="text-xs text-muted">Осталось</dt>
                      <dd className="text-lg font-bold tabular-nums">{money(u.rest)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted">Долг всего</dt>
                      <dd className="text-lg tabular-nums">{money(u.running)}</dd>
                    </div>
                  </dl>
                  <div className="flex gap-2">
                    {u.points.length > 0 && (
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setOpened((prev) => new Set(isOpen ? [...prev].filter((x) => x !== key) : [...prev, key]))}
                        className={`${btnSmall} min-h-11 bg-card!`}
                      >
                        Точки: {u.points.length}
                      </button>
                    )}
                    {onPay && u.shiftId !== null && (
                      <button type="button" aria-haspopup="dialog" aria-label={`Оплата за смену ${formatDateRu(u.date)}`} onClick={() => onPay({ shiftIds: [u.shiftId!], who: '', amount: u.rest })} className={`${btnSmall} min-h-11 bg-card!`}>
                        Оплата
                      </button>
                    )}
                  </div>
                </div>
                {isOpen && (
                  <ul aria-label={`Точки смены ${formatDateRu(u.date)}`} className="mt-3 grid gap-1 border-t border-card pt-2 text-sm">
                    {u.points.map((p, i) => (
                      <li key={i} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className="min-w-32 flex-1 font-medium [overflow-wrap:anywhere]">{p.who ?? NO_NAME}</span>
                        <span className="text-muted tabular-nums">
                          забрали {money(p.delivered)}, оплачено {money(p.paid)}
                        </span>
                        <strong className={`tabular-nums ${p.rest > 0 ? '' : 'font-normal text-muted'}`}>{p.rest > 0 ? `осталось ${money(p.rest)}` : 'закрыто'}</strong>
                        {onPay && p.rest > 0 && p.who && (
                          <button type="button" aria-haspopup="dialog" aria-label={`Оплата: ${p.who}, смена ${formatDateRu(u.date)}`} onClick={() => onPay({ shiftIds: [u.shiftId!], who: p.who!, amount: p.rest })} className={`${btnSmall} min-h-11 bg-card!`}>
                            Оплата
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Period({ data, money }: { data: WorkshopSettlement; money: Money }) {
  const p = data.period;
  const cells: [string, number, string?][] = [
    ['Долг на начало', p.opening],
    ['Поставлено', p.delivered],
    ['Оплачено', p.kaspi + p.cash, `Kaspi ${money(p.kaspi)}, наличные ${money(p.cash)}`],
    ...(p.adjusted !== 0 ? ([['Поправки', p.adjusted]] as [string, number][]) : []),
    ['Долг на конец', p.closing],
  ];
  return (
    <dl aria-label="За период" className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
      {cells.map(([label, v, note]) => (
        <div key={label} className="rounded-2xl bg-field p-4">
          <dt className="text-sm text-label">{label}</dt>
          <dd className="text-xl font-bold tabular-nums">
            {money(v)}
            {note && <span className="block text-xs font-normal text-muted">{note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Точки за период — подсчёт недосдачи в конце месяца. */
function Points({ data, money, onPay }: { data: WorkshopSettlement; money: Money; onPay: ((who: string, amount: number) => void) | null }) {
  if (data.points.length === 0) return null;
  const sum = (f: (p: WorkshopSettlement['points'][number]) => number) => data.points.reduce((s, p) => s + f(p), 0);
  return (
    <section aria-labelledby="points-title">
      <div className="mb-2 flex items-center gap-2">
        <h2 id="points-title" className="text-lg font-semibold">
          По точкам
        </h2>
        <HelpButton about="По точкам" text="Общие оплаты без имени закрывают старые отпуски всех точек по порядку. Чтобы видеть, кто сколько сдал, указывайте точку в оплате." />
      </div>
      <ul aria-label="По точкам" className="grid gap-2 md:hidden">
        {data.points.map((p, i) => (
          <li key={i} className="rounded-2xl bg-field p-4">
            <div className="flex items-center justify-between gap-3">
              <strong className="min-w-0 [overflow-wrap:anywhere]">{p.who ?? NO_NAME}</strong>
              <span className="shrink-0 text-right text-sm text-muted">
                должны всего <strong className="block text-lg text-ink tabular-nums">{money(p.restTotal)}</strong>
              </span>
            </div>
            <p className="text-sm text-muted">
              Забрали {money(p.delivered)}, сами оплатили {money(p.paidSelf)}, осталось за период {money(p.rest)}
            </p>
            {onPay && p.who && p.restTotal > 0 && (
              <button type="button" aria-haspopup="dialog" aria-label={`Оплата: ${p.who}`} onClick={() => onPay(p.who!, p.restTotal)} className={`${btnSmall} mt-2 min-h-11 bg-card!`}>
                Оплата
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="relative overflow-x-auto max-md:hidden">
        <table aria-labelledby="points-title" className="w-full min-w-[36rem] text-sm">
          <thead>
            <tr className="border-b border-field">
              <th scope="col" className={`${th} text-left!`}>
                Точка
              </th>
              {['Забрали', 'Сами оплатили', 'Осталось за период', 'Должны всего'].map((h) => (
                <th key={h} scope="col" className={th}>
                  {h}
                </th>
              ))}
              {onPay && (
                <th scope="col" className={th}>
                  <span className="sr-only">Оплата</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {data.points.map((p, i) => (
              <tr key={i} className="border-b border-field">
                <th scope="row" className="px-2 py-3 text-left font-semibold [overflow-wrap:anywhere]">
                  {p.who ?? NO_NAME}
                </th>
                <td className={td}>{money(p.delivered)}</td>
                <td className={td}>{money(p.paidSelf)}</td>
                <td className={td}>{money(p.rest)}</td>
                <td className={`${td} font-bold`}>{money(p.restTotal)}</td>
                {onPay && (
                  <td className={td}>
                    {p.who && p.restTotal > 0 && (
                      <button type="button" aria-haspopup="dialog" aria-label={`Оплата: ${p.who}`} onClick={() => onPay(p.who!, p.restTotal)} className={`${btnSmall} min-h-11`}>
                        Оплата
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-ink font-bold">
              <th scope="row" className="px-2 py-3 text-left">
                Итого
              </th>
              <td className={td}>{money(sum((p) => p.delivered))}</td>
              <td className={td}>{money(sum((p) => p.paidSelf))}</td>
              <td className={td}>{money(sum((p) => p.rest))}</td>
              <td className={td}>{money(sum((p) => p.restTotal))}</td>
              {onPay && <td />}
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

/** Долг во времени: поставки, оплаты и долг на конец дня, недели или месяца. */
function Timeline({ data, money }: { data: WorkshopSettlement; money: Money }) {
  // по неделям: рост долга виден сразу, дни без поставок и оплат не занимают строк
  const [step, setStep] = useState<DebtStep>('week');
  const rows = groupDebt(data.days, step);
  const max = Math.max(1, ...rows.map((r) => r.balance));
  const adjusted = rows.some((r) => r.adjusted !== 0);
  const label = (date: string) => (step === 'month' ? `${date.slice(5, 7)}.${date.slice(0, 4)}` : step === 'week' ? `с ${formatDateRu(date)}` : formatDateRu(date));
  return (
    <section aria-labelledby="timeline-title">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 id="timeline-title" className="text-lg font-semibold">
          Долг по времени
        </h2>
        <div role="group" aria-label="Шаг" className="inline-flex gap-1 rounded-2xl bg-field p-1">
          {DEBT_STEPS.map((s) => (
            <button key={s} type="button" aria-pressed={step === s} onClick={() => setStep(s)} className="min-h-11 rounded-xl px-3 text-sm font-medium text-muted aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-ink">
              {STEP_LABELS[s]}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-muted">За этот период поставок и оплат не было.</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table aria-labelledby="timeline-title" className="w-full text-sm max-md:text-xs">
            <thead>
              <tr className="border-b border-field">
                <th scope="col" className={`${th} text-left!`}>
                  {step === 'day' ? 'День' : step === 'week' ? 'Неделя' : 'Месяц'}
                </th>
                {['Поставлено', 'Оплачено', ...(adjusted ? ['Поправки'] : []), 'Долг на конец'].map((h) => (
                  <th key={h} scope="col" className={th}>
                    {h}
                  </th>
                ))}
                <th scope="col" className="w-1/4 max-md:hidden">
                  <span className="sr-only">Долг полосой</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.date} className="border-b border-field">
                  <th scope="row" className="px-2 py-3 text-left font-semibold whitespace-nowrap">
                    {label(r.date)}
                  </th>
                  <td className={td}>{r.delivered ? money(r.delivered) : '—'}</td>
                  <td className={`${td} text-income-strong`}>{r.paid ? money(r.paid) : '—'}</td>
                  {adjusted && <td className={td}>{r.adjusted ? money(r.adjusted) : '—'}</td>}
                  <td className={`${td} font-bold`}>{money(r.balance)}</td>
                  <td className="max-md:hidden">
                    <span aria-hidden="true" className="block h-2.5 rounded-full bg-expense" style={{ width: `${Math.max(0, (r.balance / max) * 100)}%` }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Что закрыла оплата: «20.11, 21.11 и ещё 3 смены». */
function coveredText(row: SettlementRow): string {
  if (row.kind === 'adjust') return row.amount > 0 ? 'долг больше' : 'долг меньше';
  if (row.covered.length === 0) return 'аванс';
  const names = row.covered.map((c) => (c.shiftId === null ? 'долг на начало' : `смена ${formatDateRu(c.date!)}`));
  return names.length > 3 ? `${names.slice(0, 2).join(', ')} и ещё ${names.length - 2}` : names.join(', ');
}

/** Сколько последних оплат видно сразу; остальные — по «Все оплаты за период». */
const RECENT_PAYMENTS = 5;

function Payments({ data, money, onEdit }: { data: WorkshopSettlement; money: Money; onEdit: ((row: SettlementRow) => void) | null }) {
  const [all, setAll] = useState(false);
  // новые сверху (так отдаёт сервер)
  const shown = all ? data.rows : data.rows.slice(0, RECENT_PAYMENTS);
  return (
    <section aria-labelledby="payments-title">
      <Title id="payments-title">Оплаты</Title>
      {data.rows.length === 0 ? (
        <p className="text-muted">За этот период оплат не было.</p>
      ) : (
        <ul aria-labelledby="payments-title" className="grid">
          {shown.map((r) => {
            const body = (
              <>
                <span className="w-24 shrink-0 text-muted">{formatDateRu(r.date)}</span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="font-medium">{r.kind === 'adjust' ? 'Поправка долга' : `${r.who ?? 'Общая оплата'}, ${WORKSHOP_PAYMENT_LABELS[r.method!]}`}</span>
                  <span className="block text-sm text-muted">{[coveredText(r), r.comment].filter(Boolean).join(' · ')}</span>
                </span>
                <strong className="shrink-0 tabular-nums">{r.kind === 'adjust' && r.amount > 0 ? `+${money(r.amount)}` : money(r.amount)}</strong>
              </>
            );
            const row = 'flex min-h-12 w-full items-center gap-4 border-b border-field px-2 py-2 text-left';
            return (
              <li key={r.id}>
                {onEdit ? (
                  <button type="button" aria-haspopup="dialog" onClick={() => onEdit(r)} className={`${row} hover:bg-field/60 focus-visible:outline-2 focus-visible:outline-focus`}>
                    {body}
                  </button>
                ) : (
                  <div className={row}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {data.rows.length > RECENT_PAYMENTS && (
        <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} className={`${btnSecondary} mt-3 min-h-11`}>
          {all ? 'Только последние' : `Все оплаты за период (${data.rows.length}) ›`}
        </button>
      )}
    </section>
  );
}
