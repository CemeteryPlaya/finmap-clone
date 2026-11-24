import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router';
import { WORKSHOP_DASHBOARDS } from '../../../shared/analytics-catalog';
import { formatDateRu, timeOfDay, todayInTimezone } from '../../../shared/dates';
import type { Delta } from '../../../shared/club-analytics/delta';
import { formatMoney, MONEY_SCREEN, MONEY_SCREEN_BEFORE } from '../../../shared/money';
import { formatQty } from '../../../shared/stock-qty';
import type { SalesRow, WorkshopSales } from '../../../shared/workshop/types';
import { ChoiceMenu } from '../../components/analytics/ChoiceMenu';
import { ExcelLink, RefreshButton, ReportHeader, ReportLoading } from '../../components/analytics/ReportParts';
import { HelpButton } from '../../components/HelpButton';
import { LoadMore } from '../../components/journal/LoadMore';
import { PeriodMenu } from '../../components/journal/PeriodMenu';
import { Pending, StaleNotice } from '../../components/QueryState';
import { btnClose, noticeClass } from '../../components/ui';
import { ItemLink, linkClass } from '../../components/workshop/ItemLink';
import type { Company } from '../../lib/queries';
import { useMeta } from '../../lib/query';
import { customRangeError, REPORT_PERIODS, reportRange } from '../../lib/report-url';
import { shareText, useWorkshops, workshopHref } from '../../lib/workshop';
import { parseSalesSearch, qtyRounded, salesApiParams, salesChange, salesExcelHref, salesSearch, sortSales, useSalesLines, useWorkshopSales, type SalesSort, type SalesState } from '../../lib/workshop-sales';
import type { CompanyOutletContext } from '../CompanyLayout';

const CARD = WORKSHOP_DASHBOARDS.find((d) => d.key === 'sales')!;
const TONE: Record<Delta['tone'], string> = { up: 'text-income-strong', down: 'text-expense-strong', flat: 'text-muted' };
const th = 'px-2 py-2 text-right text-xs font-semibold text-muted [overflow-wrap:normal]';
const td = 'px-2 py-3 text-right whitespace-nowrap tabular-nums';

/**
 * «Продажи изделий»: что продаётся лучше, сколько берут за раз и кому отпускают — за период по дате смены. Под таблицей —
 * отпуски выбранного изделия (`?product=`).
 */
export function WorkshopSalesPage() {
  const { company } = useOutletContext<CompanyOutletContext>();
  return <Screen key={company.id} company={company} />;
}

