import { Fragment, useState, type ReactNode } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router';
import { formatDateRu, formatDateTime, timeOfDay, todayInTimezone } from '../../../shared/dates';
import { formatMoney, MONEY_SCREEN } from '../../../shared/money';
import { formatQty, QTY_SCALE, UNIT_LABELS } from '../../../shared/stock-qty';
import { WORKSHOP_PAYMENT_LABELS } from '../../../shared/schemas/workshop';
import type { BatchDto, MoveDto, OutputEntryDto, ShiftDto, ShiftRowDto } from '../../../shared/workshop/types';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Pending, StaleNotice } from '../../components/QueryState';
import { alertClass, btnPrimary, btnSecondary, btnSmall, inputClass, noticeClass } from '../../components/ui';
import { BatchDialog, batchText, CloseDialog, InternalDialog, OutputDialog, ReleaseDialog, ReturnDialog, ShiftDateDialog, WageDialog } from '../../components/workshop/ShiftDialogs';
import { labelDate } from '../../../shared/workshop/shift';
import { ItemLink, linkClass } from '../../components/workshop/ItemLink';
import { ApiError } from '../../lib/api';
import { useMeta } from '../../lib/query';
import { activeRows, deviationText, packsText, releaseSummary, useMaterials, useProducts, useShift, useShifts, workshopHref, workshopRequest } from '../../lib/workshop';
import type { WorkshopOutletContext } from './WorkshopPage';

type Open =
  | { kind: 'batch'; batch: BatchDto | null }
  | { kind: 'output'; entry: OutputEntryDto | null }
  | { kind: 'wage' }
  | { kind: 'release'; move: MoveDto | null }
  | { kind: 'return'; move: MoveDto | null }
  | { kind: 'internal'; move: MoveDto | null }
  | { kind: 'close' }
  | { kind: 'date' };

const th = 'px-2 py-2 text-right text-xs font-semibold text-muted';
const td = 'px-2 py-3 text-right align-top tabular-nums';
const card = 'rounded-2xl bg-field p-4';
const MOVE_TITLE: Record<MoveDto['kind'], string> = { release: 'Отпуск', return: 'Возврат', internal: 'Внутренний расход' };

/** «Смена» (макет 1, §8): таблица изделий, замесы, отпуск; прошлые смены — по списку (`?shift=`). */
export function ShiftTab() {
  const { company, workshop, readOnly } = useOutletContext<WorkshopOutletContext>();
  const shifts = useShifts(company.id, workshop.projectId);
  const [search, setSearch] = useSearchParams();
  const raw = search.get('shift');
  const known = shifts.data?.find((s) => String(s.id) === raw) ?? shifts.data?.[0];
  const shift = useShift(company.id, workshop.projectId, known?.id ?? null);
  const meta = useMeta();
  const [opening, setOpening] = useState(0);
  if (!shifts.data || !meta.data || (known && !shift.data)) return <Pending queries={[shifts, meta, ...(known ? [shift] : [])]} />;

  const tz = meta.data.timezone;
  const open = shifts.data.some((s) => s.closedAt === null);
  // закрыть сразу: пока грузится новая смена, страница перерисуется и окно открылось бы заново
  const opened = () => {
    setOpening(0);
    const next = new URLSearchParams(search);
    next.delete('shift');
    setSearch(next, { replace: true });
  };
  const pick = (id: string) => {
    const next = new URLSearchParams(search);
    next.set('shift', id);
    setSearch(next, { replace: true });
  };

  return (
    <div>
      <StaleNotice queries={[shifts, shift]} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {shifts.data.length > 0 && (
          <select aria-label="Смена" value={known?.id ?? ''} onChange={(e) => pick(e.target.value)} className={`${inputClass} min-h-11 w-auto! py-2`}>
            {shifts.data.map((s) => (
              <option key={s.id} value={s.id}>
                Смена {formatDateRu(s.labelDate)}
                {s.closedAt ? '' : ' — открыта'}
              </option>
            ))}
          </select>
        )}
        {!open && !readOnly && (
          <button type="button" aria-haspopup="dialog" onClick={() => setOpening((k) => k + 1)} className={`${btnPrimary} min-h-11`}>
            Открыть смену
          </button>
        )}
      </div>
      {opening > 0 && (
        <ShiftDateDialog
          key={opening}
          company={company}
          workshopId={workshop.projectId}
          shift={null}
          initial={labelDate(new Date(), tz)}
          today={todayInTimezone(tz, new Date())}
          onClose={() => setOpening(0)}
          onDone={opened}
        />
      )}
      {!shift.data && <p className={noticeClass}>Смен пока не было. Откройте смену, чтобы записывать замесы, выход и отпуск.</p>}
      {shift.data && <ShiftView key={shift.data.id} shift={shift.data} />}
    </div>
  );
}

