import { useState } from 'react';
import { useOutletContext } from 'react-router';
import { formatDateShortRu, todayInTimezone } from '../../../shared/dates';
import { formatMoney, MONEY_SCREEN, MONEY_SCREEN_BEFORE } from '../../../shared/money';
import { formatQty, UNIT_LABELS } from '../../../shared/stock-qty';
import { Pending, StaleNotice } from '../../components/QueryState';
import { CountForm } from '../../components/stock/CountForm';
import { DocForm } from '../../components/stock/DocForm';
import { btnSecondary } from '../../components/ui';
import { ItemLink } from '../../components/workshop/ItemLink';
import { useMeta } from '../../lib/query';
import { invalidateWorkshop, unitOf, useWorkshopBalance } from '../../lib/workshop';
import type { WorkshopOutletContext } from './WorkshopPage';

// заголовки и суммы не переносятся посередине слова или числа (телефон, 390 px)
const th = 'px-2 py-2 text-right text-xs font-semibold text-muted whitespace-nowrap max-md:px-1';
const td = 'px-2 py-3 text-right tabular-nums whitespace-nowrap max-md:px-1';
/** Стоимость остатков — в целых тенге, как на остальных экранах цеха; цена за единицу остаётся точной. */
const whole = (v: number) => Math.round(v / 100) * 100;

/** «Остатки» (§8): материалы — остаток, последняя цена, стоимость; продукция — пачки, полная себестоимость, цена продажи. */
export function WorkshopBalanceTab() {
  const { company, workshop, workshops, readOnly } = useOutletContext<WorkshopOutletContext>();
  const balance = useWorkshopBalance(company.id, workshop.projectId);
  const meta = useMeta();
  const [form, setForm] = useState<{ kind: 'count' | 'transfer'; key: number } | null>(null);
  if (!balance.data || !meta.data) return <Pending queries={[balance, meta]} />;
  const { materials, products, totals } = balance.data;
  const money = (v: number) => formatMoney(v, company.baseCurrency, MONEY_SCREEN);
  const sum = (v: number) => money(whole(v));
  // продукция без остатка — нули; пока полка пустая, раздела нет
  const stocked = products.filter((p) => p.packs !== 0);
  const cards: [string, number][] = [['Материалы, заплачено', totals.materials], ...(stocked.length > 0 ? ([['Продукция по себестоимости', totals.products], ['Продукция по цене продажи', totals.productsSale]] as [string, number][]) : [])];
  const dayOf = (at: string) => formatDateShortRu(todayInTimezone(meta.data.timezone, new Date(at)));
  const show = (kind: 'count' | 'transfer') => setForm({ kind, key: (form?.key ?? 0) + 1 });
  const close = () => {
    setForm(null);
    // форма склада обновляет склад — остатки цеха отдельным запросом
    void invalidateWorkshop(company.id);
  };
  const canTransfer = workshops.filter((w) => !w.archivedAt).length > 1;

  return (
    <div>
      <StaleNotice queries={[balance]} />
      <dl className="mb-5 grid gap-3 sm:grid-cols-3">
        {cards.map(([label, v]) => (
          <div key={label} className="rounded-2xl bg-field p-4">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="text-2xl font-bold tabular-nums">{formatMoney(whole(v), company.baseCurrency, MONEY_SCREEN_BEFORE)}</dd>
          </div>
        ))}
      </dl>
      {!readOnly && (
        <div className="mb-5 flex flex-wrap gap-2">
          <button type="button" aria-haspopup="dialog" onClick={() => show('count')} className={`${btnSecondary} min-h-11`}>
            Инвентаризация
          </button>
          {canTransfer && (
            <button type="button" aria-haspopup="dialog" onClick={() => show('transfer')} className={`${btnSecondary} min-h-11`}>
              Перемещение в другой цех
            </button>
          )}
        </div>
      )}

      {stocked.length > 0 && (
        <div className="mb-6 overflow-x-auto">
          <h2 className="mb-2 text-lg font-semibold">Продукция</h2>
          <table aria-label="Остатки продукции" className="w-full text-sm">
            <thead>
              <tr className="border-b border-field">
                <th scope="col" className={`${th} text-left!`}>
                  Изделие
                </th>
                <th scope="col" className={th}>
                  Пачек
                </th>
                <th scope="col" className={th}>
                  По себестоимости
                </th>
                <th scope="col" className={th}>
                  По цене продажи
                </th>
              </tr>
            </thead>
            <tbody>
              {stocked.map((p) => (
                <tr key={p.itemId} className="border-b border-field">
                  <th scope="row" className="px-2 py-3 text-left font-medium">
                    <ItemLink companyId={company.id} workshopId={workshop.projectId} kind="product" itemId={p.itemId}>
                      {p.name}
                    </ItemLink>
                    {p.packNote && <span className="block text-xs font-normal text-muted">пачка {p.packNote}</span>}
                  </th>
                  <td className={td}>{formatQty(p.packs)}</td>
                  <td className={td}>{sum(p.full)}</td>
                  <td className={td}>{sum(p.sale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="mb-2 text-lg font-semibold">Материалы</h2>
      {materials.length === 0 ? (
        <p className="text-muted">Материалов пока нет — добавьте их во вкладке «Изделия и материалы» или в закупе.</p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-label="Остатки материалов" className="w-full text-sm">
            <thead>
              <tr className="border-b border-field">
                <th scope="col" className={`${th} text-left!`}>
                  Материал
                </th>
                <th scope="col" className={th}>
                  Остаток
                </th>
                <th scope="col" className={th}>
                  <span className="max-md:hidden">Последний закуп</span>
                  <span className="md:hidden">Цена</span>
                </th>
                <th scope="col" className={th}>
                  Заплачено
                </th>
                <th scope="col" className={`${th} max-md:hidden`}>
                  По последней цене
                </th>
              </tr>
            </thead>
            <tbody>
              {materials.map((m) => (
                <tr key={m.itemId} className="border-b border-field">
                  <th scope="row" className="px-2 py-3 text-left font-medium hyphens-auto max-md:pl-0">
                    <ItemLink companyId={company.id} workshopId={workshop.projectId} kind="material" itemId={m.itemId}>
                      {m.name}
                    </ItemLink>
                  </th>
                  <td className={`${td} ${m.qty < 0 ? 'font-semibold text-expense-strong' : ''}`}>
                    {formatQty(m.qty)} {UNIT_LABELS[m.unit]}
                    {m.qty < 0 && <span className="block text-xs font-normal whitespace-normal">оформите закуп задним числом</span>}
                  </td>
                  <td className={td}>
                    {m.last ? (
                      <>
                        {money(unitOf(m.last))} / {UNIT_LABELS[m.unit]}
                        {/* телефон: дата — во вкладке «Закуп», иначе ячейка в три строки */}
                        <span className="block text-xs text-muted max-md:hidden">{dayOf(m.last.at)}</span>
                      </>
                    ) : (
                      <span className="text-expense-strong">нет цены</span>
                    )}
                  </td>
                  <td className={td}>{sum(m.value)}</td>
                  <td className={`${td} max-md:hidden`}>{sum(m.lastValue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {form?.kind === 'count' && <CountForm key={form.key} company={company} request={{ kind: 'create', warehouse: workshop.warehouseId }} onClose={close} />}
      {form?.kind === 'transfer' && <DocForm key={form.key} company={company} request={{ kind: 'create', type: 'transfer', warehouse: workshop.warehouseId }} onClose={close} />}
    </div>
  );
}
