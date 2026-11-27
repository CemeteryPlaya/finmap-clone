import { useState } from 'react';
import { useOutletContext } from 'react-router';
import { formatDateRu, formatDateTime, todayInTimezone } from '../../../shared/dates';
import { formatMoney, MONEY_SCREEN } from '../../../shared/money';
import { formatQty, UNIT_LABELS } from '../../../shared/stock-qty';
import type { MaterialDto } from '../../../shared/workshop/types';
import { Modal } from '../../components/Modal';
import { Pending, StaleNotice } from '../../components/QueryState';
import { DocForm, type DocFormRequest } from '../../components/stock/DocForm';
import { btnPrimary, btnSecondary } from '../../components/ui';
import { useLinkedItem } from '../../components/workshop/ItemLink';
import { useCounterparties } from '../../lib/queries';
import { useMeta } from '../../lib/query';
import { useStockDocs } from '../../lib/stock';
import { paymentLabel } from '../../lib/stock-doc-form';
import { invalidateWorkshop, priceChange, unitOf, useMaterialPrices, useMaterials } from '../../lib/workshop';
import type { WorkshopOutletContext } from './WorkshopPage';

const PAGE = 50;

/** «Закуп» (§8): поступления материалов на готовой форме склада; история цен материала — по ссылке `?item=` (из «Остатков»). */
export function PurchasesTab() {
  const { company, workshop, readOnly } = useOutletContext<WorkshopOutletContext>();
  const [limit, setLimit] = useState(PAGE);
  const docs = useStockDocs(company.id, { type: 'receipt', warehouse: workshop.warehouseId, limit });
  const materials = useMaterials(company.id);
  const counterparties = useCounterparties(company.id);
  const meta = useMeta();
  const [form, setForm] = useState<{ request: DocFormRequest; key: number } | null>(null);
  const link = useLinkedItem();
  if (!docs.data || !materials.data || !meta.data) return <Pending queries={[docs, materials, meta]} />;
  const tz = meta.data.timezone;
  const money = (v: number) => formatMoney(v, company.baseCurrency, MONEY_SCREEN);
  const supplier = new Map((counterparties.data ?? []).map((c) => [c.id, c.name]));
  // выход смены — тоже «Поступление», но не закуп
  const list = docs.data.docs.filter((d) => d.source !== 'workshop');
  // `?item=` — история материала по ссылке; архивный — тоже
  const linked = materials.data.find((m) => m.itemId === link.itemId) ?? null;
  const show = (request: DocFormRequest) => setForm({ request, key: (form?.key ?? 0) + 1 });

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <StaleNotice queries={[docs, materials]} />
      {!readOnly && (
        <button type="button" aria-haspopup="dialog" onClick={() => show({ kind: 'create', type: 'receipt', warehouse: workshop.warehouseId })} className={`${btnPrimary} min-h-11 justify-self-start`}>
          + Закуп
        </button>
      )}
      <section aria-labelledby="receipts-title">
        <h2 id="receipts-title" className="mb-2 text-lg font-semibold">
          Поступления
        </h2>
        {list.length === 0 ? (
          <p className="text-muted">Закупов пока нет.</p>
        ) : (
          <ul aria-label="Поступления" className="grid">
            {list.map((d) => (
              <li key={d.id}>
                {/* поставщик — первой строкой целиком: на телефоне иначе оставалось 1–3 буквы */}
                <button type="button" aria-haspopup="dialog" onClick={() => show({ kind: 'edit', id: d.id })} className="grid min-h-14 w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 border-b border-field px-2 py-2 text-left hover:bg-field/60 focus-visible:outline-2 focus-visible:outline-focus">
                  <strong className="[overflow-wrap:anywhere]">{d.counterpartyId === null ? 'Без поставщика' : (supplier.get(d.counterpartyId) ?? '…')}</strong>
                  <span className="font-semibold whitespace-nowrap tabular-nums">{money(d.total)}</span>
                  <span className="text-sm text-muted">
                    {d.number} · {formatDateTime(d.at, tz)}
                  </span>
                  <span className="text-right text-sm whitespace-nowrap text-muted">{paymentLabel(d.total, d.paid, company.baseCurrency)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {docs.data.hasMore && (
          <button type="button" onClick={() => setLimit(limit + PAGE)} className={`${btnSecondary} mt-3`}>
            Показать ещё
          </button>
        )}
      </section>
      {form && (
        <DocForm
          key={form.key}
          company={company}
          request={form.request}
          onClose={() => {
            setForm(null);
            void invalidateWorkshop(company.id);
          }}
        />
      )}
      {linked && <PriceHistory key={`link-${linked.itemId}`} companyId={company.id} currency={company.baseCurrency} timeZone={tz} material={linked} onClose={link.close} />}
    </div>
  );
}

/** История закупа материала: дата, поставщик, цена за единицу и изменение к прошлому закупу. */
function PriceHistory(props: { companyId: number; currency: string; timeZone: string; material: MaterialDto; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const prices = useMaterialPrices(props.companyId, props.material.itemId);
  const unit = UNIT_LABELS[props.material.unit];
  const money = (v: number) => formatMoney(v, props.currency, MONEY_SCREEN);
  return (
    <Modal open={open} title={`${props.material.name}: история закупа`} onClose={props.onClose} className="max-w-lg">
      {!prices.data ? (
        <Pending queries={[prices]} />
      ) : prices.data.length === 0 ? (
        <p className="text-muted">Закупов пока не было.</p>
      ) : (
        <ol className="grid">
          {prices.data.map((p, i) => {
            const change = priceChange(prices.data, i);
            return (
              <li key={`${p.docId}-${i}`} className="flex flex-wrap justify-between gap-x-4 border-b border-field py-2">
                <span>
                  {formatDateRu(todayInTimezone(props.timeZone, new Date(p.at)))}
                  <span className="block text-sm text-muted">
                    {p.number}, {formatQty(p.qty)} {unit}
                    {p.supplier && `, ${p.supplier}`}
                  </span>
                </span>
                <span className="text-right tabular-nums">
                  {money(unitOf(p))} / {unit}
                  {change !== null && (
                    <span className={`block text-sm ${change > 0 ? 'text-expense-strong' : 'text-income-strong'}`}>
                      {change > 0 ? '+' : '−'}
                      {money(Math.abs(change))}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <button type="button" onClick={() => setOpen(false)} className={`${btnSecondary} mt-4`}>
        Закрыть
      </button>
    </Modal>
  );
}