function ShiftView({ shift }: { shift: ShiftDto }) {
  const { company, workshop, readOnly } = useOutletContext<WorkshopOutletContext>();
  const products = useProducts(company.id, workshop.projectId);
  const materials = useMaterials(company.id);
  const meta = useMeta();
  const [open, setOpen] = useState<(Open & { key: number }) | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmReopen, setConfirmReopen] = useState(false);
  const [pending, setPending] = useState(false);
  if (!products.data || !materials.data || !meta.data) return <Pending queries={[products, materials, meta]} />;

  const tz = meta.data.timezone;
  const today = todayInTimezone(tz, new Date());
  const money = (v: number) => formatMoney(v, company.baseCurrency, MONEY_SCREEN);
  const editable = !readOnly && shift.closedAt === null;
  const show = (next: Open) => {
    setMessage(null);
    setOpen({ ...next, key: (open?.key ?? 0) + 1 });
  };
  const common = { company, workshopId: workshop.projectId, shift, onClose: () => setOpen(null), onDone: (m?: string | null) => setMessage(m ?? null) };
  const act = async (path: string, body: unknown) => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await workshopRequest(company.id, `/${workshop.projectId}/shifts/${shift.id}${path}`, 'POST', body);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Ошибка сервера');
    } finally {
      setPending(false);
    }
  };
  const editMove = (m: MoveDto) => (m.kind === 'release' ? show({ kind: 'release', move: m }) : m.kind === 'return' ? show({ kind: 'return', move: m }) : show({ kind: 'internal', move: m }));
  const product = (r: ShiftRowDto) => (
    <ItemLink companyId={company.id} workshopId={workshop.projectId} kind="product" itemId={r.productId}>
      {r.name}
    </ItemLink>
  );
  const total = (f: (r: ShiftRowDto) => number) => shift.rows.reduce((s, r) => s + f(r), 0);
  const nameOf = (id: number) => shift.rows.find((r) => r.productId === id)?.name ?? '';
  // пустые строки (ни заявки, ни движения) — только шум; список всех изделий — в «Изделиях и материалах»
  const rows = activeRows(shift.rows);
  const released = shift.moves.some((m) => m.kind === 'release');

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p>
          <span className="text-muted">
            Открыта {formatDateTime(shift.openedAt, tz)}, {shift.openedByName}
            {shift.closedAt && `; закрыта ${formatDateTime(shift.closedAt, tz)}, ${shift.closedByName}`}
          </span>
        </p>
        {editable && (
          <button type="button" aria-haspopup="dialog" onClick={() => show({ kind: 'date' })} className={`${btnSecondary} min-h-11`}>
            Изменить дату
          </button>
        )}
        {editable && (
          <button type="button" aria-haspopup="dialog" onClick={() => show({ kind: 'close' })} className={`${btnPrimary} ml-auto min-h-11`}>
            Закрыть смену
          </button>
        )}
        {shift.closedAt && shift.last && !readOnly && (
          <button type="button" aria-haspopup="dialog" onClick={() => setConfirmReopen(true)} className={`${btnSecondary} ml-auto min-h-11`}>
            Открыть заново
          </button>
        )}
      </div>

      {editable && (
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          {(
            [
              ['+ Замес', { kind: 'batch', batch: null }],
              ['+ Выход', { kind: 'output', entry: null }],
              ['+ Отпуск', { kind: 'release', move: null }],
              ['Возврат', { kind: 'return', move: null }],
              ['Внутренний расход', { kind: 'internal', move: null }],
            ] as [string, Open][]
          ).map(([label, next], i) => (
            <button key={label} type="button" aria-haspopup="dialog" onClick={() => show(next)} className={`min-h-12 rounded-xl px-5 font-semibold ${i === 4 ? 'max-sm:col-span-2' : ''} ${i < 3 ? 'bg-ink text-white hover:brightness-125' : 'bg-field text-ink hover:brightness-95'}`}>
              {label}
            </button>
          ))}
        </div>
      )}

      {/* живая область на месте всегда: вставленная сразу с текстом часто не объявляется */}
      <p role="status" className={message ? `${noticeClass} mb-0` : 'sr-only'}>
        {message}
      </p>
      {error && (
        <p role="alert" className={`${alertClass} mb-0`}>
          {error}
        </p>
      )}
      {shift.rows.length === 0 ? (
        <p className={noticeClass}>Изделий пока нет — добавьте их во вкладке «Изделия и материалы».</p>
      ) : rows.length === 0 ? null : (
        <>
          <div className="overflow-x-auto max-md:hidden">
            <table aria-label="Изделия смены" className="w-full min-w-[52rem] text-sm">
              <thead>
                <tr className="border-b border-field">
                  <th scope="col" className={`${th} text-left!`}>
                    Изделие
                  </th>
                  {['Заявка', 'Было', 'Выход', 'Отпущено', 'Внутр. расход', 'Замена', 'Остаток', 'Продано на'].map((h) => (
                    <th key={h} scope="col" className={th}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.productId} className="border-b border-field">
                    <th scope="row" className="px-2 py-3 text-left font-semibold">
                      {product(r)}
                      <span className="block text-xs font-normal text-muted">{[r.packNote && `пачка ${r.packNote}`, money(r.price)].filter(Boolean).join(', ')}</span>
                    </th>
                    <td className={td}>{r.ordered ? formatQty(r.ordered) : '—'}</td>
                    <td className={td}>{formatQty(r.opening)}</td>
                    <td className={td}>
                      <strong>{r.output === null ? '—' : formatQty(r.output)}</strong>
                      <Norm row={r} />
                    </td>
                    <td className={td}>{formatQty(r.released)}</td>
                    <td className={td}>{formatQty(r.internal)}</td>
                    <td className={td}>{r.returned || r.replaced ? `${formatQty(r.replaced)} из ${formatQty(r.returned)}` : '0'}</td>
                    <td className={td}>
                      <strong className={r.left < 0 ? 'text-expense-strong' : ''}>{formatQty(r.left)}</strong>
                      {r.other !== 0 && <span className="block text-xs text-muted">прочее {r.other > 0 ? '+' : ''}{formatQty(r.other)}</span>}
                    </td>
                    <td className={td}>{money(r.revenue)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-ink font-bold">
                  <th scope="row" className="px-2 py-3 text-left">
                    Итого, пачек
                  </th>
                  <td className={td}>{formatQty(total((r) => r.ordered))}</td>
                  <td className={td}>{formatQty(total((r) => r.opening))}</td>
                  <td className={td}>{formatQty(total((r) => r.output ?? 0))}</td>
                  <td className={td}>{formatQty(total((r) => r.released))}</td>
                  <td className={td}>{formatQty(total((r) => r.internal))}</td>
                  <td className={td}>{formatQty(total((r) => r.replaced))}</td>
                  <td className={td}>{formatQty(total((r) => r.left))}</td>
                  <td className={td}>{money(shift.totals.revenue)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <ul aria-label="Изделия смены" className="grid gap-3 md:hidden">
            {rows.map((r) => (
              <li key={r.productId} className={card}>
                <div className="flex items-baseline justify-between gap-3">
                  <strong>{product(r)}</strong>
                  <span className="text-sm text-muted">
                    остаток <strong className="text-lg text-ink tabular-nums">{formatQty(r.left)}</strong>
                  </span>
                </div>
                <dl className="mt-2 grid grid-cols-3 gap-2 text-sm">
                  <Stat label="Заявка" value={r.ordered ? formatQty(r.ordered) : '—'} />
                  <Stat label="Выход" value={r.output === null ? '—' : formatQty(r.output)} note={<Norm row={r} />} />
                  <Stat label="Отпущено" value={formatQty(r.released)} />
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <section aria-label="Замесы" className={card}>
          <h2 className="mb-2 font-semibold">Замесы</h2>
          {shift.batches.length === 0 && <p className="text-sm text-muted">Замесов пока нет.</p>}
          <ul className="grid gap-1">
            {shift.batches.map((b) => {
              const row = shift.rows.find((r) => r.productId === b.productId);
              return (
                <Line
                  key={b.id}
                  onEdit={editable ? () => show({ kind: 'batch', batch: b }) : undefined}
                  editLabel={`Изменить замес ${row?.name ?? ''} ${timeOfDay(b.at, tz)}`}
                  text={
                    <>
                      {timeOfDay(b.at, tz)} {row && !editable ? product(row) : (row?.name ?? '')}
                      {b.bases > 0 && `, ${formatQty(b.bases)} × ${row?.baseLabel ?? 'мешок'}`}
                    </>
                  }
                  note={[
                    editable ? batchText(b, 50) : batchLinks(b, company.id, workshop.projectId),
                    b.packs !== null && `вышло ${formatQty(b.packs)}${b.packs > 0 ? `, материалов на пачку ${money(Math.round((b.materials * QTY_SCALE) / b.packs))}` : ''}`,
                    b.missingPrice && 'не у всех материалов есть цена закупа',
                  ]
                    .filter(Boolean)
                    .map((part, i) => (
                      <span key={i} className="block">
                        {part}
                      </span>
                    ))}
                  value={money(b.materials)}
                />
              );
            })}
          </ul>
          {shift.materials.length > 0 && (
            <div className="mt-2 border-t border-card pt-2">
              <h3 className="mb-1 text-sm font-semibold">Общий расход за смену</h3>
              <ul aria-label="Общий расход за смену" className="grid gap-0.5 text-sm">
                {shift.materials.map((m) => (
                  <li key={m.itemId} className="grid grid-cols-[minmax(0,1fr)_auto_6.5rem] gap-3">
                    <span className="min-w-0 truncate">
                      <ItemLink companyId={company.id} workshopId={workshop.projectId} kind="material" itemId={m.itemId}>
                        {m.name}
                      </ItemLink>
                    </span>
                    <span className="tabular-nums">
                      {formatQty(m.qty)} {UNIT_LABELS[m.unit]}
                    </span>
                    <span className="text-right tabular-nums">{money(m.cost)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {shift.batches.length > 0 && (
            <p className="mt-2 flex justify-between border-t border-card pt-2 font-semibold">
              <span>Материалов списано со склада</span>
              <span className="tabular-nums">{money(shift.batches.reduce((t, b) => t + b.materials, 0))}</span>
            </p>
          )}
        </section>

        <section aria-label="Выход" className={card}>
          <h2 className="mb-2 font-semibold">Выход</h2>
          {shift.outputs.length === 0 && <p className="text-sm text-muted">Выход пока не записан.</p>}
          <ul className="grid gap-1">
            {shift.outputs.map((o) => {
              const b = shift.batches.find((x) => x.id === o.batchId);
              const row = shift.rows.find((r) => r.productId === o.productId);
              return (
                <Line
                  key={o.id}
                  onEdit={editable ? () => show({ kind: 'output', entry: o }) : undefined}
                  editLabel={`Изменить выход ${nameOf(o.productId)} ${timeOfDay(o.at, tz)}`}
                  text={
                    <>
                      {timeOfDay(o.at, tz)} {row && !editable ? product(row) : nameOf(o.productId)}
                    </>
                  }
                  note={b ? `из замеса ${timeOfDay(b.at, tz)}: ${batchText(b)}` : undefined}
                  value={`${formatQty(o.packs)} ${packsText(o.packs)}`}
                />
              );
            })}
          </ul>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-card pt-2 font-semibold">
            <span>Зарплата за смену</span>
            <span className="flex items-center gap-3">
              <span className="tabular-nums">{shift.wage === null ? 'не указана' : money(shift.wage)}</span>
              {editable && (
                <button type="button" aria-haspopup="dialog" onClick={() => show({ kind: 'wage' })} className={`${btnSmall} min-h-11 bg-card!`}>
                  {shift.wage === null ? 'Указать зарплату' : 'Изменить зарплату'}
                </button>
              )}
            </span>
          </div>
        </section>

        <section aria-label="Отпуск и возврат" className={`${card} md:col-span-2`}>
          <h2 className="mb-2 font-semibold">Отпуск и возврат</h2>
          {shift.moves.length === 0 && <p className="text-sm text-muted">Пока ничего не отпускали.</p>}
          <ul className="grid gap-1">
            {shift.moves.map((m) => (
              <Line
                key={m.id}
                onEdit={editable ? () => editMove(m) : undefined}
                editLabel={`Изменить: ${MOVE_TITLE[m.kind]} ${timeOfDay(m.at, tz)}`}
                text={`${timeOfDay(m.at, tz)} ${m.kind === 'release' ? (m.who ?? MOVE_TITLE.release) : `${MOVE_TITLE[m.kind]}${m.who ? `: ${m.who}` : ''}`}`}
                note={editable ? moveNote(m, shift, money) : m.kind === 'release' ? <ReleaseDetails move={m} money={money}>{moveLinks(m, shift, company.id, workshop.projectId, null)}</ReleaseDetails> : moveLinks(m, shift, company.id, workshop.projectId, money)}
                value={m.kind === 'release' ? money(m.total) : ''}
              />
            ))}
          </ul>
          {released && (
            <p className="mt-2 flex justify-between border-t border-card pt-2 font-semibold">
              <span>Продано на</span>
              <span className="tabular-nums">{money(shift.totals.revenue)}</span>
            </p>
          )}
          {shift.totals.unpaid > 0 && (
            <p className="flex flex-wrap justify-between gap-x-3 text-sm text-expense-strong">
              <span>
                Не оплачено
                <Link to={workshopHref(company.id, 'settlements', workshop.projectId)} className={`${linkClass} ml-2`}>
                  Расчёты
                </Link>
              </span>
              <span className="tabular-nums">{money(shift.totals.unpaid)}</span>
            </p>
          )}
        </section>
      </div>

      {open?.kind === 'batch' && <BatchDialog key={open.key} {...common} products={products.data} materials={materials.data} batch={open.batch} />}
      {open?.kind === 'output' && <OutputDialog key={open.key} {...common} entry={open.entry} timeZone={tz} />}
      {open?.kind === 'wage' && <WageDialog key={open.key} {...common} />}
      {open?.kind === 'release' && <ReleaseDialog key={open.key} {...common} move={open.move} today={today} />}
      {open?.kind === 'return' && <ReturnDialog key={open.key} {...common} move={open.move} />}
      {open?.kind === 'internal' && <InternalDialog key={open.key} {...common} move={open.move} materials={materials.data} />}
      {open?.kind === 'close' && <CloseDialog key={open.key} {...common} />}
      {open?.kind === 'date' && <ShiftDateDialog key={open.key} {...common} initial={shift.labelDate} today={today} />}
      <ConfirmDialog
        open={confirmReopen}
        title="Открыть смену заново?"
        text="Пересчёт полки будет отменён, оплаты останутся. После правок закройте смену снова."
        confirmLabel="Открыть заново"
        onConfirm={() => {
          setConfirmReopen(false);
          void act('/reopen', { version: shift.version });
        }}
        onCancel={() => setConfirmReopen(false)}
      />
    </div>
  );
}

type Money = (v: number) => string;
/** Оплата отпуска: «Kaspi», «Наличные 20 000 ₸», «в долг (реализатор)», «Наличные 10 000 ₸, осталось 4 000 ₸», «оплачено». */
function payText(m: MoveDto, money: Money): string {
  if (m.kind !== 'release') return '';
  const atOnce = m.payment === 'kaspi' || m.payment === 'cash' ? WORKSHOP_PAYMENT_LABELS[m.payment] + (m.paidAtOnce === m.total ? '' : ` ${money(m.paidAtOnce)}`) : null;
  if (m.rest === 0) return atOnce ?? 'оплачено';
  if (m.rest === m.total) return WORKSHOP_PAYMENT_LABELS.later.toLocaleLowerCase('ru');
  return `${atOnce ? `${atOnce}, ` : ''}осталось ${money(m.rest)}`;
}
const lineQty = (l: Pick<MoveDto['lines'][number], 'qty' | 'unit'>) => `${formatQty(l.qty)}${l.unit === 'pack' ? '' : ` ${UNIT_LABELS[l.unit]}`}`;
const returnText = (m: MoveDto) => `вернули ${formatQty(m.returnedQty ?? 0)}, выдали ${formatQty(m.lines[0]?.qty ?? 0)}`;

/** Состав движения текстом — внутри кнопки «Изменить», где ссылок быть не может. */
function moveNote(m: MoveDto, shift: ShiftDto, money: Money): string {
  if (m.kind === 'return') return `${shift.rows.find((r) => r.productId === m.productId)?.name ?? ''}: ${returnText(m)}`;
  // отпуск — сводкой: состав виден в окне, которое открывает эта же строка
  const lines = m.kind === 'release' ? releaseSummary(m.lines) : m.lines.map((l) => `${l.name} ${lineQty(l)}`).join(', ');
  return [lines, payText(m, money)].filter(Boolean).join(' · ');
}

/** То же ссылками: изделие — карточка, материал внутреннего расхода — история закупа; без money — только состав. */
function moveLinks(m: MoveDto, shift: ShiftDto, companyId: number, workshopId: number, money: Money | null): ReactNode {
  const link = (itemId: number, name: string) => (
    <ItemLink companyId={companyId} workshopId={workshopId} kind={shift.rows.some((r) => r.productId === itemId) ? 'product' : 'material'} itemId={itemId}>
      {name}
    </ItemLink>
  );
  if (m.kind === 'return') {
    return (
      <>
        {link(m.productId!, shift.rows.find((r) => r.productId === m.productId)?.name ?? '')}: {returnText(m)}
      </>
    );
  }
  const pay = money ? payText(m, money) : '';
  return (
    <>
      {m.lines.map((l, i) => (
        <Fragment key={l.itemId}>
          {i > 0 && ', '}
          {link(l.itemId, l.name)} {lineQty(l)}
        </Fragment>
      ))}
      {pay && ` · ${pay}`}
    </>
  );
}

/** Отпуск закрытой смены: сводка «6 изделий, 539 пачек» и оплата; состав ссылками — по нажатию. */
function ReleaseDetails({ move, money, children }: { move: MoveDto; money: Money; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const pay = payText(move, money);
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="min-h-11 text-left underline decoration-dotted underline-offset-4 hover:text-ink">
        {releaseSummary(move.lines)}
        <span aria-hidden="true"> {open ? '▴' : '▾'}</span>
      </button>
      {pay && ` · ${pay}`}
      {open && <span className="block">{children}</span>}
    </>
  );
}

/** Материалы замеса ссылками на историю закупа. */
function batchLinks(b: BatchDto, companyId: number, workshopId: number): ReactNode {
  return b.lines.map((l, i) => (
    <Fragment key={l.itemId}>
      {i > 0 && ', '}
      <ItemLink companyId={companyId} workshopId={workshopId} kind="material" itemId={l.itemId}>
        {l.name}
      </ItemLink>{' '}
      {lineQty(l)}
    </Fragment>
  ));
}

function Norm({ row }: { row: ShiftRowDto }) {
  if (row.norm === 0) return null;
  const norm = Math.round(row.norm / QTY_SCALE) * QTY_SCALE;
  return (
    <span className={`block text-xs ${row.outOfTolerance ? 'font-semibold text-expense-strong' : 'text-muted'}`}>
      норма {formatQty(norm)}
      {row.deviationBp !== null && `, ${deviationText(row.deviationBp)}`}
      {row.outOfTolerance && <span className="sr-only"> — больше допуска</span>}
    </span>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="font-semibold tabular-nums">
        {value}
        {note}
      </dd>
    </div>
  );
}

function Line(props: { text: ReactNode; note?: ReactNode; value: string; onEdit?: () => void; editLabel: string; extra?: ReactNode }) {
  const body = (
    <>
      <span className="flex justify-between gap-3">
        <span className="min-w-0 [overflow-wrap:anywhere]">{props.text}</span>
        <span className="shrink-0 tabular-nums">{props.value}</span>
      </span>
      {props.note && <span className="block text-sm text-muted [overflow-wrap:anywhere]">{props.note}</span>}
    </>
  );
  return (
    <li>
      {props.onEdit ? (
        <button type="button" aria-haspopup="dialog" title={props.editLabel} onClick={props.onEdit} className="block min-h-11 w-full rounded-lg px-2 py-1.5 text-left hover:bg-card focus-visible:outline-2 focus-visible:outline-focus">
          {body}
        </button>
      ) : (
        <div className="px-2 py-1.5">{body}</div>
      )}
      {props.extra && <div className="px-2 pb-2">{props.extra}</div>}
    </li>
  );
}
