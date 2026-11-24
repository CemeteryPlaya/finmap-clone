import type { ReactNode } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router';
import { addDays, formatDateRu, isValidDate, todayInTimezone } from '../../../shared/dates';
import { formatMoney, MONEY_SCREEN, MONEY_SCREEN_BEFORE } from '../../../shared/money';
import { formatQty, QTY_SCALE } from '../../../shared/stock-qty';
import { WORKSHOP_REPORT_DAYS } from '../../../shared/schemas/workshop';
import type { WorkshopReport } from '../../../shared/workshop/types';
import { ExcelLink } from '../../components/analytics/ReportParts';
import { DateField } from '../../components/DateField';
import { Pending, StaleNotice } from '../../components/QueryState';
import { inputClass, noticeClass } from '../../components/ui';
import { ItemLink, linkClass } from '../../components/workshop/ItemLink';
import { useMeta } from '../../lib/query';
import { deviationText, reportExcelHref, shareText, useShifts, useWorkshopReport } from '../../lib/workshop';
import type { WorkshopOutletContext } from './WorkshopPage';

const th = 'px-2 py-2 text-right text-xs font-semibold text-muted';
const td = 'px-2 py-3 text-right tabular-nums';

/** «Отчёты» (макет 6, §8): три цифры за смену или период, себестоимость пачки — план, факт, цель; Excel. */
export function ReportsTab() {
  const meta = useMeta();
  if (!meta.data) return <Pending queries={[meta]} />;
  return <Reports today={todayInTimezone(meta.data.timezone, new Date())} />;
}

function Reports({ today }: { today: string }) {
  const { company, workshop } = useOutletContext<WorkshopOutletContext>();
  const shifts = useShifts(company.id, workshop.projectId);
  // выбор — в адресе: возврат из карточки изделия показывает тот же отчёт
  const [search, setSearch] = useSearchParams();
  const dateOf = (key: string) => {
    const v = search.get(key);
    return v !== null && isValidDate(v) ? v : null;
  };
  const latest = shifts.data?.[0]?.id ?? null;
  // вечерняя смена датирована завтра — период по умолчанию её включает
  const last = shifts.data?.[0]?.labelDate ?? today;
  const to = dateOf('to') ?? (last > today ? last : today);
  const from = dateOf('from') ?? addDays(to, -6);
  const picked = shifts.data?.find((s) => String(s.id) === search.get('shift'))?.id ?? null;
  const selected = search.has('from') || search.has('to') ? 'period' : (picked ?? latest);
  const set = (patch: { shift?: string; from?: string; to?: string }) => {
    const next = new URLSearchParams(search);
    for (const key of ['shift', 'from', 'to']) next.delete(key);
    for (const [key, v] of Object.entries(patch)) next.set(key, v);
    setSearch(next, { replace: true });
  };
  const query = selected === 'period' ? (from <= to && addDays(from, WORKSHOP_REPORT_DAYS) >= to ? `from=${from}&to=${to}` : null) : selected === null ? null : `shift=${selected}`;
  const report = useWorkshopReport(company.id, workshop.projectId, query);
  if (!shifts.data) return <Pending queries={[shifts]} />;
  if (shifts.data.length === 0) return <p className={noticeClass}>Смен пока не было — отчёт появится после первой.</p>;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm text-muted">
          Показать
          <select value={selected ?? ''} onChange={(e) => set(e.target.value === 'period' ? { from, to } : { shift: e.target.value })} className={`${inputClass} min-h-11 py-2 text-base text-ink`}>
            <option value="period">За период</option>
            {shifts.data.map((s) => (
              <option key={s.id} value={s.id}>
                Смена {formatDateRu(s.labelDate)}
                {s.closedAt ? '' : ' — открыта'}
              </option>
            ))}
          </select>
        </label>
        {selected === 'period' && (
          <>
            <DateField label="С" value={from} today={today} onChange={(v) => set({ from: v, to })} className="w-44" />
            <DateField label="По" value={to} today={today} onChange={(v) => set({ from, to: v })} className="w-44" error={from > to ? 'Раньше начала' : addDays(from, WORKSHOP_REPORT_DAYS) < to ? `Не длиннее ${WORKSHOP_REPORT_DAYS} дней` : undefined} />
          </>
        )}
        {query && <ExcelLink size="size-11" href={reportExcelHref(company.id, workshop.projectId, query)} />}
        {company.role !== 'no_analytics' && (
          <Link to={`/c/${company.id}/analytics/workshop-sales?workshop=${workshop.projectId}`} className={`${linkClass} ml-auto py-3 text-sm`}>
            Что продаётся лучше
          </Link>
        )}
      </div>
      <StaleNotice queries={[report]} />
      {query !== null && !report.data && <Pending queries={[report]} />}
      {report.data && <View report={report.data} currency={company.baseCurrency} />}
    </div>
  );
}