function Screen({ company }: { company: Company }) {
  const meta = useMeta();
  const workshops = useWorkshops(company.id);
  const [search, setSearch] = useSearchParams();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const parsed = parseSalesSearch(search);
  // цех из чужой или старой ссылки — все цеха
  const state: SalesState = workshops.data && !workshops.data.some((w) => w.projectId === parsed.workshop) ? { ...parsed, workshop: null } : parsed;
  const timeZone = meta.data?.timezone;
  const today = timeZone ? todayInTimezone(timeZone) : null;
  const params = today && workshops.data ? salesApiParams(state, today).toString() : null;
  const report = useWorkshopSales(company.id, params);
  const update = (patch: Partial<SalesState>) => setSearch(salesSearch({ ...state, ...patch }), { replace: true });

  const help = <HelpButton about={CARD.title} text={CARD.help} />;
  const header = <ReportHeader companyId={company.id} title={CARD.title} subtitle={CARD.description} headingRef={headingRef} help={help} />;
  if (!today || !timeZone || !workshops.data || !params) {
    return (
      <section>
        {header}
        <Pending queries={[meta, workshops]} />
      </section>
    );
  }
  const range = reportRange(state, today);
  const opened = report.data?.rows.find((r) => r.productId === state.product) ?? null;
  return (
    <section>
      {header}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <PeriodMenu state={state} today={today} periods={REPORT_PERIODS} heading="По дате смены" validate={customRangeError} onChange={({ period, from, to }) => update({ period, from, to })} />
        {workshops.data.length > 1 && (
          <ChoiceMenu
            name="Цех"
            value={state.workshop === null ? 'all' : String(state.workshop)}
            options={[{ value: 'all', label: 'Все цеха' }, ...workshops.data.map((w) => ({ value: String(w.projectId), label: w.archivedAt ? `${w.name} (в архиве)` : w.name }))]}
            onChange={(v) => update({ workshop: v === 'all' ? null : Number(v), product: null })}
          />
        )}
        <span className="text-sm text-muted">
          {formatDateRu(range.from)} – {formatDateRu(range.to)}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <ExcelLink size="size-11 md:size-8" href={salesExcelHref(company.id, params)} />
          <RefreshButton size="size-11 md:size-8" spinning={report.isFetching} onClick={() => void report.refetch()} />
          <span className="contents max-md:hidden">{help}</span>
        </div>
      </div>
      <StaleNotice queries={report.data ? [report] : []} />
      {!report.data ? (
        <ReportLoading error={report.error} onRetry={() => void report.refetch()} />
      ) : (
        <div aria-busy={report.isPlaceholderData} className={report.isPlaceholderData ? 'opacity-60' : ''}>
          <Body company={company} data={report.data} sort={state.sort} product={state.product} onSort={(sort) => update({ sort })} onProduct={(product) => update({ product })}>
            {opened && (
              <Lines
                key={opened.productId}
                company={company}
                row={opened}
                params={`${params}&product=${opened.productId}`}
                timeZone={timeZone}
                onClose={() => {
                  update({ product: null });
                  headingRef.current?.focus();
                }}
              />
            )}
          </Body>
        </div>
      )}
    </section>
  );
}

function Change({ value }: { value: Delta | null }) {
  if (!value) return null;
  return (
    <span className={`block text-xs font-normal ${TONE[value.tone]}`}>
      {value.text}
      <span className="sr-only"> к прошлому периоду</span>
    </span>
  );
}

function Tile(props: { label: string; value: string; note?: ReactNode }) {
  return (
    <div className="rounded-2xl bg-field p-4">
      <dt className="text-sm text-label">{props.label}</dt>
      <dd>
        <span className="block text-2xl font-bold tabular-nums max-md:text-xl">{props.value}</span>
        {props.note}
      </dd>
    </div>
  );
}

function Body(props: { company: Company; data: WorkshopSales; sort: SalesSort; product: number | null; onSort: (s: SalesSort) => void; onProduct: (id: number | null) => void; children: ReactNode }) {
  const { company, data } = props;
  const { totals, prev } = data;
  const money = (v: number) => formatMoney(v, company.baseCurrency, MONEY_SCREEN);
  const tileMoney = (v: number) => formatMoney(v, company.baseCurrency, MONEY_SCREEN_BEFORE);
  const note = (text: string) => <span className="text-sm text-muted">{text}</span>;
  // продаж в прошлом периоде не было вовсе — сравнивать не с чем
  const change = (cur: number, before: number) => (prev.sales === 0 ? null : salesChange(cur, before));
  const rows = sortSales(data.rows, props.sort);
  const top = Math.max(1, ...data.rows.map((r) => r.packs));
  const perShift = totals.shifts > 0 ? totals.packs / totals.shifts : null;
  const head = (sort: SalesSort, label: string, left = false) => (
    <th scope="col" aria-sort={props.sort === sort ? (sort === 'name' ? 'ascending' : 'descending') : undefined} className={`${th} ${left ? 'text-left!' : ''}`}>
      <button type="button" onClick={() => props.onSort(sort)} className={`min-h-8 rounded text-[inherit] [overflow-wrap:normal] [text-align:inherit] hover:text-ink focus-visible:outline-2 focus-visible:outline-focus ${props.sort === sort ? 'text-ink' : ''}`}>
        {label}
        <span aria-hidden="true">{props.sort === sort ? (sort === 'name' ? ' ↑' : ' ↓') : ''}</span>
      </button>
    </th>
  );
  return (
    <>
      {data.openShifts.map((s) => (
        <p key={s.id} className={noticeClass}>
          <Link to={`${workshopHref(company.id, 'shift', s.projectId)}&shift=${s.id}`} className={linkClass}>
            Смена {formatDateRu(s.labelDate)}
          </Link>{' '}
          ещё открыта — её продажи появятся после закрытия.
        </p>
      ))}
      <dl aria-label="Итоги" className="mb-2 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Продано, пачек" value={formatQty(totals.packs)} note={<Change value={change(totals.packs, prev.packs)} />} />
        <Tile label="Продано на" value={tileMoney(totals.revenue)} note={<Change value={change(totals.revenue, prev.revenue)} />} />
        <Tile label="В среднем за отпуск" value={qtyRounded(totals.avgPacks)} note={note(totals.avgRevenue === null ? 'отпусков не было' : `пачек, на ${money(Math.round(totals.avgRevenue / 100) * 100)}; отпусков ${totals.sales}`)} />
        <Tile label="В среднем за смену" value={qtyRounded(perShift)} note={note(`пачек; закрытых смен ${totals.shifts}`)} />
      </dl>
      <p className="mb-5 text-xs text-muted">
        {prev.sales === 0
          ? `За ${formatDateRu(prev.from)} – ${formatDateRu(prev.to)} продаж не было — сравнить не с чем.`
          : `Сравнение — с ${formatDateRu(prev.from)} – ${formatDateRu(prev.to)}: ${formatQty(prev.packs)} пачек на ${money(prev.revenue)}.`}
      </p>

      <h2 className="mb-2 text-lg font-semibold">По изделиям</h2>
      {rows.length === 0 ? (
        <p className="mb-6 text-muted">Изделий пока нет.</p>
      ) : (
        <div role="region" aria-label="Продажи по изделиям: таблица" tabIndex={0} className="mb-6 overflow-x-auto focus-visible:outline-2 focus-visible:outline-focus">
          <table aria-label="Продажи по изделиям" className="w-full text-sm md:min-w-[52rem]">
            <thead>
              <tr className="border-b border-field">
                {head('name', 'Изделие', true)}
                {head('packs', 'Продано, пачек')}
                {head('revenue', 'Продано на')}
                {head('avg', 'За раз в среднем')}
                <th scope="col" className={th}>
                  От и до
                </th>
                <th scope="col" className={th}>
                  Отпусков
                </th>
                {head('perShift', 'За смену')}
                {head('returned', 'Вернули')}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.productId} className={`border-b border-field ${props.product === r.productId ? 'bg-field/60' : ''}`}>
                  <th scope="row" className="min-w-40 px-2 py-3 text-left font-semibold">
                    <ItemLink companyId={company.id} workshopId={r.projectId} kind="product" itemId={r.productId}>
                      {r.name}
                    </ItemLink>
                    <span className="block text-xs font-normal text-muted">{[r.packNote && `пачка ${r.packNote}`, r.archived && 'в архиве', r.packs === 0 && 'не продавалось'].filter(Boolean).join(', ')}</span>
                    {/* длина полосы — пачки к самому продаваемому; число — в соседней ячейке */}
                    <span aria-hidden="true" className="mt-1 block h-1.5 rounded-full bg-field">
                      <span className="block h-full rounded-full bg-income" style={{ width: `${(r.packs / top) * 100}%` }} />
                    </span>
                  </th>
                  <td className={`${td} font-bold`}>
                    {formatQty(r.packs)}
                    <Change value={change(r.packs, r.prevPacks)} />
                  </td>
                  <td className={td}>
                    {money(r.revenue)}
                    {r.shareBp !== null && <span className="block text-xs text-muted">{shareText(r.shareBp)} продаж</span>}
                  </td>
                  <td className={`${td} font-semibold`}>{qtyRounded(r.avg)}</td>
                  <td className={td}>{r.min === null || r.max === null ? '—' : r.min === r.max ? formatQty(r.min) : `${formatQty(r.min)} – ${formatQty(r.max)}`}</td>
                  <td className={td}>
                    {r.sales === 0 ? (
                      '0'
                    ) : (
                      <button type="button" aria-expanded={props.product === r.productId} aria-label={`Отпуски: ${r.name}, ${r.sales}`} onClick={() => props.onProduct(props.product === r.productId ? null : r.productId)} className={`${linkClass} min-h-8 px-1`}>
                        {r.sales}
                      </button>
                    )}
                  </td>
                  <td className={td}>{qtyRounded(r.perShift)}</td>
                  <td className={td}>
                    {formatQty(r.returned)}
                    {r.defect > 0 && <span className="block text-xs text-expense-strong">брак {formatQty(r.defect)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {props.children}
      {data.buyers.length > 0 && (
        <>
          <h2 className="mb-2 text-lg font-semibold">Кому отпускали</h2>
          <div className="overflow-x-auto">
            <table aria-label="Кому отпускали" className="w-full max-w-3xl text-sm">
              <thead>
                <tr className="border-b border-field">
                  <th scope="col" className={`${th} text-left!`}>
                    Кто забрал
                  </th>
                  {['Отпусков', 'Пачек', 'Пачек за раз', 'На сумму'].map((h) => (
                    <th key={h} scope="col" className={th}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.buyers.map((b) => (
                  <tr key={b.who ?? ''} className="border-b border-field">
                    <th scope="row" className="px-2 py-3 text-left font-medium [overflow-wrap:anywhere]">
                      {b.who ?? <span className="text-muted">Без имени</span>}
                    </th>
                    <td className={td}>{b.sales}</td>
                    <td className={td}>{formatQty(b.packs)}</td>
                    <td className={td}>{qtyRounded(b.packs / b.sales)}</td>
                    <td className={td}>{money(b.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

/** Отпуски изделия за период: смена, время, кто забрал, пачки, сумма. Открытие — фокус на заголовке. */
function Lines(props: { company: Company; row: SalesRow; params: string; timeZone: string; onClose: () => void }) {
  const { company, row } = props;
  const list = useSalesLines(company.id, props.params);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useEffect(() => headingRef.current?.focus(), []);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section aria-labelledby={id} className="mb-8">
      <div className="mb-3 flex items-start justify-between gap-3">
        <h2 id={id} ref={headingRef} tabIndex={-1} className="text-xl font-bold outline-none">
          Отпуски: {row.name}
        </h2>
        <button type="button" aria-label="Закрыть список" title="Закрыть" onClick={props.onClose} className={btnClose}>
          <span aria-hidden="true">×</span>
        </button>
      </div>
      {!list.data ? (
        <Pending queries={[list]} />
      ) : items.length === 0 ? (
        <p className="text-muted">За период отпусков не было.</p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-label={`Отпуски: ${row.name}`} className="w-full max-w-3xl text-sm">
            <thead>
              <tr className="border-b border-field">
                <th scope="col" className={`${th} text-left!`}>
                  Смена
                </th>
                <th scope="col" className={`${th} text-left!`}>
                  Кто забрал
                </th>
                <th scope="col" className={th}>
                  Пачек
                </th>
                <th scope="col" className={th}>
                  Сумма
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((l) => (
                <tr key={l.moveId} className="border-b border-field">
                  <td className="px-2 py-3 whitespace-nowrap">
                    <Link to={`${workshopHref(company.id, 'shift', l.projectId)}&shift=${l.shiftId}`} className={linkClass}>
                      {formatDateRu(l.labelDate)}
                    </Link>
                    <span className="ml-2 text-muted">{timeOfDay(l.at, props.timeZone)}</span>
                  </td>
                  <td className="px-2 py-3 [overflow-wrap:anywhere]">{l.who ?? <span className="text-muted">Без имени</span>}</td>
                  <td className={`${td} font-semibold`}>{formatQty(l.qty)}</td>
                  <td className={td}>{formatMoney(l.amount, company.baseCurrency, MONEY_SCREEN)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && <LoadMore hasNext={list.hasNextPage} loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onLoad={() => void list.fetchNextPage()} />}
    </section>
  );
}