function View({ report, currency }: { report: WorkshopReport; currency: string }) {
  const { company, workshop } = useOutletContext<WorkshopOutletContext>();
  const money = (v: number) => formatMoney(v, currency, MONEY_SCREEN);
  const { baked, sold, stock, returns, internal } = report;
  return (
    <>
      {report.shifts.length === 0 && <p className={noticeClass}>В этом периоде нет закрытых смен.</p>}
      <div className="grid gap-4 lg:grid-cols-3">
        <Tile title="Испечено на" value={formatMoney(baked.total, currency, MONEY_SCREEN_BEFORE)}>
          <Row label="Материалы" value={money(baked.materials)} />
          <Row label="Зарплата" value={money(baked.wage)} />
          <Row label="Накладные" value={money(baked.overhead)} />
          <Row label="Налог (оценка)" value={money(baked.tax)} />
        </Tile>
        <Tile title="Продано на" value={formatMoney(sold.revenue, currency, MONEY_SCREEN_BEFORE)} accent>
          <Row label="Kaspi" value={money(sold.kaspi)} />
          <Row label="Наличные" value={money(sold.cash)} />
          {sold.later !== 0 && <Row label="Не оплачено" value={money(sold.later)} />}
          <Row label="Налог с Kaspi" value={money(sold.tax)} />
          <Row label="Пачек отпущено" value={formatQty(sold.packs)} />
        </Tile>
        <Tile title="Остаток на складе сейчас" value={formatMoney(stock.materials + stock.products, currency, MONEY_SCREEN_BEFORE)}>
          <Row label={`Продукция, ${formatQty(stock.packs)} пачек`} value={money(stock.products)} />
          <Row label="Она же по цене продажи" value={money(stock.productsSale)} />
          <Row label="Материалы" value={money(stock.materials)} />
        </Tile>
      </div>
      {(returns.returned !== 0 || internal.packs !== 0 || internal.cost !== 0) && (
        <dl className="grid gap-x-8 gap-y-1 rounded-2xl bg-field p-4 sm:grid-cols-2">
          {returns.returned !== 0 && <Row label={`Возврат: вернули ${formatQty(returns.returned)}, выдали ${formatQty(returns.replaced)}`} value={money(returns.cost)} />}
          <Row label={`Внутренний расход, пачек ${formatQty(internal.packs)}`} value={money(internal.cost)} />
        </dl>
      )}
      <h2 className="text-lg font-semibold">Себестоимость пачки</h2>
      {report.products.length === 0 ? (
        <p className="text-muted">Выпуска и продаж не было.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table aria-label="Себестоимость пачки" className="w-full min-w-[60rem] text-sm">
              <thead>
                <tr className="border-b border-field">
                  <th scope="col" className={`${th} text-left!`}>
                    Изделие
                  </th>
                  {['Выход', 'Материалы', 'Зарплата', 'Накладные', 'Налог', 'Всего', 'Цена', 'Маржа', 'План', 'Цель', 'Отпущено', 'Продано на'].map((h) => (
                    <th key={h} scope="col" className={th}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.products.map((p) => {
                  const below = p.shares !== null && p.target !== null && p.shares.margin < p.target.margin;
                  const planMargin = p.plan && p.plan.price > 0 ? Math.round((p.plan.margin * 10_000) / p.plan.price) : null;
                  return (
                    <tr key={p.productId} className="border-b border-field">
                      <th scope="row" className="px-2 py-3 text-left font-semibold">
                        <ItemLink companyId={company.id} workshopId={workshop.projectId} kind="product" itemId={p.productId}>
                          {p.name}
                        </ItemLink>
                        {p.bases > 0 && (
                          <span className="block text-xs font-normal text-muted">
                            {formatQty(p.bases)} × {p.baseLabel}
                          </span>
                        )}
                      </th>
                      <td className={td}>
                        {formatQty(p.packs)}
                        {p.deviationBp !== null && <span className={`block text-xs ${p.outOfTolerance ? 'font-semibold text-expense-strong' : 'text-muted'}`}>{deviationText(p.deviationBp)}</span>}
                      </td>
                      {(['materials', 'wage', 'overhead', 'tax'] as const).map((k) => (
                        <td key={k} className={td}>
                          {p.pack ? money(p.pack[k]) : '—'}
                        </td>
                      ))}
                      <td className={`${td} font-bold`}>{p.pack ? money(p.pack.price - p.pack.margin) : '—'}</td>
                      <td className={td}>{p.pack ? money(p.pack.price) : '—'}</td>
                      <td className={`${td} font-semibold ${below ? 'text-expense-strong' : ''}`}>
                        {shareText(p.shares?.margin)}
                        {below && <span className="block text-xs font-normal">ниже цели</span>}
                      </td>
                      <td className={td}>{shareText(planMargin)}</td>
                      <td className={td}>{shareText(p.target?.margin)}</td>
                      <td className={td}>{formatQty(p.released)}</td>
                      <td className={td}>{money(p.revenue)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Notes report={report} money={money} />
        </>
      )}
    </>
  );
}

/** Почему пачка дороже плана: недовыход или материалы. */
function Notes({ report, money }: { report: WorkshopReport; money: (v: number) => string }) {
  const notes = report.products.flatMap((p) => {
    if (!p.pack || !p.plan) return [];
    const diff = p.pack.materials - p.plan.materials;
    if (Math.abs(diff) < 100) return [];
    const short = p.deviationBp === null ? 0 : Math.round((p.norm - p.packs) / QTY_SCALE);
    const why = short > 0 ? `вышло на ${short} меньше нормы` : short < 0 ? `вышло на ${-short} больше нормы` : 'изменились цены материалов или состав';
    return [`${p.name}: ${why}; материалы на пачку ${diff > 0 ? 'дороже' : 'дешевле'} плана на ${money(Math.abs(diff))}.`];
  });
  if (notes.length === 0) return null;
  return (
    <ul className="grid gap-1 rounded-2xl bg-field p-4 text-sm">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

function Tile({ title, value, accent, children }: { title: string; value: string; accent?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title} className={`rounded-2xl p-5 ${accent ? 'bg-income-soft' : 'bg-field'}`}>
      <h2 className="text-sm text-label">{title}</h2>
      <p className="mb-3 text-3xl font-bold tabular-nums">{value}</p>
      <dl className="grid gap-1">{children}</dl>
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt>{label}</dt>
      <dd className="shrink-0 tabular-nums">{value}</dd>
    </div>
  );
}
